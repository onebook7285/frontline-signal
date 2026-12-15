import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// CP1-06 的操作約束：只用 Pointer Events，不依賴 hover／右鍵／鍵盤，
// 也不引入 Three.js／PixiJS。觸控目標尺寸由 scripts/test-e2e.mjs 量測。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const sourceDir = join(rootDir, 'apps/web/src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.(ts|css)$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
    });
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const sources = sourceFiles(sourceDir).map((file) => ({
  path: relative(rootDir, file),
  code: stripComments(readFileSync(file, 'utf8')),
}));

describe('web 操作契約', () => {
  it('有掃描到應用程式原始碼', () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it('使用 Pointer Events', () => {
    expect(sources.some((source) => source.code.includes('pointerup'))).toBe(true);
  });

  it.each([
    ['鍵盤事件', /addEventListener\(\s*['"](?:keydown|keyup|keypress)['"]/],
    ['右鍵選單', /addEventListener\(\s*['"]contextmenu['"]/],
    ['hover 事件', /addEventListener\(\s*['"](?:mouseover|mouseenter|mousemove|mouseleave)['"]/],
    ['hover 樣式', /:hover\b/],
    ['Three.js 依賴', /from\s+['"]three(?:\/[^'"]*)?['"]/],
    ['PixiJS 依賴', /from\s+['"](?:pixi\.js|@pixi\/[^'"]*)['"]/],
  ])('%s 不出現在 apps/web/src', (_name, pattern) => {
    const hits = sources.filter((source) => pattern.test(source.code)).map((source) => source.path);
    expect(hits).toEqual([]);
  });
});
