import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { buildPlayerView, createVisibility } from './intel';
import { command, placeUnit } from './test-helpers';
import { deriveMatchStats } from './stats';
import { step } from './step';
import { createWorld, type WorldState } from './world';

describe('情報層', () => {
  it('掃描相鄰敵軍後提供已確認視圖，不暴露真實 ID', () => {
    let world = createWorld(cp1Content, 1);
    world = placeUnit(world, { side: 'A', unitType: 'artillery', zone: 'mid-l' }).world;
    const enemy = placeUnit(world, { side: 'B', unitType: 'infantry', zone: 'b-l' });
    world = enemy.world;
    world = step(
      world,
      [command(1, 'A', 1, { kind: 'scan', payload: { zone: 'b-l' } })],
      createVisibility,
    ).world;
    const view = buildPlayerView(world, 'A');
    expect(view.enemyUnits).toHaveLength(1);
    expect(view.enemyUnits[0]).toMatchObject({ unitType: 'infantry', zone: 'b-l', hpPercent: 100 });
    expect(view.enemyUnits[0]?.markerId).not.toBe(enemy.entityId);
    expect(view.supply).toBe(100);
  });
});

it.each([
  [1, 'small'],
  [2, 'small'],
  [3, 'medium'],
  [5, 'medium'],
  [6, 'large'],
] as const)('接觸群 %i 個為 %s', (count, size) => {
  let world = placeUnit(createWorld(cp1Content, 1), {
    side: 'A',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  for (let i = 0; i < count; i++)
    world = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'b-l' }).world;
  world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').contacts.map((c) => c.size)).toEqual([size]);
});

it('真假接觸並列，消失再出現更換接觸 ID', () => {
  let world = placeUnit(createWorld(cp1Content, 2), {
    side: 'A',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  world = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'b-l' }).world;
  world = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-l' } })],
    createVisibility,
  ).world;
  const before = buildPlayerView(world, 'A').contacts;
  expect(before.map((c) => c.size).sort()).toEqual(['medium', 'small']);
  const real = before.find((c) => c.size === 'small');
  expect(real).toBeDefined();
  world = { ...world, units: world.units.filter((u) => u.side !== 'B') };
  world = step(world, [], createVisibility).world;
  world = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'b-l' }).world;
  world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').contacts.find((c) => c.size === 'small')?.contactId).not.toBe(
    real?.contactId,
  );
});

it('已確認敵軍退到相鄰區時接觸優先，不顯示最後已知標記', () => {
  let world = placeUnit(createWorld(cp1Content, 3), {
    side: 'A',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  world = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'mid-l' }).world;
  world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').enemyUnits).toHaveLength(1);
  world = { ...world, units: world.units.map((u) => (u.side === 'B' ? { ...u, zone: 'b-l' } : u)) };
  world = step(world, [], createVisibility).world;
  const view = buildPlayerView(world, 'A');
  expect(view.enemyUnits).toHaveLength(0);
  expect(view.contacts).toHaveLength(1);
  expect(view.lastKnown).toHaveLength(0);
});

