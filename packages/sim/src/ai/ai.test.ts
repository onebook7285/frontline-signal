// AI v0 規則的單元測試（cp1-intel-greybox §4.5）：全部用手寫的 PlayerView。
// 真實 buildPlayerView 的情境 A／B 與 AI 對 AI 50 局在 CP1-04（#6）合併後補上。

import { cp1Content } from '@frontline-signal/content';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  CommandBody,
  ContactId,
  ContactView,
  EntityId,
  IntelMarkerId,
  OwnUnitView,
  PlayerView,
  UnitTypeId,
  ZoneId,
} from '../contracts';
import { createWorld, type WorldState } from '../world';
import { createAi, type AiPlayer } from './ai';
import { createAiRng, type AiRng } from './rng';

const hp: Record<string, number> = { infantry: 1000, recon: 600, armor: 2600, artillery: 800 };

function unit(
  id: number,
  unitType: UnitTypeId,
  zone: ZoneId,
  extra: Partial<OwnUnitView<'A'>> = {},
): OwnUnitView<'A'> {
  const maxHpTenths = hp[unitType] ?? 1000;
  return {
    entityId: id as EntityId<'A'>,
    unitType,
    zone,
    hpTenths: maxHpTenths,
    maxHpTenths,
    order: 'idle',
    movement: null,
    ...extra,
  };
}

function contact(
  id: string,
  zone: ZoneId,
  size = 'medium',
  scanVerdict: ContactView<'A'>['scanVerdict'] = null,
): ContactView<'A'> {
  return { contactId: id as ContactId<'A'>, zone, size, scanVerdict };
}

/** A 方視角：開局後的基本視圖，HQ 在 a-hq、前哨在 a-l，兩個節點都中立。 */
function view(overrides: Partial<PlayerView<'A'>> = {}): PlayerView<'A'> {
  return {
    rulesVersion: 'cp1-greybox.1',
    tick: 100,
    side: 'A',
    supply: 500,
    population: { used: 0, cap: 30 },
    productionQueue: [],
    ownUnits: [],
    enemyUnits: [],
    contacts: [],
    lastKnown: [],
    ownDecoys: [],
    seenZones: ['a-hq', 'a-l', 'a-r'],
    supplyNodes: [
      { nodeId: 'node-mid-l', zone: 'mid-l', owner: null, capture: null },
      { nodeId: 'node-mid-r', zone: 'mid-r', owner: null, capture: null },
    ],
    structures: [
      { structureId: 'hq-a', structureType: 'hq', side: 'A', zone: 'a-hq', hpPercent: 100 },
      {
        structureId: 'outpost-a',
        structureType: 'outpost',
        side: 'A',
        zone: 'a-l',
        hpPercent: 100,
      },
      { structureId: 'hq-b', structureType: 'hq', side: 'B', zone: 'b-hq', hpPercent: null },
      {
        structureId: 'outpost-b',
        structureType: 'outpost',
        side: 'B',
        zone: 'b-r',
        hpPercent: null,
      },
    ],
    intel: {
      scan: { cooldownRemainingTicks: 0, active: [] },
      decoy: { cooldownRemainingTicks: 0, activeCount: 0, maxActive: 2 },
    },
    outcome: null,
    ...overrides,
  };
}

const scanOnCooldown = (active: PlayerView<'A'>['intel']['scan']['active'] = []) => ({
  scan: { cooldownRemainingTicks: 300, active },
  decoy: { cooldownRemainingTicks: 300, activeCount: 0, maxActive: 2 },
});

const newAi = () => createAi('A', cp1Content);
const rng = () => createAiRng(7);

function ofKind<K extends CommandBody['kind']>(
  commands: readonly CommandBody<'A'>[],
  kind: K,
): Extract<CommandBody<'A'>, { kind: K }>[] {
  return commands.filter(
    (command): command is Extract<CommandBody<'A'>, { kind: K }> => command.kind === kind,
  );
}

const movesTo = (commands: readonly CommandBody<'A'>[], zone: ZoneId) =>
  ofKind(commands, 'move').filter((command) => command.payload.zone === zone);

