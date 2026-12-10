import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// 驗證 eslint.config.mjs 的 packages/sim 純度規則（AGENTS.md 不變式 1）真的會擋下違規寫法。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: rootDir });

async function lintSim(code: string, file = 'packages/sim/src/__probe__.ts') {
  const [result] = await eslint.lintText(code, { filePath: `${rootDir}${file}` });
  if (!result) throw new Error('ESLint 沒有回傳結果');
  return result.messages.filter((message) => message.severity === 2);
}

describe('packages/sim 純度 lint', () => {
  it.each([
    ['Math.random', 'export const r = Math.random();\n'],
    ['解構 Math.random', 'const { random } = Math;\nexport const r = random();\n'],
    ['Date.now', 'export const t = Date.now();\n'],
    ['new Date', 'export const d = new Date();\n'],
    ['performance.now', 'export const t = performance.now();\n'],
    ['globalThis.Date', 'export const t = globalThis.Date.now();\n'],
    ['document', 'export const el = document.body;\n'],
    ['window', 'export const w = window.innerWidth;\n'],
    ['requestAnimationFrame', 'requestAnimationFrame(() => undefined);\n'],
    ['import three', "import * as THREE from 'three';\nexport const v = THREE;\n"],
    [
      'import three 子路徑',
      "export { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n",
    ],
    ['import pixi.js', "import { Application } from 'pixi.js';\nexport const a = Application;\n"],
    ['import @pixi/*', "import { Sprite } from '@pixi/sprite';\nexport const s = Sprite;\n"],
    ['動態 import three', "export const load = () => import('three');\n"],
  ])('擋下 %s', async (_name, code) => {
    expect((await lintSim(code)).length).toBeGreaterThan(0);
  });

  it('允許純計算（整數運算、本地宣告）', async () => {
    const code = [
      'type Event = { tick: number };',
      'export function next(seed: number): number {',
      '  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;',
      '}',
      'export const first: Event = { tick: next(1) };',
      '',
    ].join('\n');
    expect(await lintSim(code)).toEqual([]);
  });

  it('規則只套用在 packages/sim，其他套件不受影響', async () => {
    const messages = await lintSim(
      'export const r = Math.random();\n',
      'packages/content/src/__probe__.ts',
    );
    expect(messages).toEqual([]);
  });
});
