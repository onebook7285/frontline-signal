import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp1Content } from '@frontline-signal/content';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// CP1-07：以 GitHub Pages 子路徑建置（等同 npm run build:pages 的 vite build 部分），
// 檢查所有資源都在 /frontline-signal/ 之下，版本頁帶 commit 與 rulesVersion。
// 子路徑下實際開啟、完成一局與下載 JSON 要等 CP1-06 合併後在 vite preview 驗證（見 PR 的 NOT VERIFIED）。

const BASE = '/frontline-signal/';
const COMMIT = 'cp107testcommit0000000000000000000000000';
const webDir = fileURLToPath(new URL('../apps/web/', import.meta.url));
let outDir = '';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'fs-pages-'));
  const previous = process.env['GITHUB_SHA'];
  process.env['GITHUB_SHA'] = COMMIT;
  try {
    await build({
      root: webDir,
      configFile: join(webDir, 'vite.config.ts'),
      base: BASE,
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    if (previous === undefined) delete process.env['GITHUB_SHA'];
    else process.env['GITHUB_SHA'] = previous;
  }
}, 60_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

describe('build:pages 產物', () => {
  it('有遊戲頁與版本頁', () => {
    const names = readdirSync(outDir);
    expect(names).toContain('index.html');
    expect(names).toContain('version.html');
  });

  it.each(['index.html', 'version.html'])('%s 的資源都在 /frontline-signal/ 之下', (page) => {
    const html = readFileSync(join(outDir, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1] ?? '');
    const local = refs.filter((ref) => !/^(https?:)?\/\//.test(ref) && !ref.startsWith('#'));
    expect(local.length).toBeGreaterThan(0);
    for (const ref of local) expect(ref.startsWith(BASE), ref).toBe(true);
  });

  it('引用的資源檔都存在於產物中', () => {
    const built = new Set(files(outDir).map((file) => file.slice(outDir.length + 1)));
    for (const page of ['index.html', 'version.html']) {
      const html = readFileSync(join(outDir, page), 'utf8');
      for (const match of html.matchAll(/(?:src|href)="\/frontline-signal\/([^"]+)"/g)) {
        expect(built.has(match[1] ?? ''), match[1]).toBe(true);
      }
    }
  });

  it('版本頁的程式帶 commit 與 rulesVersion', () => {
    const js = files(outDir)
      .filter((file) => file.endsWith('.js'))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    expect(js).toContain(COMMIT);
    expect(js).toContain(cp1Content.rules.rulesVersion);
  });
});
