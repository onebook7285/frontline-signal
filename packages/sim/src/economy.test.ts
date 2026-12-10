import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import type { OrderId } from './contracts';
import { hashEvents, runReplay } from './replay';
import { deriveMatchStats } from './stats';
import { step } from './step';
import {
  command,
  ids,
  neverConfirmed,
  ofKind,
  placeUnit,
  runTo,
  setNodeOwner,
} from './test-helpers';
import { createWorld, populationUsed } from './world';

// cp1-intel-greybox §4.1：經濟、佇列、人口；§3：前哨一次性獎勵。

const order = (id: number) => id as OrderId<'A'>;

describe('排產帳目', () => {
  it('下單即扣費並計入人口，生產完成在己方 HQ 區產出', () => {
    const world = createWorld(cp1Content, 1);
    expect(world.sides.A.supply).toBe(120);
    const first = step(
      world,
      [command(1, 'A', 1, { kind: 'produce', payload: { unitType: 'infantry' } })],
      neverConfirmed,
    );
    expect(first.world.sides.A.supply).toBe(90);
    expect(populationUsed(first.world, 'A')).toBe(1);
    expect(first.world.sides.A.queue).toEqual([
      { orderId: 1, unitType: 'infantry', completesAtTick: 51 },
    ]);

    const before = runTo(first.world, 50);
    expect(ofKind(before.events, 'unitSpawned')).toEqual([]);
    const done = runTo(before.world, 51);
    expect(ofKind(done.events, 'unitSpawned').map((event) => event.payload)).toEqual([
      { entityId: 1, side: 'A', unitType: 'infantry', zone: 'a-hq' },
    ]);
    expect(done.world.sides.A.queue).toEqual([]);
    expect(populationUsed(done.world, 'A')).toBe(1);
  });

  it('佇列上限 3 筆（含生產中的那一筆）', () => {
    const world = createWorld(cp1Content, 1);
    const result = step(
      world,
      [1, 2, 3, 4].map((seq) =>
        command(1, 'A', seq, { kind: 'produce', payload: { unitType: 'infantry' } }),
      ),
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandAccepted')).toHaveLength(3);
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'queueFull',
    ]);
    expect(result.world.sides.A.supply).toBe(30);
  });

  it('補給不足就拒絕且不扣費', () => {
    const result = step(
      createWorld(cp1Content, 1),
      [
        command(1, 'A', 1, { kind: 'produce', payload: { unitType: 'armor' } }),
        command(1, 'A', 2, { kind: 'produce', payload: { unitType: 'artillery' } }),
      ],
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'insufficientSupply',
    ]);
    expect(result.world.sides.A.supply).toBe(50);
    expect(populationUsed(result.world, 'A')).toBe(1);
  });

  it('取消生產中的訂單：全額退費、立即釋放人口，下一筆從頭計時', () => {
    let world = createWorld(cp1Content, 1);
    world = step(
      world,
      [
        command(1, 'A', 1, { kind: 'produce', payload: { unitType: 'armor' } }),
        command(1, 'A', 2, { kind: 'produce', payload: { unitType: 'infantry' } }),
      ],
      neverConfirmed,
    ).world;
    expect(world.sides.A.supply).toBe(20);
    expect(populationUsed(world, 'A')).toBe(2);
    world = runTo(world, 39).world;

    const cancel = step(
      world,
      [command(40, 'A', 3, { kind: 'cancel', payload: { orderId: order(1) } })],
      neverConfirmed,
    );
    expect(cancel.world.sides.A.supply).toBe(90);
    expect(populationUsed(cancel.world, 'A')).toBe(1);
    expect(cancel.world.sides.A.queue).toEqual([
      { orderId: 2, unitType: 'infantry', completesAtTick: 90 },
    ]);
    const spawned = ofKind(runTo(cancel.world, 90).events, 'unitSpawned');
    expect(spawned.map((event) => [event.tick, event.payload.unitType])).toEqual([
      [90, 'infantry'],
    ]);
  });

  it('取消排隊中的訂單：退費、釋放人口，生產中的那一筆不受影響', () => {
    let world = createWorld(cp1Content, 1);
    world = step(
      world,
      [
        command(1, 'A', 1, { kind: 'produce', payload: { unitType: 'infantry' } }),
        command(1, 'A', 2, { kind: 'produce', payload: { unitType: 'recon' } }),
      ],
      neverConfirmed,
    ).world;
    world = runTo(world, 9).world;
    const cancel = step(
      world,
      [command(10, 'A', 3, { kind: 'cancel', payload: { orderId: order(2) } })],
      neverConfirmed,
    );
    expect(cancel.world.sides.A.supply).toBe(90);
    expect(populationUsed(cancel.world, 'A')).toBe(1);
    expect(cancel.world.sides.A.queue).toEqual([
      { orderId: 1, unitType: 'infantry', completesAtTick: 51 },
    ]);
  });

  it('取消不存在或已完成的訂單會被拒絕', () => {
    let world = createWorld(cp1Content, 1);
    world = step(
      world,
      [command(1, 'A', 1, { kind: 'produce', payload: { unitType: 'infantry' } })],
      neverConfirmed,
    ).world;
    world = runTo(world, 60).world;
    const result = step(
      world,
      [
        command(61, 'A', 2, { kind: 'cancel', payload: { orderId: order(1) } }),
        command(61, 'A', 3, { kind: 'cancel', payload: { orderId: order(99) } }),
      ],
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'unknownOrder',
      'unknownOrder',
    ]);
    expect(result.world.sides.A.supply).toBe(world.sides.A.supply);
  });

  it('人口上限計入排隊與存活單位', () => {
    let world = createWorld(cp1Content, 1);
    for (let i = 0; i < 28; i += 1) {
      world = placeUnit(world, { side: 'A', unitType: 'infantry', zone: 'a-hq' }).world;
    }
    const result = step(
      world,
      [1, 2, 3].map((seq) =>
        command(1, 'A', seq, { kind: 'produce', payload: { unitType: 'infantry' } }),
      ),
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'populationCap',
    ]);
    expect(populationUsed(result.world, 'A')).toBe(30);
  });
});

