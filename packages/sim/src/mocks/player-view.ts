// 前端開發用的 mock PlayerView（CP1-06 在 CP1-04 合併前以它開發）。
// 情境：A 方視角、開局約 4 分鐘，地圖為 Crossroads-6（packages/content）。
// 這是範例資料，不是規則；區、兵種、建築與節點 ID 必須存在於 packages/content，
// 由 scripts/mock-player-view.test.ts 檢查。

import type {
  ContactId,
  DecoyId,
  EntityId,
  IntelMarkerId,
  OrderId,
  PlayerView,
} from '../contracts';

const unit = (id: number) => id as EntityId<'A'>;
const order = (id: number) => id as OrderId<'A'>;
const marker = (id: string) => id as IntelMarkerId<'A'>;
const contact = (id: string) => id as ContactId<'A'>;
const decoy = (id: number) => id as DecoyId<'A'>;

/** 對局進行中的 A 方視圖：有已確認敵軍、真實接觸、被掃描識破的假接觸、最後已知位置與自己的假接觸。 */
export const mockPlayerView: PlayerView<'A'> = {
  rulesVersion: 'cp1-greybox.1',
  tick: 2400,
  side: 'A',
  supply: 85,
  population: { used: 9, cap: 30 },
  productionQueue: [
    { orderId: order(12), unitType: 'armor', remainingTicks: 40 },
    { orderId: order(13), unitType: 'infantry', remainingTicks: null },
  ],
  ownUnits: [
    {
      entityId: unit(1),
      unitType: 'infantry',
      zone: 'mid-l',
      hpTenths: 640,
      maxHpTenths: 1000,
      order: 'hold',
      movement: null,
    },
    {
      entityId: unit(2),
      unitType: 'infantry',
      zone: 'mid-l',
      hpTenths: 1000,
      maxHpTenths: 1000,
      order: 'hold',
      movement: null,
    },
    {
      entityId: unit(4),
      unitType: 'infantry',
      zone: 'a-l',
      hpTenths: 1000,
      maxHpTenths: 1000,
      order: 'move',
      movement: { nextZone: 'mid-l', destination: 'mid-l', arrivesAtTick: 2460 },
    },
    {
      entityId: unit(5),
      unitType: 'recon',
      zone: 'mid-l',
      hpTenths: 600,
      maxHpTenths: 600,
      order: 'idle',
      movement: null,
    },
    {
      entityId: unit(7),
      unitType: 'armor',
      zone: 'a-r',
      hpTenths: 2600,
      maxHpTenths: 2600,
      order: 'move',
      movement: { nextZone: 'mid-r', destination: 'mid-r', arrivesAtTick: 2452 },
    },
    {
      entityId: unit(9),
      unitType: 'artillery',
      zone: 'a-l',
      hpTenths: 800,
      maxHpTenths: 800,
      order: 'idle',
      movement: null,
    },
    {
      entityId: unit(10),
      unitType: 'infantry',
      zone: 'a-hq',
      hpTenths: 1000,
      maxHpTenths: 1000,
      order: 'retreat',
      movement: null,
    },
  ],
  enemyUnits: [
    { markerId: marker('a-m3'), unitType: 'infantry', zone: 'mid-l', hpPercent: 70 },
    { markerId: marker('a-m4'), unitType: 'armor', zone: 'mid-l', hpPercent: 100 },
    { markerId: marker('a-m6'), unitType: 'recon', zone: 'b-l', hpPercent: 50 },
  ],
  contacts: [
    { contactId: contact('a-c8'), zone: 'b-l', size: 'medium', scanVerdict: null },
    { contactId: contact('a-c9'), zone: 'mid-r', size: 'medium', scanVerdict: 'noEntity' },
    { contactId: contact('a-c10'), zone: 'a-r', size: 'small', scanVerdict: null },
  ],
  lastKnown: [{ markerId: marker('a-m2'), zone: 'b-r', lastSeenTick: 2210 }],
  ownDecoys: [{ decoyId: decoy(1), zone: 'b-r', placedAtTick: 2300, expiresAtTick: 2700 }],
  seenZones: ['a-hq', 'a-l', 'a-r', 'mid-l', 'mid-r', 'b-l', 'b-r'],
  supplyNodes: [
    { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A', capture: null },
    { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'B', capture: null },
  ],
  structures: [
    { structureId: 'hq-a', structureType: 'hq', side: 'A', zone: 'a-hq', hpPercent: 100 },
    { structureId: 'outpost-a', structureType: 'outpost', side: 'A', zone: 'a-l', hpPercent: 82 },
    { structureId: 'hq-b', structureType: 'hq', side: 'B', zone: 'b-hq', hpPercent: null },
    { structureId: 'outpost-b', structureType: 'outpost', side: 'B', zone: 'b-r', hpPercent: null },
  ],
  intel: {
    scan: { cooldownRemainingTicks: 380, active: [{ zone: 'mid-r', endsAtTick: 2470 }] },
    decoy: { cooldownRemainingTicks: 200, activeCount: 1, maxActive: 2 },
  },
  outcome: null,
};

/** 終局後的 A 方視圖：結算頁用，含雙方假接觸紀錄。 */
export const mockFinishedPlayerView: PlayerView<'A'> = {
  ...mockPlayerView,
  tick: 5130,
  productionQueue: [],
  contacts: [],
  ownDecoys: [],
  seenZones: ['a-hq', 'a-l', 'a-r', 'mid-l', 'mid-r', 'b-l', 'b-r', 'b-hq'],
  intel: {
    scan: { cooldownRemainingTicks: 0, active: [] },
    decoy: { cooldownRemainingTicks: 0, activeCount: 0, maxActive: 2 },
  },
  structures: [
    { structureId: 'hq-a', structureType: 'hq', side: 'A', zone: 'a-hq', hpPercent: 100 },
    { structureId: 'outpost-a', structureType: 'outpost', side: 'A', zone: 'a-l', hpPercent: 82 },
    { structureId: 'hq-b', structureType: 'hq', side: 'B', zone: 'b-hq', hpPercent: 0 },
    { structureId: 'outpost-b', structureType: 'outpost', side: 'B', zone: 'b-r', hpPercent: 0 },
  ],
  outcome: {
    winner: 'A',
    reason: 'hqDestroyed',
    endedAtTick: 5130,
    decoyRecords: [
      {
        ownerSide: 'A',
        zone: 'b-r',
        placedAtTick: 2300,
        endedAtTick: 2700,
        exposed: false,
        luredOpponent: true,
      },
      {
        ownerSide: 'B',
        zone: 'mid-r',
        placedAtTick: 2280,
        endedAtTick: 2420,
        exposed: true,
        luredOpponent: false,
      },
    ],
  },
};
