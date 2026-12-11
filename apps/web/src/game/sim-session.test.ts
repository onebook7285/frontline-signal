import { cp1Content } from '@frontline-signal/content';
import { deriveMatchStats } from '@frontline-signal/sim';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdBody, moveBody, produceBody } from '../commands';
import { SimSession } from './sim-session';

function startSession(speed = 1): SimSession {
  const session = new SimSession(cp1Content, 7, { speed });
  session.start();
  return session;
}

function finishSession(): void {
  // speed 60 → 3000 ticks；足夠讓 AI 打完一般局，終局後 timer 會自行停止。
  vi.advanceTimersByTime(100 * 50);
}

describe('SimSession（真資料＋AI）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('開局視圖由 buildPlayerView 產生，還沒有單位或結算結果', () => {
    const session = startSession();
    const view = session.getView();

    expect(view.tick).toBe(0);
    expect(view.supply).toBe(cp1Content.rules.startingSupply);
    expect(view.ownUnits).toEqual([]);
    expect(view.seenZones.length).toBeGreaterThan(0);
    expect(session.getMatchResult()).toBeNull();
    session.dispose();
  });

  it('生產經 GameLoop 生效；tick 推進後單位出生', () => {
    const session = startSession();
    const command = session.submit(produceBody('infantry'));
    expect(command).toMatchObject({ tick: 1, side: 'A', seq: 1, kind: 'produce' });

    vi.advanceTimersByTime(100);
    let view = session.getView();
    expect(view.tick).toBe(1);
    expect(view.supply).toBe(cp1Content.rules.startingSupply - 30);
    expect(view.productionQueue).toHaveLength(1);
    expect(view.population.used).toBe(1);
    expect(session.takeFeedback()).toMatchObject({
      kind: 'accepted',
      commandKind: 'produce',
    });

    vi.advanceTimersByTime(5000);
    view = session.getView();
    expect(view.tick).toBe(51);
    expect(view.productionQueue).toHaveLength(0);
    expect(view.ownUnits).toHaveLength(1);
    expect(view.ownUnits[0]?.zone).toBe(
      cp1Content.map.spawns.find((spawn) => spawn.side === 'A')?.zone,
    );
    session.dispose();
  });

  it('B 方 AI 只靠自己的視圖就下令並生產', () => {
    const session = startSession(60);
    finishSession();

    const result = session.getMatchResult();
    expect(result).not.toBeNull();
    if (!result) return;
    expect(
      result.events.some((event) => event.kind === 'commandAccepted' && event.payload.side === 'B'),
    ).toBe(true);
    expect(
      result.events.some((event) => event.kind === 'unitSpawned' && event.payload.side === 'B'),
    ).toBe(true);
    session.dispose();
  });

  it('speed 參數會在同一個 interval 推進多個 tick', () => {
    const session = startSession(20);
    vi.advanceTimersByTime(100);
    expect(session.getView().tick).toBe(20);
    session.dispose();
  });

  it('暫停凍結 tick；暫停中送出的指令在恢復後生效', () => {
    const session = startSession();
    session.submit(produceBody('infantry'));
    vi.advanceTimersByTime(5100);

    const unit = session.getView().ownUnits[0];
    expect(unit).toBeDefined();
    if (!unit) return;
    const destination = cp1Content.map.zones.find((zone) => zone.id !== unit.zone)?.id;
    expect(destination).toBeDefined();
    if (!destination) return;

    session.submit(moveBody([unit.entityId], destination));
    vi.advanceTimersByTime(100);
    expect(session.getView().ownUnits[0]?.order).toBe('move');
    expect(session.getView().ownUnits[0]?.movement).not.toBeNull();
    expect(session.takeFeedback()).toMatchObject({ kind: 'accepted', commandKind: 'move' });

    session.control({ kind: 'pause' });
    const pausedTick = session.getView().tick;
    vi.advanceTimersByTime(1000);
    expect(session.getView().tick).toBe(pausedTick);

    const hold = session.submit(holdBody([unit.entityId]));
    expect(hold.tick).toBe(pausedTick + 1);
    session.control({ kind: 'resume' });
    vi.advanceTimersByTime(100);
    expect(session.getView().tick).toBe(pausedTick + 1);
    expect(session.getView().ownUnits[0]?.order).toBe('hold');
    expect(session.takeFeedback()).toMatchObject({ kind: 'accepted', commandKind: 'hold' });
    session.dispose();
  });

  it('終局後才提供完整結果，統計由 deriveMatchStats 推導', () => {
    const session = startSession(60);
    finishSession();

    const result = session.getMatchResult();
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.view.outcome).not.toBeNull();
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.stats).toEqual(deriveMatchStats(result.events));
    expect(result.stats.outcome).toMatchObject({
      winner: result.view.outcome?.winner,
      reason: result.view.outcome?.reason,
      endedAtTick: result.view.outcome?.endedAtTick,
    });
    session.dispose();
  });
});
