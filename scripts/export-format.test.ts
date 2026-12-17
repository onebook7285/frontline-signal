import { cp1Content } from '@frontline-signal/content';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildEventExport } from '../apps/web/src/export';
import { SimSession } from '../apps/web/src/game/sim-session';
import { analyzeMatch, buildAdjacency, parseEventLog } from './analyze-playtest.mjs';

// CP1-06：結算頁下載的事件 JSON 要能被 CP1-07 的分析腳本直接讀取。

describe('事件紀錄格式', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('終局結果包含 rulesVersion、viewSide、完整事件流與 replay（schema 2），分析腳本可解析', () => {
    vi.useFakeTimers();
    const session = new SimSession(cp1Content, 7, { speed: 60 });
    session.start();
    expect(session.getMatchResult()).toBeNull();
    vi.advanceTimersByTime(100 * 50);

    const result = session.getMatchResult();
    expect(result).not.toBeNull();
    if (!result) return;
    const payload = buildEventExport(result.view, result.events, result.replay);

    expect(payload.rulesVersion).toBe(result.view.rulesVersion);
    expect(payload.viewSide).toBe('A');
    expect(payload.seed).toBe(7);
    expect(payload.schemaVersion).toBe(2);
    expect(payload.replay.seed).toBe(7);
    expect(payload.replay.rulesVersion).toBe(result.view.rulesVersion);
    expect(payload.replay.commands.some((command) => command.side === 'B')).toBe(true);
    expect(payload.events).toHaveLength(result.events.length);
    expect(payload.events.some((event) => event.kind === 'matchEnded')).toBe(true);
    expect(payload.events.some((event) => event.kind === 'commandAccepted')).toBe(true);
    expect(payload.events.some((event) => event.kind === 'unitSpawned')).toBe(true);

    const parsed = parseEventLog(payload);
    expect(parsed.playerSide).toBe('A');
    expect(parsed.rulesVersion).toBe(result.view.rulesVersion);
    expect(parsed.events).toHaveLength(result.events.length);

    const analysis = analyzeMatch(parsed.events, {
      playerSide: 'A',
      adjacency: buildAdjacency(cp1Content.map),
      ticksPerSecond: cp1Content.rules.ticksPerSecond,
    });
    expect(analysis.playerSide).toBe('A');
    expect(analysis.aiSide).toBe('B');
    expect(analysis.matchLength).not.toBeNull();
    session.dispose();
  });
});
