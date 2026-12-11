import { describe, expect, it } from 'vitest';
import {
  CONTENT_SCHEMA,
  SUPPORTED_SCHEMA_KEYWORDS,
  assertSupportedSchemas,
  contentSchemas,
  cp1Content,
  formatContentErrors,
  validateAgainstSchema,
  validateContent,
  type ContentBundle,
  type ContentErrorCode,
} from './index';

/** 取陣列元素；不存在時丟出例外（測試資料寫錯時讓測試直接失敗）。 */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`測試資料沒有第 ${index} 筆`);
  return item;
}

type Mutable<T> = T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;

/** 複製 CP1 內容、套用一個改動，回傳驗證結果。 */
function validateWith(change: (content: Mutable<ContentBundle>) => void) {
  const copy = JSON.parse(JSON.stringify(cp1Content)) as Mutable<ContentBundle>;
  change(copy);
  return validateContent(copy, contentSchemas);
}

function zoneById(c: Mutable<ContentBundle>, id: string) {
  const zone = c.map.zones.find((entry) => entry.id === id);
  if (!zone) throw new Error(`測試資料沒有區 ${id}`);
  return zone;
}

function linkBetween(c: Mutable<ContentBundle>, a: string, b: string) {
  const link = c.map.links.find(
    (entry) => (entry.from === a && entry.to === b) || (entry.from === b && entry.to === a),
  );
  if (!link) throw new Error(`測試資料沒有 ${a}–${b} 的連通`);
  return link;
}

function structureById(c: Mutable<ContentBundle>, id: string) {
  const structure = c.map.structures.find((entry) => entry.id === id);
  if (!structure) throw new Error(`測試資料沒有建築 ${id}`);
  return structure;
}

function spawnOf(c: Mutable<ContentBundle>, side: 'A' | 'B') {
  const spawn = c.map.spawns.find((entry) => entry.side === side);
  if (!spawn) throw new Error(`測試資料沒有 ${side} 方出生點`);
  return spawn;
}

function codes(change: (content: Mutable<ContentBundle>) => void): ContentErrorCode[] {
  return [...new Set(validateWith(change).map((error) => error.code))];
}

describe('CP1 內容', () => {
  it('通過 schema 與跨表檢查', () => {
    const errors = validateContent(cp1Content, contentSchemas);
    expect(errors, formatContentErrors(errors)).toEqual([]);
  });

  it('每個檔案都帶 schemaVersion 與同一個 rulesVersion', () => {
    const parts = [
      cp1Content.rules,
      cp1Content.units,
      cp1Content.map,
      cp1Content.intel,
      cp1Content.ai,
    ];
    for (const part of parts) {
      expect(part.schemaVersion).toBe(1);
      expect(part.rulesVersion).toBe(cp1Content.rules.rulesVersion);
    }
  });

  it('Crossroads-6 完全由資料表達：6 個戰場區＋2 個 HQ 區、11 條連通、2 個補給節點', () => {
    const { map } = cp1Content;
    expect(map.id).toBe('crossroads-6');
    expect(map.zones).toHaveLength(8);
    expect(map.links).toHaveLength(11);
    expect(map.supplyNodes).toHaveLength(2);
    const roles = new Map(cp1Content.units.structures.map((type) => [type.id, type.role]));
    const hqZones = map.structures
      .filter((structure) => roles.get(structure.type) === 'hq')
      .map((structure) => structure.zone);
    expect(new Set(hqZones).size).toBe(2);
    // 每個 HQ 區都與兩個區相連（左右兩翼）
    for (const zone of hqZones) {
      const degree = map.links.filter((link) => link.from === zone || link.to === zone).length;
      expect(degree).toBe(2);
    }
  });

  it('地圖宣告的對稱對應就是格位的 180° 旋轉', () => {
    const { map } = cp1Content;
    const maxCol = Math.max(...map.zones.map((zone) => zone.position.col));
    const maxRow = Math.max(...map.zones.map((zone) => zone.position.row));
    const zoneAt = new Map(
      map.zones.map((zone) => [`${zone.position.col},${zone.position.row}`, zone.id]),
    );
    for (const zone of map.zones) {
      expect(zone.mirror).toBe(
        zoneAt.get(`${maxCol - zone.position.col},${maxRow - zone.position.row}`),
      );
    }
  });
});

