import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// base 預設 './'（npm run build／dev）；GitHub Pages 試玩版用 npm run build:pages，
// 以 `vite build --base /frontline-signal/` 覆寫（CP1-07）。

const webDir = fileURLToPath(new URL('.', import.meta.url));

/** 建置的 commit：Actions 用 GITHUB_SHA，本機用 git；都拿不到時為 unknown。 */
function buildCommit(): string {
  const fromEnv = process.env['GITHUB_SHA']?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: webDir, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** 版本頁顯示的 rulesVersion，直接讀內容資料表，避免另外維護一份。 */
function rulesVersion(): string {
  const rulesPath = fileURLToPath(
    new URL('../../packages/content/data/rules.json', import.meta.url),
  );
  const rules = JSON.parse(readFileSync(rulesPath, 'utf8')) as { rulesVersion: string };
  return rules.rulesVersion;
}

/**
 * A06：sim 壓測頁（bench.html）只在 dev server 與 e2e 建置（VITE_E2E=1）提供；
 * 正式建置（npm run build／build:pages）不放進 input，產物裡就沒有這一頁（比照 ?speed=）。
 */
const benchInput: Record<string, string> =
  process.env['VITE_E2E'] === '1'
    ? { bench: fileURLToPath(new URL('./bench.html', import.meta.url)) }
    : {};

export default defineConfig({
  base: './',
  define: {
    __APP_COMMIT__: JSON.stringify(buildCommit()),
    __RULES_VERSION__: JSON.stringify(rulesVersion()),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        version: fileURLToPath(new URL('./version.html', import.meta.url)),
        ...benchInput,
      },
    },
  },
});
