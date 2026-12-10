import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { mockEvents } from './mock-events';
import { deriveMockStats } from './mock-stats';

describe('mock 擊毀統計', () => {
  it('由 unitDestroyed 事件依 killerSide 與兵種彙總', () => {
    const stats = deriveMockStats(mockEvents, cp1Content.units.units);
    const rows = new Map(stats.rows.map((row) => [row.unitType, row]));

    expect(rows.get('infantry')).toMatchObject({ killedByPlayer: 2, killedByOpponent: 0 });
    expect(rows.get('recon')).toMatchObject({ killedByPlayer: 0, killedByOpponent: 1 });
    expect(rows.get('armor')).toMatchObject({ killedByPlayer: 1, killedByOpponent: 0 });
    expect(rows.get('artillery')).toMatchObject({ killedByPlayer: 1, killedByOpponent: 0 });
    expect(stats.totalKilledByPlayer).toBe(4);
    expect(stats.totalKilledByOpponent).toBe(1);
  });

  it('以 entityId 去重，重複事件不重複計數', () => {
    const destroyed = mockEvents.find((event) => event.kind === 'unitDestroyed');
    expect(destroyed).toBeDefined();
    if (!destroyed) return;

    const stats = deriveMockStats([...mockEvents, destroyed], cp1Content.units.units);
    expect(stats.totalKilledByPlayer).toBe(4);
    expect(stats.totalKilledByOpponent).toBe(1);
  });
});
