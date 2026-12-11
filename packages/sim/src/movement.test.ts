import { cp1Content } from '@frontline-signal/content';
import type { ContentBundle } from '@frontline-signal/content';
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
  unitById,
} from './test-helpers';
import { createWorld } from './world';

// cp1-intel-greybox §4.2 移動：移動中仍屬出發區、改令重算、hold、retreat。
// 步兵縱向 80×5/4＝100 tick、橫向 120×5/4＝150 tick。

function withInfantry(zone: string, side: 'A' | 'B' = 'A') {
  return placeUnit(createWorld(cp1Content, 1), { side, unitType: 'infantry', zone });
}

describe('移動', () => {
  it('依最短路徑逐段移動，抵達那個 tick 才換區', () => {
    const { world, entityId } = withInfantry('a-hq');
    const ordered = step(
      world,
      [command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'mid-l' } })],
      neverConfirmed,
    ).world;
    expect(unitById(ordered, entityId)).toMatchObject({
      zone: 'a-hq',
      order: 'move',
      movement: { path: ['a-l', 'mid-l'], arrivesAtTick: 101, cause: 'command' },
    });
    expect(unitById(runTo(ordered, 100).world, entityId)?.zone).toBe('a-hq');
    const result = runTo(ordered, 201);
    expect(
      ofKind(result.events, 'unitMoved').map((event) => [
        event.tick,
        event.payload.from,
        event.payload.to,
      ]),
    ).toEqual([
      [101, 'a-hq', 'a-l'],
      [201, 'a-l', 'mid-l'],
    ]);
    expect(unitById(result.world, entityId)).toMatchObject({
      zone: 'mid-l',
      order: 'idle',
      movement: null,
    });
  });

  it('等長路徑取區域 ID 序列字典序較小者', () => {
    const { world, entityId } = withInfantry('a-hq');
    const ordered = step(
      world,
      [command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'b-hq' } })],
      neverConfirmed,
    ).world;
    expect(unitById(ordered, entityId)?.movement?.path).toEqual(['a-l', 'mid-l', 'b-l', 'b-hq']);
  });

  it('改令：取消現行路線，從目前所屬區重算', () => {
    const { world, entityId } = withInfantry('a-hq');
    const commands = [
      command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'mid-l' } }),
      command(50, 'A', 2, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'a-r' } }),
    ];
    const rerouted = runTo(world, 50, neverConfirmed, commands).world;
    // 原本 tick 101 會到 A-L；改令後從 A-HQ 重新出發，進度歸零。
    expect(unitById(rerouted, entityId)?.movement).toEqual({
      path: ['a-r'],
      arrivesAtTick: 150,
      cause: 'command',
    });
    const result = runTo(rerouted, 200);
    expect(
      ofKind(result.events, 'unitMoved').map((event) => [event.tick, event.payload.to]),
    ).toEqual([[150, 'a-r']]);
  });

  it('移動途中重下同一目的地：抵達 tick 不變', () => {
    const { world, entityId } = withInfantry('a-hq');
    const commands = [1, 21, 41, 61, 81, 121, 161].map((tick, index) =>
      command(tick, 'A', index + 1, {
        kind: 'move',
        payload: { entityIds: ids(entityId), zone: 'mid-l' },
      }),
    );
    const result = runTo(world, 201, neverConfirmed, commands);
    expect(
      ofKind(result.events, 'unitMoved').map((event) => [event.tick, event.payload.to]),
    ).toEqual([
      [101, 'a-l'],
      [201, 'mid-l'],
    ]);
  });

  it('改令的第一段與正在走的這段相同時，保留原本的抵達 tick', () => {
    const { world, entityId } = withInfantry('a-hq');
    const commands = [
      command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'mid-l' } }),
      command(50, 'A', 2, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'a-l' } }),
    ];
    const rerouted = runTo(world, 50, neverConfirmed, commands).world;
    expect(unitById(rerouted, entityId)?.movement).toEqual({
      path: ['a-l'],
      arrivesAtTick: 101,
      cause: 'command',
    });
  });

  it('移動中被攻擊：仍在出發區受傷並還擊', () => {
    const a = withInfantry('mid-l');
    const b = placeUnit(a.world, { side: 'B', unitType: 'infantry', zone: 'mid-l' });
    const ordered = step(
      b.world,
      [command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(a.entityId), zone: 'a-l' } })],
      neverConfirmed,
    ).world;
    const fought = runTo(ordered, 10).world;
    // 兩邊都是步兵，每秒 10 點傷害：互扣 100（1/10 點）。
    expect(unitById(fought, a.entityId)).toMatchObject({
      zone: 'mid-l',
      hpTenths: 900,
      order: 'move',
    });
    expect(unitById(fought, b.entityId)?.hpTenths).toBe(900);
  });

  it('移動中的單位不計入占點', () => {
    const { world, entityId } = withInfantry('mid-l');
    const moving = step(
      world,
      [command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'mid-r' } })],
      neverConfirmed,
    ).world;
    const later = runTo(moving, 140).world;
    expect(later.nodes.find((node) => node.zone === 'mid-l')).toMatchObject({
      owner: null,
      capture: null,
    });
    // 對照：停在區內 100 tick 就易手。
    const staying = runTo(world, 100);
    expect(ofKind(staying.events, 'nodeCaptured').map((event) => event.payload)).toEqual([
      { nodeId: 'node-mid-l', zone: 'mid-l', side: 'A', previousOwner: null },
    ]);
  });

  it('hold：停止移動，原地自動交戰', () => {
    const { world, entityId } = withInfantry('a-hq');
    const commands = [
      command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(entityId), zone: 'mid-l' } }),
      command(30, 'A', 2, { kind: 'hold', payload: { entityIds: ids(entityId) } }),
    ];
    const result = runTo(world, 300, neverConfirmed, commands);
    expect(ofKind(result.events, 'unitMoved')).toEqual([]);
    expect(unitById(result.world, entityId)).toMatchObject({
      zone: 'a-hq',
      order: 'hold',
      movement: null,
    });
  });
});

