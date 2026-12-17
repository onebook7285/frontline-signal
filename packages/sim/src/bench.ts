// A06／CP2 前置：sim 壓測情境（正常負載 60、高負載 120 個可動單位），量每 tick 的 step＋buildPlayerView。
// 情境只靠內容資料與 sim API（step、buildPlayerView）建出，完全決定性：沒有亂數，指令只由雙方的
// PlayerView 推導，同一個情境跑兩次事件流完全相同（determinism 測試列入 verify）。
//
// 本檔維持模擬純度（AGENTS.md 不變式 1）：不讀牆鐘。量時間的時鐘由呼叫端注入
// （Node 的 scripts/bench-sim.mjs、瀏覽器的 apps/web 開發頁），不注入就只跑情境、不計時。
//
// 只為壓測覆寫內容（benchContent）：人口上限、起始補給、生產時間、對局長度；不改正式 content。

import type { ContentBundle } from '@frontline-signal/content';
import type {
  Command,
  CommandBody,
  GameEvent,
  PlayerView,
  Side,
  UnitTypeId,
  ZoneId,
} from './contracts';
import { buildPlayerView, createVisibility } from './intel';
import { hashEvents } from './replay';
import { step } from './step';
import { createWorld, type WorldState } from './world';

export type BenchScenarioId = 'normal' | 'high';

export interface BenchScenario {
  readonly id: BenchScenarioId;
  readonly name: string;
  /** 全場可動單位目標數（雙方合計，不含建築）。 */
  readonly movableUnits: number;
  /** 量測的 tick 數（暖機之後）。 */
  readonly measureTicks: number;
}

/** docs/art-direction.md 第 3 節：正常負載 60 可動單位；docs/agent-plan.md 第 04 節：壓力場景 120。 */
export const BENCH_SCENARIOS: readonly BenchScenario[] = [
  { id: 'normal', name: '正常負載', movableUnits: 60, measureTicks: 1200 },
  { id: 'high', name: '高負載', movableUnits: 120, measureTicks: 1200 },
];

/** 情境固定的 seed（目前規則沒有隨機成分，seed 只記錄在 world 裡）。 */
export const BENCH_SEED = 1;
/** 暖機上限：到這個 tick 雙方還沒補滿人口就視為情境壞掉。 */
export const BENCH_WARMUP_LIMIT_TICKS = 3000;
/** 補滿人口後再跑這麼多 tick 才開始量，讓單位走到中路、交戰已經開始。 */
export const BENCH_SETTLE_TICKS = 300;

/** 生產輪替：四個兵種都出，火砲讓跨區開火也在負載內。 */
const PRODUCTION_CYCLE: readonly UnitTypeId[] = ['infantry', 'armor', 'recon', 'artillery'];

/**
 * 只供壓測的內容覆寫：每方人口上限＝目標單位數的一半、補給不會用完、生產 1 tick 完成、
 * 對局不會在量測期間逾時。rulesVersion 加上 +bench，避免和正式資料混淆。
 */
export function benchContent(base: ContentBundle, scenario: BenchScenario): ContentBundle {
  const perSide = Math.ceil(scenario.movableUnits / 2);
  return {
    ...base,
    rules: {
      ...base.rules,
      rulesVersion: `${base.rules.rulesVersion}+bench-${scenario.id}`,
      populationCap: perSide,
      startingSupply: 1_000_000_000,
      maxMatchTicks: 1_000_000,
    },
    units: {
      ...base.units,
      units: base.units.units.map((unit) => ({ ...unit, buildTicks: 1 })),
    },
  };
}

