// 模擬世界狀態（WorldState）與建立函式（cp1-intel-greybox §3、§4.1、§4.2）。
// WorldState 是純資料：step 不會修改傳入的 world，而是回傳新的 world。
// 規則數值一律來自 packages/content；程式不寫死區、節點或建築 ID。

import { createIntel, type IntelState } from './intel';
import type { ContentBundle, UnitDef } from '@frontline-signal/content';
import type {
  EntityId,
  MatchEndReason,
  OrderId,
  Side,
  StructureId,
  StructureTypeId,
  SupplyNodeId,
  UnitTypeId,
  ZoneId,
} from './contracts';

export type UnitOrder = 'idle' | 'hold' | 'move' | 'retreat';

export interface UnitMovementState {
  /** 尚未抵達的區，依序；第一個是這一段的下一個區，最後一個是目的地。 */
  readonly path: readonly ZoneId[];
  /** 抵達 path[0] 的 tick；抵達那個 tick 才換區（§4.2）。 */
  readonly arrivesAtTick: number;
  readonly cause: 'command' | 'retreat';
}

export interface UnitState {
  readonly entityId: EntityId;
  readonly side: Side;
  readonly unitType: UnitTypeId;
  /** 所屬區；移動中的單位在抵達前仍屬於出發區。 */
  readonly zone: ZoneId;
  readonly hpTenths: number;
  readonly order: UnitOrder;
  readonly movement: UnitMovementState | null;
}

export interface ProductionOrderState {
  readonly orderId: OrderId;
  readonly unitType: UnitTypeId;
  /** 佇列第一筆（生產中）完成的 tick；排隊中的訂單為 null。 */
  readonly completesAtTick: number | null;
}

export interface SideState {
  readonly supply: number;
  /** 共用生產佇列；第一筆在生產，其餘排隊（§4.1）。 */
  readonly queue: readonly ProductionOrderState[];
  /** 已處理過的指令 seq，用來拒絕重複的 seq。 */
  readonly usedSeqs: readonly number[];
}

export interface StructureState {
  readonly structureId: StructureId;
  readonly structureType: StructureTypeId;
  readonly side: Side;
  readonly zone: ZoneId;
  /** 0＝已摧毀；摧毀後不再是攻擊目標，也不會再發獎勵。 */
  readonly hpTenths: number;
}

export interface NodeState {
  readonly nodeId: SupplyNodeId;
  readonly zone: ZoneId;
  readonly owner: Side | null;
  /** 占領進度；沒有人在占領時為 null。 */
  readonly capture: { readonly side: Side; readonly progressTicks: number } | null;
}

export interface WorldOutcome {
  /** null＝平局。 */
  readonly winner: Side | null;
  readonly reason: MatchEndReason;
  readonly endedAtTick: number;
}

export interface WorldState {
  readonly content: ContentBundle;
  readonly rulesVersion: string;
  readonly seed: number;
  /** 已完成的 tick 數；createWorld 後為 0，step 處理的是 tick + 1。 */
  readonly tick: number;
  readonly nextEventId: number;
  readonly nextEntityId: number;
  readonly nextOrderId: number;
  readonly sides: { readonly [S in Side]: SideState };
  /** 存活單位，依 entityId 遞增排列。 */
  readonly units: readonly UnitState[];
  /** 依 structureId 字典序排列。 */
  readonly structures: readonly StructureState[];
  /** 依 nodeId 字典序排列。 */
  readonly nodes: readonly NodeState[];
  /** 對局進行中為 null。 */
  readonly outcome: WorldOutcome | null;
  readonly intel: IntelState;
}

