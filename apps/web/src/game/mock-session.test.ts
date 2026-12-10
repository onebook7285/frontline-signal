import { cp1Content } from '@frontline-signal/content';
import type { EntityId } from '@frontline-signal/sim';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueHold, issueMove } from '../commands';
import { MockSession } from './mock-session';

const unit = (id: number) => id as EntityId<'A'>;

describe('MockSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tick 在前景推進，暫停時凍結，繼續後恢復', () => {
    const session = new MockSession(cp1Content);
    session.start();

    const startTick = session.getView().tick;
    vi.advanceTimersByTime(500);
    const runningTick = session.getView().tick;
    expect(runningTick).toBeGreaterThan(startTick);

    session.control({ kind: 'pause' });
    expect(session.isPaused()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(session.getView().tick).toBe(runningTick);

    session.control({ kind: 'resume' });
    expect(session.isPaused()).toBe(false);
    vi.advanceTimersByTime(300);
    expect(session.getView().tick).toBeGreaterThan(runningTick);
    session.dispose();
  });

  it('submit 只收 Command；暫停／繼續不進入指令列表', () => {
    const session = new MockSession(cp1Content);
    session.control({ kind: 'pause' });
    const command = issueHold(session, [unit(1)]);
    session.submit(command);

    expect(session.getSubmittedCommands()).toEqual([command]);
    expect(session.getSubmittedCommands().map((entry) => entry.kind)).toEqual(['hold']);

    const move = issueMove(session, [unit(1)], 'zone-next');
    expect(move.tick).toBe(session.getView().tick + 1);
    session.submit(move);
    expect(session.getSubmittedCommands()).toHaveLength(2);
    session.dispose();
  });

  it('finishMatch 顯示結算資料並停止迴圈', () => {
    const session = new MockSession(cp1Content);
    session.start();
    session.finishMatch();

    const view = session.getView();
    expect(view.outcome).not.toBeNull();
    expect(view.outcome?.winner).toBe('A');
    expect(view.tick).toBe(5130);
    expect(session.getStats().rows).toHaveLength(cp1Content.units.units.length);
    expect(session.getEvents().some((event) => event.kind === 'matchEnded')).toBe(true);

    const frozenTick = view.tick;
    vi.advanceTimersByTime(1000);
    expect(session.getView().tick).toBe(frozenTick);
    session.dispose();
  });
});
