import type {
  Command,
  CommandBody,
  CommandKind,
  CommandRejectReason,
  GameEvent,
  LoopControl,
  MatchStats,
  PlayerView,
} from '@frontline-signal/sim';

/** CP1 灰盒固定由玩家操作 A 方。 */
export type PlayerSide = 'A';

/** tick 只更新時走輕量更新；view／command／pause 會重新繪製整個介面。 */
export type SessionChange = 'tick' | 'view' | 'command' | 'pause';

/** 模擬核心對最近一批指令的回饋；UI 用來顯示接受或拒絕原因。 */
export interface CommandFeedback {
  readonly kind: 'accepted' | 'rejected';
  readonly commandId: string;
  readonly commandKind: CommandKind;
  readonly reason: CommandRejectReason | null;
  readonly tick: number;
}

/**
 * 前端與對局核心之間的唯一介面。
 * 下令一律是 packages/sim 的 CommandBody，由 GameLoop 產生 Command；
 * 暫停／繼續是 LoopControl，不會進入指令佇列。
 */
export interface GameSession {
  readonly side: PlayerSide;
  readonly seed: number;
  getView(): PlayerView<PlayerSide>;
  getEvents(): readonly GameEvent[];
  getStats(): MatchStats;
  submit(body: CommandBody<PlayerSide>): Command<PlayerSide>;
  control(control: LoopControl): void;
  isPaused(): boolean;
  takeFeedback(): CommandFeedback | null;
  start(): void;
  subscribe(listener: (change: SessionChange) => void): () => void;
  dispose(): void;
}
