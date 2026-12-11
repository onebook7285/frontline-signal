import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { buildPlayerView, createVisibility } from './intel';
import { command, placeUnit, randomIntelCommands, rng } from './test-helpers';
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
  expect(buildPlayerView(world, 'B').ownDecoys).toHaveLength(1);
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
  let world = placeUnit(createWorld(content, 18), {
    side: 'B',
    unitType: 'infantry',
    zone: 'mid-l',
  }).world;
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

it('假接觸僅在相鄰且未確認時顯示，進出視野的事件反映實際顯示', () => {
  let world = placeUnit(createWorld(cp1Content, 21), {
    side: 'A',
    unitType: 'infantry',
    zone: 'a-r',
  }).world;
  const id = world.units[0]?.entityId;
  if (id === undefined) throw new Error('missing unit');
  let result = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  );
  world = result.world;
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(0);
  expect(
    result.events.filter((e) => e.kind === 'contactAppeared' && e.payload.isDecoy),
  ).toHaveLength(0);
  result = step(
    world,
    [
      command(2, 'A', 1, {
        kind: 'move',
        payload: { entityIds: [id as import('./contracts').EntityId<'A'>], zone: 'mid-r' },
      }),
    ],
    createVisibility,
  );
  world = result.world;
  while (world.units[0]?.zone !== 'mid-r') {
    result = step(world, [], createVisibility);
    world = result.world;
  }
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(1);
  const firstId = buildPlayerView(world, 'A').contacts[0]?.contactId;
  expect(
    result.events.filter((e) => e.kind === 'contactAppeared' && e.payload.isDecoy),
  ).toHaveLength(1);
  const next = world.tick + 1;
  result = step(
    world,
    [
      command(next, 'A', 2, {
        kind: 'move',
        payload: { entityIds: [id as import('./contracts').EntityId<'A'>], zone: 'a-r' },
      }),
    ],
    createVisibility,
  );
  world = result.world;
  while (world.units[0]?.zone !== 'a-r') {
    result = step(world, [], createVisibility);
    world = result.world;
  }
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(0);
  expect(
    result.events.filter((e) => e.kind === 'contactCleared' && e.payload.isDecoy),
  ).toHaveLength(1);
  const scanned = step(
    world,
    [command(world.tick + 1, 'A', 3, { kind: 'scan', payload: { zone: 'b-r' } })],
    createVisibility,
  );
  const appeared = scanned.events.find((e) => e.kind === 'contactAppeared' && e.payload.isDecoy);
  const exposed = scanned.events.find((e) => e.kind === 'decoyExposed');
  if (appeared?.kind !== 'contactAppeared' || exposed?.kind !== 'decoyExposed')
    throw new Error('missing decoy events');
  expect(appeared.payload.contactId).toBe(exposed.payload.contactId);
  expect(appeared.payload.contactId).not.toBe(firstId);
  expect(buildPlayerView(scanned.world, 'A').contacts[0]?.scanVerdict).toBe('noEntity');
  const again = world.tick + 1;
  result = step(
    world,
    [
      command(again, 'A', 3, {
        kind: 'move',
        payload: { entityIds: [id as import('./contracts').EntityId<'A'>], zone: 'mid-r' },
      }),
    ],
    createVisibility,
  );
  world = result.world;
  while (world.units[0]?.zone !== 'mid-r') {
    result = step(world, [], createVisibility);
    world = result.world;
  }
  expect(buildPlayerView(world, 'A').contacts[0]?.contactId).not.toBe(firstId);
  expect(
    result.events.filter((e) => e.kind === 'contactAppeared' && e.payload.isDecoy),
  ).toHaveLength(1);
});

