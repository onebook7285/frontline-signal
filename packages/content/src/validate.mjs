// @ts-check
// 內容驗證：先以 ../schema/*.schema.json 檢查結構，結構正確才做跨表檢查（重複 ID、缺引用等）。
//
// JSON Schema 驗證器是本 repo 自帶的小型實作，只支援 SUPPORTED_SCHEMA_KEYWORDS 列出的關鍵字；
// schema 若用到其他關鍵字，assertSupportedSchemas 會直接報錯，避免關鍵字被靜默忽略。
// 本檔不碰檔案系統，瀏覽器、模擬核心與 scripts/check-schema.mjs 都能共用。

/** @typedef {import('./types').ContentBundle} ContentBundle */

/**
 * @typedef {object} ContentError
 * @property {ContentErrorCode} code
 * @property {string} path JSON pointer，例如 `/map/links/3/to`
 * @property {string} message
 */

/**
 * @typedef {'invalid-type' | 'missing-field' | 'unknown-field' | 'negative-value' | 'below-minimum'
 *   | 'invalid-value' | 'invalid-format' | 'too-few-items' | 'duplicate-id' | 'missing-reference'
 *   | 'self-link' | 'duplicate-link' | 'invalid-map' | 'invalid-contact-sizes' | 'incomplete-table'
 *   | 'version-mismatch' | 'invalid-mirror' | 'asymmetric-links' | 'asymmetric-placement'} ContentErrorCode
 */

/**
 * @typedef {{
 *   $ref?: string,
 *   type?: string | readonly string[],
 *   const?: unknown,
 *   enum?: readonly unknown[],
 *   minimum?: number,
 *   minLength?: number,
 *   pattern?: string,
 *   minItems?: number,
 *   items?: SchemaNode,
 *   properties?: Readonly<Record<string, SchemaNode>>,
 *   required?: readonly string[],
 *   additionalProperties?: boolean | SchemaNode,
 *   [keyword: string]: unknown,
 * }} SchemaNode
 */
/** @typedef {Readonly<Record<string, SchemaNode>>} SchemaRegistry 以檔名（例如 `units.schema.json`）為鍵。 */

/** 內容套組的根 schema 檔名。 */
export const CONTENT_SCHEMA = 'content.schema.json';

/** 驗證器支援的 JSON Schema 關鍵字。 */
export const SUPPORTED_SCHEMA_KEYWORDS = Object.freeze([
  '$schema',
  '$id',
  '$ref',
  '$defs',
  'title',
  'description',
  'type',
  'const',
  'enum',
  'minimum',
  'minLength',
  'pattern',
  'minItems',
  'items',
  'properties',
  'required',
  'additionalProperties',
]);

/** 可以和 `$ref` 並列的註解關鍵字（不影響驗證）。 */
const REF_SIBLINGS = new Set(['description', 'title']);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {string} type
 */
function matchesType(value, type) {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      throw new Error(`schema 使用了不支援的 type：${type}`);
  }
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
    );
  }
  return false;
}

/**
 * 只取物件自己的欄位：`obj['__proto__']` 之類的鍵不會拿到原型鏈上的東西。
 * @template T
 * @param {Readonly<Record<string, T>>} obj
 * @param {string} key
 * @returns {T | undefined}
 */