describe('schema 檢查', () => {
  it('schema 只用到驗證器支援的關鍵字', () => {
    expect(() => assertSupportedSchemas(contentSchemas)).not.toThrow();
  });

  it('schema 用到不支援的關鍵字時直接報錯，不會被靜默忽略', () => {
    const registry = { ...contentSchemas, 'extra.schema.json': { type: 'string', maxLength: 3 } };
    expect(() => assertSupportedSchemas(registry)).toThrow(/maxLength/);
    expect(SUPPORTED_SCHEMA_KEYWORDS).not.toContain('maxLength');
  });

  it.each<[string, (content: Mutable<ContentBundle>) => void, ContentErrorCode]>([
    ['負值', (c) => void (at(c.units.units, 0).cost = -30), 'negative-value'],
    ['小於最小值', (c) => void (c.rules.ticksPerSecond = 0), 'below-minimum'],
    [
      '移動倍率為 0（會變瞬移）',
      (c) => void (at(c.units.units, 0).moveTimeMultiplier.num = 0),
      'below-minimum',
    ],
    [
      '克制倍率為 0（傷害歸零）',
      (c) => void (at(at(c.units.units, 0).counters, 0).multiplier.num = 0),
      'below-minimum',
    ],
    ['非整數', (c) => void (c.intel.scan.cost = 2.5), 'invalid-type'],
    [
      '列舉外的值',
      (c) => void (at(c.units.units, 0).vision = 'everywhere' as 'sameZone'),
      'invalid-value',
    ],
    ['schemaVersion 不符', (c) => void (c.ai.schemaVersion = 2 as 1), 'invalid-value'],
    ['ID 格式', (c) => void (at(c.map.zones, 0).id = 'Mid L'), 'invalid-format'],
    ['缺欄位', (c) => void delete (c.map as { name?: string }).name, 'missing-field'],
    ['空陣列', (c) => void (c.units.units = []), 'too-few-items'],
  ])('%s → %s', (_name, change, expected) => {
    expect(codes(change)).toEqual([expected]);
  });

  it('未知欄位：每一層都擋', () => {
    expect(codes((c) => Object.assign(c, { extra: 1 }))).toEqual(['unknown-field']);
    expect(codes((c) => Object.assign(c.rules.income, { bonus: 1 }))).toEqual(['unknown-field']);
    expect(codes((c) => Object.assign(at(c.map.zones, 0).position, { z: 0 }))).toEqual([
      'unknown-field',
    ]);
  });

  it('`__proto__` 這類鍵也當成未知欄位，不會跳過檢查', () => {
    // JSON.parse 會把 "__proto__" 建成自有欄位；驗證器不能從原型鏈拿到 schema。
    const rules = JSON.parse(
      JSON.stringify(cp1Content.rules).replace('{', '{"__proto__":{"anything":-5},'),
    ) as unknown;
    expect(Object.keys(rules as object)).toContain('__proto__');
    expect(validateAgainstSchema(rules, 'rules.schema.json', contentSchemas)).toEqual([
      expect.objectContaining({ code: 'unknown-field', path: '/__proto__' }),
    ]);
    const bundle = JSON.parse(
      JSON.stringify(cp1Content).replace('{', '{"constructor":{},"toString":1,'),
    ) as unknown;
    expect(
      validateAgainstSchema(bundle, CONTENT_SCHEMA, contentSchemas).map((error) => error.path),
    ).toEqual(['/constructor', '/toString']);
  });

  it('錯誤帶 JSON pointer 路徑', () => {
    const [error] = validateWith((c) => void (at(c.map.links, 2).kind = 'Diagonal'));
    expect(error).toMatchObject({ code: 'invalid-format', path: '/map/links/2/kind' });
  });

  it('validateAgainstSchema 可以單獨檢查一個檔案', () => {
    expect(validateAgainstSchema(cp1Content.map, 'map.schema.json', contentSchemas)).toEqual([]);
    expect(validateAgainstSchema(cp1Content.map, CONTENT_SCHEMA, contentSchemas)).not.toEqual([]);
  });
});

