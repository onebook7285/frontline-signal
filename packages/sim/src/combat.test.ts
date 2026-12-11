import { cp1Content } from '@frontline-signal/content';
import type { ContentBundle } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import type { Side, Visibility } from './contracts';
import {
  alwaysConfirmed,
  confirmedOnly,
  neverConfirmed,
  ofKind,
  placeUnit,
  runTo,
  setStructureHp,
  structureHp,
  unitById,
} from './test-helpers';
import { createWorld, populationUsed, type WorldState } from './world';

// cp1-intel-greybox §4.2 交戰：每 10 tick 結算一次、同時扣血、先單位後建築、1/10 點整數。

function setup(
  units: readonly { side: Side; unitType: string; zone: string; hpTenths?: number }[],
  content: ContentBundle = cp1Content,
): { world: WorldState; ids: number[] } {
  let world = createWorld(content, 1);
  const ids: number[] = [];
  for (const unit of units) {
    const placed = placeUnit(world, unit);
    world = placed.world;
    ids.push(placed.entityId);
  }
  return { world, ids };
}

function fightOnce(world: WorldState, visibility: Visibility = neverConfirmed) {
  return runTo(world, world.tick + cp1Content.rules.combatIntervalTicks, visibility);
}

describe('交戰結算時機', () => {
  it('每 10 tick 結算一次', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'infantry', zone: 'mid-l' },
      { side: 'B', unitType: 'infantry', zone: 'mid-l' },
    ]);
    expect(unitById(runTo(world, 9).world, ids[0] ?? 0)?.hpTenths).toBe(1000);
    expect(unitById(runTo(world, 10).world, ids[0] ?? 0)?.hpTenths).toBe(900);
    expect(unitById(runTo(world, 19).world, ids[0] ?? 0)?.hpTenths).toBe(900);
    expect(unitById(runTo(world, 20).world, ids[0] ?? 0)?.hpTenths).toBe(800);
  });
});

describe('目標選擇', () => {
  it('先打敵方單位，射程內沒有單位才打建築', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'infantry', zone: 'b-r' },
      { side: 'B', unitType: 'infantry', zone: 'b-r', hpTenths: 100 },
    ]);
    const first = fightOnce(world);
    expect(structureHp(first.world, 'outpost-b')).toBe(4000);
    expect(ofKind(first.events, 'unitDestroyed').map((event) => event.payload.entityId)).toEqual([
      ids[1],
    ]);
    const second = fightOnce(first.world);
    expect(structureHp(second.world, 'outpost-b')).toBe(3900);
  });

  it('克制優先 → 最低 HP → 最小 entityId', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'armor', zone: 'mid-l' },
      { side: 'B', unitType: 'recon', zone: 'mid-l', hpTenths: 100 },
      { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 800 },
      { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 600 },
      { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 600 },
    ]);
    const [, recon, infantry800, infantry600a, infantry600b] = ids;
    const after = fightOnce(world).world;
    // 裝甲克制步兵（×3/2＝270）：略過 HP 更低的偵察，打 HP 最低的步兵中 entityId 較小者。
    expect(unitById(after, recon ?? 0)?.hpTenths).toBe(100);
    expect(unitById(after, infantry800 ?? 0)?.hpTenths).toBe(800);
    expect(unitById(after, infantry600a ?? 0)?.hpTenths).toBe(330);
    expect(unitById(after, infantry600b ?? 0)?.hpTenths).toBe(600);
  });
});

describe('同時扣血', () => {
  it('同 tick 互殺成立，雙方都被摧毀並釋放人口', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'infantry', zone: 'mid-l', hpTenths: 50 },
      { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 80 },
    ]);
    const result = fightOnce(world);
    expect(ofKind(result.events, 'unitDestroyed').map((event) => event.payload)).toEqual([
      { entityId: ids[0], side: 'A', unitType: 'infantry', zone: 'mid-l', killerSide: 'B' },
      { entityId: ids[1], side: 'B', unitType: 'infantry', zone: 'mid-l', killerSide: 'A' },
    ]);
    expect(result.world.units).toEqual([]);
    expect(populationUsed(result.world, 'A')).toBe(0);
    expect(populationUsed(result.world, 'B')).toBe(0);
  });

  it('多個攻擊者的傷害先彙總再扣', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'infantry', zone: 'mid-l' },
      { side: 'A', unitType: 'infantry', zone: 'mid-l' },
      { side: 'B', unitType: 'infantry', zone: 'mid-l', hpTenths: 150 },
    ]);
    const result = fightOnce(world);
    // 兩個步兵合計 200 傷害；B 步兵在同一次結算中仍然出手。
    expect(ofKind(result.events, 'unitDestroyed')).toHaveLength(1);
    expect(unitById(result.world, ids[0] ?? 0)?.hpTenths).toBe(900);
  });
});

