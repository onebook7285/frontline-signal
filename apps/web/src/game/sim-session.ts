import type { ContentBundle } from '@frontline-signal/content';
import {
  buildPlayerView,
  createAi,
  createAiRng,
  createGameLoop,
  createVisibility,
  createWorld,
  deriveMatchStats,
  type AiPlayer,
  type AiRng,
  type Command,
  type CommandBody,
  type GameEvent,
  type GameLoop,
  type LoopControl,
  type PlayerView,
} from '@frontline-signal/sim';
import type { CommandFeedback, GameSession, MatchResult, PlayerSide, SessionChange } from './types';

const TICK_MS = 100;
export const DEFAULT_SEED = 1;

export interface SimSessionOptions {
  /** 每個 100 ms 推進幾個 tick；預設 1（10 Hz）。e2e 可用 URL 參數加速。 */
  readonly speed?: number;
}

/**
 * 真資料 adapter：10 Hz 推進 packages/sim 的 GameLoop，B 方由 AI v0 控制。
 * 畫面每個 tick 都只從 buildPlayerView 重新取得；不把 WorldState 的其他欄位帶進 UI。
 */
export class SimSession implements GameSession {
  readonly side: PlayerSide = 'A';
  readonly seed: number;

  private readonly loop: GameLoop;
  private readonly ai: AiPlayer<'B'>;
  private readonly aiRng: AiRng;
  private readonly ticksPerAdvance: number;
  private readonly listeners = new Set<(change: SessionChange) => void>();
  private readonly events: GameEvent[] = [];
  private view: PlayerView<PlayerSide>;
  private paused = false;
  private finished = false;
  private feedback: CommandFeedback | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    content: ContentBundle,
    seed: number = DEFAULT_SEED,
    options: SimSessionOptions = {},
  ) {
    this.seed = seed;
    const speed = options.speed ?? 1;
    this.ticksPerAdvance = Number.isFinite(speed)
      ? Math.max(1, Math.min(60, Math.floor(speed)))
      : 1;
    const world = createWorld(content, seed);
    this.loop = createGameLoop(world, createVisibility);
    this.ai = createAi('B', content);
    this.aiRng = createAiRng(seed);
    this.view = buildPlayerView(this.loop.world, this.side);
  }

  start(): void {
    if (this.timer !== null || this.finished) return;
    this.timer = setInterval(() => this.advanceFrame(), TICK_MS);
  }

  getView(): PlayerView<PlayerSide> {
    return this.view;
  }

  /** 終局前回傳 null；呈現層在對局中拿不到對手事件或統計。 */
  getMatchResult(): MatchResult | null {
    if (!this.view.outcome) return null;
    return {
      view: this.view,
      stats: deriveMatchStats(this.events),
      events: [...this.events],
      // 指令記錄點：GameLoop.advance() 把每 tick 的指令送進 step 前寫入 commandLog
      // （暫停中排入的指令已改成實際生效的 tick），所以這就是 sim 收到的完整指令序列。
      replay: {
        rulesVersion: this.view.rulesVersion,
        seed: this.seed,
        commands: [...this.loop.commandLog],
      },
    };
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

  private advanceFrame(): void {
    if (this.paused || this.finished) return;

    for (let step = 0; step < this.ticksPerAdvance; step += 1) {
      // AI 只看自己的 PlayerView；每 tick 都可呼叫，AI 內部會依 decisionIntervalTicks 節流。
      const aiView = buildPlayerView(this.loop.world, this.ai.side);
      for (const body of this.ai.decide(aiView, this.aiRng)) {
        this.loop.submit(this.ai.side, body);
      }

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