export interface BenchStats {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

export interface BenchResult {
  readonly id: BenchScenarioId;
  readonly name: string;
  readonly targetUnits: number;
  readonly rulesVersion: string;
  /** 暖機 tick 數：補滿人口所需 tick 加上 BENCH_SETTLE_TICKS。 */
  readonly warmupTicks: number;
  readonly measuredTicks: number;
  /** 量測期間每 tick 的可動單位數。 */
  readonly units: { readonly min: number; readonly max: number; readonly mean: number };
  /** 量測期間的事件數。 */
  readonly events: number;
  /** 量測期間雙方送出的掃描與假接觸指令數。 */
  readonly scans: number;
  readonly decoys: number;
  /** 量測期間有單位被擊毀的區（交戰區）。 */
  readonly combatZones: readonly ZoneId[];
  /** 整段（暖機＋量測）的事件流雜湊。 */
  readonly eventHash: string;
  /** 每 tick 的 step＋雙方 buildPlayerView 耗時（毫秒）；沒有注入時鐘時為 null。 */
  readonly tickMs: BenchStats | null;
}

/** 回傳毫秒的單調時鐘（Node 與瀏覽器都用 performance.now）。 */
export type BenchClock = () => number;

/** 已排序陣列的百分位數（nearest-rank）。 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new Error('percentile：沒有樣本');
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] as number;
}

export function summarize(samples: readonly number[]): BenchStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] as number,
    mean: total / sorted.length,
  };
}

interface SideDriver {
  seq: number;
  produced: number;
  moves: number;
  scans: number;
  decoys: number;
}

const SIDES: readonly Side[] = ['A', 'B'];

/** 進攻目標：雙方都輪流派往兩個中路區，形成兩個交戰區；火砲另會跨區開火。 */
function targetZones(content: ContentBundle): readonly ZoneId[] {
  const nodes = [...content.map.supplyNodes].map((node) => node.zone).sort();
  return nodes.length > 0 ? nodes : [content.map.zones[0]?.id ?? ''];
}

/** 掃描目標：對方半場的區（己方視角對稱）。 */
function scanZones(content: ContentBundle, side: Side): readonly ZoneId[] {
  const own = content.map.spawns.find((spawn) => spawn.side === side)?.zone;
  const enemy = content.map.spawns.find((spawn) => spawn.side !== side)?.zone;
  const zones = content.map.zones.map((zone) => zone.id).sort();
  return zones.filter((zone) => zone !== own && zone !== enemy);
}

/** 依 side 的 PlayerView 決定下一個 tick 的指令內容。只讀 PlayerView。 */
function decide(
  view: PlayerView<Side>,
  content: ContentBundle,
  driver: SideDriver,
): CommandBody<Side>[] {
  const bodies: CommandBody<Side>[] = [];
  const queueRoom = content.rules.productionQueueLimit - view.productionQueue.length;
  if (queueRoom > 0 && view.population.used < view.population.cap) {
    const unitType = PRODUCTION_CYCLE[driver.produced % PRODUCTION_CYCLE.length] as UnitTypeId;
    driver.produced += 1;
    bodies.push({ kind: 'produce', payload: { unitType } });
  }
  const targets = targetZones(content);
  for (const unit of view.ownUnits) {
    if (unit.order !== 'idle' || unit.movement !== null || targets.includes(unit.zone)) continue;
    const zone = targets[driver.moves % targets.length] as ZoneId;
    driver.moves += 1;
    bodies.push({
      kind: 'move',
      payload: { entityIds: [unit.entityId], zone },
    } as CommandBody<Side>);
  }
  const scans = scanZones(content, view.side);
  if (view.intel.scan.cooldownRemainingTicks === 0 && scans.length > 0) {
    const zone = scans[driver.scans % scans.length] as ZoneId;
    driver.scans += 1;
    bodies.push({ kind: 'scan', payload: { zone } });
  }
  if (
    view.intel.decoy.cooldownRemainingTicks === 0 &&
    view.intel.decoy.activeCount < view.intel.decoy.maxActive
  ) {
    const seen = targets.filter((zone) => view.seenZones.includes(zone));
    if (seen.length > 0) {
      const zone = seen[driver.decoys % seen.length] as ZoneId;
      driver.decoys += 1;
      bodies.push({ kind: 'decoy', payload: { zone } });
    }
  }
  return bodies;
}

function toCommands(
  side: Side,
  bodies: readonly CommandBody<Side>[],
  tick: number,
  driver: SideDriver,
): Command[] {
  return bodies.map((body) => {
    driver.seq += 1;
    return {
      tick,
      side,
      seq: driver.seq,
      commandId: `${side}-${driver.seq}`,
      ...body,
    } as unknown as Command;
  });
}

function movableUnits(world: WorldState): { readonly A: number; readonly B: number } {
  let a = 0;
  let b = 0;
  for (const unit of world.units) {
    if (unit.side === 'A') a += 1;
    else b += 1;
  }
  return { A: a, B: b };
}

/**
 * 跑一個壓測情境：先暖機到雙方補滿人口、再跑 BENCH_SETTLE_TICKS，然後量 measureTicks 個 tick。
 * 每 tick 計時的範圍是 step 加上雙方的 buildPlayerView（前端每 tick 的模擬成本）。
 */
export function runBenchScenario(
  base: ContentBundle,
  scenario: BenchScenario,
  clock?: BenchClock,
  options: { readonly measureTicks?: number } = {},
): BenchResult {
  const content = benchContent(base, scenario);
  const perSide = content.rules.populationCap;
  const measureTicks = options.measureTicks ?? scenario.measureTicks;
  const drivers: Record<Side, SideDriver> = {
    A: { seq: 0, produced: 0, moves: 0, scans: 0, decoys: 0 },
    B: { seq: 0, produced: 0, moves: 0, scans: 0, decoys: 0 },
  };
  let world = createWorld(content, BENCH_SEED);
  let views: Record<Side, PlayerView<Side>> = {
    A: buildPlayerView(world, 'A'),
    B: buildPlayerView(world, 'B'),
  };
  const allEvents: GameEvent[] = [];
  const samples: number[] = [];
  const unitCounts: number[] = [];
  const combatZones = new Set<ZoneId>();
  let measuredEvents = 0;
  let warmupTicks: number | null = null;
  const scansAtStart = { A: 0, B: 0 };
  const decoysAtStart = { A: 0, B: 0 };

  const advance = (measuring: boolean): void => {
    const tick = world.tick + 1;
    const commands = SIDES.flatMap((side) =>
      toCommands(side, decide(views[side], content, drivers[side]), tick, drivers[side]),
    );
    const started = measuring && clock ? clock() : 0;
    const result = step(world, commands, createVisibility);
    const nextViews = {
      A: buildPlayerView(result.world, 'A'),
      B: buildPlayerView(result.world, 'B'),
    };
    if (measuring && clock) samples.push(clock() - started);
    world = result.world;
    views = nextViews;
    allEvents.push(...result.events);
    if (world.outcome) {
      throw new Error(
        `壓測情境 ${scenario.id} 在 tick ${world.tick} 終局（${world.outcome.reason}）`,
      );
    }
    if (measuring) {
      measuredEvents += result.events.length;
      unitCounts.push(world.units.length);
      for (const event of result.events) {
        if (event.kind === 'unitDestroyed') combatZones.add(event.payload.zone);
      }
    }
  };

  while (warmupTicks === null) {
    if (world.tick >= BENCH_WARMUP_LIMIT_TICKS) {
      throw new Error(`壓測情境 ${scenario.id}：${BENCH_WARMUP_LIMIT_TICKS} tick 內沒有補滿人口`);
    }
    advance(false);
    const counts = movableUnits(world);
    if (counts.A >= perSide && counts.B >= perSide) warmupTicks = world.tick;
  }
  for (let i = 0; i < BENCH_SETTLE_TICKS; i += 1) advance(false);
  warmupTicks = world.tick;
  for (const side of SIDES) {
    scansAtStart[side] = drivers[side].scans;
    decoysAtStart[side] = drivers[side].decoys;
  }
  for (let i = 0; i < measureTicks; i += 1) advance(true);

  const unitTotal = unitCounts.reduce((sum, value) => sum + value, 0);
  return {
    id: scenario.id,
    name: scenario.name,
    targetUnits: scenario.movableUnits,
    rulesVersion: content.rules.rulesVersion,
    warmupTicks,
    measuredTicks: measureTicks,
    units: {
      min: Math.min(...unitCounts),
      max: Math.max(...unitCounts),
      mean: unitTotal / unitCounts.length,
    },
    events: measuredEvents,
    scans: SIDES.reduce((sum, side) => sum + drivers[side].scans - scansAtStart[side], 0),
    decoys: SIDES.reduce((sum, side) => sum + drivers[side].decoys - decoysAtStart[side], 0),
    combatZones: [...combatZones].sort(),
    eventHash: hashEvents(allEvents),
    tickMs: clock ? summarize(samples) : null,
  };
}