describe('1/10 點整數運算', () => {
  it('克制倍率先乘後除、無條件捨去', () => {
    // 測試用數值：步兵每秒 1.5 點，對火砲 ×3/2 → 2.25 點＝22.5 tenths → 22。
    // （先除後乘會得到 15/2×3＝21，四捨五入會得到 23。）
    const content: ContentBundle = {
      ...cp1Content,
      units: {
        ...cp1Content.units,
        units: cp1Content.units.units.map((unit) =>
          unit.id === 'infantry' ? { ...unit, damagePerSecondTenths: 15 } : unit,
        ),
      },
    };
    const { world, ids } = setup(
      [
        { side: 'A', unitType: 'infantry', zone: 'mid-l' },
        { side: 'B', unitType: 'artillery', zone: 'mid-l' },
      ],
      content,
    );
    const after = fightOnce(world).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(800 - 22);
    expect(unitById(after, ids[0] ?? 0)?.hpTenths).toBe(1000 - 220);
  });

  it('預設數值：裝甲對步兵 270、火砲對建築 330', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'armor', zone: 'mid-l' },
      { side: 'B', unitType: 'infantry', zone: 'mid-l' },
      { side: 'A', unitType: 'artillery', zone: 'b-hq' },
    ]);
    // 前哨已毀，火砲只剩同區的 HQ 可打。
    const result = fightOnce(setStructureHp(world, 'outpost-b', 0));
    expect(unitById(result.world, ids[1] ?? 0)?.hpTenths).toBe(730);
    expect(ofKind(result.events, 'hqDamaged').map((event) => event.payload)).toEqual([
      {
        structureId: 'hq-b',
        side: 'B',
        attackerSide: 'A',
        damageTenths: 330,
        remainingHpTenths: 14670,
      },
    ]);
  });
});

describe('火砲相鄰區射擊（替身 Visibility）', () => {
  const units = [
    { side: 'A', unitType: 'artillery', zone: 'mid-l' },
    { side: 'B', unitType: 'infantry', zone: 'b-l' },
  ] as const;

  it('替身回報已確認時命中', () => {
    const { world, ids } = setup(units);
    const after = fightOnce(world, confirmedOnly([['A', ids[1] ?? 0]])).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(780);
  });

  it('替身回報未確認時不攻擊', () => {
    const { world, ids } = setup(units);
    const after = fightOnce(world, neverConfirmed).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(1000);
  });

  it('只問攻擊方自己的確認狀態', () => {
    const { world, ids } = setup(units);
    const after = fightOnce(world, confirmedOnly([['B', ids[1] ?? 0]])).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(1000);
  });

  it('不相鄰的區即使已確認也打不到；非火砲兵種不打相鄰區', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'artillery', zone: 'a-hq' },
      { side: 'A', unitType: 'infantry', zone: 'mid-l' },
      { side: 'B', unitType: 'infantry', zone: 'b-l' },
    ]);
    const after = fightOnce(world, alwaysConfirmed).world;
    expect(unitById(after, ids[2] ?? 0)?.hpTenths).toBe(1000);
  });

  it('相鄰區已確認的單位優先於同區建築', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'artillery', zone: 'b-r' },
      { side: 'B', unitType: 'infantry', zone: 'b-hq' },
    ]);
    const after = fightOnce(world, alwaysConfirmed).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(780);
    expect(structureHp(after, 'outpost-b')).toBe(4000);
  });

  it('建築位置公開：火砲不經過 Visibility 也打相鄰區的前哨', () => {
    const { world } = setup([{ side: 'A', unitType: 'artillery', zone: 'mid-r' }]);
    const after = fightOnce(world, neverConfirmed).world;
    expect(structureHp(after, 'outpost-b')).toBe(3670);
  });

  it('前哨摧毀後，火砲打相鄰區的 HQ', () => {
    const { world } = setup([{ side: 'A', unitType: 'artillery', zone: 'b-l' }]);
    const result = fightOnce(setStructureHp(world, 'outpost-b', 0), neverConfirmed);
    expect(structureHp(result.world, 'hq-b')).toBe(14670);
  });

  it('相鄰區有兩個建築時依「克制 → HP → ID」取 HP 較低的前哨', () => {
    const { world } = setup([{ side: 'A', unitType: 'artillery', zone: 'b-l' }]);
    const after = fightOnce(world, neverConfirmed).world;
    expect(structureHp(after, 'outpost-b')).toBe(3670);
    expect(structureHp(after, 'hq-b')).toBe(15000);
  });

  it('射程內有敵方單位時先打單位，不打相鄰區的建築', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'artillery', zone: 'mid-r' },
      { side: 'B', unitType: 'infantry', zone: 'mid-r' },
    ]);
    const after = fightOnce(world, neverConfirmed).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBeLessThan(1000);
    expect(structureHp(after, 'outpost-b')).toBe(4000);
  });

  it('相鄰區未確認的單位不在射程內，火砲改打相鄰區的建築', () => {
    const { world, ids } = setup([
      { side: 'A', unitType: 'artillery', zone: 'mid-r' },
      { side: 'B', unitType: 'infantry', zone: 'b-r' },
    ]);
    const after = fightOnce(world, neverConfirmed).world;
    expect(unitById(after, ids[1] ?? 0)?.hpTenths).toBe(1000);
    expect(structureHp(after, 'outpost-b')).toBe(3670);
  });

  it('非火砲兵種不打相鄰區的建築', () => {
    const { world } = setup([{ side: 'A', unitType: 'infantry', zone: 'mid-r' }]);
    const after = fightOnce(world, neverConfirmed).world;
    expect(structureHp(after, 'outpost-b')).toBe(4000);
  });
});