/** 六個步兵守 HQ，另有一個步兵在前哨。 */
const garrison = [
  ...[1, 2, 3, 4, 5, 6].map((id) => unit(id, 'infantry', 'a-hq', { order: 'hold' })),
  unit(7, 'infantry', 'a-l', { order: 'hold' }),
];

describe('AI 只讀 PlayerView（型別）', () => {
  it('decide 只接受自己的 PlayerView 與 AI 的 RNG', () => {
    expectTypeOf<AiPlayer<'A'>['decide']>().parameters.toEqualTypeOf<[PlayerView<'A'>, AiRng]>();
    expectTypeOf<AiPlayer<'A'>['decide']>().returns.toEqualTypeOf<CommandBody<'A'>[]>();
  });

  it('傳 WorldState 或對手的視圖都無法通過型別檢查', () => {
    const ai = newAi();
    const world: WorldState = createWorld(cp1Content, 1);
    const enemyView = { ...view(), side: 'B' } as unknown as PlayerView<'B'>;
    // @ts-expect-error WorldState 不是 PlayerView
    const fromWorld = () => ai.decide(world, rng());
    expect(typeof fromWorld).toBe('function');
    // @ts-expect-error A 方的 AI 不能讀 B 方的視圖
    expect(ai.decide(enemyView, rng())).toEqual([]);
  });
});

describe('決策頻率', () => {
  it('每 decisionIntervalTicks（2 秒）決策一次，中間呼叫回傳空陣列', () => {
    const ai = newAi();
    const interval = cp1Content.ai.decisionIntervalTicks;
    expect(interval).toBe(20);
    expect(ai.decide(view({ tick: 0 }), rng()).length).toBeGreaterThan(0);
    expect(ai.decide(view({ tick: interval - 1 }), rng())).toEqual([]);
    expect(ai.decide(view({ tick: interval }), rng()).length).toBeGreaterThan(0);
  });

  it('終局後不再下指令', () => {
    const outcome = {
      winner: 'B' as const,
      reason: 'hqDestroyed' as const,
      endedAtTick: 100,
      decoyRecords: [],
    };
    expect(newAi().decide(view({ outcome }), rng())).toEqual([]);
  });
});

