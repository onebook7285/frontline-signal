import type { Command, GameEvent, LoopControl, PlayerView } from '@frontline-signal/sim';

/** CP1 灰盒固定由玩家操作 A 方；真正的對局接上模擬核心後仍由這個介面提供資料。 */
export type PlayerSide = 'A';

export interface MatchStatRow {
  readonly unitType: string;
  readonly name: string;
  /** A 方（玩家）擊毀的數量。 */
  readonly killedByPlayer: number;
  /** B 方（對手）擊毀的數量。 */
  readonly killedByOpponent: number;
}

export interface MatchStatsView {
  readonly rows: readonly MatchStatRow[];
  readonly totalKilledByPlayer: number;
  readonly totalKilledByOpponent: number;
}

/** tick 只更新時走輕量更新；view／command／pause 會重新繪製整個介面。 */
export type SessionChange = 'tick' | 'view' | 'command' | 'pause';

/**
 * 前端與對局核心之間的唯一介面。
 * 下令一律是 packages/sim 的 Command；暫停／繼續是 LoopControl，不會進入指令佇列。
 */
export interface GameSession {
  readonly mode: 'mock' | 'sim';
  readonly side: PlayerSide;
  currentTick(): number;
  nextCommandMeta(): { readonly seq: number; readonly commandId: string };
  getView(): PlayerView<PlayerSide>;
  getEvents(): readonly GameEvent[];
  getStats(): MatchStatsView;
  getSubmittedCommands(): readonly Command<PlayerSide>[];
  submit(command: Command<PlayerSide>): void;
  control(control: LoopControl): void;
  isPaused(): boolean;
  start(): void;
  subscribe(listener: (change: SessionChange) => void): () => void;
  dispose(): void;
}