describe('retreat', () => {
  it('撤往移動時間最短的己方 HQ，unitMoved 的 cause 為 retreat', () => {
    const { world, entityId } = withInfantry('mid-r');
    const result = runTo(world, 201, neverConfirmed, [
      command(1, 'A', 1, { kind: 'retreat', payload: { entityIds: ids(entityId) } }),
    ]);
    expect(
      ofKind(result.events, 'unitMoved').map((event) => [event.payload.to, event.payload.cause]),
    ).toEqual([
      ['a-r', 'retreat'],
      ['a-hq', 'retreat'],
    ]);
  });

  it('己方控制節點比 HQ 近時撤往節點', () => {
    const placed = withInfantry('b-l');
    const world = setNodeOwner(placed.world, 'node-mid-l', 'A');
    const ordered = step(
      world,
      [command(1, 'A', 1, { kind: 'retreat', payload: { entityIds: ids(placed.entityId) } })],
      neverConfirmed,
    ).world;
    expect(unitById(ordered, placed.entityId)).toMatchObject({
      order: 'retreat',
      movement: { path: ['mid-l'], cause: 'retreat' },
    });
  });

  it('已在目標區就原地 hold', () => {
    const { world, entityId } = withInfantry('a-hq');
    const ordered = step(
      world,
      [command(1, 'A', 1, { kind: 'retreat', payload: { entityIds: ids(entityId) } })],
      neverConfirmed,
    ).world;
    expect(unitById(ordered, entityId)).toMatchObject({ order: 'hold', movement: null });
  });

  it('沒有可達的目標就視同 hold（停止現行移動）', () => {
    // 測試用地圖：多一個與其他區不連通的孤島，單位在孤島上沒有任何撤退目標。
    const content: ContentBundle = {
      ...cp1Content,
      map: {
        ...cp1Content.map,
        zones: [
          ...cp1Content.map.zones,
          { id: 'island', name: '孤島', position: { col: 3, row: 2 } },
        ],
      },
    };
    const placed = placeUnit(createWorld(content, 1), {
      side: 'A',
      unitType: 'infantry',
      zone: 'island',
    });
    const result = step(
      placed.world,
      [command(1, 'A', 1, { kind: 'retreat', payload: { entityIds: ids(placed.entityId) } })],
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandAccepted')).toHaveLength(1);
    expect(unitById(result.world, placed.entityId)).toMatchObject({
      zone: 'island',
      order: 'hold',
      movement: null,
    });
  });
});

describe('指令驗證', () => {
  it('不存在的單位、對方的單位、不存在的區各以對應原因拒絕', () => {
    const a = withInfantry('a-hq');
    const b = placeUnit(a.world, { side: 'B', unitType: 'infantry', zone: 'b-hq' });
    const result = step(
      b.world,
      [
        command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(99), zone: 'mid-l' } }),
        command(1, 'A', 2, { kind: 'hold', payload: { entityIds: ids(b.entityId) } }),
        command(1, 'A', 3, { kind: 'move', payload: { entityIds: ids(a.entityId), zone: 'moon' } }),
        command(1, 'A', 3, { kind: 'hold', payload: { entityIds: ids(a.entityId) } }),
        command(1, 'A', 4, { kind: 'hold', payload: { entityIds: ids() } }),
        command(2, 'A', 5, { kind: 'hold', payload: { entityIds: ids(a.entityId) } }),
        command(1, 'A', 6, { kind: 'scan', payload: { zone: 'mid-l' } }),
      ],
      neverConfirmed,
    );
    expect(
      ofKind(result.events, 'commandRejected').map((event) => [
        event.payload.seq,
        event.payload.reason,
      ]),
    ).toEqual([
      [1, 'unknownEntity'],
      [2, 'notOwnEntity'],
      [3, 'unknownZone'],
      [3, 'duplicateSeq'],
      [4, 'invalidPayload'],
      [6, 'notImplemented'],
      // 依 (tick, side, seq) 排序，tick 2 的指令排在最後。
      [5, 'wrongTick'],
    ]);
  });
});