describe('防守：掃描冷卻中（情境 A 的規則）', () => {
  it('HQ 相鄰區的接觸：依估計強度派兵，派出當量 ≥ 估計＋1，由近到遠、同距離取 entityId 小者', () => {
    const commands = newAi().decide(
      view({
        ownUnits: garrison,
        contacts: [contact('c1', 'a-r', 'medium')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 中＝4 個步兵當量，派出 ≥ 5：a-hq 的步兵距離 80，a-l 的距離 120。
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4, 5], zone: 'a-r' } },
    ]);
    expect(ofKind(commands, 'scan')).toEqual([]);
  });

  it('依兵種折算當量：裝甲 2、火砲 1、偵察 0.5', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [
          unit(1, 'recon', 'a-hq'),
          unit(2, 'recon', 'a-hq'),
          unit(3, 'armor', 'a-hq'),
          unit(4, 'artillery', 'a-hq'),
          unit(5, 'armor', 'a-hq'),
          unit(6, 'infantry', 'a-hq'),
        ],
        contacts: [contact('c1', 'a-r', 'small')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 小＝2，需要 ≥ 3：0.5＋0.5＋2 = 3。
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3], zone: 'a-r' } },
    ]);
  });

  it('兵力不足時派出所有能派的單位', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [unit(1, 'infantry', 'a-hq'), unit(2, 'infantry', 'a-l')],
        contacts: [contact('c1', 'a-r', 'large')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2], zone: 'a-r' } },
    ]);
  });

  it('已在場或正前往該區的單位計入，足夠就不再派兵', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [
          unit(1, 'armor', 'a-r', { order: 'hold' }),
          unit(2, 'armor', 'a-hq', {
            order: 'move',
            movement: { nextZone: 'a-r', destination: 'a-r', arrivesAtTick: 150 },
          }),
          unit(3, 'infantry', 'a-hq', { order: 'hold' }),
        ],
        contacts: [contact('c1', 'a-r', 'small')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 小＝2，需要 ≥ 3；在場的裝甲＋正前往的裝甲＝4。
    expect(movesTo(commands, 'a-r')).toEqual([]);
  });

  it('只差一點時只補不足的部分', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [
          unit(1, 'armor', 'a-r', { order: 'hold' }),
          unit(2, 'infantry', 'a-hq', { order: 'hold' }),
          unit(3, 'infantry', 'a-hq', { order: 'hold' }),
          unit(4, 'infantry', 'a-hq', { order: 'hold' }),
          unit(5, 'infantry', 'a-hq', { order: 'hold' }),
        ],
        contacts: [contact('c1', 'a-r', 'medium')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [2, 3, 4], zone: 'a-r' } },
    ]);
  });

  it('已確認敵軍依實際兵種計算', () => {
    const marker = (id: string) => id as IntelMarkerId<'A'>;
    const commands = newAi().decide(
      view({
        ownUnits: garrison,
        enemyUnits: [
          { markerId: marker('m1'), unitType: 'armor', zone: 'a-r', hpPercent: 100 },
          { markerId: marker('m2'), unitType: 'recon', zone: 'a-r', hpPercent: 100 },
        ],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 2＋0.5＋1 = 3.5 → 派 4 個步兵。
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4], zone: 'a-r' } },
    ]);
  });

  it('多個威脅時先處理離 HQ 近的區，已守在那裡的單位不調走', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [
          unit(1, 'armor', 'a-r', { order: 'hold' }),
          unit(2, 'armor', 'a-r', { order: 'hold' }),
          unit(3, 'infantry', 'a-hq', { order: 'hold' }),
          unit(4, 'infantry', 'a-hq', { order: 'hold' }),
        ],
        supplyNodes: [
          { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A', capture: null },
          { nodeId: 'node-mid-r', zone: 'mid-r', owner: null, capture: null },
        ],
        contacts: [contact('c1', 'a-r', 'small'), contact('c2', 'b-l', 'small')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // a-r 已有 4 當量 ≥ 2＋1，不動；接著處理 b-l（mid-l 節點的相鄰區），只派 a-hq 的步兵。
    expect(ofKind(commands, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [3, 4], zone: 'b-l' } },
    ]);
  });

  it('不在 HQ、前哨、已控節點及其相鄰區的接觸不觸發防守', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [unit(1, 'infantry', 'a-hq')],
        contacts: [contact('c1', 'b-l', 'large')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(movesTo(commands, 'b-l')).toEqual([]);
    // 落到擴張：閒置單位推向最近的未控節點。
    expect(ofKind(commands, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1], zone: 'mid-l' } },
    ]);
  });

  it('掃描冷卻結束但補給不夠掃描時，同樣依估計派兵', () => {
    const commands = newAi().decide(
      view({
        supply: cp1Content.intel.scan.cost - 1,
        ownUnits: garrison,
        contacts: [contact('c1', 'a-r', 'small')],
      }),
      rng(),
    );
    expect(ofKind(commands, 'scan')).toEqual([]);
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3], zone: 'a-r' } },
    ]);
  });
});

