// @ts-check
// verify 的 schema 檢查入口（CP1-02）：
// 1. packages/content 與 fixtures 內所有 JSON 檔都能解析。
// 2. packages/content/schema 只用到驗證器支援的 JSON Schema 關鍵字。
// 3. packages/content/data 的內容（每張地圖各組成一套）通過 schema 與跨表檢查。
// 4. fixtures/content/valid 的每一份都通過；fixtures/content/invalid 的每一份都失敗，
//    而且錯誤代碼全部等於檔名（例如 duplicate-id.json 只能出現 duplicate-id）。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertSupportedSchemas, validateContent } from '../packages/content/src/validate.mjs';

/** @typedef {import('../packages/content/src/validate.mjs').SchemaRegistry} SchemaRegistry */
/** @typedef {import('../packages/content/src/validate.mjs').ContentError} ContentError */

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage']);

/**
 * @param {string} dir
 * @returns {string[]}
 */
export function findJsonFiles(dir) {
  /** @type {string[]} */
  const found = [];
  for (const entry of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...findJsonFiles(path));
    } else if (entry.endsWith('.json')) {
      found.push(path);
    }
  }
  return found;
}

/**
 * @param {string[]} files
 * @param {string} rootDir
 * @returns {string[]}
 */
export function checkJsonFiles(files, rootDir) {
  /** @type {string[]} */
  const errors = [];
  for (const file of files) {
    try {
      JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      errors.push(`${relative(rootDir, file)}：JSON 解析失敗（${reason}）`);
    }
  }
  return errors;
}

/**
 * @param {string} file
 * @returns {unknown}
 */
function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * 讀取目錄內所有 `*.schema.json`，以檔名為鍵。
 * @param {string} schemaDir
 * @returns {SchemaRegistry}
 */
export function loadSchemaRegistry(schemaDir) {
  /** @type {Record<string, Record<string, unknown>>} */
  const registry = {};
  for (const entry of readdirSync(schemaDir).sort()) {
    if (entry.endsWith('.schema.json')) {
      registry[entry] = /** @type {Record<string, unknown>} */ (readJson(join(schemaDir, entry)));
    }
  }
  return registry;
}

/**
 * 把 packages/content/data 組成內容套組：rules、units、intel、ai 共用，maps/ 下每張地圖各一套。
 * @param {string} dataDir
 * @returns {{ file: string, bundle: unknown }[]}
 */
export function loadContentBundles(dataDir) {
  const shared = {
    rules: readJson(join(dataDir, 'rules.json')),
    units: readJson(join(dataDir, 'units.json')),
    intel: readJson(join(dataDir, 'intel.json')),
    ai: readJson(join(dataDir, 'ai.json')),
  };
  const mapsDir = join(dataDir, 'maps');
  return findJsonFiles(mapsDir).map((file) => ({
    file,
    bundle: { ...shared, map: readJson(file) },
  }));
}

/**
 * @param {readonly ContentError[]} errors
 */
function describeErrors(errors) {
  return errors.map((error) => `${error.path} ${error.code}：${error.message}`).join('；');
}

/**
 * @param {string} dataDir
 * @param {SchemaRegistry} registry
 * @param {string} rootDir
 * @returns {{ checked: number, errors: string[] }}
 */
export function checkShippedContent(dataDir, registry, rootDir) {
  const bundles = loadContentBundles(dataDir);
  /** @type {string[]} */
  const errors = [];
  if (bundles.length === 0) errors.push(`${relative(rootDir, dataDir)}/maps：沒有任何地圖`);
  for (const { file, bundle } of bundles) {
    const found = validateContent(bundle, registry);
    if (found.length > 0) {
      errors.push(`${relative(rootDir, file)}（含共用資料）驗證失敗：${describeErrors(found)}`);
    }
  }
  return { checked: bundles.length, errors };
}

/**
 * @param {string} fixturesDir fixtures/content
 * @param {SchemaRegistry} registry
 * @param {string} rootDir
 * @returns {{ valid: number, invalid: number, errors: string[] }}
 */
export function checkContentFixtures(fixturesDir, registry, rootDir) {
  const validFiles = findJsonFiles(join(fixturesDir, 'valid'));
  const invalidFiles = findJsonFiles(join(fixturesDir, 'invalid'));
  /** @type {string[]} */
  const errors = [];

  for (const file of validFiles) {
    const found = validateContent(readJson(file), registry);
    if (found.length > 0) {
      errors.push(`${relative(rootDir, file)} 應該有效，卻驗證失敗：${describeErrors(found)}`);
    }
  }

  for (const file of invalidFiles) {
    const expected = basename(file, '.json');
    const found = validateContent(readJson(file), registry);
    if (found.length === 0) {
      errors.push(`${relative(rootDir, file)} 應該以 ${expected} 失敗，卻通過驗證`);
    } else if (found.some((error) => error.code !== expected)) {
      errors.push(
        `${relative(rootDir, file)} 應該只出現 ${expected}，實際：${describeErrors(found)}`,
      );
    }
  }

  return { valid: validFiles.length, invalid: invalidFiles.length, errors };
}

/**
 * @param {string} rootDir
 * @returns {{ summary: string, errors: string[] }}
 */
export function runSchemaCheck(rootDir) {
  const contentDir = join(rootDir, 'packages/content');
  const fixturesDir = join(rootDir, 'fixtures');
  const jsonFiles = [contentDir, fixturesDir].flatMap((dir) => findJsonFiles(dir));
  const errors = checkJsonFiles(jsonFiles, rootDir);
  if (errors.length > 0) return { summary: '', errors };

  const registry = loadSchemaRegistry(join(contentDir, 'schema'));
  try {
    assertSupportedSchemas(registry);
  } catch (error) {
    return { summary: '', errors: [error instanceof Error ? error.message : String(error)] };
  }

  const shipped = checkShippedContent(join(contentDir, 'data'), registry, rootDir);
  const fixtures = checkContentFixtures(join(fixturesDir, 'content'), registry, rootDir);
  return {
    summary: [
      `${jsonFiles.length} 個 JSON 檔可解析`,
      `${Object.keys(registry).length} 份 schema`,
      `${shipped.checked} 套內容有效`,
      `fixtures/content ${fixtures.valid} 份有效、${fixtures.invalid} 份無效皆符合預期`,
    ].join('；'),
    errors: [...shipped.errors, ...fixtures.errors],
  };
}

function main() {
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const { summary, errors } = runSchemaCheck(rootDir);
  if (errors.length > 0) {
    console.error('check:schema 失敗');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`check:schema 通過：${summary}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
