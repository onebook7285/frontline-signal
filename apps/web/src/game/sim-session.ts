import type { ContentBundle } from '@frontline-signal/content';
import {
  buildPlayerView,
  createGameLoop,
  createVisibility,
  createWorld,
  deriveMatchStats,
  type Command,
  type CommandBody,
  type GameEvent,
  type GameLoop,
  type MatchStats,
  type LoopControl,
  type PlayerView,
} from '@frontline-signal/sim';
import type { CommandFeedback, GameSession, PlayerSide, SessionChange } from './types';

const TICK_MS = 100;
export const DEFAULT_SEED = 1;

/**
 * 真資料 adapter：10 Hz 推進 packages/sim 的 GameLoop。
 * 畫面每個 tick 都只從 buildPlayerView 重新取得；不把 WorldState 的其他欄位帶進 UI。
 */
export class SimSession implements GameSession {
  readonly side: PlayerSide = 'A';
  readonly seed: number;

  private readonly loop: GameLoop;
  private readonly listeners = new Set<(change: SessionChange) => void>();
  private readonly events: GameEvent[] = [];
  private view: PlayerView<PlayerSide>;
  private paused = false;
  private finished = false;
  private feedback: CommandFeedback | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(content: ContentBundle, seed: number = DEFAULT_SEED) {
    this.seed = seed;
    const world = createWorld(content, seed);
    this.loop = createGameLoop(world, createVisibility);
    this.view = buildPlayerView(this.loop.world, this.side);
  }

  start(): void {
    if (this.timer !== null || this.finished) return;
    this.timer = setInterval(() => this.advance(), TICK_MS);
  }

  getView(): PlayerView<PlayerSide> {
    return this.view;
  }

  getEvents(): readonly GameEvent[] {
    return [...this.events];
  }

  getStats(): MatchStats {
    return deriveMatchStats(this.events);
  }

  submit(body: CommandBody<PlayerSide>): Command<PlayerSide> {
    if (this.finished) throw new Error('對局已結束，不再接受指令');
    const command = this.loop.submit(this.side, body);
    this.emit('command');
    return command;
  }

  control(control: LoopControl): void {
    if (this.finished) return;
    const paused = control.kind === 'pause';
    if (this.paused === paused) return;
    this.loop.control(control);
    this.paused = paused;
    this.emit('pause');
  }

  isPaused(): boolean {
    return this.paused;
  }

  takeFeedback(): CommandFeedback | null {
    const feedback = this.feedback;
    this.feedback = null;
    return feedback;
  }

  subscribe(listener: (change: SessionChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.stopTimer();
    this.listeners.clear();
  }

  private advance(): void {
    if (this.paused || this.finished) return;
    const events = this.loop.advance();
    this.events.push(...events);
    this.captureFeedback(events);
    this.view = buildPlayerView(this.loop.world, this.side);

    if (this.view.outcome) {
      this.finished = true;
      this.stopTimer();
      this.emit('view');
      return;
    }

    this.emit('tick');
  }

  private captureFeedback(events: readonly GameEvent[]): void {
    for (const event of events) {
      if (event.kind === 'commandAccepted' && event.payload.side === this.side) {
        this.feedback = {
          kind: 'accepted',
          commandId: event.payload.commandId,
          commandKind: event.payload.command.kind,
          reason: null,
          tick: event.tick,
        };
      } else if (event.kind === 'commandRejected' && event.payload.side === this.side) {
        this.feedback = {
          kind: 'rejected',
          commandId: event.payload.commandId,
          commandKind: event.payload.command.kind,
          reason: event.payload.reason,
          tick: event.tick,
        };
      }
    }
  }

  private emit(change: SessionChange): void {
    for (const listener of this.listeners) listener(change);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