it('只有掃描方看到無實體，放置方無法得知識破；20 tick 後消失', () => {
  let world = createWorld(cp1Content, 4);
  world = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  const own = buildPlayerView(world, 'B').ownDecoys;
  world = step(
    world,
    [command(2, 'A', 1, { kind: 'scan', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  expect(buildPlayerView(world, 'A').contacts[0]?.scanVerdict).toBe('noEntity');
  expect(buildPlayerView(world, 'B').ownDecoys).toEqual(own);
  for (let i = 0; i < 20; i++) world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(0);
  expect(buildPlayerView(world, 'B').ownDecoys).toEqual(own);
});

it('相鄰火砲只攻擊經偵察或掃描確認的敵軍', () => {
  let world = placeUnit(createWorld(cp1Content, 5), {
    side: 'A',
    unitType: 'artillery',
    zone: 'mid-l',
  }).world;
  const placed = placeUnit(world, { side: 'B', unitType: 'infantry', zone: 'b-l' });
  world = placed.world;
  for (let i = 0; i < 10; i++) world = step(world, [], createVisibility).world;
  expect(world.units.find((u) => u.entityId === placed.entityId)?.hpTenths).toBe(1000);
  world = step(
    world,
    [command(11, 'A', 1, { kind: 'scan', payload: { zone: 'b-l' } })],
    createVisibility,
  ).world;
  for (let i = 0; i < 9; i++) world = step(world, [], createVisibility).world;
  expect(world.units.find((u) => u.entityId === placed.entityId)?.hpTenths).toBe(780);
});

it('對手占領進度僅在區域可見時提供；曾見區不會消失', () => {
  let world = placeUnit(createWorld(cp1Content, 6), {
    side: 'B',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  world = step(world, [], createVisibility).world;
  expect(
    buildPlayerView(world, 'A').supplyNodes.find((n) => n.zone === 'mid-l')?.capture,
  ).toBeNull();
  world = step(
    world,
    [command(2, 'A', 1, { kind: 'scan', payload: { zone: 'mid-l' } })],
    createVisibility,
  ).world;
  expect(
    buildPlayerView(world, 'A').supplyNodes.find((n) => n.zone === 'mid-l')?.capture?.side,
  ).toBe('B');
  for (let i = 0; i < 100; i++) world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').seenZones).toContain('mid-l');
});

it('50 種種子每 tick 不暴露隱藏敵軍的 ID、兵種或 HP', () => {
  for (let seed = 1; seed <= 50; seed++) {
    let world = placeUnit(createWorld(cp1Content, seed), {
      side: 'A',
      unitType: 'infantry',
      zone: 'a-hq',
    }).world;
    const hidden = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'b-l', hpTenths: 1234 });
    world = hidden.world;
    for (let tick = 1; tick <= 40; tick++) {
      const cmds =
        tick === (seed % 20) + 1
          ? [command(tick, 'A', 1, { kind: 'scan', payload: { zone: 'mid-r' } })]
          : [];
      world = step(world, cmds, createVisibility).world;
      const view = buildPlayerView(world, 'A');
      expect(createVisibility(world).isConfirmed('A', hidden.entityId)).toBe(false);
      expect(view.enemyUnits).toEqual([]);
      expect(
        JSON.stringify({
          enemyUnits: view.enemyUnits,
          contacts: view.contacts,
          lastKnown: view.lastKnown,
        }),
      ).not.toContain('armor');
      expect(
        JSON.stringify({
          enemyUnits: view.enemyUnits,
          contacts: view.contacts,
          lastKnown: view.lastKnown,
        }),
      ).not.toContain('1234');
      expect(view.contacts.every((c) => (c.contactId as unknown) !== hidden.entityId)).toBe(true);
      expect(view.lastKnown.every((m) => (m.markerId as unknown) !== hidden.entityId)).toBe(true);
    }
  }
});

function decoyScenario() {
  let world = placeUnit(createWorld(cp1Content, 7), {
    side: 'A',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  world = step(
    world,
    [command(1, 'B', 1, { kind: 'scan', payload: { zone: 'mid-l' } })],
    createVisibility,
  ).world;
  world = step(
    world,
    [command(2, 'B', 2, { kind: 'decoy', payload: { zone: 'mid-l' } })],
    createVisibility,
  ).world;
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(1);
  const baseline: WorldState = { ...world, intel: { ...world.intel, decoys: [] } };
  let withDecoy = world;
  let withoutDecoy = baseline;
  const events = [];
  for (let i = 0; i < 120; i++) {
    const actual = step(withDecoy, [], createVisibility);
    withDecoy = actual.world;
    events.push(...actual.events);
    withoutDecoy = step(withoutDecoy, [], createVisibility).world;
  }
  return { withDecoy, withoutDecoy, events };
}
it('誘餌零傷害', () => {
  const { withDecoy, withoutDecoy } = decoyScenario();
  expect(withDecoy.structures).toEqual(withoutDecoy.structures);
  expect(withDecoy.units).toEqual(withoutDecoy.units);
  expect(withDecoy.units[0]?.hpTenths).toBe(1000);
});
it('誘餌零占點', () => {
  const { withDecoy, withoutDecoy } = decoyScenario();
  expect(withDecoy.nodes).toEqual(withoutDecoy.nodes);
  expect(withDecoy.nodes.find((n) => n.zone === 'mid-l')?.owner).toBe('A');
});
it('誘餌零擊毀計數', () => {
  const { events } = decoyScenario();
  expect(deriveMatchStats(events).sides.A.kills).toEqual({});
  expect(deriveMatchStats(events).sides.B.kills).toEqual({});
});
it('誘餌零補給', () => {
  const { withDecoy, withoutDecoy, events } = decoyScenario();
  expect(withDecoy.sides.A.supply).toBe(withoutDecoy.sides.A.supply);
  expect(withDecoy.sides.B.supply).toBe(withoutDecoy.sides.B.supply);
  expect(deriveMatchStats(events).sides.A.bonusSupply).toBe(0);
});

it('冷卻、費用、上限與曾見區按內容規則拒絕', () => {
  const world = createWorld(cp1Content, 8);
  let result = step(
    world,
    [command(1, 'A', 1, { kind: 'decoy', payload: { zone: 'b-hq' } })],
    createVisibility,
  );
  expect(result.events.find((e) => e.kind === 'commandRejected')?.payload).toMatchObject({
    reason: 'zoneNeverSeen',
  });
  result = step(
    result.world,
    [
      command(2, 'A', 2, { kind: 'decoy', payload: { zone: 'a-l' } }),
      command(2, 'A', 3, { kind: 'decoy', payload: { zone: 'a-l' } }),
    ],
    createVisibility,
  );
  expect(result.world.sides.A.supply).toBe(105);
  expect(result.events.find((e) => e.kind === 'commandRejected')?.payload).toMatchObject({
    reason: 'onCooldown',
  });
});

it.each([
  { seed: 11, commands: [] },
  { seed: 12, commands: [command(1, 'A', 1, { kind: 'scan', payload: { zone: 'mid-l' } })] },
  {
    seed: 13,
    commands: [
      command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } }),
      command(2, 'A', 1, { kind: 'scan', payload: { zone: 'b-r' } }),
    ],
  },
])('種子與指令的 PlayerView fixture $seed', async ({ seed, commands }) => {
  const { runReplay } = await import('./replay');
  const result = runReplay(
    cp1Content,
    { rulesVersion: cp1Content.rules.rulesVersion, seed, commands },
    createVisibility,
    { untilTick: 2 },
  );
  expect({ seed, commands, view: buildPlayerView(result.world, 'A') }).toMatchSnapshot();
});

it('50 種種子的雙方視圖逐 tick 只含實際確認的敵軍屬性', async () => {
  const { rng } = await import('./test-helpers');
  for (let seed = 1; seed <= 50; seed++) {
    const random = rng(seed);
    let world = createWorld(cp1Content, seed);
    const zones = cp1Content.map.zones.map((z) => z.id);
    const kinds = cp1Content.units.units.map((u) => u.id);
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? 'A' : 'B';
      const zone = zones[Math.floor(random() * zones.length)] ?? '';
      const unitType = kinds[Math.floor(random() * kinds.length)] ?? '';
      world = placeUnit(world, {
        side,
        zone,
        unitType,
        hpTenths: 100 + Math.floor(random() * 300),
      }).world;
    }
    for (let tick = 1; tick <= 60 && !world.outcome; tick++) {
      const commands =
        tick === 1
          ? [
              command(1, 'A', 1, {
                kind: 'scan',
                payload: { zone: zones[seed % zones.length] ?? '' },
              }),
            ]
          : [];
      world = step(world, commands, createVisibility).world;
      const visibility = createVisibility(world);
      for (const side of ['A', 'B'] as const) {
        const view = buildPlayerView(world, side);
        const confirmed = world.units.filter(
          (u) => u.side !== side && visibility.isConfirmed(side, u.entityId),
        );
        const altered: WorldState = {
          ...world,
          units: world.units.map((u) =>
            u.side !== side && !visibility.isConfirmed(side, u.entityId)
              ? { ...u, unitType: u.unitType === 'armor' ? 'infantry' : 'armor', hpTenths: 777 }
              : u,
          ),
        };
        expect(buildPlayerView(altered, side)).toEqual(view);
        const actual = view.enemyUnits.map((u) => `${u.zone}:${u.unitType}:${u.hpPercent}`).sort();
        const expected = confirmed
          .map(
            (u) =>
              `${u.zone}:${u.unitType}:${Math.floor((u.hpTenths * 100) / (cp1Content.units.units.find((d) => d.id === u.unitType)?.hpTenths ?? 1))}`,
          )
          .sort();
        expect(actual).toEqual(expected);
        for (const contact of view.contacts)
          expect(Object.keys(contact).sort()).toEqual(['contactId', 'scanVerdict', 'size', 'zone']);
        for (const marker of view.lastKnown)
          expect(Object.keys(marker).sort()).toEqual(['lastSeenTick', 'markerId', 'zone']);
        const ids = world.units.filter((u) => u.side !== side).map((u) => u.entityId);
        for (const marker of [...view.enemyUnits, ...view.lastKnown]) {
          expect(typeof marker.markerId).toBe('string');
          expect(ids).not.toContain(marker.markerId);
        }
      }
    }
  }
});

it('偵察視野可供火砲射擊，相鄰建築在真實 Visibility 下仍可被攻擊', () => {
  let world = placeUnit(createWorld(cp1Content, 14), {
    side: 'A',
    unitType: 'artillery',
    zone: 'mid-l',
  }).world;
  world = placeUnit(world, { side: 'A', unitType: 'recon', zone: 'mid-l' }).world;
  const enemy = placeUnit(world, { side: 'B', unitType: 'infantry', zone: 'b-l' });
  world = enemy.world;
  for (let i = 0; i < 10; i++) world = step(world, [], createVisibility).world;
  expect(world.units.find((u) => u.entityId === enemy.entityId)?.hpTenths).toBe(780);
  let building = placeUnit(createWorld(cp1Content, 15), {
    side: 'A',
    unitType: 'artillery',
    zone: 'mid-r',
  }).world;
  for (let i = 0; i < 10; i++) building = step(building, [], createVisibility).world;
  expect(building.structures.find((s) => s.structureId === 'outpost-b')?.hpTenths).toBe(3670);
});

it('過期誘餌不會被之後的掃描再次識破', () => {
  let world = createWorld(cp1Content, 16);
  world = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  for (let i = 0; i < 400; i++) world = step(world, [], createVisibility).world;
  const result = step(
    world,
    [command(402, 'A', 1, { kind: 'scan', payload: { zone: 'b-r' } })],
    createVisibility,
  );
  expect(result.events.filter((e) => e.kind === 'decoyExposed')).toHaveLength(0);
  expect(result.events.find((e) => e.kind === 'scanResolved')?.payload).toMatchObject({
    decoysExposed: 0,
  });
});

it('最後已知位置會淡出，重新確認或掃描原區會清除', () => {
  let world = placeUnit(createWorld(cp1Content, 17), {
    side: 'A',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
  world = placeUnit(world, { side: 'B', unitType: 'armor', zone: 'mid-l' }).world;
  world = step(world, [], createVisibility).world;
  world = {
    ...world,
    units: world.units.map((u) => (u.side === 'B' ? { ...u, zone: 'b-hq' } : u)),
  };
  world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').lastKnown).toHaveLength(1);
  const scanned = step(
    world,
    [command(3, 'A', 1, { kind: 'scan', payload: { zone: 'mid-l' } })],
    createVisibility,
  ).world;
  expect(buildPlayerView(scanned, 'A').lastKnown).toHaveLength(0);
  for (let i = 0; i < 300; i++) world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').lastKnown).toHaveLength(0);
});

it('誘餌上限與補給不足各自拒絕，無重複事件', () => {
  const content = {
    ...cp1Content,
    intel: { ...cp1Content.intel, decoy: { ...cp1Content.intel.decoy, cooldownTicks: 1 } },
  };
  let world = createWorld(content, 18);
  world = step(
    world,
    [command(1, 'A', 1, { kind: 'decoy', payload: { zone: 'a-l' } })],
    createVisibility,
  ).world;
  world = step(
    world,
    [command(2, 'A', 2, { kind: 'decoy', payload: { zone: 'a-l' } })],
    createVisibility,
  ).world;
  const limited = step(
    world,
    [command(3, 'A', 3, { kind: 'decoy', payload: { zone: 'a-l' } })],
    createVisibility,
  );
  expect(limited.events.find((e) => e.kind === 'commandRejected')?.payload).toMatchObject({
    reason: 'decoyLimit',
  });
  world = {
    ...limited.world,
    sides: { ...limited.world.sides, A: { ...limited.world.sides.A, supply: 0 } },
  };
  const poor = step(
    world,
    [command(4, 'A', 4, { kind: 'scan', payload: { zone: 'a-l' } })],
    createVisibility,
  );
  expect(poor.events.find((e) => e.kind === 'commandRejected')?.payload).toMatchObject({
    reason: 'insufficientSupply',
  });
  for (let i = 0; i < 397; i++) world = step(world, [], createVisibility).world;
  const expired = step(world, [], createVisibility);
  expect(expired.events.filter((e) => e.kind === 'decoyExpired')).toHaveLength(1);
  expect(expired.events.filter((e) => e.kind === 'contactCleared')).toHaveLength(1);
});

it('自然到期前一 tick 識破，掃描方仍看到完整 20 tick 的無實體提示', () => {
  let world = createWorld(cp1Content, 19);
  world = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  for (let i = 0; i < 398; i++) world = step(world, [], createVisibility).world;
  world = step(
    world,
    [command(400, 'A', 1, { kind: 'scan', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  for (let i = 0; i < 19; i++) world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').contacts[0]?.scanVerdict).toBe('noEntity');
  expect(buildPlayerView(world, 'B').ownDecoys).toHaveLength(0);
  world = step(world, [], createVisibility).world;
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(0);
});

it('真實 Visibility：火砲選建築不優先同區，先打 HP 較低的相鄰前哨', () => {
  let world = placeUnit(createWorld(cp1Content, 20), {
    side: 'A',
    unitType: 'artillery',
    zone: 'b-hq',
  }).world;
  for (let i = 0; i < 10; i++) world = step(world, [], createVisibility).world;
  expect(world.structures.find((structure) => structure.structureId === 'hq-b')?.hpTenths).toBe(
    15000,
  );
  expect(
    world.structures.find((structure) => structure.structureId === 'outpost-b')?.hpTenths,
  ).toBe(3670);
});
