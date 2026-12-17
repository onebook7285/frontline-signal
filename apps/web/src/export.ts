import type { GameEvent, PlayerView, Replay } from '@frontline-signal/sim';
import type { PlayerSide } from './game/types';

/**
 * 結算頁下載的事件紀錄格式。
 * - schemaVersion 1：rulesVersion、viewSide、seed、exportedAtTick、outcome、events。
 * - schemaVersion 2（CP1-07b）：再加 replay（packages/sim 的 Replay 契約：rulesVersion、seed、
 *   雙方實際送進 sim 的全部指令）。`npm run replay:playtest -- <檔案>` 用 runReplay 重跑並比對 events。
 * scripts/analyze-playtest.mjs 讀 viewSide、rulesVersion 與 events，兩種版本都接受。
 */
export interface EventExport {
  readonly schemaVersion: 2;
  readonly rulesVersion: string;
  readonly viewSide: PlayerSide;
  readonly seed: number;
  readonly exportedAtTick: number;
  readonly outcome: PlayerView<PlayerSide>['outcome'];
  readonly events: readonly GameEvent[];
  readonly replay: Replay;
}

export function buildEventExport(
  view: PlayerView<PlayerSide>,
  events: readonly GameEvent[],
  replay: Replay,
): EventExport {
  return {
    schemaVersion: 2,
    rulesVersion: view.rulesVersion,
    viewSide: view.side,
    seed: replay.seed,
    exportedAtTick: view.tick,
    outcome: view.outcome,
    events,
    replay: {
      rulesVersion: replay.rulesVersion,
      seed: replay.seed,
      commands: replay.commands,
    },
  };
}
