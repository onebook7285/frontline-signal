import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateContent } from '../packages/content/src/validate.mjs';
import {
  checkContentFixtures,
  findJsonFiles,
  loadSchemaRegistry,
  runSchemaCheck,
} from './check-schema.mjs';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const registry = loadSchemaRegistry(join(rootDir, 'packages/content/schema'));
const fixturesDir = join(rootDir, 'fixtures/content');
const validFixtures = findJsonFiles(join(fixturesDir, 'valid'));
const invalidFixtures = findJsonFiles(join(fixturesDir, 'invalid'));

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

describe('check:schema', () => {
  it('本 repo 的內容與 fixtures 全部符合預期', () => {
    const { summary, errors } = runSchemaCheck(rootDir);
    expect(errors).toEqual([]);
    expect(summary).toContain('1 套內容有效');
  });

  it('fixtures/content 至少 1 份有效、涵蓋 8 種錯誤的無效資料', () => {
    expect(validFixtures.length).toBeGreaterThanOrEqual(1);
    expect(invalidFixtures.map((file) => basename(file, '.json')).sort()).toEqual(
      expect.arrayContaining([
        'asymmetric-links',
        'asymmetric-placement',
        'duplicate-id',
        'invalid-mirror',
        'missing-field',
        'missing-reference',
        'negative-value',
        'unknown-field',
      ]),
    );
  });

  it.each(validFixtures.map((file) => [basename(file), file]))('有效：%s', (_name, file) => {
    expect(validateContent(readJson(file), registry)).toEqual([]);
  });

  it.each(invalidFixtures.map((file) => [basename(file, '.json'), file]))(
    '無效：%s 只出現同名的錯誤代碼',
    (code, file) => {
      const errors = validateContent(readJson(file), registry);
      expect(errors.length).toBeGreaterThan(0);
      expect(new Set(errors.map((error) => error.code))).toEqual(new Set([code]));
    },
  );
});

describe('checkContentFixtures', () => {
  let dir = '';
  afterEach(() => {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  function fixtureDir(files: Record<string, unknown>): string {
    dir = mkdtempSync(join(tmpdir(), 'content-fixtures-'));
    mkdirSync(join(dir, 'valid'));
    mkdirSync(join(dir, 'invalid'));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), JSON.stringify(content));
    }
    return dir;
  }

  const valid = readJson(join(fixturesDir, 'valid/crossroads-6.json'));
  const negative = readJson(join(fixturesDir, 'invalid/negative-value.json'));

  it('無效 fixture 卻通過驗證時失敗', () => {
    const result = checkContentFixtures(
      fixtureDir({ 'invalid/duplicate-id.json': valid }),
      registry,
      rootDir,
    );
    expect(result.errors).toEqual([expect.stringContaining('卻通過驗證')]);
  });

  it('無效 fixture 的錯誤代碼和檔名不符時失敗', () => {
    const result = checkContentFixtures(
      fixtureDir({ 'invalid/unknown-field.json': negative }),
      registry,
      rootDir,
    );
    expect(result.errors).toEqual([expect.stringContaining('應該只出現 unknown-field')]);
  });

  it('有效 fixture 驗證失敗時失敗', () => {
    const result = checkContentFixtures(
      fixtureDir({ 'valid/broken.json': negative }),
      registry,
      rootDir,
    );
    expect(result.errors).toEqual([expect.stringContaining('應該有效')]);
  });
});
