// CP1-06 的展示用擊毀統計：由 mock 事件流推導，以 entityId 去重。
// 正式實作由 packages/sim 的 deriveMatchStats（CP1-03）提供，接上後這裡會被取代。

import type { UnitDef } from '@frontline-signal/content';
import type { GameEvent } from '@frontline-signal/sim';
import type { MatchStatRow, MatchStatsView } from '../game/types';

export function deriveMockStats(
  events: readonly GameEvent[],
  units: readonly UnitDef[],
): MatchStatsView {
  const destroyed = new Set<number>();
  const kills = new Map<string, { byPlayer: number; byOpponent: number }>();

  for (const event of events) {
    if (event.kind !== 'unitDestroyed') continue;
    const { entityId, unitType, killerSide } = event.payload;
    if (destroyed.has(entityId)) continue;
    destroyed.add(entityId);

    const row = kills.get(unitType) ?? { byPlayer: 0, byOpponent: 0 };
    if (killerSide === 'A') row.byPlayer += 1;
    else row.byOpponent += 1;
    kills.set(unitType, row);
  }

  const rows: MatchStatRow[] = units.map((unit) => {
    const row = kills.get(unit.id);
    return {
      unitType: unit.id,
      name: unit.name,
      killedByPlayer: row?.byPlayer ?? 0,
      killedByOpponent: row?.byOpponent ?? 0,
    };
  });

  return {
    rows,
    totalKilledByPlayer: rows.reduce((total, row) => total + row.killedByPlayer, 0),
    totalKilledByOpponent: rows.reduce((total, row) => total + row.killedByOpponent, 0),
  };
}
