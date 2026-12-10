import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { deriveMatchStats } from './stats';
import { placeUnit, runTo, setStructureHp } from './test-helpers';
import { createWorld } from './world';

// deriveMatchStats：統計只由事件流推導，以 entityId 去重（AGENTS.md 不變式 5）。

function skirmish() {
  let world = setStructureHp(createWorld(cp1Content, 1), 'hq-b', 600);
  for (const unit of [
    { side: 'A', unitType: 'armor', zone: 'mid-l' },
    { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 200 },
    { side: 'B', unitType: 'recon', zone: 'mid-l', hpTenths: 50 },
    { side: 'A', unitType: 'artillery', zone: 'b-hq' },
  ] as const) {
    world = placeUnit(world, unit).world;
  }
  return runTo(world, 100);
}

describe('deriveMatchStats', () => {
  it('依兵種統計擊毀與損失，並帶出終局', () => {
    const { events } = skirmish();
    const stats = deriveMatchStats(events);
    expect(stats.sides.A.kills).toEqual({ infantry: 1, recon: 1 });
    expect(stats.sides.B.unitsLost).toEqual({ infantry: 1, recon: 1 });
    expect(stats.sides.B.kills).toEqual({});
    expect(stats.sides.A.hqDamageDealtTenths).toBe(600);
    expect(stats.outcome).toEqual({ winner: 'A', reason: 'hqDestroyed', endedAtTick: 20 });
  });

  it('重複的事件只算一次，事件順序不影響結果', () => {
    const { events } = skirmish();
    const once = deriveMatchStats(events);
    expect(deriveMatchStats([...events, ...events])).toEqual(once);
    expect(deriveMatchStats([...events].reverse())).toEqual(once);
  });

  it('同一個 entityId 的擊毀即使出現在不同事件裡也只算一次', () => {
    const { events } = skirmish();
    const destroyed = events.filter((event) => event.kind === 'unitDestroyed');
    const copies = destroyed.map((event, index) => ({ ...event, id: 10_000 + index }));
    expect(deriveMatchStats([...events, ...copies])).toEqual(deriveMatchStats(events));
  });
});
