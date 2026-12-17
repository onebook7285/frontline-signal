// @ts-check
// CP1-07b：試玩匯出重現腳本。讀結算頁下載的 JSON（schemaVersion 2），用 packages/sim 的 runReplay
// 以同 rulesVersion＋同 seed＋同指令序列重跑，比對 hashEvents 是否和檔案裡的事件流一致。
//
// 用法：npm run replay:playtest -- <匯出.json>…
// 結束碼：0＝全部一致；1＝有檔案重跑結果不一致（印出第一個分歧的事件）；
//        2＝用法錯誤或檔案不能重跑（格式錯誤、schemaVersion 1 沒有指令序列、rulesVersion 與目前內容不同）。
//
// packages/sim 與 packages/content 是 TypeScript 原始碼，這裡用 Vite 的 runnerImport 載入（不需要先建置）。

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runnerImport } from 'vite';

/** @typedef {import('./replay-check').ReplayCheck} ReplayCheck */

const rootDir = fileURLToPath(new URL('..', import.meta.url));

/**
 * @param {unknown} value
 * @returns {string}
 */
function show(value) {
  return value === null || value === undefined
    ? '（沒有，事件流在這之前就結束）'
    : JSON.stringify(value);
}

/**
 * @param {string[]} args
 * @returns {Promise<number>}
 */
export async function main(args) {
  const files = args.filter((arg) => arg !== '--');
  if (files.length === 0 || files.some((file) => file.startsWith('-'))) {
    console.error('用法：npm run replay:playtest -- <匯出.json>…');
    return 2;
  }
  const inline = {
    configFile: /** @type {false} */ (false),
    logLevel: /** @type {const} */ ('silent'),
    root: rootDir,
  };
  /** @type {{ module: typeof import('./replay-check') }} */
  const check = await runnerImport(
    fileURLToPath(new URL('./replay-check.ts', import.meta.url)),
    inline,
  );
  /** @type {{ module: typeof import('@frontline-signal/content') }} */
  const content = await runnerImport('@frontline-signal/content', inline);
  const { checkReplay, ReplayInputError } = check.module;
  const { cp1Content } = content.module;

  let exitCode = 0;
  for (const file of files) {
    /** @type {unknown} */
    let data;
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(
        `${file}：無法讀取 JSON（${error instanceof Error ? error.message : String(error)}）`,
      );
      exitCode = Math.max(exitCode, 2);
      continue;
    }
    /** @type {ReplayCheck} */
    let result;
    try {
      result = checkReplay(data, cp1Content);
    } catch (error) {
      if (!(error instanceof ReplayInputError)) throw error;
      console.error(`${file}：不能重跑：${error.message}`);
      exitCode = Math.max(exitCode, 2);
      continue;
    }
    if (result.ok) {
      console.log(
        `${file}：一致。指令 ${result.commands} 條，事件 ${result.events} 筆，hashEvents ${result.hash}`,
      );
      continue;
    }
    exitCode = Math.max(exitCode, 1);
    const divergence = result.firstDivergence;
    console.error(
      [
        `${file}：不一致。`,
        `  指令 ${result.commands} 條；檔案事件 ${result.recordedEvents} 筆（hashEvents ${result.recordedHash}），重跑 ${result.replayedEvents} 筆（hashEvents ${result.replayedHash}）`,
        `  第一個分歧的事件：第 ${divergence.index} 筆（0 起算）`,
        `  檔案：${show(divergence.recorded)}`,
        `  重跑：${show(divergence.replayed)}`,
      ].join('\n'),
    );
  }
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
