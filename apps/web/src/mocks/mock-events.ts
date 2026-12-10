// CP1-06 在模擬核心（CP1-03～05）合併前的展示用事件紀錄。
// 這是 fixture，不是規則實作；接上 packages/sim 後由真實事件流取代。
// 地圖 ID 只出現在這個 mocks 目錄（scripts/contracts-spec.test.ts 會忽略 mocks）。

import type {
  ContactId,
  DecoyId,
  EntityId,
  GameEvent,
  GameEventKind,
  GameEventPayloads,
  Side,
} from '@frontline-signal/sim';

const entity = (id: number) => id as EntityId;
const contact = <V extends Side>(id: string) => id as ContactId<V>;
const decoy = <S extends Side>(id: number) => id as DecoyId<S>;

function at<K extends GameEventKind>(
  id: number,
  tick: number,
  kind: K,
  payload: GameEventPayloads[K],
): GameEvent {
  return { tick, id, kind, payload } as GameEvent;
}

export const mockEvents: readonly GameEvent[] = [
  at(0, 0, 'unitSpawned', {
    entityId: entity(1),
    side: 'A',
    unitType: 'infantry',
    zone: 'a-hq',
  }),
  at(1, 0, 'unitSpawned', {
    entityId: entity(2),
    side: 'A',
    unitType: 'infantry',
    zone: 'a-hq',
  }),
  at(2, 0, 'unitSpawned', {
    entityId: entity(5),
    side: 'A',
    unitType: 'recon',
    zone: 'a-hq',
  }),
  at(3, 0, 'unitSpawned', {
    entityId: entity(7),
    side: 'A',
    unitType: 'armor',
    zone: 'a-hq',
  }),
  at(4, 0, 'unitSpawned', {
    entityId: entity(9),
    side: 'A',
    unitType: 'artillery',
    zone: 'a-hq',
  }),
  at(5, 0, 'unitSpawned', {
    entityId: entity(101),
    side: 'B',
    unitType: 'infantry',
    zone: 'b-hq',
  }),
  at(6, 0, 'unitSpawned', {
    entityId: entity(102),
    side: 'B',
    unitType: 'infantry',
    zone: 'b-hq',
  }),
  at(7, 0, 'unitSpawned', {
    entityId: entity(103),
    side: 'B',
    unitType: 'armor',
    zone: 'b-hq',
  }),
  at(8, 0, 'unitSpawned', {
    entityId: entity(104),
    side: 'B',
    unitType: 'artillery',
    zone: 'b-hq',
  }),
  at(9, 600, 'unitMoved', {
    entityId: entity(2),
    side: 'A',
    from: 'a-hq',
    to: 'a-l',
    cause: 'command',
  }),
  at(10, 900, 'unitMoved', {
    entityId: entity(2),
    side: 'A',
    from: 'a-l',
    to: 'mid-l',
    cause: 'command',
  }),
  at(11, 1120, 'nodeCaptured', {
    nodeId: 'node-mid-l',
    zone: 'mid-l',
    side: 'A',
    previousOwner: null,
  }),
  at(12, 1200, 'contactAppeared', {
    viewerSide: 'A',
    contactId: contact<'A'>('a-c1'),
    zone: 'b-l',
    size: 'medium',
    isDecoy: false,
    decoyOwnerSide: null,
  }),
  at(13, 1500, 'contactCleared', {
    viewerSide: 'A',
    contactId: contact<'A'>('a-c1'),
    zone: 'b-l',
    size: 'medium',
    isDecoy: false,
    decoyOwnerSide: null,
  }),
  at(14, 2280, 'decoyPlaced', {
    side: 'B',
    decoyId: decoy<'B'>(1),
    contactId: contact<'A'>('a-c9'),
    zone: 'mid-r',
  }),
  at(15, 2280, 'contactAppeared', {
    viewerSide: 'A',
    contactId: contact<'A'>('a-c9'),
    zone: 'mid-r',
    size: 'medium',
    isDecoy: true,
    decoyOwnerSide: 'B',
  }),
  at(16, 2300, 'decoyPlaced', {
    side: 'A',
    decoyId: decoy<'A'>(1),
    contactId: contact<'B'>('b-c8'),
    zone: 'b-r',
  }),
  at(17, 2300, 'contactAppeared', {
    viewerSide: 'B',
    contactId: contact<'B'>('b-c8'),
    zone: 'b-r',
    size: 'medium',
    isDecoy: true,
    decoyOwnerSide: 'A',
  }),
  at(18, 2390, 'scanStarted', {
    side: 'A',
    zone: 'mid-r',
    endsAtTick: 2490,
  }),
  at(19, 2400, 'decoyExposed', {
    side: 'B',
    decoyId: decoy<'B'>(1),
    contactId: contact<'A'>('a-c9'),
    zone: 'mid-r',
    exposedBySide: 'A',
  }),
  at(20, 2420, 'decoyExpired', {
    side: 'B',
    decoyId: decoy<'B'>(1),
    contactId: contact<'A'>('a-c9'),
    zone: 'mid-r',
  }),
  at(21, 2420, 'contactCleared', {
    viewerSide: 'A',
    contactId: contact<'A'>('a-c9'),
    zone: 'mid-r',
    size: 'medium',
    isDecoy: true,
    decoyOwnerSide: 'B',
  }),
  at(22, 2490, 'scanResolved', {
    side: 'A',
    zone: 'mid-r',
    confirmedCount: 0,
    decoysExposed: 1,
  }),
  at(23, 2600, 'unitDestroyed', {
    entityId: entity(101),
    side: 'B',
    unitType: 'infantry',
    zone: 'mid-l',
    killerSide: 'A',
  }),
  at(24, 2700, 'decoyExpired', {
    side: 'A',
    decoyId: decoy<'A'>(1),
    contactId: contact<'B'>('b-c8'),
    zone: 'b-r',
  }),
  at(25, 2700, 'contactCleared', {
    viewerSide: 'B',
    contactId: contact<'B'>('b-c8'),
    zone: 'b-r',
    size: 'medium',
    isDecoy: true,
    decoyOwnerSide: 'A',
  }),
  at(26, 3000, 'unitDestroyed', {
    entityId: entity(102),
    side: 'B',
    unitType: 'infantry',
    zone: 'b-l',
    killerSide: 'A',
  }),
  at(27, 3100, 'unitDestroyed', {
    entityId: entity(5),
    side: 'A',
    unitType: 'recon',
    zone: 'mid-r',
    killerSide: 'B',
  }),
  at(28, 3600, 'outpostDestroyed', {
    structureId: 'outpost-b',
    side: 'B',
    attackerSide: 'A',
    bonusSupply: 50,
  }),
  at(29, 3800, 'unitDestroyed', {
    entityId: entity(103),
    side: 'B',
    unitType: 'armor',
    zone: 'mid-r',
    killerSide: 'A',
  }),
  at(30, 4700, 'unitDestroyed', {
    entityId: entity(104),
    side: 'B',
    unitType: 'artillery',
    zone: 'b-hq',
    killerSide: 'A',
  }),
  at(31, 5100, 'hqDamaged', {
    structureId: 'hq-b',
    side: 'B',
    attackerSide: 'A',
    damageTenths: 15000,
    remainingHpTenths: 0,
  }),
  at(32, 5130, 'matchEnded', {
    winner: 'A',
    reason: 'hqDestroyed',
  }),
];
