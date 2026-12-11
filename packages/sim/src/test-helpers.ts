// 模擬核心測試共用的小工具（只給 *.test.ts 使用，不從套件匯出）。
// 地圖 ID 不寫在這裡：scripts/contracts-spec.test.ts 會檢查非測試程式檔沒有地圖 ID 字面值。

import type {
  Command,
  CommandBody,
  EntityId,
  GameEvent,
  GameEventKind,
  Side,
  UnitTypeId,
  Visibility,
  ZoneId,
} from './contracts';
import { step } from './step';
import { indexContent, type UnitState, type WorldState } from './world';

export const neverConfirmed: Visibility = { isConfirmed: () => false };
export const alwaysConfirmed: Visibility = { isConfirmed: () => true };

/** 只對列出的 (viewer, entityId) 回報已確認的替身。 */
export function confirmedOnly(pairs: readonly (readonly [Side, number])[]): Visibility {
  return {
    isConfirmed: (viewer, entityId) =>
      pairs.some(([side, id]) => side === viewer && id === entityId),
  };
}

export function command<S extends Side>(
  tick: number,
  side: S,
  seq: number,
  body: CommandBody<S>,
): Command<S> {
  return { tick, side, seq, commandId: `${side}-${seq}`, ...body } as unknown as Command<S>;
}

export function ids<S extends Side>(...values: number[]): EntityId<S>[] {
  return values as EntityId<S>[];
}

/** 測試用：直接把一個單位放進世界（跳過排產）。 */
export function placeUnit(
  world: WorldState,
  unit: { side: Side; unitType: UnitTypeId; zone: ZoneId; hpTenths?: number },
): { world: WorldState; entityId: EntityId } {
  const def = indexContent(world.content).unit(unit.unitType);
  const entityId = world.nextEntityId as EntityId;
  const state: UnitState = {
    entityId,
    side: unit.side,
    unitType: unit.unitType,
    zone: unit.zone,
    hpTenths: unit.hpTenths ?? def.hpTenths,
    order: 'idle',
    movement: null,
  };
  return {
    world: { ...world, nextEntityId: world.nextEntityId + 1, units: [...world.units, state] },
    entityId,
  };
}

/** 測試用：改寫一座建築的 HP。 */
export function setStructureHp(
  world: WorldState,
  structureId: string,
  hpTenths: number,
): WorldState {
  return {
    ...world,
    structures: world.structures.map((structure) =>
      structure.structureId === structureId ? { ...structure, hpTenths } : structure,
    ),
  };
}

/** 測試用：改寫補給節點的控制方。 */
export function setNodeOwner(world: WorldState, nodeId: string, owner: Side | null): WorldState {
  return {
    ...world,
    nodes: world.nodes.map((node) => (node.nodeId === nodeId ? { ...node, owner } : node)),
  };
}

/**
 * 連續推進到 untilTick（含）。commands 依 tick 送出；回傳最後的世界與全部事件。
 * 終局後提早停止。
 */
export function runTo(
  world: WorldState,
  untilTick: number,
  visibility: Visibility = neverConfirmed,
  commands: readonly Command[] = [],
): { world: WorldState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  let current = world;
  while (current.tick < untilTick && !current.outcome) {
    const tick = current.tick + 1;
    const result = step(
      current,
      commands.filter((entry) => entry.tick === tick),
      visibility,
    );
    current = result.world;
    events.push(...result.events);
  }
  return { world: current, events };
}

export function ofKind<K extends GameEventKind>(
  events: readonly GameEvent[],
  kind: K,
): GameEvent<K>[] {
  return events.filter((event): event is GameEvent<K> => event.kind === kind);
}

export function unitById(world: WorldState, entityId: number): UnitState | undefined {
  return world.units.find((unit) => unit.entityId === entityId);
}

export function structureHp(world: WorldState, structureId: string): number | undefined {
  return world.structures.find((structure) => structure.structureId === structureId)?.hpTenths;
}

/** 決定性的整數 RNG（mulberry32），只給測試產生隨機指令。 */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 每 tick 產生可重播的隨機指令；以現有己方單位和曾見區提高有效指令比例。 */
export function randomIntelCommands(
  world: WorldState,
  random: () => number,
  seqs: Record<Side, number>,
): Command[] {
  const tick = world.tick + 1;
  const result: Command[] = [];
  const pick = <T>(values: readonly T[]): T | undefined =>
    values[Math.floor(random() * values.length)];
  const zones = world.content.map.zones.map((z) => z.id);
  for (const side of ['A', 'B'] as const) {
    if (random() >= 0.2) continue;
    const own = world.units.filter((u) => u.side === side);
    const unit = pick(own);
    const roll = random();
    let body: CommandBody<typeof side>;
    if (roll < 0.3 || !unit) {
      body = { kind: 'produce', payload: { unitType: pick(world.content.units.units)?.id ?? '' } };
    } else if (roll < 0.62) {
      body = {
        kind: 'move',
        payload: { entityIds: [unit.entityId as EntityId<typeof side>], zone: pick(zones) ?? '' },
      };
    } else if (roll < 0.7) {
      body = { kind: 'hold', payload: { entityIds: [unit.entityId as EntityId<typeof side>] } };
    } else if (roll < 0.78) {
      body = { kind: 'retreat', payload: { entityIds: [unit.entityId as EntityId<typeof side>] } };
    } else if (roll < 0.89) {
      body = { kind: 'scan', payload: { zone: pick(zones) ?? '' } };
    } else {
      body = { kind: 'decoy', payload: { zone: pick(world.intel.sides[side].seenZones) ?? '' } };
    }
    const seq = ++seqs[side];
    result.push(command(tick, side, seq, body));
  }
  return result;
}
