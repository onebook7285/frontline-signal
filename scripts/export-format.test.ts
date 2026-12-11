import { cp1Content } from '@frontline-signal/content';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { produceBody } from '../apps/web/src/commands';
import { buildEventExport } from '../apps/web/src/export';
import { SimSession } from '../apps/web/src/game/sim-session';
import { analyzeMatch, buildAdjacency, parseEventLog } from './analyze-playtest.mjs';

// CP1-06：結算頁下載的事件 JSON 要能被 CP1-07 的分析腳本直接讀取。

describe('事件紀錄格式', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('包含 rulesVersion、viewSide 與完整事件流，分析腳本可解析', () => {
    vi.useFakeTimers();
    const session = new SimSession(cp1Content, 7);
    session.start();
    session.submit(produceBody('infantry'));
    vi.advanceTimersByTime(5100);

    const view = session.getView();
    const events = session.getEvents();
    const payload = buildEventExport(view, events, session.seed);

    expect(payload.rulesVersion).toBe(view.rulesVersion);
    expect(payload.viewSide).toBe('A');
    expect(payload.seed).toBe(7);
    expect(payload.events).toHaveLength(events.length);
    expect(payload.events.some((event) => event.kind === 'commandAccepted')).toBe(true);
    expect(payload.events.some((event) => event.kind === 'unitSpawned')).toBe(true);

    const parsed = parseEventLog(payload);
    expect(parsed.playerSide).toBe('A');
    expect(parsed.rulesVersion).toBe(view.rulesVersion);
    expect(parsed.events).toHaveLength(events.length);

    const analysis = analyzeMatch(parsed.events, {
      playerSide: 'A',
      adjacency: buildAdjacency(cp1Content.map),
      ticksPerSecond: cp1Content.rules.ticksPerSecond,
    });
    expect(analysis.playerSide).toBe('A');
    expect(analysis.aiSide).toBe('B');
    expect(analysis.matchLength).toBeNull();
    session.dispose();
  });
});
