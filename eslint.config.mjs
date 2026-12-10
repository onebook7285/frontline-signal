// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const CODE_FILES = '**/*.{ts,mts,cts,js,mjs,cjs}';

/**
 * 模擬純度（AGENTS.md 不變式 1）：packages/sim 零 DOM、零牆鐘、零渲染依賴、零 Math.random。
 * 這裡的規則是 CP1-01 的機器把關；scripts/sim-purity.test.ts 逐條驗證它們會擋下違規寫法。
 * packages/sim/tsconfig.json 另外不載入 DOM 型別，typecheck 是第二道防線。
 */
const SIM_PURITY_MESSAGE = 'packages/sim 必須保持純度（AGENTS.md 不變式 1）';

const simForbiddenGlobals = [
  // 牆鐘
  { name: 'Date', message: `${SIM_PURITY_MESSAGE}：不得使用牆鐘 Date，時間以 tick 表示。` },
  {
    name: 'performance',
    message: `${SIM_PURITY_MESSAGE}：不得使用牆鐘 performance，時間以 tick 表示。`,
  },
  // 取得全域物件的別名，避免繞過上面與下面的限制（例如 globalThis.Date）
  ...['globalThis', 'window', 'self', 'global'].map((name) => ({
    name,
    message: `${SIM_PURITY_MESSAGE}：不得透過 ${name} 存取全域物件。`,
  })),
  // DOM
  ...[
    'document',
    'navigator',
    'location',
    'history',
    'localStorage',
    'sessionStorage',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'HTMLElement',
    'HTMLCanvasElement',
    'Element',
    'CustomEvent',
    'EventTarget',
    'DOMParser',
    'XMLHttpRequest',
    'fetch',
  ].map((name) => ({
    name,
    message: `${SIM_PURITY_MESSAGE}：不得使用 DOM／瀏覽器 API（${name}）。`,
  })),
];

const simForbiddenModules = ['three', 'pixi.js'];

export default defineConfig(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'],
  },
  {
    files: [CODE_FILES],
    extends: [js.configs.recommended, tseslint.configs.strict],
  },
  {
    files: ['scripts/**', '*.config.{ts,mjs,js}', 'apps/web/vite.config.ts', 'eslint.config.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['apps/web/src/**'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: [`packages/sim/${CODE_FILES}`],
    languageOptions: { globals: {} },
    rules: {
      'no-restricted-globals': ['error', ...simForbiddenGlobals],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: `${SIM_PURITY_MESSAGE}：不得使用 Math.random，請用種子 RNG。`,
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^(three|pixi\\.js|@pixi)(\\W|$)/]',
          message: `${SIM_PURITY_MESSAGE}：不得依賴渲染函式庫。`,
        },
      ],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: simForbiddenModules.map((name) => ({
            name,
            message: `${SIM_PURITY_MESSAGE}：不得依賴渲染函式庫 ${name}。`,
          })),
          patterns: [
            {
              group: [...simForbiddenModules.map((name) => `${name}/*`), '@pixi/*'],
              message: `${SIM_PURITY_MESSAGE}：不得依賴渲染函式庫。`,
            },
          ],
        },
      ],
    },
  },
  prettier,
);
