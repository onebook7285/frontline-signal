// 結算統計（cp1-intel-greybox §5 CP1-03；AGENTS.md 不變式 5）：只由事件流推導，以 entityId 去重。
// 假接觸不是實體，不會出現在 unitSpawned／unitDestroyed，因此不計入擊毀統計（不變式 4）。

import type { GameEvent, MatchEndReason, Side, UnitTypeId } from './contracts';

export interface SideMatchStats {
  /** 本方產出的單位數，依兵種。 */
  readonly unitsSpawned: Readonly<Record<UnitTypeId, number>>;
  /** 本方損失的單位數，依兵種。 */
  readonly unitsLost: Readonly<Record<UnitTypeId, number>>;
  /** 本方擊毀的敵方單位數，依敵方兵種。 */
  readonly kills: Readonly<Record<UnitTypeId, number>>;
  /** 本方摧毀的敵方前哨數。 */
  readonly outpostsDestroyed: number;
  /** 本方從前哨獎勵得到的補給。 */
  readonly bonusSupply: number;
  /** 本方對敵方 HQ 造成的傷害（1/10 點）。 */
  readonly hqDamageDealtTenths: number;
  /** 本方占領補給節點的次數。 */
  readonly nodesCaptured: number;
}

export interface MatchStatsOutcome {
  /** null＝平局。 */
  readonly winner: Side | null;
  readonly reason: MatchEndReason;
  readonly endedAtTick: number;
}

export interface MatchStats {
  readonly sides: { readonly [S in Side]: SideMatchStats };
  /** 事件流裡沒有 matchEnded 時為 null。 */
  readonly outcome: MatchStatsOutcome | null;
}

interface Tally {
  unitsSpawned: Record<UnitTypeId, number>;
  unitsLost: Record<UnitTypeId, number>;
  kills: Record<UnitTypeId, number>;
  outpostsDestroyed: number;
  bonusSupply: number;
  hqDamageDealtTenths: number;
  nodesCaptured: number;
}

function emptyTally(): Tally {
  return {
    unitsSpawned: {},
    unitsLost: {},
    kills: {},
    outpostsDestroyed: 0,
    bonusSupply: 0,
    hqDamageDealtTenths: 0,
    nodesCaptured: 0,
  };
}

function bump(record: Record<UnitTypeId, number>, key: UnitTypeId): void {
  record[key] = (record[key] ?? 0) + 1;
}

/**
 * 由事件流推導雙方統計。同一筆事件（事件 id）重複出現只算一次；擊毀與產出另以 entityId、
 * 前哨以 structureId 去重。事件順序不影響結果。
 */
export function deriveMatchStats(events: readonly GameEvent[]): MatchStats {
  const tally: Record<Side, Tally> = { A: emptyTally(), B: emptyTally() };
  const spawned = new Set<number>();
  const destroyed = new Set<number>();
  const outposts = new Set<string>();
  const seenEvents = new Set<number>();
  let outcome: MatchStatsOutcome | null = null;
  for (const event of events) {
    if (seenEvents.has(event.id)) continue;
    seenEvents.add(event.id);
    switch (event.kind) {
      case 'unitSpawned':
        if (spawned.has(event.payload.entityId)) break;
        spawned.add(event.payload.entityId);
        bump(tally[event.payload.side].unitsSpawned, event.payload.unitType);
        break;
      case 'unitDestroyed':
        if (destroyed.has(event.payload.entityId)) break;
        destroyed.add(event.payload.entityId);
        bump(tally[event.payload.side].unitsLost, event.payload.unitType);
        bump(tally[event.payload.killerSide].kills, event.payload.unitType);
        break;
      case 'outpostDestroyed':
        if (outposts.has(event.payload.structureId)) break;
        outposts.add(event.payload.structureId);
        tally[event.payload.attackerSide].outpostsDestroyed += 1;
        tally[event.payload.attackerSide].bonusSupply += event.payload.bonusSupply;
        break;
      case 'hqDamaged':
        tally[event.payload.attackerSide].hqDamageDealtTenths += event.payload.damageTenths;
        break;
      case 'nodeCaptured':
        tally[event.payload.side].nodesCaptured += 1;
        break;
      case 'matchEnded':
        outcome ??= { ...event.payload, endedAtTick: event.tick };
        break;
      default:
        break;
    }
  }
  return { sides: tally, outcome };
}