describe('收入', () => {
  it('基礎每 10 秒 +10，每控制 1 個節點再 +8', () => {
    let world = createWorld(cp1Content, 1);
    world = setNodeOwner(world, 'node-mid-l', 'B');
    world = setNodeOwner(world, 'node-mid-r', 'B');
    const at99 = runTo(world, 99).world;
    expect(at99.sides.A.supply).toBe(120);
    const at100 = runTo(at99, 100).world;
    expect(at100.sides.A.supply).toBe(130);
    expect(at100.sides.B.supply).toBe(146);
  });
});

describe('前哨一次性獎勵', () => {
  // B 方只用指令：生產一門火砲，開到 A 方前哨所在的 A-L 轟炸。
  const replay = {
    rulesVersion: cp1Content.rules.rulesVersion,
    seed: 7,
    commands: [
      command(1, 'B', 1, { kind: 'produce', payload: { unitType: 'artillery' } }),
      // 火砲在 tick 121 產出，entityId 1。
      command(122, 'B', 2, { kind: 'move', payload: { entityIds: ids<'B'>(1), zone: 'a-l' } }),
    ],
  };

  it('前哨被摧毀只發一次 +50，回放兩次結果相同', () => {
    const first = runReplay(cp1Content, replay, neverConfirmed, { untilTick: 1200 });
    const destroyed = ofKind(first.events, 'outpostDestroyed');
    expect(destroyed.map((event) => event.payload)).toEqual([
      { structureId: 'outpost-a', side: 'A', attackerSide: 'B', bonusSupply: 50 },
    ]);
    const second = runReplay(cp1Content, replay, neverConfirmed, { untilTick: 1200 });
    expect(hashEvents(second.events)).toBe(hashEvents(first.events));
    expect(second.world.sides.B.supply).toBe(first.world.sides.B.supply);

    // 統計以 structureId 去重：事件流重複串接也只算一次獎勵。
    const stats = deriveMatchStats([...first.events, ...second.events]);
    expect(stats.sides.B.outpostsDestroyed).toBe(1);
    expect(stats.sides.B.bonusSupply).toBe(50);
  });

  it('獎勵確實進了攻方補給，且摧毀後不再被攻擊', () => {
    const before = runReplay(cp1Content, replay, neverConfirmed, { untilTick: 1200 });
    const tick = ofKind(before.events, 'outpostDestroyed')[0]?.tick ?? 0;
    expect(tick).toBeGreaterThan(0);
    const justBefore = runReplay(cp1Content, replay, neverConfirmed, { untilTick: tick - 1 });
    const at = runReplay(cp1Content, replay, neverConfirmed, { untilTick: tick });
    const incomeAtTick = tick % cp1Content.rules.income.intervalTicks === 0 ? 10 : 0;
    expect(at.world.sides.B.supply - justBefore.world.sides.B.supply).toBe(50 + incomeAtTick);
    const later = runReplay(cp1Content, replay, neverConfirmed, { untilTick: tick + 600 });
    expect(ofKind(later.events, 'outpostDestroyed')).toHaveLength(1);
  });
});
