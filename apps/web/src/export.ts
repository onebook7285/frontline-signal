import type { GameEvent, PlayerView } from '@frontline-signal/sim';
import type { PlayerSide } from './game/types';

/** 結算頁下載的事件紀錄格式；scripts/analyze-playtest.mjs 會讀 viewSide、rulesVersion 與 events。 */
export interface EventExport {
  readonly schemaVersion: 1;
  readonly rulesVersion: string;
  readonly viewSide: PlayerSide;
  readonly seed: number;
  readonly exportedAtTick: number;
  readonly outcome: PlayerView<PlayerSide>['outcome'];
  readonly events: readonly GameEvent[];
}

export function buildEventExport(
  view: PlayerView<PlayerSide>,
  events: readonly GameEvent[],
  seed: number,
): EventExport {
  return {
    schemaVersion: 1,
    rulesVersion: view.rulesVersion,
    viewSide: view.side,
    seed,
    exportedAtTick: view.tick,
    outcome: view.outcome,
    events,
  };
}
