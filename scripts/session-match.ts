// CP1-07b：不開瀏覽器，用前端 SimSession 的同一條路徑跑完一局。
// A 方由 AI v0 經 session.submit（玩家下令的路徑）下指令，B 方是 SimSession 內建的 AI；
// SimSession 的 10 Hz timer 換成手動推進，每推進一次＝一個 frame（speed 1 時就是一個 tick）。
// 給 replay fixture 產生腳本（generate-replay-fixture.mjs）與 replay 測試共用。

import type { ContentBundle } from '@frontline-signal/content';
import { createAi, createAiRng } from '@frontline-signal/sim';
import { buildEventExport, type EventExport } from '../apps/web/src/export';
import { SimSession } from '../apps/web/src/game/sim-session';
import type { MatchResult } from '../apps/web/src/game/types';

export interface SessionMatchOptions {
  /** A 方是否交給 AI v0（經 session.submit 下令）；預設 true。 */
  readonly aiPlaysA?: boolean;
  /** A 方 AI 的亂數種子；預設 seed + 1，避免兩方完全鏡像。 */
  readonly aiASeed?: number;
  /** 每個 frame 推進前呼叫：可在這裡模擬玩家下令、暫停或恢復。 */
  readonly beforeFrame?: (session: SimSession, frame: number) => void;
  /** 安全上限，避免規則改動後無窮迴圈；預設 20000 frame。 */
  readonly maxFrames?: number;
}

/** 啟動 session，但把 setInterval 換成手動：回傳推進一個 frame 的函式。 */
function startManually(session: SimSession): () => void {
  const original = globalThis.setInterval;
  let frame: (() => void) | null = null;
  globalThis.setInterval = ((callback: () => void) => {
    frame = callback;
    return 0;
  }) as unknown as typeof globalThis.setInterval;
  try {
    session.start();
  } finally {
    globalThis.setInterval = original;
  }
  if (!frame) throw new Error('SimSession.start() 沒有排程 timer');
  return frame;
}

/** 跑完一局並回傳 SimSession 的終局結果（events、replay 等，和結算頁下載用的相同）。 */
export function playSessionMatch(
  content: ContentBundle,
  seed: number,
  options: SessionMatchOptions = {},
): MatchResult {
  const session = new SimSession(content, seed, { speed: 1 });
  const aiA = options.aiPlaysA === false ? null : createAi('A', content);
  const rngA = createAiRng(options.aiASeed ?? seed + 1);
  const maxFrames = options.maxFrames ?? 20000;
  const advance = startManually(session);
  try {
    for (let frame = 0; frame < maxFrames; frame += 1) {
      options.beforeFrame?.(session, frame);
      if (aiA && !session.isPaused()) {
        for (const body of aiA.decide(session.getView(), rngA)) session.submit(body);
      }
      advance();
      const result = session.getMatchResult();
      if (result) return result;
    }
  } finally {
    session.dispose();
  }
  throw new Error(`seed ${seed}：${maxFrames} 個 frame 內沒有終局`);
}

/** fixtures/playtest/replay-export.json 的產生參數：seed，以及第幾個 frame 暫停、恢復。 */
export const REPLAY_FIXTURE = { seed: 1, pauseAtFrame: 300, resumeAtFrame: 320 } as const;

/** 產生 replay fixture 的內容（generate-replay-fixture.mjs 寫檔；測試用來確認 fixture 是最新的）。 */
export function buildReplayFixture(content: ContentBundle): EventExport {
  const result = playSessionMatch(content, REPLAY_FIXTURE.seed, {
    beforeFrame(session, frame) {
      if (frame === REPLAY_FIXTURE.pauseAtFrame) session.control({ kind: 'pause' });
      if (frame === REPLAY_FIXTURE.resumeAtFrame) session.control({ kind: 'resume' });
    },
  });
  return buildEventExport(result.view, result.events, result.replay);
}