function ownValue(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** @param {string} segment */
function escapePointer(segment) {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * @param {string} ref
 * @param {string} currentFile
 * @param {SchemaRegistry} registry
 * @returns {{ schema: SchemaNode, file: string }}
 */
function resolveRef(ref, currentFile, registry) {
  const [filePart = '', pointer = ''] = ref.split('#');
  const file = filePart === '' ? currentFile : filePart;
  const root = ownValue(registry, file);
  if (!root) throw new Error(`schema $ref 找不到檔案：${ref}（來自 ${currentFile}）`);
  /** @type {unknown} */
  let node = root;
  for (const raw of pointer.split('/').slice(1)) {
    const segment = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    node = isObject(node) ? ownValue(node, segment) : undefined;
  }
  if (!isObject(node)) throw new Error(`schema $ref 無法解析：${ref}（來自 ${currentFile}）`);
  return { schema: node, file };
}

/**
 * @param {unknown} value
 * @param {SchemaNode} schema
 * @param {string} file
 * @param {string} path
 * @param {SchemaRegistry} registry
 * @param {ContentError[]} errors
 */
function validateNode(value, schema, file, path, registry, errors) {
  const at = path === '' ? '/' : path;
  /** @param {ContentErrorCode} code @param {string} message */
  const fail = (code, message) => errors.push({ code, path: at, message });

  if (typeof schema.$ref === 'string') {
    const target = resolveRef(schema.$ref, file, registry);
    validateNode(value, target.schema, target.file, path, registry, errors);
    return;
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, String(type)))) {
      fail('invalid-type', `型別應為 ${types.join(' 或 ')}`);
      return;
    }
  }

  if ('const' in schema && !deepEqual(value, schema.const)) {
    fail('invalid-value', `值應為 ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(value, option))) {
    fail(
      'invalid-value',
      `值應為 ${schema.enum.map((option) => JSON.stringify(option)).join('、')} 之一`,
    );
  }

  if (typeof value === 'number' && typeof schema.minimum === 'number' && value < schema.minimum) {
    if (value < 0) fail('negative-value', `不得為負值（${value}）`);
    else fail('below-minimum', `不得小於 ${schema.minimum}（${value}）`);
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      fail('invalid-format', `長度不得小於 ${schema.minLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
      fail('invalid-format', `格式不符 ${schema.pattern}（${JSON.stringify(value)}）`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      fail('too-few-items', `至少需要 ${schema.minItems} 筆`);
    }
    if (isObject(schema.items)) {
      const items = schema.items;
      value.forEach((item, index) =>
        validateNode(item, items, file, `${path}/${index}`, registry, errors),
      );
    }
  }

  if (isObject(value)) {
    const properties = isObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !Object.hasOwn(value, key)) {
          errors.push({
            code: 'missing-field',
            path: `${path}/${escapePointer(key)}`,
            message: `缺少必要欄位 ${key}`,
          });
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}/${escapePointer(key)}`;
      const childSchema = ownValue(properties, key);
      if (isObject(childSchema)) {
        validateNode(child, childSchema, file, childPath, registry, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ code: 'unknown-field', path: childPath, message: `未知欄位 ${key}` });
      } else if (isObject(schema.additionalProperties)) {
        validateNode(child, schema.additionalProperties, file, childPath, registry, errors);
      }
    }
  }
}

/**
 * 以 registry 裡的 schema 檢查 value 的結構。
 * @param {unknown} value
 * @param {string} schemaFile
 * @param {SchemaRegistry} registry
 * @returns {ContentError[]}
 */
export function validateAgainstSchema(value, schemaFile, registry) {
  const schema = ownValue(registry, schemaFile);
  if (!schema) throw new Error(`找不到 schema：${schemaFile}`);
  /** @type {ContentError[]} */
  const errors = [];
  validateNode(value, schema, schemaFile, '', registry, errors);
  return errors;
}

/**
 * 確認 registry 裡的 schema 只用到驗證器支援的關鍵字；不符時丟出例外（這是 schema 本身的錯）。
 * @param {SchemaRegistry} registry
 */
export function assertSupportedSchemas(registry) {
  const supported = new Set(SUPPORTED_SCHEMA_KEYWORDS);
  /** @type {string[]} */
  const problems = [];

  /** @param {unknown} node @param {string} where */
  const visit = (node, where) => {
    if (!isObject(node)) return;
    for (const key of Object.keys(node)) {
      if (!supported.has(key)) problems.push(`${where}：不支援的關鍵字 ${key}`);
    }
    if (typeof node['$ref'] === 'string') {
      for (const key of Object.keys(node)) {
        if (key !== '$ref' && !REF_SIBLINGS.has(key)) {
          problems.push(`${where}：$ref 旁不得有 ${key}`);
        }
      }
    }
    for (const container of ['properties', '$defs']) {
      const children = node[container];
      if (isObject(children)) {
        for (const [name, child] of Object.entries(children)) {
          visit(child, `${where}/${container}/${name}`);
        }
      }
    }
    for (const single of ['items', 'additionalProperties']) {
      if (isObject(node[single])) visit(node[single], `${where}/${single}`);
    }
  };

  for (const [file, schema] of Object.entries(registry)) visit(schema, file);
  if (problems.length > 0)
    throw new Error(`schema 用到驗證器不支援的寫法：\n${problems.join('\n')}`);
}

/**
 * 收集 ID 並回報重複者。
 * @param {readonly { readonly id: string }[]} items
 * @param {string} path
 * @param {ContentError[]} errors
 * @param {Set<string>} [ids] 共用命名空間時傳入同一個 Set
 * @returns {Set<string>}
 */
function collectIds(items, path, errors, ids = new Set()) {
  items.forEach((item, index) => {
    if (ids.has(item.id)) {
      errors.push({
        code: 'duplicate-id',
        path: `${path}/${index}/id`,
        message: `重複的 ID：${item.id}`,
      });
    }
    ids.add(item.id);
  });
  return ids;
}

/**
 * @param {ReadonlySet<string>} ids
 * @param {string} value
 * @param {string} path
 * @param {string} what
 * @param {ContentError[]} errors
 */
function requireRef(ids, value, path, what, errors) {
  if (!ids.has(value)) {
    errors.push({ code: 'missing-reference', path, message: `引用了不存在的${what}：${value}` });
  }
}

/**
 * 以某個欄位為鍵的對照表：每個 ID 恰好一筆，且只能引用存在的 ID。
 * @param {readonly Record<string, unknown>[]} rows
 * @param {string} key
 * @param {ReadonlySet<string>} ids
 * @param {string} path
 * @param {string} what
 * @param {ContentError[]} errors
 */
function checkTable(rows, key, ids, path, what, errors) {
  /** @type {Set<string>} */
  const seen = new Set();
  rows.forEach((row, index) => {
    const value = String(row[key]);
    const rowPath = `${path}/${index}/${key}`;
    if (seen.has(value)) {
      errors.push({ code: 'duplicate-id', path: rowPath, message: `重複的${what}：${value}` });
    }
    seen.add(value);
    requireRef(ids, value, rowPath, what, errors);
  });
  for (const id of ids) {
    if (!seen.has(id)) {
      errors.push({ code: 'incomplete-table', path, message: `缺少${what} ${id} 的資料` });
    }
  }
}

/**
 * 地圖對稱對應（cp1-intel-greybox §4）：每一區的 mirror 要存在、對應兩次回到自己；
 * 連通（含種類）、補給節點、建築與出生點在對應後要一致，建築與出生點的陣營互換。
 * 對應本身有錯時不再比對連通與配置，免得同一個錯誤報成好幾種。
 * @param {ContentBundle['map']} map
 * @param {Set<string>} zoneIds
 * @param {ContentError[]} errors
 */
function checkMapSymmetry(map, zoneIds, errors) {
  /** @type {Map<string, string>} */
  const mirror = new Map();
  let mirrorValid = true;
  map.zones.forEach((zone, index) => {
    const path = `/map/zones/${index}/mirror`;
    if (!zoneIds.has(zone.mirror)) {
      requireRef(zoneIds, zone.mirror, path, '區', errors);
      mirrorValid = false;
      return;
    }
    mirror.set(zone.id, zone.mirror);
  });
  if (!mirrorValid) return;
  map.zones.forEach((zone, index) => {
    const back = mirror.get(zone.mirror);
    if (back !== zone.id) {
      errors.push({
        code: 'invalid-mirror',
        path: `/map/zones/${index}/mirror`,
        message: `${zone.id} 對應到 ${zone.mirror}，但 ${zone.mirror} 對應到 ${back ?? '（無）'}，對應兩次要回到自己`,
      });
      mirrorValid = false;
    }
  });
  if (!mirrorValid) return;

  /** @param {string} zone */
  const flip = (zone) => mirror.get(zone) ?? zone;
  /** @param {'A' | 'B'} side */
  const other = (side) => (side === 'A' ? 'B' : 'A');

  /** @param {string} from @param {string} to @param {string} kind */
  const linkKey = (from, to, kind) => `${[from, to].sort().join('|')}:${kind}`;
  const links = new Set(map.links.map((link) => linkKey(link.from, link.to, link.kind)));
  map.links.forEach((link, index) => {
    if (!links.has(linkKey(flip(link.from), flip(link.to), link.kind))) {
      errors.push({
        code: 'asymmetric-links',
        path: `/map/links/${index}`,
        message: `${link.from}–${link.to}（${link.kind}）對應後是 ${flip(link.from)}–${flip(link.to)}，地圖上沒有同種類的這條連通`,
      });
    }
  });

  const nodes = new Set(map.supplyNodes.map((node) => node.zone));
  map.supplyNodes.forEach((node, index) => {
    if (!nodes.has(flip(node.zone))) {
      errors.push({
        code: 'asymmetric-placement',
        path: `/map/supplyNodes/${index}`,
        message: `補給節點 ${node.id} 在 ${node.zone}，對應區 ${flip(node.zone)} 沒有補給節點`,
      });
    }
  });
  const structures = new Set(map.structures.map((s) => `${s.type}:${s.side}:${s.zone}`));
  map.structures.forEach((structure, index) => {
    const mirrored = `${structure.type}:${other(structure.side)}:${flip(structure.zone)}`;
    if (!structures.has(mirrored)) {
      errors.push({
        code: 'asymmetric-placement',
        path: `/map/structures/${index}`,
        message: `${structure.side} 方的 ${structure.type}（${structure.id}）在 ${structure.zone}，${other(structure.side)} 方在對應區 ${flip(structure.zone)} 沒有同類型建築`,
      });
    }
  });
  const spawns = new Set(map.spawns.map((spawn) => `${spawn.side}:${spawn.zone}`));
  map.spawns.forEach((spawn, index) => {
    if (!spawns.has(`${other(spawn.side)}:${flip(spawn.zone)}`)) {
      errors.push({
        code: 'asymmetric-placement',
        path: `/map/spawns/${index}`,
        message: `${spawn.side} 方出生點在 ${spawn.zone}，${other(spawn.side)} 方的出生點不在對應區 ${flip(spawn.zone)}`,
      });
    }
  });
}

/**
 * 跨表檢查；只在結構檢查通過後呼叫。
 * @param {ContentBundle} bundle
 * @returns {ContentError[]}
 */
export function checkContentSemantics(bundle) {
  /** @type {ContentError[]} */
  const errors = [];
  const { rules, units, map, intel, ai } = bundle;

  // 版本：五個檔案必須同一版
  for (const part of /** @type {const} */ (['units', 'map', 'intel', 'ai'])) {
    for (const key of /** @type {const} */ (['schemaVersion', 'rulesVersion'])) {
      if (bundle[part][key] !== rules[key]) {
        errors.push({
          code: 'version-mismatch',
          path: `/${part}/${key}`,
          message: `${key} 與 rules 不一致（${bundle[part][key]} ≠ ${rules[key]}）`,
        });
      }
    }
  }

  // 單位與建築類型：克制目標可以是兵種或建築類型，所以兩者共用命名空間
  const unitIds = collectIds(units.units, '/units/units', errors);
  const structureTypeIds = collectIds(units.structures, '/units/structures', errors);
  const unitOrStructureIds = new Set([...unitIds, ...structureTypeIds]);
  units.structures.forEach((structure, index) => {
    if (unitIds.has(structure.id)) {
      errors.push({
        code: 'duplicate-id',
        path: `/units/structures/${index}/id`,
        message: `建築類型 ID 與兵種 ID 重複：${structure.id}`,
      });
    }
  });
  units.units.forEach((unit, unitIndex) =>
    unit.counters.forEach((counter, counterIndex) =>
      counter.targets.forEach((target, targetIndex) =>
        requireRef(
          unitOrStructureIds,
          target,
          `/units/units/${unitIndex}/counters/${counterIndex}/targets/${targetIndex}`,
          '兵種或建築類型',
          errors,
        ),
      ),
    ),
  );

  // 地圖
  const linkKindIds = collectIds(map.linkKinds, '/map/linkKinds', errors);
  const zoneIds = collectIds(map.zones, '/map/zones', errors);
  collectIds(map.supplyNodes, '/map/supplyNodes', errors);
  collectIds(map.structures, '/map/structures', errors);

  /** @type {Map<string, Set<string>>} */
  const adjacency = new Map([...zoneIds].map((id) => [id, new Set()]));
  /** @type {Set<string>} */
  const pairs = new Set();
  map.links.forEach((link, index) => {
    const path = `/map/links/${index}`;
    requireRef(zoneIds, link.from, `${path}/from`, '區', errors);
    requireRef(zoneIds, link.to, `${path}/to`, '區', errors);
    requireRef(linkKindIds, link.kind, `${path}/kind`, '連通類型', errors);
    if (link.from === link.to) {
      errors.push({ code: 'self-link', path, message: `區 ${link.from} 不能連到自己` });
      return;
    }
    const pair = [link.from, link.to].sort().join('|');
    if (pairs.has(pair)) {
      errors.push({
        code: 'duplicate-link',
        path,
        message: `${link.from} 與 ${link.to} 之間重複連通`,
      });
    }
    pairs.add(pair);
    adjacency.get(link.from)?.add(link.to);
    adjacency.get(link.to)?.add(link.from);
  });

  map.supplyNodes.forEach((node, index) =>
    requireRef(zoneIds, node.zone, `/map/supplyNodes/${index}/zone`, '區', errors),
  );
  map.structures.forEach((structure, index) => {
    requireRef(zoneIds, structure.zone, `/map/structures/${index}/zone`, '區', errors);
    requireRef(
      structureTypeIds,
      structure.type,
      `/map/structures/${index}/type`,
      '建築類型',
      errors,
    );
  });
  map.spawns.forEach((spawn, index) =>
    requireRef(zoneIds, spawn.zone, `/map/spawns/${index}/zone`, '區', errors),
  );

  const roleOf = new Map(units.structures.map((structure) => [structure.id, structure.role]));
  for (const side of /** @type {const} */ (['A', 'B'])) {
    const spawns = map.spawns.filter((spawn) => spawn.side === side).length;
    if (spawns !== 1) {
      errors.push({
        code: 'invalid-map',
        path: '/map/spawns',
        message: `${side} 方必須恰好有 1 個出生點（目前 ${spawns} 個）`,
      });
    }
    const hqs = map.structures.filter(
      (structure) => structure.side === side && roleOf.get(structure.type) === 'hq',
    ).length;
    if (hqs !== 1) {
      errors.push({
        code: 'invalid-map',
        path: '/map/structures',
        message: `${side} 方必須恰好有 1 座 HQ（目前 ${hqs} 座）`,
      });
    }
  }

  // 地圖本身的引用或重複有錯時，對稱比對只會跟著報錯，等前面修好再比。
  if (!errors.some((error) => error.path.startsWith('/map/'))) {
    checkMapSymmetry(map, zoneIds, errors);
  }

  const [firstZone] = zoneIds;
  if (firstZone !== undefined) {
    const reached = new Set([firstZone]);
    const queue = [firstZone];
    for (let zone = queue.shift(); zone !== undefined; zone = queue.shift()) {
      for (const next of adjacency.get(zone) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    const unreachable = [...zoneIds].filter((id) => !reached.has(id));
    if (unreachable.length > 0) {
      errors.push({
        code: 'invalid-map',
        path: '/map/links',
        message: `地圖不連通，到不了：${unreachable.join('、')}`,
      });
    }
  }

  // 情報
  const contactSizeIds = collectIds(intel.contactSizes, '/intel/contactSizes', errors);
  requireRef(
    contactSizeIds,
    intel.decoy.displaySize,
    '/intel/decoy/displaySize',
    '接觸群規模',
    errors,
  );
  let expectedMin = 1;
  intel.contactSizes.forEach((size, index) => {
    const path = `/intel/contactSizes/${index}`;
    const isLast = index === intel.contactSizes.length - 1;
    if (size.minEntities !== expectedMin) {
      errors.push({
        code: 'invalid-contact-sizes',
        path: `${path}/minEntities`,
        message: `規模區間要從 1 開始連續，這裡應為 ${expectedMin}`,
      });
    }
    if (isLast !== (size.maxEntities === null)) {
      errors.push({
        code: 'invalid-contact-sizes',
        path: `${path}/maxEntities`,
        message: '只有最後一個規模的 maxEntities 為 null',
      });
    }
    if (size.maxEntities !== null) {
      if (size.maxEntities < size.minEntities) {
        errors.push({
          code: 'invalid-contact-sizes',
          path: `${path}/maxEntities`,
          message: 'maxEntities 不得小於 minEntities',
        });
      }
      expectedMin = size.maxEntities + 1;
    }
  });

  // AI
  checkTable(
    ai.contactSizeEstimates,
    'size',
    contactSizeIds,
    '/ai/contactSizeEstimates',
    '接觸群規模',
    errors,
  );
  checkTable(ai.unitEquivalents, 'unitType', unitIds, '/ai/unitEquivalents', '兵種', errors);
  checkTable(ai.productionWeights, 'unitType', unitIds, '/ai/productionWeights', '兵種', errors);

  return errors;
}

/**
 * 完整驗證一套內容：結構檢查通過後才做跨表檢查。
 * @param {unknown} bundle
 * @param {SchemaRegistry} registry
 * @returns {ContentError[]}
 */
export function validateContent(bundle, registry) {
  const errors = validateAgainstSchema(bundle, CONTENT_SCHEMA, registry);
  if (errors.length > 0) return errors;
  return checkContentSemantics(/** @type {ContentBundle} */ (bundle));
}
