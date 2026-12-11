import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// 驗證 eslint.config.mjs 的 AI 隔離規則（AGENTS.md 不變式 3、cp1-intel-greybox §4.5）：
// packages/sim/src/ai 的非測試檔拿不到 WorldState，只能讀 contracts（PlayerView）與內容資料。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: rootDir });

async function lintAi(code: string, file = 'packages/sim/src/ai/__probe__.ts') {
  const [result] = await eslint.lintText(code, { filePath: `${rootDir}${file}` });
  if (!result) throw new Error('ESLint 沒有回傳結果');
  return result.messages.filter((message) => message.severity === 2);
}

describe('AI 模組只讀 PlayerView（lint）', () => {
  it.each([
    [
      'import type WorldState',
      "import type { WorldState } from '../world';\nexport type W = WorldState;\n",
    ],
    ['import step', "import { step } from '../step';\nexport const s = step;\n"],
    ['re-export world', "export { createWorld } from '../world';\n"],
    ['套件入口 ..', "import type { WorldState } from '..';\nexport type W = WorldState;\n"],
    [
      '套件入口 ../index',
      "import type { WorldState } from '../index';\nexport type W = WorldState;\n",
    ],
    ['./../ 繞道', "import type { WorldState } from './../world';\nexport type W = WorldState;\n"],
    [
      './x/../../ 繞道',
      "import type { WorldState } from './x/../../world';\nexport type W = WorldState;\n",
    ],
    [
      '套件名稱',
      "import type { WorldState } from '@frontline-signal/sim';\nexport type W = WorldState;\n",
    ],
    ['套件子路徑', "export * from '@frontline-signal/sim/src/world';\n"],
    [
      'mock 視圖',
      "import { mockPlayerView } from '../mocks/player-view';\nexport const v = mockPlayerView;\n",
    ],
    ['import() 型別', "export type W = import('../world').WorldState;\n"],
    ['動態 import', "export const load = () => import('../world');\n"],
    ['仍套用 sim 純度規則', 'export const r = Math.random();\n'],
  ])('擋下 %s', async (_name, code) => {
    expect((await lintAi(code)).length).toBeGreaterThan(0);
  });

  it('子目錄的檔案也一樣', async () => {
    const messages = await lintAi(
      "import type { WorldState } from '../../world';\nexport type W = WorldState;\n",
      'packages/sim/src/ai/rules/__probe__.ts',
    );
    expect(messages.length).toBeGreaterThan(0);
  });

  it('允許 contracts、內容資料與同目錄的檔案', async () => {
    const code = [
      "import type { ContentBundle } from '@frontline-signal/content';",
      "import type { PlayerView } from '../contracts';",
      "import { createAiRng } from './rng';",
      'export const f = (view: PlayerView<"A">, content: ContentBundle) =>',
      '  [view.tick, content.ai.decisionIntervalTicks, createAiRng(1)()];',
      '',
    ].join('\n');
    expect(await lintAi(code)).toEqual([]);
  });

  it('測試檔不受限（情境測試要建立真實世界）', async () => {
    const messages = await lintAi(
      "import { createWorld } from '../world';\nexport const c = createWorld;\n",
      'packages/sim/src/ai/__probe__.test.ts',
    );
    expect(messages).toEqual([]);
  });
});