/** 建立開局世界。seed 記錄在 world 與回放中；CP1-03 的規則本身沒有隨機成分。 */
export function createWorld(content: ContentBundle, seed: number): WorldState {
  if (!Number.isSafeInteger(seed)) throw new Error(`seed 必須是安全整數：${seed}`);
  const index = indexContent(content);
  const side = (): SideState => ({
    supply: content.rules.startingSupply,
    queue: [],
    usedSeqs: [],
  });
  const structures = [...content.map.structures]
    .sort((a, b) => compareStrings(a.id, b.id))
    .map((structure) => ({
      structureId: structure.id,
      structureType: structure.type,
      side: structure.side,
      zone: structure.zone,
      hpTenths: index.structureType(structure.type).hpTenths,
    }));
  return {
    content,
    rulesVersion: content.rules.rulesVersion,
    seed,
    tick: 0,
    nextEventId: 0,
    nextEntityId: 1,
    nextOrderId: 1,
    sides: { A: side(), B: side() },
    units: [],
    structures,
    intel: createIntel({ structures }),
    nodes: [...content.map.supplyNodes]
      .sort((a, b) => compareStrings(a.id, b.id))
      .map((node) => ({ nodeId: node.id, zone: node.zone, owner: null, capture: null })),
    outcome: null,
  };
}

// ─── 內容索引：由 ContentBundle 推導的查詢表，以 WeakMap 快取 ─────────────

export interface Neighbor {
  readonly zone: ZoneId;
  readonly moveTicks: number;
}

export interface PathResult {
  readonly cost: number;
  /** 含起點與終點。 */
  readonly path: readonly ZoneId[];
}

export interface ContentIndex {
  readonly content: ContentBundle;
  unit(unitType: UnitTypeId): UnitDef;
  hasUnit(unitType: string): boolean;
  structureType(type: StructureTypeId): ContentBundle['units']['structures'][number];
  hasZone(zone: string): boolean;
  /** 相鄰區，依區域 ID 字典序。 */
  neighbors(zone: ZoneId): readonly Neighbor[];
  isAdjacent(a: ZoneId, b: ZoneId): boolean;
  spawnZone(side: Side): ZoneId;
  /** 兵種走一條連通的時間：moveTicks × moveTimeMultiplier，先乘後除、無條件捨去。 */
  unitMoveTicks(unitType: UnitTypeId, baseTicks: number): number;
  /** 地圖宣告的對稱對應區（content 的 zone.mirror）。 */
  mirrorZone(zone: ZoneId): ZoneId;
  /**
   * 平手比較用的「己方視角」區域 ID：A 用原 ID，B 用對應區的 ID（§4）。
   * 同樣的指令在兩方因此得到互為對稱的結果。
   */
  tieKey(side: Side, zone: ZoneId): string;
  /**
   * side 方的單位從 from 出發到各區的最短路徑（依移動時間；平手取己方視角區域 ID 序列字典序較小者）。
   */
  pathsFrom(side: Side, unitType: UnitTypeId, from: ZoneId): ReadonlyMap<ZoneId, PathResult>;
}

const indexCache = new WeakMap<ContentBundle, ContentIndex>();

