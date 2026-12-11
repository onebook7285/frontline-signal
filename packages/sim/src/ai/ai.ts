// AI v0（cp1-intel-greybox §4.5、§5 CP1-05）。
//
// 情報隔離（AGENTS.md 不變式 3）：AI 只讀自己的 PlayerView。
// - decide 的簽名只接受 PlayerView<S> 與 AI 自己的 RNG（ai.test.ts 以型別測試證明傳不進 WorldState）。
// - eslint.config.mjs 限制 packages/sim/src/ai 的非測試檔只能 import ../contracts 與內容資料
//   （scripts/ai-isolation.test.ts 驗證規則會擋下 world、step、套件入口等）。
// 內容資料（地圖、兵種、AI 參數）是公開資訊，可以直接讀。
//
// 每 decisionIntervalTicks 決策一次：
//   部隊調度只執行第一條成立的規則：防守 → 進攻 → 擴張。
//   假接觸與生產每次決策都獨立執行。
// 所有數量用整數運算：步兵當量乘上各兵種分母的最小公倍數後再比較。

import type { ContentBundle } from '@frontline-signal/content';
import type {
  CommandBody,
  ContactView,
  EntityId,
  OwnUnitView,
  PlayerView,
  Side,
  UnitTypeId,
  ZoneId,
} from '../contracts';
import { pickIndex, type AiRng } from './rng';

export interface AiPlayer<S extends Side> {
  readonly side: S;
  /**
   * 讀自己的 PlayerView 回傳這次要送出的指令內容。不到決策時間或已終局時回傳空陣列，
   * 所以可以每個 tick 呼叫。指令的 tick、seq、commandId 由送出端（例如 GameLoop.submit）補上。
   */
  decide(view: PlayerView<S>, rng: AiRng): CommandBody<S>[];
}

interface Budget {
  supply: number;
}

interface Defense<S extends Side> {
  /** 防守規則這次要下的指令；null＝每個威脅區的兵力都已足夠（或沒有威脅），換下一條規則。 */
  readonly orders: CommandBody<S>[] | null;
  /** 已在或正前往威脅區、算進該區兵力的單位。威脅還在時進攻與擴張不能調動它們。 */
  readonly defenders: ReadonlySet<EntityId<S>>;
}

const UNREACHABLE = Number.MAX_SAFE_INTEGER;

