import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import type {
  Command,
  CommandBody,
  EntityId,
  GameEvent,
  OrderId,
  Side,
  Visibility,
} from './contracts';
import { hashEvents, runReplay } from './replay';
import { step } from './step';
import { ofKind, rng } from './test-helpers';
import { createWorld, type WorldState } from './world';

// AGENTS.md 不變式 2：同 rulesVersion＋同種子＋同指令序列 → 完全相同的事件流。
// 驗收：100 組種子＋隨機指令各跑兩次，事件流雜湊相同。

const SEEDS = 100;
const TICKS_PER_SEED = 3000;

/** 決定性的替身：依 (viewer, entityId) 的奇偶回報已確認，讓火砲相鄰區射擊也會發生。 */
const parityVisibility: Visibility = {
  isConfirmed: (viewer, entityId) => (entityId + (viewer === 'A' ? 0 : 1)) % 2 === 0,
};

const zones = cp1Content.map.zones.map((zone) => zone.id);
const unitTypes = cp1Content.units.units.map((unit) => unit.id);
const enemyHq = (side: Side) =>
  cp1Content.map.structures.find((structure) => structure.side !== side && structure.type === 'hq')
    ?.zone ?? '';

/** 用種子 RNG 一邊跑一邊產生隨機指令（含非法指令），回傳指令與事件。 */
function randomMatch(seed: number, ticks: number) {
  const random = rng(seed);
  const pick = <T>(items: readonly T[]): T | undefined =>
    items[Math.floor(random() * items.length)];
  let world: WorldState = createWorld(cp1Content, seed);
  const commands: Command[] = [];
  const events: GameEvent[] = [];
  const seqs: Record<Side, number> = { A: 0, B: 0 };

  while (world.tick < ticks && !world.outcome) {
    const tick = world.tick + 1;
    const batch: Command[] = [];
    for (const side of ['A', 'B'] as const) {
      if (random() >= 0.1) continue;
      const own = world.units.filter((unit) => unit.side === side).map((unit) => unit.entityId);
      const someUnits = () => {
        const chosen = own.filter(() => random() < 0.6);
        // 偶爾混入不存在或對方的單位，測拒絕路徑。
        if (random() < 0.05) chosen.push((world.nextEntityId + 5) as EntityId);
        if (random() < 0.05) {
          const enemy = world.units.find((unit) => unit.side !== side);
          if (enemy) chosen.push(enemy.entityId);
        }
        return chosen as EntityId<typeof side>[];
      };
      const roll = random();
      let body: CommandBody<typeof side>;
      if (roll < 0.4) {
        const unitType = random() < 0.05 ? 'bogus' : (pick(unitTypes) ?? 'infantry');
        body = { kind: 'produce', payload: { unitType } };
      } else if (roll < 0.75) {
        const zone = random() < 0.5 ? enemyHq(side) : (pick(zones) ?? '');
        body = { kind: 'move', payload: { entityIds: someUnits(), zone } };
      } else if (roll < 0.82) {
        body = { kind: 'hold', payload: { entityIds: someUnits() } };
      } else if (roll < 0.89) {
        body = { kind: 'retreat', payload: { entityIds: someUnits() } };
      } else if (roll < 0.95) {
        const orderId = (1 + Math.floor(random() * world.nextOrderId)) as OrderId<typeof side>;
        body = { kind: 'cancel', payload: { orderId } };
      } else {
        body = { kind: random() < 0.5 ? 'scan' : 'decoy', payload: { zone: pick(zones) ?? '' } };
      }
      // 偶爾重複 seq，測 duplicateSeq。
      const seq = random() < 0.03 && seqs[side] > 0 ? seqs[side] : (seqs[side] += 1);
      batch.push({ tick, side, seq, commandId: `${side}-${seq}`, ...body } as Command);
    }
    commands.push(...batch);
    const result = step(world, batch, parityVisibility);
    world = result.world;
    events.push(...result.events);
  }
  return { world, commands, events };
}

