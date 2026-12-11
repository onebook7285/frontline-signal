import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { step } from './step';
import {
  command,
  ids,
  neverConfirmed,
  ofKind,
  placeUnit,
  runTo,
  setNodeOwner,
  setStructureHp,
} from './test-helpers';
import { createWorld, type WorldState } from './world';

// cp1-intel-greybox §4.4 終局：HQ 歸零、同 tick 平局、第 7200 tick 先判 HQ 再判超時、終局後拒收指令。

const MAX = cp1Content.rules.maxMatchTicks;

function nearTimeout(world: WorldState = createWorld(cp1Content, 1)): WorldState {
  return { ...world, tick: MAX - 10 };
}

function ended(world: WorldState, untilTick: number) {
  const result = runTo(world, untilTick);
  return { ...result, ends: ofKind(result.events, 'matchEnded') };
}

describe('HQ 歸零', () => {
  it('任一 HQ 歸零即結束，另一方勝', () => {
    let world = setStructureHp(createWorld(cp1Content, 1), 'hq-b', 300);
    world = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'b-hq' }).world;
    const result = ended(world, 30);
    expect(result.ends.map((event) => [event.tick, event.payload])).toEqual([
      [10, { winner: 'A', reason: 'hqDestroyed' }],
    ]);
    expect(result.world.outcome).toEqual({ winner: 'A', reason: 'hqDestroyed', endedAtTick: 10 });
    expect(result.world.tick).toBe(10);
  });

  it('同 tick 雙 HQ 歸零判平局', () => {
    let world = setStructureHp(createWorld(cp1Content, 1), 'hq-a', 100);
    world = setStructureHp(world, 'hq-b', 100);
    world = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'b-hq' }).world;
    world = placeUnit(world, { side: 'B', unitType: 'artillery', zone: 'a-hq' }).world;
    const result = ended(world, 30);
    expect(result.ends.map((event) => event.payload)).toEqual([
      { winner: null, reason: 'bothHqDestroyed' },
    ]);
  });
});

describe('超時', () => {
  it(`第 ${MAX} tick 之前不會因超時結束`, () => {
    const result = ended(nearTimeout(), MAX - 1);
    expect(result.ends).toEqual([]);
    expect(result.world.outcome).toBeNull();
  });

  it(`第 ${MAX} tick 先判 HQ：該 tick 擊破 HQ 判 hqDestroyed，不做超時判定`, () => {
    let world = setStructureHp(nearTimeout(), 'hq-b', 300);
    world = setStructureHp(world, 'hq-a', 1000);
    world = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'b-hq' }).world;
    const result = ended(world, MAX);
    expect(result.ends.map((event) => [event.tick, event.payload])).toEqual([
      [MAX, { winner: 'A', reason: 'hqDestroyed' }],
    ]);
  });

  it(`第 ${MAX} tick 的傷害先結算，再比 HQ 血量百分比`, () => {
    // 結算前 B 的 HQ 血量較高；第 MAX tick 的砲擊（330）讓 A 反超。
    let world = setStructureHp(nearTimeout(), 'hq-a', 14000);
    world = setStructureHp(world, 'hq-b', 14200);
    // 前哨已毀，火砲只剩 HQ 可打（相鄰區 HP 較低的前哨會先被選中）。
    world = setStructureHp(world, 'outpost-b', 0);
    world = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'b-hq' }).world;
    const result = ended(world, MAX);
    expect(result.ends.map((event) => [event.tick, event.payload])).toEqual([
      [MAX, { winner: 'A', reason: 'timeoutHqHp' }],
    ]);
  });

  it('超時第一層：HQ 血量百分比高者勝', () => {
    const world = setStructureHp(nearTimeout(), 'hq-a', 14999);
    expect(ended(world, MAX).ends.map((event) => event.payload)).toEqual([
      { winner: 'B', reason: 'timeoutHqHp' },
    ]);
  });

  it('超時第二層：HQ 血量相同時，控制節點多者勝', () => {
    let world = setStructureHp(nearTimeout(), 'hq-a', 9000);
    world = setStructureHp(world, 'hq-b', 9000);
    world = setNodeOwner(world, 'node-mid-l', 'B');
    expect(ended(world, MAX).ends.map((event) => event.payload)).toEqual([
      { winner: 'B', reason: 'timeoutNodes' },
    ]);
  });

  it('超時第三層：HQ 血量與節點數都相同就平局', () => {
    let world = setNodeOwner(nearTimeout(), 'node-mid-l', 'A');
    world = setNodeOwner(world, 'node-mid-r', 'B');
    expect(ended(world, MAX).ends.map((event) => event.payload)).toEqual([
      { winner: null, reason: 'timeoutDraw' },
    ]);
  });
});

describe('終局後', () => {
  it('所有指令以 matchEnded 拒絕，tick 與世界狀態不再變動', () => {
    let world = setStructureHp(createWorld(cp1Content, 1), 'hq-b', 300);
    const placed = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'b-hq' });
    world = runTo(placed.world, 10).world;
    expect(world.outcome).not.toBeNull();

    const result = step(
      world,
      [
        command(11, 'A', 1, { kind: 'produce', payload: { unitType: 'infantry' } }),
        command(11, 'B', 1, {
          kind: 'move',
          payload: { entityIds: ids(placed.entityId), zone: 'mid-l' },
        }),
        command(99, 'A', 2, { kind: 'hold', payload: { entityIds: ids(placed.entityId) } }),
      ],
      neverConfirmed,
    );
    expect(result.events.map((event) => event.kind)).toEqual([
      'commandRejected',
      'commandRejected',
      'commandRejected',
    ]);
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'matchEnded',
      'matchEnded',
      'matchEnded',
    ]);
    expect(result.world.tick).toBe(world.tick);
    expect({ ...result.world, nextEventId: 0 }).toEqual({ ...world, nextEventId: 0 });
  });
});