describe('多單位指令中已陣亡的 ID', () => {
  function ownAndEnemy() {
    const a = withInfantry('a-hq');
    const b = placeUnit(a.world, { side: 'B', unitType: 'infantry', zone: 'b-hq' });
    return { world: b.world, own: a.entityId, enemy: b.entityId };
  }

  it('略過已陣亡的 ID，存活的己方單位照樣接令', () => {
    const { world, own } = ownAndEnemy();
    const body = { kind: 'hold', payload: { entityIds: ids(own, 99) } } as const;
    const result = step(world, [command(1, 'A', 1, body)], neverConfirmed);
    expect(ofKind(result.events, 'commandRejected')).toEqual([]);
    expect(ofKind(result.events, 'commandAccepted').map((event) => event.payload.command)).toEqual([
      body,
    ]);
    expect(unitById(result.world, own)?.order).toBe('hold');
  });

  it('帶到存活的敵方單位就以 notOwnEntity 拒絕整筆', () => {
    const { world, own, enemy } = ownAndEnemy();
    const result = step(
      world,
      [command(1, 'A', 1, { kind: 'hold', payload: { entityIds: ids(own, 99, enemy) } })],
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'notOwnEntity',
    ]);
    expect(unitById(result.world, own)?.order).toBe('idle');
  });

  it('全部都已陣亡就以 unknownEntity 拒絕', () => {
    const { world } = ownAndEnemy();
    const result = step(
      world,
      [command(1, 'A', 1, { kind: 'move', payload: { entityIds: ids(98, 99), zone: 'mid-l' } })],
      neverConfirmed,
    );
    expect(ofKind(result.events, 'commandRejected').map((event) => event.payload.reason)).toEqual([
      'unknownEntity',
    ]);
  });
});