it.each(['infantry', 'recon'])('假接觸在己方 %s 已確認的區域不顯示或發接觸事件', (type) => {
  let world = placeUnit(createWorld(cp1Content, 22), {
    side: 'A',
    unitType: type,
    zone: type === 'recon' ? 'mid-r' : 'b-r',
  }).world;
  const result = step(
    world,
    [command(1, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  );
  world = result.world;
  expect(buildPlayerView(world, 'A').contacts).toHaveLength(0);
  expect(
    result.events.filter((e) => e.kind === 'contactAppeared' && e.payload.isDecoy),
  ).toHaveLength(0);
});

it('50 種子隨機指令逐 tick 保護雙方情報，跑滿 1500 tick 或直到終局', () => {
  const totals: Record<string, number> = {};
  const bump = (key: string) => {
    totals[key] = (totals[key] ?? 0) + 1;
  };
  const links = cp1Content.map.links;
  for (let seed = 1; seed <= 50; seed++) {
    let world = createWorld(cp1Content, seed);
    const random = rng(seed);
    const seqs = { A: 0, B: 0 };
    while (world.tick < 1500 && !world.outcome) {
      const result = step(world, randomIntelCommands(world, random, seqs), createVisibility);
      world = result.world;
      for (const event of result.events) {
        if (event.kind === 'commandAccepted') bump(event.payload.command.kind);
        if (
          event.kind === 'unitMoved' ||
          event.kind === 'unitSpawned' ||
          event.kind === 'unitDestroyed' ||
          event.kind === 'decoyExpired'
        )
          bump(event.kind);
      }
      const visibility = createVisibility(world);
      for (const side of ['A', 'B'] as const) {
        const view = buildPlayerView(world, side);
        const own = world.units.filter((u) => u.side === side);
        const visible = new Set(own.map((u) => u.zone));
        const adjacent = new Set<string>();
        for (const u of own) {
          const neighbors = links.flatMap((l) =>
            l.from === u.zone ? [l.to] : l.to === u.zone ? [l.from] : [],
          );
          for (const zone of neighbors) adjacent.add(zone);
          if (
            cp1Content.units.units.find((d) => d.id === u.unitType)?.vision ===
            'sameAndAdjacentZones'
          )
            for (const zone of neighbors) visible.add(zone);
        }
        for (const scan of world.intel.sides[side].scans)
          if (world.tick < scan.endsAtTick) visible.add(scan.zone);
        const confirmed = world.units.filter((u) => u.side !== side && visible.has(u.zone));
        const expected = confirmed
          .map(
            (u) =>
              `${u.zone}:${u.unitType}:${Math.floor((100 * u.hpTenths) / (cp1Content.units.units.find((d) => d.id === u.unitType)?.hpTenths ?? 1))}`,
          )
          .sort();
        const actual = view.enemyUnits.map((u) => `${u.zone}:${u.unitType}:${u.hpPercent}`).sort();
        const context = `seed ${seed}, tick ${world.tick}, side ${side}`;
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw new Error(`confirmed enemy mismatch: ${context}`);
        for (const enemy of world.units.filter((u) => u.side !== side)) {
          if (visibility.isConfirmed(side, enemy.entityId) !== visible.has(enemy.zone))
            throw new Error(`visibility mismatch: ${context}`);
        }
        const altered: WorldState = {
          ...world,
          units: world.units.map((u) =>
            u.side !== side && !visible.has(u.zone)
              ? {
                  ...u,
                  entityId: (u.entityId + 1000000) as typeof u.entityId,
                  unitType: u.unitType === 'armor' ? 'infantry' : 'armor',
                  hpTenths: 777,
                }
              : u,
          ),
        };
        if (JSON.stringify(buildPlayerView(altered, side)) !== JSON.stringify(view))
          throw new Error(`hidden unit leaked: ${context}`);
        for (const c of view.contacts) {
          if (c.scanVerdict === 'noEntity') continue;
          if (!adjacent.has(c.zone) || visible.has(c.zone))
            throw new Error(`invalid contact zone ${c.zone}: ${context}`);
          const real = world.intel.sides[side].contacts.some((x) => x.contactId === c.contactId);
          const fake = world.intel.decoys.some(
            (x) => x.owner !== side && x.contactId === c.contactId && x.shown,
          );
          if (!real && !fake) throw new Error(`unknown contact: ${context}`);
          bump(real ? 'realContact' : 'decoyContact');
        }
      }
    }
    expect(world.tick >= 1500 || world.outcome !== null).toBe(true);
  }
  for (const key of [
    'produce',
    'move',
    'hold',
    'retreat',
    'scan',
    'decoy',
    'unitSpawned',
    'unitMoved',
    'unitDestroyed',
    'decoyExpired',
    'realContact',
    'decoyContact',
  ])
    expect(totals[key], key).toBeGreaterThan(0);
}, 120000);

it('掃描有效時放下誘餌會識破，無論單位相鄰與否均顯示無實體並發事件', () => {
  let world = step(
    createWorld(cp1Content, 23),
    [command(1, 'A', 1, { kind: 'scan', payload: { zone: 'b-r' } })],
    createVisibility,
  ).world;
  const result = step(
    world,
    [command(2, 'B', 1, { kind: 'decoy', payload: { zone: 'b-r' } })],
    createVisibility,
  );
  world = result.world;
  expect(buildPlayerView(world, 'A').contacts.map((c) => c.scanVerdict)).toEqual(['noEntity']);
  expect(
    result.events.filter((e) => e.kind === 'contactAppeared' && e.payload.isDecoy),
  ).toHaveLength(1);
  expect(result.events.filter((e) => e.kind === 'decoyExposed')).toHaveLength(1);
});
