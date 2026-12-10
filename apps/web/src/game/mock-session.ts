import type { ContentBundle } from '@frontline-signal/content';
import {
  mockFinishedPlayerView,
  mockPlayerView,
  type Command,
  type GameEvent,
  type LoopControl,
  type PlayerView,
} from '@frontline-signal/sim';
import type { CommandSource } from '../commands';
import { mockEvents } from '../mocks/mock-events';
import { deriveMockStats } from '../mocks/mock-stats';
import type { GameSession, MatchStatsView, PlayerSide, SessionChange } from './types';

const TICK_MS = 100;

/**
 * CP1-06 的對局 adapter：先用 packages/sim 匯出的 mock PlayerView 跑畫面與指令管線。
 * CP1-03～05 合併後，以同樣的 GameSession 介面接上真正的 step／buildPlayerView。
 */
export class MockSession implements GameSession, CommandSource {
  readonly mode = 'mock' as const;
  readonly side: PlayerSide = 'A';

  private readonly content: ContentBundle;
  private readonly listeners = new Set<(change: SessionChange) => void>();
  private readonly commands: Command<PlayerSide>[] = [];
  private readonly events: GameEvent[] = [...mockEvents];
  private view: PlayerView<PlayerSide> = mockPlayerView;
  private tick = mockPlayerView.tick;
  private seq = 0;
  private paused = false;
  private finished = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(content: ContentBundle) {
    this.content = content;
  }

  start(): void {
    if (this.timer !== null || this.finished) return;
    this.timer = setInterval(() => {
      if (this.paused || this.finished) return;
      this.tick += 1;
      this.emit('tick');
    }, TICK_MS);
  }

  getView(): PlayerView<PlayerSide> {
    if (this.finished) return this.view;
    return { ...this.view, tick: this.tick };
  }

  getEvents(): readonly GameEvent[] {
    return [...this.events];
  }

  getStats(): MatchStatsView {
    return deriveMockStats(this.events, this.content.units.units);
  }

  getSubmittedCommands(): readonly Command<PlayerSide>[] {
    return [...this.commands];
  }

  submit(command: Command<PlayerSide>): void {
    if (this.finished) return;
    this.commands.push(command);
    this.emit('command');
  }

  control(control: LoopControl): void {
    if (this.finished) return;
    const paused = control.kind === 'pause';
    if (this.paused === paused) return;
    this.paused = paused;
    this.emit('pause');
  }

  isPaused(): boolean {
    return this.paused;
  }

  isFinished(): boolean {
    return this.finished;
  }

  /** 灰盒展示用：CP1-05 合併前也可以查看結算頁。 */
  finishMatch(): void {
    if (this.finished) return;
    this.finished = true;
    this.paused = false;
    this.stopTimer();
    this.view = mockFinishedPlayerView;
    this.tick = mockFinishedPlayerView.tick;
    this.emit('view');
  }

  currentTick(): number {
    return this.tick;
  }

  nextCommandMeta(): { readonly seq: number; readonly commandId: string } {
    this.seq += 1;
    return { seq: this.seq, commandId: `cmd-${this.seq}` };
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