export function createAi<S extends Side>(side: S, content: ContentBundle): AiPlayer<S> {
  const params = content.ai;
  const zones = content.map.zones.map((zone) => zone.id).sort(compareStrings);
  const neighbors = buildNeighbors(content);
  const distances = buildDistances(zones, content);
  // 區域 ID 平手一律用己方視角比較：A 用原 ID，B 用地圖宣告的對應區 ID（§4），
  // 讓兩方在對稱的局面做出對稱的選擇。
  const mirrors = new Map(content.map.zones.map((zone) => [zone.id, zone.mirror]));
  const tieKey = (zone: ZoneId): string => (side === 'A' ? zone : (mirrors.get(zone) ?? zone));
  const compareZones = (a: ZoneId, b: ZoneId): number => compareStrings(tieKey(a), tieKey(b));
  const hqTypes = new Set(
    content.units.structures.filter((def) => def.role === 'hq').map((def) => def.id),
  );

  // 步兵當量 × scale，全部是整數。
  const scale = params.unitEquivalents.reduce(
    (acc, entry) => lcm(acc, entry.infantryEquivalents.den),
    1,
  );
  const unitEq = new Map<UnitTypeId, number>(
    params.unitEquivalents.map((entry) => [
      entry.unitType,
      (entry.infantryEquivalents.num * scale) / entry.infantryEquivalents.den,
    ]),
  );
  const sizeEq = new Map<string, number>(
    params.contactSizeEstimates.map((entry) => [entry.size, entry.infantryEquivalents * scale]),
  );
  const unitCost = new Map(content.units.units.map((def) => [def.id, def]));

  let nextDecisionTick = 0;
  let nextDecoyTick = 0;

  const distance = (from: ZoneId, to: ZoneId): number =>
    distances.get(from)?.get(to) ?? UNREACHABLE;
  const eqOf = (unitType: UnitTypeId): number => unitEq.get(unitType) ?? 0;

  function ownHqZone(view: PlayerView<S>): ZoneId | null {
    const hq = view.structures.find(
      (structure) => structure.side === side && hqTypes.has(structure.structureType),
    );
    return hq ? hq.zone : null;
  }

  function enemyHqZone(view: PlayerView<S>): ZoneId | null {
    const hq = view.structures.find(
      (structure) => structure.side !== side && hqTypes.has(structure.structureType),
    );
    return hq ? hq.zone : null;
  }

  /** 單位這次決策時「人在或正前往」的區：停著的看所在區，移動中的看目的地。 */
  const headingTo = (unit: OwnUnitView<S>): ZoneId => unit.movement?.destination ?? unit.zone;

  // ─── 部隊調度 ─────────────────────────────────────────────

  /** 要守的區：己方 HQ、前哨、已控節點所在區及其相鄰區。 */
  function guardedZones(view: PlayerView<S>): Set<ZoneId> {
    const anchors = new Set<ZoneId>();
    for (const structure of view.structures) {
      if (structure.side === side && structure.hpPercent !== 0) anchors.add(structure.zone);
    }
    for (const node of view.supplyNodes) {
      if (node.owner === side) anchors.add(node.zone);
    }
    const guarded = new Set<ZoneId>(anchors);
    for (const zone of anchors) {
      for (const next of neighbors.get(zone) ?? []) guarded.add(next);
    }
    return guarded;
  }

  function defend(view: PlayerView<S>, budget: Budget): Defense<S> {
    const guarded = guardedZones(view);
    const scanning = new Set(view.intel.scan.active.map((scan) => scan.zone));
    // 掃描生效中的區：真實單位會變成已確認敵軍，剩下的未確認接觸視為已識破。
    const unverified = new Map<ZoneId, ContactView<S>[]>();
    for (const contact of view.contacts) {
      if (contact.scanVerdict !== null || scanning.has(contact.zone)) continue;
      if (!guarded.has(contact.zone)) continue;
      const list = unverified.get(contact.zone) ?? [];
      list.push(contact);
      unverified.set(contact.zone, list);
    }
    const confirmedEq = new Map<ZoneId, number>();
    for (const enemy of view.enemyUnits) {
      if (!guarded.has(enemy.zone)) continue;
      confirmedEq.set(enemy.zone, (confirmedEq.get(enemy.zone) ?? 0) + eqOf(enemy.unitType));
    }
    const threatened = [...new Set([...unverified.keys(), ...confirmedEq.keys()])];
    if (threatened.length === 0) return { orders: null, defenders: new Set() };

    const home = ownHqZone(view);
    const homeDistance = (zone: ZoneId): number => (home === null ? 0 : distance(home, zone));
    threatened.sort((a, b) => homeDistance(a) - homeDistance(b) || compareZones(a, b));

    const scanAvailable =
      view.intel.scan.cooldownRemainingTicks === 0 && budget.supply >= content.intel.scan.cost;
    // 已經守在優先序較高的威脅區的單位，不調去較遠的威脅；也是不讓進攻與擴張調走的守軍。
    const reserved = new Set<EntityId<S>>();

    for (const zone of threatened) {
      const contacts = unverified.get(zone) ?? [];
      if (contacts.length > 0 && scanAvailable) {
        budget.supply -= content.intel.scan.cost;
        return { orders: [{ kind: 'scan', payload: { zone } }], defenders: reserved };
      }
      const estimate =
        contacts.reduce((sum, contact) => sum + (sizeEq.get(contact.size) ?? 0), 0) +
        (confirmedEq.get(zone) ?? 0);
      if (estimate === 0) continue;
      const need = estimate + params.reinforcementMargin * scale;

      let committed = 0;
      for (const unit of view.ownUnits) {
        if (headingTo(unit) === zone) {
          committed += eqOf(unit.unitType);
          reserved.add(unit.entityId);
        }
      }
      if (committed >= need) continue;

      const candidates = view.ownUnits
        .filter((unit) => !reserved.has(unit.entityId))
        .map((unit) => ({ unit, distance: distance(unit.zone, zone) }))
        .filter((entry) => entry.distance !== UNREACHABLE)
        .sort((a, b) => a.distance - b.distance || a.unit.entityId - b.unit.entityId);
      const picked: EntityId<S>[] = [];
      for (const { unit } of candidates) {
        if (committed >= need) break;
        picked.push(unit.entityId);
        committed += eqOf(unit.unitType);
      }
      if (picked.length === 0) continue;
      return {
        orders: [{ kind: 'move', payload: { entityIds: picked, zone } }],
        defenders: reserved,
      };
    }
    return { orders: null, defenders: reserved };
  }

  function attack(
    view: PlayerView<S>,
    defenders: ReadonlySet<EntityId<S>>,
  ): CommandBody<S>[] | null {
    const controlled = view.supplyNodes.filter((node) => node.owner === side).length;
    if (controlled < params.attack.minControlledNodes) return null;
    const strength = view.ownUnits.reduce((sum, unit) => sum + eqOf(unit.unitType), 0);
    if (strength < params.attack.minInfantryEquivalents * scale) return null;
    const target = enemyHqZone(view);
    if (target === null) return null;
    const movers = view.ownUnits
      .filter((unit) => !defenders.has(unit.entityId) && headingTo(unit) !== target)
      .map((unit) => unit.entityId)
      .sort((a, b) => a - b);
    if (movers.length === 0) return [];
    return [{ kind: 'move', payload: { entityIds: movers, zone: target } }];
  }

  function expand(view: PlayerView<S>, defenders: ReadonlySet<EntityId<S>>): CommandBody<S>[] {
    const targets = view.supplyNodes
      .filter((node) => node.owner !== side)
      .map((node) => node.zone)
      .sort(compareZones);
    if (targets.length === 0) return [];
    const byZone = new Map<ZoneId, EntityId<S>[]>();
    for (const unit of view.ownUnits) {
      if (unit.order !== 'idle' || unit.movement !== null || defenders.has(unit.entityId)) continue;
      let best: ZoneId | null = null;
      let bestDistance = UNREACHABLE;
      for (const zone of targets) {
        const d = distance(unit.zone, zone);
        if (d < bestDistance) {
          best = zone;
          bestDistance = d;
        }
      }
      // 已經在最近的未控節點上（正在占領）就留著。
      if (best === null || best === unit.zone) continue;
      const list = byZone.get(best) ?? [];
      list.push(unit.entityId);
      byZone.set(best, list);
    }
    const result: CommandBody<S>[] = [];
    for (const zone of [...byZone.keys()].sort(compareZones)) {
      const entityIds = [...(byZone.get(zone) ?? [])].sort((a, b) => a - b);
      result.push({ kind: 'move', payload: { entityIds, zone } });
    }
    return result;
  }

  // ─── 假接觸與生產（獨立執行） ─────────────────────────────

  function placeDecoy(view: PlayerView<S>, budget: Budget, rng: AiRng): CommandBody<S>[] {
    if (view.tick < nextDecoyTick) return [];
    const { decoy } = view.intel;
    if (decoy.cooldownRemainingTicks > 0 || decoy.activeCount >= decoy.maxActive) return [];
    if (budget.supply < content.intel.decoy.cost) return [];
    const home = ownHqZone(view);
    if (home === null) return [];
    const seen = new Set(view.seenZones);
    const occupied = new Set(view.ownDecoys.map((entry) => entry.zone));
    const candidates = view.supplyNodes
      .filter((node) => node.owner !== side && seen.has(node.zone) && !occupied.has(node.zone))
      .map((node) => node.zone)
      .sort(compareZones);
    if (candidates.length === 0) return [];
    const best = Math.min(...candidates.map((zone) => distance(home, zone)));
    const nearest = candidates.filter((zone) => distance(home, zone) === best);
    const zone = nearest[pickIndex(rng, nearest.length)];
    if (zone === undefined) return [];
    budget.supply -= content.intel.decoy.cost;
    nextDecoyTick = view.tick + params.decoyAttemptIntervalTicks;
    return [{ kind: 'decoy', payload: { zone } }];
  }

  function produce(view: PlayerView<S>, budget: Budget): CommandBody<S>[] {
    const counts = new Map<UnitTypeId, number>();
    for (const unit of view.ownUnits)
      counts.set(unit.unitType, (counts.get(unit.unitType) ?? 0) + 1);
    for (const order of view.productionQueue) {
      counts.set(order.unitType, (counts.get(order.unitType) ?? 0) + 1);
    }
    let queued = view.productionQueue.length;
    let population = view.population.used;
    // 留下一次掃描的補給，生產不會把防守需要的掃描吃掉。
    const reserve = content.intel.scan.cost;
    const result: CommandBody<S>[] = [];
    while (queued < content.rules.productionQueueLimit) {
      // 比例落後最多的兵種：count / weight 最小；平手取 productionWeights 中較前面的。
      let pick: { unitType: UnitTypeId; count: number; weight: number } | null = null;
      for (const { unitType, weight } of params.productionWeights) {
        const count = counts.get(unitType) ?? 0;
        if (pick === null || count * pick.weight < pick.count * weight) {
          pick = { unitType, count, weight };
        }
      }
      if (pick === null) break;
      const def = unitCost.get(pick.unitType);
      if (def === undefined) break;
      if (population + def.population > content.rules.populationCap) break;
      // 補給不夠就等，不改買別的兵種，維持比例。
      if (budget.supply - def.cost < reserve) break;
      result.push({ kind: 'produce', payload: { unitType: pick.unitType } });
      budget.supply -= def.cost;
      population += def.population;
      queued += 1;
      counts.set(pick.unitType, pick.count + 1);
    }
    return result;
  }

  return {
    side,
    decide(view, rng) {
      if (view.outcome !== null || view.side !== side) return [];
      if (view.tick < nextDecisionTick) return [];
      nextDecisionTick = view.tick + params.decisionIntervalTicks;
      const budget: Budget = { supply: view.supply };
      // 部隊調度只執行第一條成立的規則；防守兵力已足夠時，守軍以外的單位才交給進攻或擴張。
      const defense = defend(view, budget);
      const orders =
        defense.orders ?? attack(view, defense.defenders) ?? expand(view, defense.defenders);
      return [...orders, ...placeDecoy(view, budget, rng), ...produce(view, budget)];
    },
  };
}

