// AI v0 驗收（cp1-intel-greybox §5 CP1-05）：接上真實的 buildPlayerView＋createVisibility。
// - 情境 A／B：對手在 AI 的 HQ 相鄰區放假接觸。依 #19 的裁定，假接觸只出現在觀察方單位所在區的相鄰區，
//   所以 AI 的 HQ 區放固守的步兵。
// - AI 對 AI 50 局：每局在 maxMatchTicks 內有唯一終局、無例外、無卡死。
// AI 只拿到 buildPlayerView 的輸出；這個測試檔可以讀 WorldState，是因為它扮演遊戲迴圈與對手。

import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import type { CommandBody, GameEvent, Side, ZoneId } from '../contracts';
import { buildPlayerView, createVisibility } from '../intel';
import { createGameLoop } from '../loop';
import { ofKind, placeUnit } from '../test-helpers';
import { createWorld, type WorldState } from '../world';
import { createAi } from './ai';
import { createAiRng } from './rng';

// sim 的 tsconfig 不載入 DOM 或 Node 型別；只宣告 50 局摘要要用的 console.info。
declare const console: { info(message: string): void };

const TPS = cp1Content.rules.ticksPerSecond;
const AI_HQ = 'a-hq';
const BAIT_ZONE = 'a-r';

/** AI（A 方）的 HQ 區有 4 個固守的步兵；B 方已見過 a-r，可以在那裡放假接觸。 */
function baitWorld(seed: number, scanOnCooldown: boolean): WorldState {
  let world = createWorld(cp1Content, seed);
  for (let i = 0; i < 4; i += 1) {
    world = placeUnit(world, { side: 'A', unitType: 'infantry', zone: AI_HQ }).world;
  }
  const intel = world.intel;
  return {
    ...world,
    units: world.units.map((unit) => ({ ...unit, order: 'hold' as const })),
    intel: {
      ...intel,
      sides: {
        A: {
          ...intel.sides.A,
          scanReady: scanOnCooldown ? cp1Content.intel.scan.cooldownTicks : 0,
        },
        B: { ...intel.sides.B, seenZones: [...intel.sides.B.seenZones, BAIT_ZONE].sort() },
      },
    },
  };
}

/** 跑到 untilTick：A 方由 AI 操作，B 方在第 1 tick 放假接觸、之後不動。 */
function runBait(world: WorldState, untilTick: number) {
  const loop = createGameLoop(world, createVisibility);
  const ai = createAi('A', cp1Content);
  const rng = createAiRng(1);
  const events: GameEvent[] = [];
  while (loop.world.tick < untilTick && !loop.world.outcome) {
    if (loop.world.tick === 0) loop.submit('B', { kind: 'decoy', payload: { zone: BAIT_ZONE } });
    for (const body of ai.decide(buildPlayerView(loop.world, 'A'), rng)) loop.submit('A', body);
    events.push(...loop.advance());
  }
  return events;
}

const acceptedA = (events: readonly GameEvent[], kind: CommandBody['kind'], zone: ZoneId) =>
  ofKind(events, 'commandAccepted').filter(
    (event) =>
      event.payload.side === 'A' &&
      event.payload.command.kind === kind &&
      'zone' in event.payload.command.payload &&
      event.payload.command.payload.zone === zone,
  );

describe('情境 A：掃描冷卻中，假接觸調動 AI', () => {
  it.each([1, 2, 3])('種子 %s：10 秒內 AI 對該區下移動指令', (seed) => {
    const events = runBait(baitWorld(seed, true), 200);
    const appeared = ofKind(events, 'contactAppeared').find(
      (event) =>
        event.payload.viewerSide === 'A' &&
        event.payload.zone === BAIT_ZONE &&
        event.payload.isDecoy,
    );
    expect(appeared).toBeDefined();
    const moves = acceptedA(events, 'move', BAIT_ZONE);
    expect(moves.length).toBeGreaterThan(0);
    expect(acceptedA(events, 'scan', BAIT_ZONE)).toEqual([]);
    expect((moves[0]?.tick ?? Infinity) - (appeared?.tick ?? 0)).toBeLessThanOrEqual(10 * TPS);
  });
});

describe('情境 B：掃描可用，AI 先掃描、識破後不派兵', () => {
  it.each([1, 2, 3])('種子 %s', (seed) => {
    const lifetime = cp1Content.intel.decoy.lifetimeTicks;
    const events = runBait(baitWorld(seed, false), lifetime + 100);
    const appeared = ofKind(events, 'contactAppeared').find(
      (event) => event.payload.viewerSide === 'A' && event.payload.zone === BAIT_ZONE,
    );
    expect(appeared).toBeDefined();
    const scans = acceptedA(events, 'scan', BAIT_ZONE);
    expect(scans.length).toBe(1);
    expect((scans[0]?.tick ?? Infinity) - (appeared?.tick ?? 0)).toBeLessThanOrEqual(10 * TPS);
    const resolved = ofKind(events, 'scanResolved').filter(
      (event) => event.payload.side === 'A' && event.payload.zone === BAIT_ZONE,
    );
    expect(resolved.map((event) => event.payload.decoysExposed)).toEqual([1]);
    expect(acceptedA(events, 'move', BAIT_ZONE)).toEqual([]);
  });
});

