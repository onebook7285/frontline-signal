import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

// A06：sim 壓測的兩個入口。
// - npm run bench:sim：乾淨 checkout 可跑，輸出兩個情境的 p50／p95／max（JSON 與表格）。
// - 瀏覽器開發頁 bench.html：只在 dev 與 VITE_E2E=1 建置存在，正式建置不存在（比照 ?speed=）。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const webDir = fileURLToPath(new URL('../apps/web/', import.meta.url));
const benchCli = fileURLToPath(new URL('./bench-sim.mjs', import.meta.url));
const outDirs: string[] = [];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** 用 apps/web 的 vite.config.ts 建置；e2e 為 true 時比照 test-e2e.mjs 設 VITE_E2E=1。 */
async function buildWeb(e2e: boolean, base?: string): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), 'fs-bench-entry-'));
  outDirs.push(outDir);
  const previous = process.env['VITE_E2E'];
  if (e2e) process.env['VITE_E2E'] = '1';
  else delete process.env['VITE_E2E'];
  try {
    await build({
      root: webDir,
      configFile: join(webDir, 'vite.config.ts'),
      logLevel: 'silent',
      ...(base ? { base } : {}),
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    if (previous === undefined) delete process.env['VITE_E2E'];
    else process.env['VITE_E2E'] = previous;
  }
  return outDir;
}

/** 壓測模組會留在產物裡的字串（rulesVersion 後綴、按鈕的 data-action）。 */
function containsBench(outDir: string): string[] {
  return files(outDir).filter((file) => {
    const content = readFileSync(file, 'utf8');
    return content.includes('+bench-') || content.includes('run-bench');
  });
}

afterAll(() => {
  for (const dir of outDirs) rmSync(dir, { recursive: true, force: true });
});

describe('瀏覽器壓測入口', () => {
  it.each([
    ['npm run build', undefined],
    ['npm run build:pages', '/frontline-signal/'],
  ])(
    '正式建置（%s）不含 bench.html 與壓測程式',
    async (_name, base) => {
      const outDir = await buildWeb(false, base);
      expect(existsSync(join(outDir, 'index.html'))).toBe(true);
      expect(existsSync(join(outDir, 'bench.html'))).toBe(false);
      expect(containsBench(outDir)).toEqual([]);
    },
    60_000,
  );

  it('VITE_E2E=1 建置才有 bench.html，並帶壓測程式', async () => {
    const outDir = await buildWeb(true);
    expect(existsSync(join(outDir, 'bench.html'))).toBe(true);
    expect(containsBench(outDir).length).toBeGreaterThan(0);
  }, 60_000);
});

describe('npm run bench:sim', () => {
  it('輸出兩個情境的 p50、p95、max，記錄 Node 版本與 CPU 型號', () => {
    const run = spawnSync(process.execPath, [benchCli, '--json'], {
      cwd: rootDir,
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout) as {
      environment: { node: string; cpu: string };
      scenarios: {
        id: string;
        targetUnits: number;
        events: number;
        tickMs: { p50: number; p95: number; max: number };
      }[];
    };
    expect(report.environment.node).toBe(process.version);
    expect(report.environment.cpu.length).toBeGreaterThan(0);
    expect(report.scenarios.map((scenario) => [scenario.id, scenario.targetUnits])).toEqual([
      ['normal', 60],
      ['high', 120],
    ]);
    for (const scenario of report.scenarios) {
      expect(scenario.tickMs.p50).toBeGreaterThanOrEqual(0);
      expect(scenario.tickMs.p95).toBeGreaterThanOrEqual(scenario.tickMs.p50);
      expect(scenario.tickMs.max).toBeGreaterThanOrEqual(scenario.tickMs.p95);
      expect(scenario.events).toBeGreaterThan(0);
    }
  }, 60_000);

  it('預設印人讀表格；未知參數回傳 2', () => {
    const table = spawnSync(process.execPath, [benchCli], { cwd: rootDir, encoding: 'utf8' });
    expect(table.status, table.stderr).toBe(0);
    expect(table.stdout).toContain('| 情境 |');
    expect(table.stdout).toContain('p95 ms');
    expect(table.stdout).toContain('正常負載（60）');
    expect(table.stdout).toContain('高負載（120）');
    const bad = spawnSync(process.execPath, [benchCli, '--nope'], {
      cwd: rootDir,
      encoding: 'utf8',
    });
    expect(bad.status).toBe(2);
  }, 60_000);
});