// ─── 地圖工具（只用公開的地圖資料） ─────────────────────────────

function buildNeighbors(content: ContentBundle): Map<ZoneId, ZoneId[]> {
  const neighbors = new Map<ZoneId, ZoneId[]>();
  const add = (from: ZoneId, to: ZoneId) => {
    const list = neighbors.get(from) ?? [];
    if (!list.includes(to)) list.push(to);
    neighbors.set(from, list);
  };
  for (const link of content.map.links) {
    add(link.from, link.to);
    add(link.to, link.from);
  }
  for (const list of neighbors.values()) list.sort(compareStrings);
  return neighbors;
}

/** 各區之間以連通的基本移動時間（不含兵種倍率）計算的最短距離。 */
function buildDistances(
  zones: readonly ZoneId[],
  content: ContentBundle,
): Map<ZoneId, Map<ZoneId, number>> {
  const linkTicks = new Map(content.map.linkKinds.map((kind) => [kind.id, kind.moveTicks]));
  const edges = new Map<ZoneId, { to: ZoneId; ticks: number }[]>();
  for (const link of content.map.links) {
    const ticks = linkTicks.get(link.kind) ?? UNREACHABLE;
    edges.set(link.from, [...(edges.get(link.from) ?? []), { to: link.to, ticks }]);
    edges.set(link.to, [...(edges.get(link.to) ?? []), { to: link.from, ticks }]);
  }
  const all = new Map<ZoneId, Map<ZoneId, number>>();
  for (const source of zones) {
    const dist = new Map<ZoneId, number>([[source, 0]]);
    const done = new Set<ZoneId>();
    for (;;) {
      let current: ZoneId | null = null;
      let currentDist = UNREACHABLE;
      for (const zone of zones) {
        const d = dist.get(zone);
        if (d !== undefined && !done.has(zone) && d < currentDist) {
          current = zone;
          currentDist = d;
        }
      }
      if (current === null) break;
      done.add(current);
      for (const edge of edges.get(current) ?? []) {
        const next = currentDist + edge.ticks;
        if (next < (dist.get(edge.to) ?? UNREACHABLE)) dist.set(edge.to, next);
      }
    }
    all.set(source, dist);
  }
  return all;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function lcm(a: number, b: number): number {
  return (a / gcd(a, b)) * b;
}
