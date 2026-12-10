import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp1Content } from '@frontline-signal/content';
import {
  COMMAND_KINDS,
  GAME_EVENT_KINDS,
  mockFinishedPlayerView,
  mockPlayerView,
} from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';

// 契約與 docs/checkpoints/cp1-intel-greybox.md 對齊，並檢查地圖只存在於資料表。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const spec = readFileSync(join(rootDir, 'docs/checkpoints/cp1-intel-greybox.md'), 'utf8');

function section(heading: string): string {
  const start = spec.indexOf(heading);
  if (start < 0) throw new Error(`找不到章節：${heading}`);
  const rest = spec.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

describe('契約對齊 cp1-intel-greybox', () => {
  it('§4.6 表格的每個事件都在 GAME_EVENT_KINDS，反之亦然', () => {
    const names = section('### 4.6')
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`([A-Za-z]+)`/g)])
      .map((match) => match[1]);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(GAME_EVENT_KINDS)).toEqual(new Set(names));
  });

  it('§4.4 的指令（暫停／恢復除外）就是 COMMAND_KINDS', () => {
    const line = section('### 4.4')
      .split('\n')
      .find((text) => text.startsWith('- 指令：'));
    const names = [...(line ?? '').matchAll(/`([a-z]+)(\([^)]*\))?`/g)]
      .map((match) => match[1])
      .filter((name) => name !== 'pause' && name !== 'resume');
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(COMMAND_KINDS)).toEqual(new Set(names));
  });
});

describe('mock PlayerView 與內容一致', () => {
  const { map, units, intel, rules } = cp1Content;
  const zoneIds = new Set(map.zones.map((zone) => zone.id));
  const unitIds = new Set(units.units.map((unit) => unit.id));
  const sizeIds = new Set(intel.contactSizes.map((size) => size.id));
  const nodes = new Map(map.supplyNodes.map((node) => [node.id, node.zone]));
  const structures = new Map(map.structures.map((structure) => [structure.id, structure]));

  it.each([
    ['進行中', mockPlayerView],
    ['終局', mockFinishedPlayerView],
  ] as const)('%s', (_name, view) => {
    expect(view.rulesVersion).toBe(rules.rulesVersion);
    const zones = [
      ...view.ownUnits.flatMap((unit) => [
        unit.zone,
        ...(unit.movement ? [unit.movement.nextZone, unit.movement.destination] : []),
      ]),
      ...view.enemyUnits.map((enemy) => enemy.zone),
      ...view.contacts.map((contact) => contact.zone),
      ...view.lastKnown.map((marker) => marker.zone),
      ...view.ownDecoys.map((decoy) => decoy.zone),
      ...view.intel.scan.active.map((scan) => scan.zone),
      ...(view.outcome?.decoyRecords.map((record) => record.zone) ?? []),
      ...view.seenZones,
    ];
    for (const zone of zones) expect(zoneIds).toContain(zone);
    // 己方單位所在的區、自己放的假接觸都必須落在見過的區裡（§4.3）。
    expect(new Set(view.seenZones).size).toBe(view.seenZones.length);
    for (const zone of [
      ...view.ownUnits.map((unit) => unit.zone),
      ...view.ownDecoys.map((decoy) => decoy.zone),
      ...(view.outcome?.decoyRecords
        .filter((record) => record.ownerSide === view.side)
        .map((record) => record.zone) ?? []),
    ]) {
      expect(view.seenZones).toContain(zone);
    }
    for (const unit of [...view.ownUnits, ...view.enemyUnits, ...view.productionQueue]) {
      expect(unitIds).toContain(unit.unitType);
    }
    for (const contact of view.contacts) expect(sizeIds).toContain(contact.size);
    for (const node of view.supplyNodes) expect(nodes.get(node.nodeId)).toBe(node.zone);
    expect(view.supplyNodes).toHaveLength(map.supplyNodes.length);
    expect(view.structures).toHaveLength(map.structures.length);
    for (const structure of view.structures) {
      expect(structures.get(structure.structureId)).toEqual({
        id: structure.structureId,
        type: structure.structureType,
        side: structure.side,
        zone: structure.zone,
      });
    }
    expect(view.population.cap).toBe(rules.populationCap);
    expect(view.intel.decoy.maxActive).toBe(intel.decoy.maxActive);
  });
});

describe('地圖不寫死在程式裡', () => {
  const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
  const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage', 'mocks']);

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir)
      .sort()
      .flatMap((entry) => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) return IGNORED_DIRS.has(entry) ? [] : sourceFiles(path);
        return SOURCE.test(entry) && !/\.test\.[a-z]+$/.test(entry) ? [path] : [];
      });
  }

  const files = ['packages', 'apps'].flatMap((top) =>
    readdirSync(join(rootDir, top)).flatMap((name) => {
      const src = join(rootDir, top, name, 'src');
      try {
        return statSync(src).isDirectory() ? sourceFiles(src) : [];
      } catch {
        return [];
      }
    }),
  );
  const mapIds = [
    ...cp1Content.map.zones.map((zone) => zone.id),
    ...cp1Content.map.supplyNodes.map((node) => node.id),
    ...cp1Content.map.structures.map((structure) => structure.id),
  ];

  it('有掃描到程式檔', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((file) => [relative(rootDir, file), file]))(
    '%s 沒有地圖 ID 字面值',
    (_name, file) => {
      const code = readFileSync(file, 'utf8');
      const found = mapIds.filter((id) => new RegExp(`['"\`]${id}['"\`]`).test(code));
      expect(found).toEqual([]);
    },
  );
});