describe('跨表檢查', () => {
  it.each<[string, (content: Mutable<ContentBundle>) => void, ContentErrorCode]>([
    ['重複的兵種 ID', (c) => c.units.units.push({ ...at(c.units.units, 0) }), 'duplicate-id'],
    ['重複的區 ID', (c) => c.map.zones.push({ ...at(c.map.zones, 0) }), 'duplicate-id'],
    [
      '兵種與建築類型同名',
      (c) => c.units.structures.push({ ...at(c.units.structures, 1), id: 'infantry' }),
      'duplicate-id',
    ],
    ['連到不存在的區', (c) => void (at(c.map.links, 0).to = 'nowhere'), 'missing-reference'],
    ['不存在的連通類型', (c) => void (at(c.map.links, 0).kind = 'diagonal'), 'missing-reference'],
    [
      '節點在不存在的區',
      (c) => void (at(c.map.supplyNodes, 0).zone = 'nowhere'),
      'missing-reference',
    ],
    [
      '不存在的建築類型',
      (c) => void (at(c.map.structures, 1).type = 'bunker'),
      'missing-reference',
    ],
    ['出生點在不存在的區', (c) => void (at(c.map.spawns, 0).zone = 'nowhere'), 'missing-reference'],
    [
      '克制不存在的目標',
      (c) => void (at(at(c.units.units, 0).counters, 0).targets[0] = 'cavalry'),
      'missing-reference',
    ],
    ['假接觸規模不存在', (c) => void (c.intel.decoy.displaySize = 'huge'), 'missing-reference'],
    ['自己連自己', (c) => void (at(c.map.links, 0).to = at(c.map.links, 0).from), 'self-link'],
    [
      '重複連通（反向也算）',
      (c) => c.map.links.push({ from: 'b-l', to: 'b-hq', kind: 'vertical' }),
      'duplicate-link',
    ],
    ['一方沒有出生點', (c) => void (at(c.map.spawns, 1).side = 'A'), 'invalid-map'],
    ['一方有兩座 HQ', (c) => void (at(c.map.structures, 2).side = 'A'), 'invalid-map'],
    [
      '地圖不連通',
      (c) => {
        c.map.zones.push({
          id: 'island',
          name: 'Island',
          mirror: 'island',
          position: { col: 3, row: 2 },
        });
      },
      'invalid-map',
    ],
    [
      '接觸群規模有缺口',
      (c) => void (at(c.intel.contactSizes, 1).minEntities = 4),
      'invalid-contact-sizes',
    ],
    [
      '接觸群規模中間無上限',
      (c) => void (at(c.intel.contactSizes, 0).maxEntities = null),
      'invalid-contact-sizes',
    ],
    [
      '區沒有對稱對應',
      (c) => void delete (at(c.map.zones, 0) as { mirror?: string }).mirror,
      'missing-field',
    ],
    [
      '對稱對應到不存在的區',
      (c) => void (at(c.map.zones, 0).mirror = 'nowhere'),
      'missing-reference',
    ],
    [
      '對稱對應不互逆',
      (c) => {
        zoneById(c, 'a-l').mirror = 'b-l';
        zoneById(c, 'b-r').mirror = 'a-r';
      },
      'invalid-mirror',
    ],
    [
      '對應後的連通種類不同',
      (c) => void (linkBetween(c, 'mid-l', 'a-l').kind = 'lateral'),
      'asymmetric-links',
    ],
    [
      '對應後少一條連通',
      (c) => void c.map.links.push({ from: 'a-hq', to: 'mid-l', kind: 'lateral' }),
      'asymmetric-links',
    ],
    ['補給節點不對稱', (c) => void (at(c.map.supplyNodes, 0).zone = 'a-l'), 'asymmetric-placement'],
    [
      '建築不對稱',
      (c) => void (structureById(c, 'outpost-b').zone = 'b-l'),
      'asymmetric-placement',
    ],
    ['出生點不對稱', (c) => void (spawnOf(c, 'A').zone = 'a-l'), 'asymmetric-placement'],
    ['AI 缺一個兵種的當量', (c) => void c.ai.unitEquivalents.pop(), 'incomplete-table'],
    ['AI 缺一種規模的估計', (c) => void c.ai.contactSizeEstimates.pop(), 'incomplete-table'],
    ['rulesVersion 不一致', (c) => void (c.map.rulesVersion = 'cp1-greybox.2'), 'version-mismatch'],
  ])('%s → %s', (_name, change, expected) => {
    expect(codes(change)).toEqual([expected]);
  });

  it('AI 表格重複或引用不存在的兵種', () => {
    expect(codes((c) => c.ai.productionWeights.push({ unitType: 'infantry', weight: 1 }))).toEqual([
      'duplicate-id',
    ]);
    expect(codes((c) => void (at(c.ai.productionWeights, 0).unitType = 'cavalry'))).toEqual([
      'missing-reference',
      'incomplete-table',
    ]);
  });

  it('結構有錯時不做跨表檢查', () => {
    const errors = validateWith((c) => {
      at(c.units.units, 0).cost = -1;
      at(c.map.links, 0).to = 'nowhere';
    });
    expect(errors.map((error) => error.code)).toEqual(['negative-value']);
  });
});