describe('防守：掃描可用（情境 B 的規則）', () => {
  it('先掃描該區、不派兵；識破後也不派兵', () => {
    const ai = newAi();
    const first = ai.decide(
      view({ tick: 100, ownUnits: garrison, contacts: [contact('c1', 'a-r')] }),
      rng(),
    );
    expect(ofKind(first, 'scan')).toEqual([{ kind: 'scan', payload: { zone: 'a-r' } }]);
    expect(ofKind(first, 'move')).toEqual([]);

    // 掃描生效：假接觸標示 noEntity。
    const scanning = ai.decide(
      view({
        tick: 120,
        ownUnits: garrison,
        contacts: [contact('c1', 'a-r', 'medium', 'noEntity')],
        intel: scanOnCooldown([{ zone: 'a-r', endsAtTick: 200 }]),
      }),
      rng(),
    );
    expect(movesTo(scanning, 'a-r')).toEqual([]);

    // 識破標示消失後，掃描仍在冷卻：沒有接觸就不派兵。
    const after = ai.decide(
      view({ tick: 240, ownUnits: garrison, intel: scanOnCooldown() }),
      rng(),
    );
    expect(movesTo(after, 'a-r')).toEqual([]);
  });

  it('掃描生效中的區，未確認接觸不當作威脅', () => {
    const commands = newAi().decide(
      view({
        ownUnits: garrison,
        contacts: [contact('c1', 'a-r', 'large')],
        intel: scanOnCooldown([{ zone: 'a-r', endsAtTick: 200 }]),
      }),
      rng(),
    );
    expect(movesTo(commands, 'a-r')).toEqual([]);
  });

  it('掃描確認是真實敵軍時，依已確認兵力派兵', () => {
    const marker = (id: string) => id as IntelMarkerId<'A'>;
    const commands = newAi().decide(
      view({
        ownUnits: garrison,
        enemyUnits: [
          { markerId: marker('m1'), unitType: 'infantry', zone: 'a-r', hpPercent: 100 },
          { markerId: marker('m2'), unitType: 'infantry', zone: 'a-r', hpPercent: 100 },
        ],
        intel: scanOnCooldown([{ zone: 'a-r', endsAtTick: 200 }]),
      }),
      rng(),
    );
    expect(movesTo(commands, 'a-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3], zone: 'a-r' } },
    ]);
  });

  it('一次決策只掃描一區，掃描費用從同一次決策的補給扣除', () => {
    const scanCost = cp1Content.intel.scan.cost;
    const commands = newAi().decide(
      view({
        supply: scanCost + 40,
        ownUnits: garrison,
        contacts: [contact('c1', 'a-r'), contact('c2', 'a-l')],
        intel: {
          scan: { cooldownRemainingTicks: 0, active: [] },
          decoy: { cooldownRemainingTicks: 300, activeCount: 0, maxActive: 2 },
        },
      }),
      rng(),
    );
    // 兩區離 HQ 一樣近，取區域 ID 小者；掃描後剩 40，買步兵會低於保留的掃描費，所以不生產。
    expect(commands).toEqual([{ kind: 'scan', payload: { zone: 'a-l' } }]);
  });
});

