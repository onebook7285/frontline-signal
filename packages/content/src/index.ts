// @frontline-signal/content：規則內容資料表與 JSON Schema（schemaVersion、rulesVersion）。
// 資料在 ../data，schema 在 ../schema；格式說明見 ../README.md。

import aiJson from '../data/ai.json';
import intelJson from '../data/intel.json';
import crossroads6Json from '../data/maps/crossroads-6.json';
import rulesJson from '../data/rules.json';
import unitsJson from '../data/units.json';
import aiSchema from '../schema/ai.schema.json';
import commonSchema from '../schema/common.schema.json';
import contentSchema from '../schema/content.schema.json';
import intelSchema from '../schema/intel.schema.json';
import mapSchema from '../schema/map.schema.json';
import rulesSchema from '../schema/rules.schema.json';
import unitsSchema from '../schema/units.schema.json';
import type { AiFile, ContentBundle, IntelFile, MapFile, RulesFile, UnitsFile } from './types';
import type { ContentError, SchemaRegistry } from './validate.mjs';

export type * from './types';
export {
  CONTENT_SCHEMA,
  SUPPORTED_SCHEMA_KEYWORDS,
  assertSupportedSchemas,
  checkContentSemantics,
  validateAgainstSchema,
  validateContent,
} from './validate.mjs';
export type { ContentError, ContentErrorCode, SchemaRegistry } from './validate.mjs';

export const CONTENT_PACKAGE = '@frontline-signal/content';

/** 內容 JSON Schema，以檔名為鍵。 */
export const contentSchemas: SchemaRegistry = {
  'common.schema.json': commonSchema,
  'content.schema.json': contentSchema,
  'rules.schema.json': rulesSchema,
  'units.schema.json': unitsSchema,
  'map.schema.json': mapSchema,
  'intel.schema.json': intelSchema,
  'ai.schema.json': aiSchema,
};

/** CP1 灰盒內容（Crossroads-6）。`npm run check:schema` 與單元測試保證它通過 validateContent。 */
export const cp1Content: ContentBundle = {
  rules: rulesJson as RulesFile,
  units: unitsJson as UnitsFile,
  map: crossroads6Json as MapFile,
  intel: intelJson as IntelFile,
  ai: aiJson as AiFile,
};

/** @param errors validateContent 的結果 */
export function formatContentErrors(errors: readonly ContentError[]): string {
  return errors.map((error) => `${error.path}：${error.message}（${error.code}）`).join('\n');
}