export function indexContent(content: ContentBundle): ContentIndex {
  const cached = indexCache.get(content);
  if (cached) return cached;

  const units = new Map(content.units.units.map((unit) => [unit.id, unit]));
  const structureTypes = new Map(content.units.structures.map((type) => [type.id, type]));
  const linkTicks = new Map(content.map.linkKinds.map((kind) => [kind.id, kind.moveTicks]));
  const zones = new Set(content.map.zones.map((zone) => zone.id));
  const adjacency = new Map<ZoneId, Neighbor[]>([...zones].map((zone) => [zone, []]));
  for (const link of content.map.links) {
    const ticks = linkTicks.get(link.kind);
    if (ticks === undefined) throw new Error(`未知的連通類型：${link.kind}`);
    adjacency.get(link.from)?.push({ zone: link.to, moveTicks: ticks });
    adjacency.get(link.to)?.push({ zone: link.from, moveTicks: ticks });
  }
  for (const list of adjacency.values()) list.sort((a, b) => compareStrings(a.zone, b.zone));
  const spawns = new Map(content.map.spawns.map((spawn) => [spawn.side, spawn.zone]));
  const mirrors = new Map(content.map.zones.map((zone) => [zone.id, zone.mirror]));
  const pathCache = new Map<string, ReadonlyMap<ZoneId, PathResult>>();

  const index: ContentIndex = {
    content,
    unit(unitType) {
      const def = units.get(unitType);
      if (!def) throw new Error(`未知的兵種：${unitType}`);
      return def;
    },
    hasUnit: (unitType) => units.has(unitType),
    structureType(type) {
      const def = structureTypes.get(type);
      if (!def) throw new Error(`未知的建築類型：${type}`);
      return def;
    },
    hasZone: (zone) => zones.has(zone),
    neighbors: (zone) => adjacency.get(zone) ?? [],
    isAdjacent: (a, b) => (adjacency.get(a) ?? []).some((neighbor) => neighbor.zone === b),
    spawnZone(side) {
      const zone = spawns.get(side);
      if (zone === undefined) throw new Error(`${side} 方沒有出生點`);
      return zone;
    },
    unitMoveTicks(unitType, baseTicks) {
      const { num, den } = index.unit(unitType).moveTimeMultiplier;
      return Math.max(1, Math.floor((baseTicks * num) / den));
    },
    mirrorZone(zone) {
      const mirror = mirrors.get(zone);
      if (mirror === undefined) throw new Error(`區 ${zone} 沒有對稱對應`);
      return mirror;
    },
    tieKey: (side, zone) => (side === 'A' ? zone : index.mirrorZone(zone)),
    pathsFrom(side, unitType, from) {
      const key = `${side}\u0000${unitType}\u0000${from}`;
      let result = pathCache.get(key);
      if (!result) {
        result = dijkstra(index, side, unitType, from);
        pathCache.set(key, result);
      }
      return result;
    },
  };
  indexCache.set(content, index);
  return index;
}

/** 標籤為（移動時間, 己方視角區域 ID 序列）的 Dijkstra；圖很小，用 O(V²) 版本即可。 */
function dijkstra(
  index: ContentIndex,
  side: Side,
  unitType: UnitTypeId,
  from: ZoneId,
): Map<ZoneId, PathResult> {
  const key = (zone: ZoneId): string => index.tieKey(side, zone);
  const best = new Map<ZoneId, PathResult>([[from, { cost: 0, path: [from] }]]);
  const done = new Set<ZoneId>();
  for (;;) {
    let current: [ZoneId, PathResult] | null = null;
    for (const entry of best) {
      if (done.has(entry[0])) continue;
      if (current === null || comparePathResults(entry[1], current[1], key) < 0) current = entry;
    }
    if (current === null) return best;
    const [zone, label] = current;
    done.add(zone);
    for (const neighbor of index.neighbors(zone)) {
      if (done.has(neighbor.zone)) continue;
      const candidate: PathResult = {
        cost: label.cost + index.unitMoveTicks(unitType, neighbor.moveTicks),
        path: [...label.path, neighbor.zone],
      };
      const existing = best.get(neighbor.zone);
      if (!existing || comparePathResults(candidate, existing, key) < 0) {
        best.set(neighbor.zone, candidate);
      }
    }
  }
}

/** key 把區域 ID 換成比較用的鍵（預設原 ID；sim 傳入己方視角的 tieKey）。 */
export function comparePathResults(
  a: PathResult,
  b: PathResult,
  key: (zone: ZoneId) => string = (zone) => zone,
): number {
  if (a.cost !== b.cost) return a.cost - b.cost;
  const length = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < length; i += 1) {
    const ai = a.path[i];
    const bi = b.path[i];
    const order = compareStrings(ai === undefined ? '' : key(ai), bi === undefined ? '' : key(bi));
    if (order !== 0) return order;
  }
  return a.path.length - b.path.length;
}

/** 與語系無關的穩定字串比較（UTF-16 碼位序）。 */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function opponent(side: Side): Side {
  return side === 'A' ? 'B' : 'A';
}

/** 單位與排隊訂單合計的人口（§4.1：計入排隊與存活）。 */
export function populationUsed(world: WorldState, side: Side): number {
  const index = indexContent(world.content);
  let used = 0;
  for (const unit of world.units) {
    if (unit.side === side) used += index.unit(unit.unitType).population;
  }
  for (const order of world.sides[side].queue) used += index.unit(order.unitType).population;
  return used;
}