describe('進攻', () => {
  const ownBoth = [
    { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A' as const, capture: null },
    { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'A' as const, capture: null },
  ];

  it('已控 2 個節點且兵力 ≥ 12 個當量時，所有單位往敵方 HQ 推進', () => {
    const units = [
      ...[1, 2, 3, 4].map((id) => unit(id, 'armor', 'mid-l')),
      ...[5, 6, 7].map((id) => unit(id, 'infantry', 'mid-r')),
      unit(8, 'artillery', 'a-hq'),
    ];
    const commands = newAi().decide(
      view({ ownUnits: units, supplyNodes: ownBoth, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(commands, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4, 5, 6, 7, 8], zone: 'b-hq' } },
    ]);
  });

  it('兵力 11.5 個當量時不進攻，改為擴張（所有節點已控就不動）', () => {
    const units = [
      ...[1, 2, 3, 4, 5].map((id) => unit(id, 'armor', 'mid-l')),
      unit(6, 'infantry', 'mid-r'),
      unit(7, 'recon', 'mid-r'),
    ];
    const commands = newAi().decide(
      view({ ownUnits: units, supplyNodes: ownBoth, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(commands, 'move')).toEqual([]);
  });

  it('只控 1 個節點時不進攻', () => {
    const units = [...[1, 2, 3, 4, 5, 6, 7].map((id) => unit(id, 'armor', 'mid-l'))];
    const commands = newAi().decide(
      view({
        ownUnits: units,
        supplyNodes: [
          { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A', capture: null },
          { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'B', capture: null },
        ],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(movesTo(commands, 'b-hq')).toEqual([]);
    expect(movesTo(commands, 'mid-r')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4, 5, 6, 7], zone: 'mid-r' } },
    ]);
  });
});

describe('威脅還在時守軍不被進攻或擴張調走', () => {
  const ownBoth = [
    { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A' as const, capture: null },
    { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'A' as const, capture: null },
  ];

  it('已抵達威脅區的守軍不被擴張調走；威脅消失後才恢復擴張', () => {
    const ai = newAi();
    const armor = [1, 2, 3].map((id) => unit(id, 'armor', 'a-l'));
    const extra = unit(4, 'infantry', 'a-hq');
    const threatened = ai.decide(
      view({
        tick: 100,
        ownUnits: [...armor, extra],
        contacts: [contact('c1', 'a-l', 'small')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 守軍 1–3 不動；不是守軍的 4 號照常擴張。
    expect(ofKind(threatened, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [4], zone: 'mid-l' } },
    ]);

    const cleared = ai.decide(
      view({ tick: 120, ownUnits: [...armor, extra], intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(cleared, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4], zone: 'mid-l' } },
    ]);
  });

  it('正前往威脅區的守軍也算，進攻時只推進其他單位；威脅消失後全部推進', () => {
    const ai = newAi();
    const defenders = [
      unit(1, 'armor', 'a-r', { order: 'hold' }),
      unit(2, 'infantry', 'a-hq', {
        order: 'move',
        movement: { nextZone: 'a-r', destination: 'a-r', arrivesAtTick: 150 },
      }),
    ];
    const strikers = [3, 4, 5, 6, 7].map((id) => unit(id, 'armor', 'mid-l'));
    const threatened = ai.decide(
      view({
        tick: 100,
        ownUnits: [...defenders, ...strikers],
        supplyNodes: ownBoth,
        contacts: [contact('c1', 'a-r', 'small')],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(ofKind(threatened, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [3, 4, 5, 6, 7], zone: 'b-hq' } },
    ]);

    const cleared = ai.decide(
      view({
        tick: 120,
        ownUnits: [...defenders, ...strikers],
        supplyNodes: ownBoth,
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(ofKind(cleared, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 2, 3, 4, 5, 6, 7], zone: 'b-hq' } },
    ]);
  });
});

describe('擴張', () => {
  it('閒置單位推向最近的未控補給節點；固守、移動中、已在未控節點上的單位不動', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [
          unit(1, 'infantry', 'a-hq'),
          unit(2, 'infantry', 'a-r'),
          unit(3, 'infantry', 'a-l', { order: 'hold' }),
          unit(4, 'infantry', 'mid-l'),
          unit(5, 'infantry', 'a-hq', {
            order: 'move',
            movement: { nextZone: 'a-l', destination: 'a-l', arrivesAtTick: 150 },
          }),
          unit(6, 'recon', 'a-l'),
        ],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // a-hq 到 mid-l、mid-r 同距離，取區域 ID 小者。
    expect(ofKind(commands, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1, 6], zone: 'mid-l' } },
      { kind: 'move', payload: { entityIds: [2], zone: 'mid-r' } },
    ]);
  });

  it('己方已控的節點不是擴張目標', () => {
    const commands = newAi().decide(
      view({
        ownUnits: [unit(1, 'infantry', 'mid-l')],
        supplyNodes: [
          { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A', capture: null },
          { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'B', capture: null },
        ],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    expect(ofKind(commands, 'move')).toEqual([
      { kind: 'move', payload: { entityIds: [1], zone: 'mid-r' } },
    ]);
  });
});

describe('假接觸', () => {
  const seenMid = ['a-hq', 'a-l', 'a-r', 'mid-l', 'mid-r'];
  const decoyReady = {
    scan: { cooldownRemainingTicks: 300, active: [] },
    decoy: { cooldownRemainingTicks: 0, activeCount: 0, maxActive: 2 },
  };

  it('放在離己方 HQ 最近的敵控或中立節點；同距離時用 AI 的 RNG 挑選', () => {
    const picks = new Set<ZoneId>();
    for (let seed = 1; seed <= 20; seed += 1) {
      const commands = newAi().decide(
        view({ seenZones: seenMid, intel: decoyReady }),
        createAiRng(seed),
      );
      const decoys = ofKind(commands, 'decoy');
      expect(decoys).toHaveLength(1);
      picks.add(decoys[0]?.payload.zone ?? '');
    }
    expect([...picks].sort()).toEqual(['mid-l', 'mid-r']);
  });

  it('同樣的種子與視圖得到同樣的選擇', () => {
    const run = () =>
      newAi().decide(view({ seenZones: seenMid, intel: decoyReady }), createAiRng(42));
    expect(run()).toEqual(run());
  });

  it('己方已控的節點、沒見過的區、已有自己假接觸的區不放', () => {
    const commands = newAi().decide(
      view({
        seenZones: seenMid,
        supplyNodes: [
          { nodeId: 'node-mid-l', zone: 'mid-l', owner: 'A', capture: null },
          { nodeId: 'node-mid-r', zone: 'mid-r', owner: 'B', capture: null },
        ],
        intel: decoyReady,
      }),
      rng(),
    );
    expect(ofKind(commands, 'decoy')).toEqual([{ kind: 'decoy', payload: { zone: 'mid-r' } }]);

    const unseen = newAi().decide(view({ intel: decoyReady }), rng());
    expect(ofKind(unseen, 'decoy')).toEqual([]);

    const occupied = newAi().decide(
      view({
        seenZones: seenMid,
        ownDecoys: [
          { decoyId: 1 as never, zone: 'mid-l', placedAtTick: 0, expiresAtTick: 400 },
          { decoyId: 2 as never, zone: 'mid-r', placedAtTick: 0, expiresAtTick: 400 },
        ],
        intel: decoyReady,
      }),
      rng(),
    );
    expect(ofKind(occupied, 'decoy')).toEqual([]);
  });

  it('冷卻中、已達上限或補給不夠時不放，下一次決策再試', () => {
    const ai = newAi();
    const blocked = [
      { decoy: { cooldownRemainingTicks: 10, activeCount: 0, maxActive: 2 } },
      { decoy: { cooldownRemainingTicks: 0, activeCount: 2, maxActive: 2 } },
    ];
    let tick = 100;
    for (const { decoy } of blocked) {
      const commands = ai.decide(
        view({ tick, seenZones: seenMid, intel: { scan: decoyReady.scan, decoy } }),
        rng(),
      );
      expect(ofKind(commands, 'decoy')).toEqual([]);
      tick += 20;
    }
    const poor = ai.decide(
      view({
        tick,
        supply: cp1Content.intel.decoy.cost - 1,
        seenZones: seenMid,
        intel: decoyReady,
      }),
      rng(),
    );
    expect(ofKind(poor, 'decoy')).toEqual([]);
    const ok = ai.decide(view({ tick: tick + 20, seenZones: seenMid, intel: decoyReady }), rng());
    expect(ofKind(ok, 'decoy')).toHaveLength(1);
  });

  it('放出後至少隔 decoyAttemptIntervalTicks（90 秒）才再放', () => {
    const ai = newAi();
    const interval = cp1Content.ai.decoyAttemptIntervalTicks;
    expect(interval).toBe(900);
    const at = (tick: number) =>
      ofKind(ai.decide(view({ tick, seenZones: seenMid, intel: decoyReady }), rng()), 'decoy');
    expect(at(100)).toHaveLength(1);
    expect(at(120)).toEqual([]);
    expect(at(100 + interval - 20)).toEqual([]);
    expect(at(100 + interval)).toHaveLength(1);
  });
});

describe('生產', () => {
  it('依 4:2:2:1 補足：落後比例最多的兵種先排，佇列排滿', () => {
    const commands = newAi().decide(view({ intel: scanOnCooldown() }), rng());
    expect(ofKind(commands, 'produce').map((command) => command.payload.unitType)).toEqual([
      'infantry',
      'armor',
      'recon',
    ]);
  });

  it('比例計入現有單位與佇列', () => {
    const units = [
      ...[1, 2, 3, 4].map((id) => unit(id, 'infantry', 'a-hq', { order: 'hold' })),
      unit(5, 'armor', 'a-hq', { order: 'hold' }),
      unit(6, 'recon', 'a-hq', { order: 'hold' }),
      unit(7, 'recon', 'a-hq', { order: 'hold' }),
    ];
    const commands = newAi().decide(
      view({
        ownUnits: units,
        population: { used: 8, cap: 30 },
        productionQueue: [{ orderId: 1 as never, unitType: 'armor', remainingTicks: 50 }],
        intel: scanOnCooldown(),
      }),
      rng(),
    );
    // 4:2:2:0 → 火砲；接著 4:2:2:1 → 步兵。
    expect(ofKind(commands, 'produce').map((command) => command.payload.unitType)).toEqual([
      'artillery',
      'infantry',
    ]);
  });

  it('補給不夠就等（保留一次掃描的費用），不改買別的兵種', () => {
    const scanCost = cp1Content.intel.scan.cost;
    const infantryCost = 30;
    const tight = newAi().decide(
      view({ supply: infantryCost + scanCost - 1, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(tight, 'produce')).toEqual([]);
    const enough = newAi().decide(
      view({ supply: infantryCost + scanCost, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(enough, 'produce')).toEqual([
      { kind: 'produce', payload: { unitType: 'infantry' } },
    ]);
  });

  it('人口上限或佇列已滿時不排產', () => {
    const full = newAi().decide(
      view({ population: { used: 30, cap: 30 }, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(full, 'produce')).toEqual([]);
    const queue = [1, 2, 3].map((id) => ({
      orderId: id as never,
      unitType: 'infantry',
      remainingTicks: null,
    }));
    const busy = newAi().decide(
      view({ productionQueue: queue, population: { used: 3, cap: 30 }, intel: scanOnCooldown() }),
      rng(),
    );
    expect(ofKind(busy, 'produce')).toEqual([]);
  });

  it('防守與生產在同一次決策都會執行', () => {
    const commands = newAi().decide(
      view({ ownUnits: garrison, contacts: [contact('c1', 'a-r')], intel: scanOnCooldown() }),
      rng(),
    );
    expect(movesTo(commands, 'a-r')).toHaveLength(1);
    expect(ofKind(commands, 'produce').length).toBeGreaterThan(0);
  });
});

describe('兩方對稱（§4 己方視角平手）', () => {
  const mirrorOf = new Map(cp1Content.map.zones.map((zone) => [zone.id, zone.mirror]));
  const flip = (zone: ZoneId) => (mirrorOf.get(zone) ?? zone) as ZoneId;
  const zoneKeys = new Set(['zone', 'nextZone', 'destination']);

  /** 把視圖或指令逐區取對應、陣營互換：B 方看到的就是 A 方局面的鏡像。 */
  function mirrored<T>(value: T): T {
    const walk = (node: unknown, key?: string): unknown => {
      if (typeof node === 'string') {
        if (key !== undefined && zoneKeys.has(key)) return flip(node as ZoneId);
        if (key === 'side') return node === 'A' ? 'B' : 'A';
        return node;
      }
      if (Array.isArray(node)) {
        return key === 'seenZones'
          ? node.map((zone) => flip(zone as ZoneId))
          : node.map((item) => walk(item));
      }
      if (node !== null && typeof node === 'object') {
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, k)]));
      }
      return node;
    };
    return walk(value) as T;
  }

  const cases: [string, PlayerView<'A'>][] = [
    [
      '擴張：HQ 到兩個節點同距離',
      view({ ownUnits: [unit(1, 'infantry', 'a-hq'), unit(2, 'recon', 'a-hq')] }),
    ],
    [
      '假接觸：兩個節點同距離',
      view({
        seenZones: ['a-hq', 'a-l', 'a-r', 'mid-l', 'mid-r'],
        intel: {
          ...scanOnCooldown(),
          decoy: { cooldownRemainingTicks: 0, activeCount: 0, maxActive: 2 },
        },
      }),
    ],
    [
      '防守：兩個威脅區離 HQ 同距離',
      view({
        ownUnits: garrison,
        contacts: [contact('c1', 'a-l', 'small'), contact('c2', 'a-r', 'small')],
        intel: scanOnCooldown(),
      }),
    ],
  ];

  it.each(cases)('%s：B 方的指令是 A 方指令的對應', (_name, viewA) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const fromA = createAi('A', cp1Content).decide(viewA, createAiRng(seed));
      const viewB = mirrored(viewA) as unknown as PlayerView<'B'>;
      const fromB = createAi('B', cp1Content).decide(viewB, createAiRng(seed));
      expect(fromB).toEqual(mirrored(fromA));
    }
  });
});
