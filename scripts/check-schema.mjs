// @ts-check
// CP1-01：verify 的 schema 檢查入口。
// 目前檢查 packages/content 與 fixtures 內所有 JSON 檔都能解析。
// CP1-02 會在這裡接上 JSON Schema 驗證與重複 ID／缺引用／負值／未知欄位檢查。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

function main() {
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const files = ['packages/content', 'fixtures'].flatMap((dir) =>
    findJsonFiles(join(rootDir, dir)),
  );
  const errors = checkJsonFiles(files, rootDir);
  if (errors.length > 0) {
    console.error('check:schema 失敗');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(
    `check:schema 通過：${files.length} 個 JSON 檔可解析（JSON Schema 驗證由 CP1-02 加入）`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