describe('決定性', () => {
  it(`${SEEDS} 組種子＋隨機指令各跑兩次，事件流雜湊相同`, () => {
    const totals = { destroyed: 0, captured: 0, rejected: 0, moved: 0 };
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const first = randomMatch(seed, TICKS_PER_SEED);
      const second = runReplay(
        cp1Content,
        { rulesVersion: cp1Content.rules.rulesVersion, seed, commands: first.commands },
        parityVisibility,
        { untilTick: first.world.tick },
      );
      expect(hashEvents(second.events)).toBe(hashEvents(first.events));
      expect(second.world.tick).toBe(first.world.tick);
      totals.destroyed += ofKind(first.events, 'unitDestroyed').length;
      totals.captured += ofKind(first.events, 'nodeCaptured').length;
      totals.rejected += ofKind(first.events, 'commandRejected').length;
      totals.moved += ofKind(first.events, 'unitMoved').length;
    }
    // 隨機指令確實跑到了交戰、占點、移動與拒絕路徑。
    expect(totals.destroyed).toBeGreaterThan(0);
    expect(totals.captured).toBeGreaterThan(0);
    expect(totals.rejected).toBeGreaterThan(0);
    expect(totals.moved).toBeGreaterThan(0);
  }, 30000);

  it('同一個種子重新產生的指令與事件完全相同', () => {
    const first = randomMatch(42, TICKS_PER_SEED);
    const second = randomMatch(42, TICKS_PER_SEED);
    expect(second.commands).toEqual(first.commands);
    expect(second.events).toEqual(first.events);
  });

  it('完整一局（到終局或超時）重跑兩次事件流完全相同', () => {
    const first = randomMatch(7, cp1Content.rules.maxMatchTicks);
    expect(first.world.outcome).not.toBeNull();
    const second = runReplay(
      cp1Content,
      { rulesVersion: cp1Content.rules.rulesVersion, seed: 7, commands: first.commands },
      parityVisibility,
    );
    expect(second.events).toEqual(first.events);
    expect(second.world.outcome).toEqual(first.world.outcome);
  });

  it('step 不修改傳入的 world', () => {
    const { world, commands } = randomMatch(5, 400);
    const frozen = JSON.stringify(world);
    step(world, commands.slice(-3), parityVisibility);
    expect(JSON.stringify(world)).toBe(frozen);
  });

  it('回放的 rulesVersion 與內容不同時拒絕執行', () => {
    expect(() =>
      runReplay(cp1Content, { rulesVersion: 'other', seed: 1, commands: [] }, parityVisibility),
    ).toThrow('rulesVersion');
  });
});

it('20 種子使用真實 Visibility 重播相同事件與世界快照', async () => {
  const { createVisibility, buildPlayerView } = await import('./intel');
  const { randomIntelCommands } = await import('./test-helpers');
  for (let seed = 1; seed <= 20; seed++) {
    let world = createWorld(cp1Content, seed);
    const random = rng(seed);
    const seqs = { A: 0, B: 0 };
    const commands: Command[] = [];
    const events: GameEvent[] = [];
    while (world.tick < 1500 && !world.outcome) {
      const batch = randomIntelCommands(world, random, seqs);
      commands.push(...batch);
      const result = step(world, batch, createVisibility);
      world = result.world;
      events.push(...result.events);
    }
    const replay = runReplay(
      cp1Content,
      { rulesVersion: cp1Content.rules.rulesVersion, seed, commands },
      createVisibility,
      { untilTick: world.tick },
    );
    expect(replay.events).toEqual(events);
    expect(replay.world).toEqual(world);
    expect(buildPlayerView(replay.world, 'A')).toEqual(buildPlayerView(world, 'A'));
    expect(buildPlayerView(replay.world, 'B')).toEqual(buildPlayerView(world, 'B'));
  }
}, 30000);