// ─── AI 對 AI ─────────────────────────────────────────────────

interface SelfPlayResult {
  readonly seed: number;
  readonly endedAtTick: number;
  readonly winner: Side | null;
  readonly reason: string;
  readonly matchEndedCount: number;
  readonly decoysPlaced: number;
  /** 對手畫面上出現過的假接觸（同一個假接觸只算一次）。 */
  readonly decoysSeen: number;
  readonly outpostsDestroyed: readonly string[];
}

function selfPlay(seed: number): SelfPlayResult {
  const loop = createGameLoop(createWorld(cp1Content, seed), createVisibility);
  const aiA = createAi('A', cp1Content);
  const aiB = createAi('B', cp1Content);
  const rngA = createAiRng(seed * 2);
  const rngB = createAiRng(seed * 2 + 1);
  const events: GameEvent[] = [];
  const limit = cp1Content.rules.maxMatchTicks;
  while (!loop.world.outcome) {
    const before = loop.world.tick;
    // 卡死保護：tick 必須每次前進，且不得超過 maxMatchTicks。
    if (before >= limit) throw new Error(`種子 ${seed}：到 ${limit} tick 仍未終局`);
    for (const body of aiA.decide(buildPlayerView(loop.world, 'A'), rngA)) loop.submit('A', body);
    for (const body of aiB.decide(buildPlayerView(loop.world, 'B'), rngB)) loop.submit('B', body);
    events.push(...loop.advance());
    if (loop.world.tick !== before + 1) throw new Error(`種子 ${seed}：tick 沒有前進`);
  }
  const ended = ofKind(events, 'matchEnded');
  const seen = new Set(
    ofKind(events, 'contactAppeared')
      .filter((event) => event.payload.isDecoy)
      .map((event) => `${event.payload.viewerSide}:${event.payload.contactId}`),
  );
  return {
    seed,
    endedAtTick: loop.world.tick,
    winner: ended[0]?.payload.winner ?? null,
    reason: ended[0]?.payload.reason ?? 'none',
    matchEndedCount: ended.length,
    decoysPlaced: ofKind(events, 'decoyPlaced').length,
    decoysSeen: seen.size,
    outpostsDestroyed: ofKind(events, 'outpostDestroyed').map((event) => event.payload.structureId),
  };
}

/** 診斷用摘要（不是門檻）：HQ 擊破率、超時率、局長分布、假接觸被看見的比例。 */
function summarize(results: readonly SelfPlayResult[]): string {
  const total = results.length;
  const hq = results.filter((r) => r.reason === 'hqDestroyed' || r.reason === 'bothHqDestroyed');
  const timeout = results.filter((r) => r.reason.startsWith('timeout'));
  const minutes = results.map((r) => r.endedAtTick / (60 * TPS)).sort((a, b) => a - b);
  const pick = (q: number) => (minutes[Math.min(total - 1, Math.floor(q * total))] ?? 0).toFixed(1);
  const buckets = new Map<string, number>();
  for (const m of minutes) {
    const key = `${Math.floor(m / 2) * 2}–${Math.floor(m / 2) * 2 + 2} 分`;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const reasons = new Map<string, number>();
  for (const r of results) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  const wins = { A: 0, B: 0, draw: 0 };
  for (const r of results) wins[r.winner ?? 'draw'] += 1;
  const placed = results.reduce((sum, r) => sum + r.decoysPlaced, 0);
  const seen = results.reduce((sum, r) => sum + r.decoysSeen, 0);
  const outposts = new Map<string, number>();
  for (const r of results) {
    for (const id of r.outpostsDestroyed) outposts.set(id, (outposts.get(id) ?? 0) + 1);
  }
  return [
    `AI 對 AI ${total} 局（種子 1–${total}）`,
    `HQ 擊破率：${hq.length}/${total}；超時率：${timeout.length}/${total}`,
    `終局原因：${[...reasons].map(([k, v]) => `${k} ${v}`).join('、')}`,
    `勝方：A ${wins.A}、B ${wins.B}、平局 ${wins.draw}`,
    `局長（分）：最短 ${pick(0)}、P25 ${pick(0.25)}、中位 ${pick(0.5)}、P75 ${pick(0.75)}、最長 ${pick(1)}`,
    `局長分布：${[...buckets].map(([k, v]) => `${k} ${v}`).join('、')}`,
    `假接觸：放出 ${placed}、被對手看見 ${seen}`,
    `前哨被毀：${[...outposts].map(([k, v]) => `${k} ${v}`).join('、') || '無'}`,
  ].join('\n');
}

describe('AI 對 AI 50 局', () => {
  it('每局在 maxMatchTicks 內產生唯一終局，無例外、無卡死', { timeout: 300_000 }, () => {
    const results = Array.from({ length: 50 }, (_, index) => selfPlay(index + 1));
    for (const result of results) {
      expect(result.matchEndedCount).toBe(1);
      expect(result.endedAtTick).toBeLessThanOrEqual(cp1Content.rules.maxMatchTicks);
    }
    console.info(summarize(results));
  });
});
