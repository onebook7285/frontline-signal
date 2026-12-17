// CP1-07b：用匯出檔裡的 replay（rulesVersion＋seed＋指令序列）以 runReplay 重跑，
// 比對 hashEvents 是否和檔案裡的事件流一致（AGENTS.md 不變式 2）。
// CLI 見 scripts/replay-playtest.mjs（npm run replay:playtest -- <匯出.json>）。

import type { ContentBundle } from '@frontline-signal/content';
import {
  createVisibility,
  hashEvents,
  runReplay,
  type Command,
  type GameEvent,
  type Replay,
} from '@frontline-signal/sim';

/** 檔案本身不能重跑（格式不對、沒有 replay、rulesVersion 不同）；不會重跑。 */
export class ReplayInputError extends Error {
  override readonly name = 'ReplayInputError';
}

export interface ReplayDivergence {
  /** 第一個不同的事件在事件流中的位置（0 起算）。 */
  readonly index: number;
  /** 檔案裡的事件；檔案較短時為 null。 */
  readonly recorded: unknown;
  /** 重跑得到的事件；重跑較短時為 null。 */
  readonly replayed: GameEvent | null;
}

export type ReplayCheck =
  | {
      readonly ok: true;
      readonly hash: string;
      readonly events: number;
      readonly commands: number;
    }
  | {
      readonly ok: false;
      readonly recordedHash: string;
      readonly replayedHash: string;
      readonly recordedEvents: number;
      readonly replayedEvents: number;
      readonly commands: number;
      readonly firstDivergence: ReplayDivergence;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 讀前端匯出（schemaVersion 2）裡的 replay 與事件流；格式不對就丟 ReplayInputError。 */
export function readReplayExport(data: unknown): {
  readonly replay: Replay;
  readonly events: readonly unknown[];
} {
  if (!isRecord(data)) throw new ReplayInputError('匯出檔格式錯誤：需要 JSON 物件');
  const schemaVersion = data['schemaVersion'];
  if (schemaVersion !== 2) {
    throw new ReplayInputError(
      `匯出檔的 schemaVersion 是 ${JSON.stringify(schemaVersion)}；只有 schemaVersion 2 帶指令序列，可以重現`,
    );
  }
  const replay = data['replay'];
  if (
    !isRecord(replay) ||
    typeof replay['rulesVersion'] !== 'string' ||
    !Number.isSafeInteger(replay['seed']) ||
    !Array.isArray(replay['commands'])
  ) {
    throw new ReplayInputError('匯出檔的 replay 格式錯誤：需要 rulesVersion、seed、commands');
  }
  for (const [index, command] of replay['commands'].entries()) {
    if (
      !isRecord(command) ||
      typeof command['tick'] !== 'number' ||
      (command['side'] !== 'A' && command['side'] !== 'B') ||
      typeof command['kind'] !== 'string'
    ) {
      throw new ReplayInputError(`replay.commands[${index}] 格式錯誤：需要 tick、side、kind`);
    }
  }
  if (typeof data['rulesVersion'] === 'string' && data['rulesVersion'] !== replay['rulesVersion']) {
    throw new ReplayInputError(
      `匯出檔的 rulesVersion（${data['rulesVersion']}）與 replay.rulesVersion（${replay['rulesVersion']}）不同`,
    );
  }
  const events = data['events'];
  if (!Array.isArray(events)) throw new ReplayInputError('匯出檔格式錯誤：需要 events 陣列');
  return {
    replay: {
      rulesVersion: replay['rulesVersion'],
      seed: replay['seed'] as number,
      commands: replay['commands'] as unknown as readonly Command[],
    },
    events,
  };
}

/**
 * 重跑並比對。rulesVersion 和目前內容不同時丟 ReplayInputError，不重跑。
 * 一致與否以 hashEvents 判定；不一致時找出第一個不同的事件。
 */
export function checkReplay(data: unknown, content: ContentBundle): ReplayCheck {
  const { replay, events: recorded } = readReplayExport(data);
  if (replay.rulesVersion !== content.rules.rulesVersion) {
    throw new ReplayInputError(
      `rulesVersion 不同：檔案是 ${replay.rulesVersion}，目前內容是 ${content.rules.rulesVersion}；不重跑`,
    );
  }
  const replayed = runReplay(content, replay, createVisibility).events;
  const recordedHash = hashEvents(recorded as readonly GameEvent[]);
  const replayedHash = hashEvents(replayed);
  if (recordedHash === replayedHash) {
    return {
      ok: true,
      hash: replayedHash,
      events: replayed.length,
      commands: replay.commands.length,
    };
  }
  let index = 0;
  const length = Math.max(recorded.length, replayed.length);
  while (
    index < length &&
    JSON.stringify(recorded[index]) === JSON.stringify(replayed[index]) &&
    index < recorded.length &&
    index < replayed.length
  ) {
    index += 1;
  }
  return {
    ok: false,
    recordedHash,
    replayedHash,
    recordedEvents: recorded.length,
    replayedEvents: replayed.length,
    commands: replay.commands.length,
    firstDivergence: {
      index,
      recorded: recorded[index] ?? null,
      replayed: replayed[index] ?? null,
    },
  };
}
