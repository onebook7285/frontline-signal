// @ts-check
// CP1-07b：產生 fixtures/playtest/replay-export.json（schemaVersion 2 的完整對局匯出）。
// 不開瀏覽器：用前端 SimSession 跑完一局（scripts/session-match.ts，A 方由 AI v0 經 session.submit 下令、
// B 方是 SimSession 內建 AI），中途暫停再恢復一次，再用結算頁同一個 buildEventExport 匯出。
// 指令序列就是前端遊戲迴圈送進 step 的那一份，和試玩者下載的檔案走同一條路徑。
//
// 用法：npm run fixture:replay   （規則、AI 或匯出格式改了、rulesVersion 升版後重新產生）
// scripts/replay-playtest.test.ts 會檢查 fixture 和重新產生的內容相同。

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import { runnerImport } from 'vite';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const output = fileURLToPath(new URL('../fixtures/playtest/replay-export.json', import.meta.url));

const inline = {
  configFile: /** @type {false} */ (false),
  logLevel: /** @type {const} */ ('silent'),
  root: rootDir,
};
/** @type {{ module: typeof import('./session-match') }} */
const driver = await runnerImport(
  fileURLToPath(new URL('./session-match.ts', import.meta.url)),
  inline,
);
/** @type {{ module: typeof import('@frontline-signal/content') }} */
const content = await runnerImport('@frontline-signal/content', inline);

const payload = driver.module.buildReplayFixture(content.module.cp1Content);
const text = await prettier.format(JSON.stringify(payload), {
  ...(await prettier.resolveConfig(output)),
  filepath: output,
});
await writeFile(output, text);
console.log(
  `已寫入 fixtures/playtest/replay-export.json：seed ${payload.replay.seed}，${payload.replay.commands.length} 條指令，${payload.events.length} 筆事件，終局 tick ${payload.exportedAtTick}`,
);
