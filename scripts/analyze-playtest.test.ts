import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp1Content } from '@frontline-signal/content';
import {
  buildPlayerView,
  createWorld,
  runReplay,
  type Command,
  type CommandBody,
  type CommandId,
  type ContactId,
  type DecoyId,
  type EntityId,
  type GameEvent,
  type GameEventKind,
  type GameEventPayloads,
  type Side,
  type ZoneId,
} from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import { buildEventExport } from '../apps/web/src/export';
import {
  NOT_MEASURED,
  analyzeMatch,
  buildAdjacency,
  parseEventLog,
  rulesVersionWarning,
  summarize,
} from './analyze-playtest.mjs';

// CP1-07：分析腳本的配對規則（cp1-intel-greybox §5 CP1-07）。
// 假接觸、掃描、接觸群事件在 CP1-04 合併前由模擬核心之外手寫，型別照 contracts.ts 的 GameEvent。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./analyze-playtest.mjs', import.meta.url));
const adjacency = buildAdjacency(cp1Content.map);
const ticksPerSecond = cp1Content.rules.ticksPerSecond;
const windowTicks = 20 * ticksPerSecond;

// 地圖上的區：取自資料表，再用相鄰關係挑出測試需要的組合，不寫死區域 ID。
const zones = cp1Content.map.zones.map((zone) => zone.id);
const intelZone = zones.find((zone) => (adjacency.get(zone)?.size ?? 0) >= 3) as ZoneId;
const neighbour = [...(adjacency.get(intelZone) ?? [])][0] as ZoneId;
/** 與 intelZone 距離 2：不是本區也不相鄰（「跨兩區」）。 */
const twoAway = zones.find(
  (zone) =>
    zone !== intelZone &&
    !adjacency.get(intelZone)?.has(zone) &&
    [...(adjacency.get(zone) ?? [])].some((mid) => adjacency.get(intelZone)?.has(mid)),
) as ZoneId;

type Draft = {
  [K in GameEventKind]: { tick: number; kind: K; payload: GameEventPayloads[K] };
}[GameEventKind];

/** 依序配發事件 id（事件流序號從 0 起連續）。 */
function stream(drafts: readonly Draft[]): GameEvent[] {
  return drafts.map((draft, id) => ({ ...draft, id }) as GameEvent);
}

let seq = 100;
function accepted(tick: number, side: Side, body: CommandBody): Draft {
  seq += 1;
  return {
    tick,
    kind: 'commandAccepted',
    payload: { side, seq, commandId: `${side}-${seq}` as CommandId, command: body },
  } as Draft;
}

function move(tick: number, side: Side, zone: ZoneId): Draft {
  return accepted(tick, side, {
    kind: 'move',
    payload: { entityIds: [1 as EntityId<typeof side>], zone },
  } as CommandBody);
}

function scanCommand(tick: number, side: Side, zone: ZoneId): Draft {
  return accepted(tick, side, { kind: 'scan', payload: { zone } });
}

function contact(
  tick: number,
  viewerSide: Side,
  zone: ZoneId,
  decoyOwnerSide: Side | null = null,
): Draft {
  return {
    tick,
    kind: 'contactAppeared',
    payload: {
      viewerSide,
      contactId: `${viewerSide}-c${tick}` as ContactId,
      zone,
      size: decoyOwnerSide ? 'medium' : 'small',
      isDecoy: decoyOwnerSide !== null,
      decoyOwnerSide,
    },
  } as Draft;
}

function scanResolved(tick: number, side: Side, zone: ZoneId): Draft {
  return {
    tick,
    kind: 'scanResolved',
    payload: { side, zone, confirmedCount: 1, decoysExposed: 0 },
  };
}

function decoyPlaced(tick: number, side: Side, zone: ZoneId): Draft {
  return {
    tick,
    kind: 'decoyPlaced',
    payload: {
      side,
      decoyId: 1 as DecoyId,
      contactId: `${side === 'A' ? 'B' : 'A'}-c${tick}` as ContactId,
      zone,
    },
  } as Draft;
}

function ended(tick: number): Draft {
  return { tick, kind: 'matchEnded', payload: { winner: 'A', reason: 'hqDestroyed' } };
}

function analyze(drafts: readonly Draft[], playerSide: Side = 'A') {
  return analyzeMatch(stream(drafts), { playerSide, adjacency, ticksPerSecond });
}

describe('測試用的區域組合', () => {
  it('從資料表找得到本區、相鄰區與距離 2 的區', () => {
    expect(intelZone).toBeDefined();
    expect(adjacency.get(intelZone)?.has(neighbour)).toBe(true);
    expect(twoAway).toBeDefined();
    expect(adjacency.get(intelZone)?.has(twoAway)).toBe(false);
  });
});

describe('情報影響部署', () => {
  it('接觸後 20 秒內移動到該區或相鄰區都配對', () => {
    const sameZone = analyze([contact(100, 'A', intelZone), move(150, 'A', intelZone)]);
    expect(sameZone.intelInfluence).toMatchObject({
      intelEvents: 1,
      matched: 1,
      atLeastOnce: true,
    });
    const adjacent = analyze([contact(100, 'A', intelZone), move(150, 'A', neighbour)]);
    expect(adjacent.intelInfluence.matched).toBe(1);
    expect(adjacent.intelInfluence.pairs[0]).toMatchObject({ zone: intelZone, moveTo: neighbour });
  });

  it('掃描結果後的移動也配對', () => {
    const result = analyze([
      scanCommand(90, 'A', intelZone),
      scanResolved(100, 'A', intelZone),
      move(120, 'A', neighbour),
    ]);
    expect(result.intelInfluence).toMatchObject({ intelEvents: 1, matched: 1 });
    expect(result.intelInfluence.pairs[0]?.intelKind).toBe('scanResolved');
  });

  it('反例：跨兩區的移動不配對', () => {
    const result = analyze([contact(100, 'A', intelZone), move(150, 'A', twoAway)]);
    expect(result.intelInfluence).toMatchObject({ intelEvents: 1, matched: 0, atLeastOnce: false });
  });

  it('反例：同一情報事件後的重複指令只算一次，配對的是第一個', () => {
    const result = analyze([
      contact(100, 'A', intelZone),
      move(110, 'A', twoAway),
      move(120, 'A', neighbour),
      move(130, 'A', intelZone),
      move(140, 'A', intelZone),
    ]);
    expect(result.intelInfluence.matched).toBe(1);
    expect(result.intelInfluence.pairs[0]).toMatchObject({ moveTo: neighbour, delayTicks: 20 });
  });

  it('20 秒邊界：剛好 200 tick 配對，201 tick 不配對', () => {
    expect(
      analyze([contact(100, 'A', intelZone), move(100 + windowTicks, 'A', intelZone)])
        .intelInfluence.matched,
    ).toBe(1);
    expect(
      analyze([contact(100, 'A', intelZone), move(101 + windowTicks, 'A', intelZone)])
        .intelInfluence.matched,
    ).toBe(0);
  });

  it('情報事件之前（含同 tick 先套用）的指令不配對', () => {
    const result = analyze([move(100, 'A', intelZone), contact(100, 'A', intelZone)]);
    expect(result.intelInfluence.matched).toBe(0);
  });

  it('兩個情報事件各自配對；不是玩家看到的接觸、對手的掃描與非 move 指令都不算', () => {
    const result = analyze([
      contact(100, 'B', intelZone),
      scanResolved(100, 'B', intelZone),
      contact(100, 'A', intelZone, 'B'),
      scanResolved(110, 'A', neighbour),
      scanCommand(120, 'A', intelZone),
      move(130, 'A', intelZone),
    ]);
    expect(result.intelInfluence.intelEvents).toBe(2);
    expect(result.intelInfluence.matched).toBe(2);
  });
});

describe('欺敵有效', () => {
  it('AI 看到玩家的假接觸後移往該區或相鄰區算一次；AI 的掃描不算', () => {
    const result = analyze([
      decoyPlaced(100, 'A', intelZone),
      contact(100, 'B', intelZone, 'A'),
      scanCommand(110, 'B', intelZone),
      move(150, 'B', neighbour),
      move(160, 'B', intelZone),
    ]);
    expect(result.decoyEffect).toMatchObject({
      decoysPlaced: 1,
      decoyContactsSeenByAi: 1,
      lured: 1,
      atLeastOnce: true,
      status: 'MEASURED',
    });
  });

  it('反例：AI 對真實接觸的調動不算', () => {
    const result = analyze([
      decoyPlaced(100, 'A', intelZone),
      contact(100, 'B', intelZone, 'A'),
      contact(400, 'B', neighbour),
      move(420, 'B', neighbour),
    ]);
    expect(result.decoyEffect).toMatchObject({ lured: 0, atLeastOnce: false, status: 'MEASURED' });
  });

  it('反例：AI 跨兩區的移動與超過 20 秒的移動不算；玩家自己的移動也不算', () => {
    const result = analyze([
      decoyPlaced(100, 'A', intelZone),
      contact(100, 'B', intelZone, 'A'),
      move(120, 'B', twoAway),
      move(130, 'A', intelZone),
      move(101 + windowTicks, 'B', intelZone),
    ]);
    expect(result.decoyEffect.lured).toBe(0);
  });

  it('玩家沒使用假接觸：NOT MEASURED，不進分母', () => {
    const result = analyze([contact(100, 'B', intelZone), move(120, 'B', intelZone), ended(600)]);
    expect(result.decoyEffect).toMatchObject({ status: NOT_MEASURED, atLeastOnce: null });
    expect(summarize([result]).decoyEffect).toEqual({
      denominator: 0,
      numerator: 0,
      rate: NOT_MEASURED,
    });
  });

  it('AI 放的假接觸不算玩家的欺敵，玩家方可以是 B', () => {
    const result = analyze(
      [
        decoyPlaced(100, 'A', intelZone),
        contact(100, 'B', intelZone, 'A'),
        move(120, 'B', intelZone),
      ],
      'B',
    );
    expect(result.decoyEffect.status).toBe(NOT_MEASURED);
    // 對玩家 B 而言，A 放的假接觸是 B 看到的情報，之後 B 的移動配對為情報影響部署。
    expect(result.intelInfluence.matched).toBe(1);
  });
});

describe('局長與彙總', () => {
  it('局長＝matchEnded 的 tick ÷ 600；沒有 matchEnded 時為 null', () => {
    expect(analyze([ended(5400)]).matchLength).toEqual({ endTick: 5400, minutes: 9 });
    expect(analyze([contact(100, 'A', intelZone)]).matchLength).toBeNull();
  });

  it('彙總：局長中位數、欺敵分母只含用過假接觸的局', () => {
    const lured = analyze([
      decoyPlaced(100, 'A', intelZone),
      contact(100, 'B', intelZone, 'A'),
      move(150, 'B', intelZone),
      ended(4800),
    ]);
    const notLured = analyze([decoyPlaced(100, 'A', intelZone), ended(6000)]);
    const noDecoy = analyze([contact(100, 'A', intelZone), move(120, 'A', intelZone), ended(7200)]);
    const summary = summarize([lured, notLured, noDecoy]);
    expect(summary.decoyEffect).toEqual({ denominator: 2, numerator: 1, rate: 0.5 });
    expect(summary.intelInfluence).toEqual({ matchesWithPair: 1, rate: 1 / 3 });
    expect(summary.matchLength).toEqual({ measured: 3, medianMinutes: 10 });
    expect(summarize([]).matchLength.medianMinutes).toBe(NOT_MEASURED);
  });
});

describe('真實事件流（runReplay）', () => {
  // 模擬核心產生 produce／spawn／move 事件；情報事件照 contracts.ts 型別插入事件流。
  const infantry = cp1Content.units.units.find((unit) => unit.id === 'infantry');
  const firstEntity = 1 as EntityId<'A'>;
  const commands: Command[] = [
    {
      tick: 1,
      side: 'A',
      seq: 1,
      commandId: 'A-1' as CommandId,
      kind: 'produce',
      payload: { unitType: 'infantry' },
    },
    {
      tick: 200,
      side: 'A',
      seq: 2,
      commandId: 'A-2' as CommandId,
      kind: 'move',
      payload: { entityIds: [firstEntity], zone: neighbour },
    },
    {
      tick: 210,
      side: 'A',
      seq: 3,
      commandId: 'A-3' as CommandId,
      kind: 'move',
      payload: { entityIds: [firstEntity], zone: intelZone },
    },
  ];
  const real = runReplay(
    cp1Content,
    { rulesVersion: cp1Content.rules.rulesVersion, seed: 7, commands },
    { isConfirmed: () => false },
    { untilTick: 400 },
  ).events;

  /** 把手寫事件插到同 tick 的真實事件之後，重新配發連續的 id。 */
  function merge(extra: readonly Draft[]): GameEvent[] {
    const drafts: Draft[] = [];
    const pending = [...extra].sort((a, b) => a.tick - b.tick);
    for (const event of real) {
      while (pending.length > 0 && (pending[0]?.tick ?? 0) < event.tick) {
        drafts.push(pending.shift() as Draft);
      }
      drafts.push({ tick: event.tick, kind: event.kind, payload: event.payload } as Draft);
    }
    drafts.push(...pending);
    return stream(drafts);
  }

  it('模擬核心接受了兩個 move（前提）', () => {
    expect(infantry).toBeDefined();
    const moves = real.filter(
      (event) => event.kind === 'commandAccepted' && event.payload.command.kind === 'move',
    );
    expect(moves.map((event) => event.tick)).toEqual([200, 210]);
  });

  it('接觸後 20 秒內的真實 move 配對一次，重複的 move 不再配對', () => {
    const events = merge([contact(190, 'A', intelZone)]);
    const result = analyzeMatch(events, { playerSide: 'A', adjacency, ticksPerSecond });
    expect(result.intelInfluence).toMatchObject({ intelEvents: 1, matched: 1 });
    expect(result.intelInfluence.pairs[0]).toMatchObject({ moveTo: neighbour, delayTicks: 10 });
  });

  it('接觸在 move 之後才出現就不配對', () => {
    const events = merge([contact(300, 'A', intelZone)]);
    const result = analyzeMatch(events, { playerSide: 'A', adjacency, ticksPerSecond });
    expect(result.intelInfluence.matched).toBe(0);
  });

  it('事件流可以序列化成 JSON 再讀回（下載檔的格式）', () => {
    const events = merge([contact(190, 'A', intelZone)]);
    const parsed = parseEventLog(
      JSON.parse(JSON.stringify({ rulesVersion: 'x', viewSide: 'A', events })),
    );
    expect(parsed.playerSide).toBe('A');
    expect(parsed.events).toHaveLength(events.length);
  });
});

describe('事件紀錄檔與 CLI', () => {
  const sample = `${rootDir}fixtures/playtest/sample-export.json`;

  it('parseEventLog 接受事件陣列或 CP1-06 下載的物件，拒絕格式錯誤', () => {
    const data = JSON.parse(readFileSync(sample, 'utf8')) as { events: unknown[] };
    expect(parseEventLog(data).playerSide).toBe('A');
    expect(parseEventLog(data.events).playerSide).toBeNull();
    expect(() => parseEventLog({ events: 'x' })).toThrow();
    expect(() => parseEventLog([{ tick: 1, id: 0, kind: 'matchEnded' }])).toThrow();
    expect(() =>
      parseEventLog([
        { tick: 1, id: 1, kind: 'matchEnded', payload: {} },
        { tick: 1, id: 1, kind: 'matchEnded', payload: {} },
      ]),
    ).toThrow();
    expect(() => parseEventLog({ viewSide: 'C', events: [] })).toThrow();
  });

  it('CLI 讀 fixture 輸出三項指標', () => {
    const run = spawnSync(process.execPath, [script, '--json', sample], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const output = JSON.parse(run.stdout) as {
      matches: { analysis: ReturnType<typeof analyzeMatch> }[];
      summary: ReturnType<typeof summarize>;
    };
    const analysis = output.matches[0]?.analysis;
    expect(analysis?.intelInfluence).toMatchObject({ intelEvents: 14, matched: 12 });
    expect(analysis?.decoyEffect).toMatchObject({
      decoysPlaced: 1,
      decoyContactsSeenByAi: 1,
      lured: 1,
    });
    expect(analysis?.matchLength).toEqual({ endTick: 4780, minutes: 4780 / 600 });
    expect(output.summary.decoyEffect.rate).toBe(1);
  });

  it('CLI 文字報告；沒有玩家方時要求 --player', () => {
    const run = spawnSync(process.execPath, [script, sample], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('局長：7.97 分鐘');
    const noFile = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(noFile.status).toBe(2);
  });

  it('schema 1 fixture 是舊版前端匯出格式：欄位等於 buildEventExport 去掉 replay、rulesVersion 為目前內容資料', () => {
    const data = JSON.parse(readFileSync(sample, 'utf8')) as Record<string, unknown>;
    const reference = buildEventExport(buildPlayerView(createWorld(cp1Content, 1), 'A'), [], {
      rulesVersion: cp1Content.rules.rulesVersion,
      seed: 1,
      commands: [],
    }) as unknown as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(
      Object.keys(reference)
        .filter((key) => key !== 'replay')
        .sort(),
    );
    expect(data['schemaVersion']).toBe(1);
    expect(data['rulesVersion']).toBe(cp1Content.rules.rulesVersion);
    expect(data['outcome']).not.toBeNull();
    expect(parseEventLog(data).events.at(-1)?.kind).toBe('matchEnded');
  });

  it('parseEventLog 讀前端匯出的 schemaVersion、seed、exportedAtTick；不支援的版本與非整數欄位會拒絕', () => {
    const data = JSON.parse(readFileSync(sample, 'utf8')) as Record<string, unknown>;
    const parsed = parseEventLog(data);
    expect(parsed.schemaVersion).toBe(data['schemaVersion']);
    expect(parsed.seed).toBe(data['seed']);
    expect(parsed.exportedAtTick).toBe(data['exportedAtTick']);
    expect(parseEventLog({ events: [] })).toMatchObject({
      schemaVersion: null,
      seed: null,
      exportedAtTick: null,
    });
    expect(parseEventLog({ ...data, schemaVersion: 2 }).schemaVersion).toBe(2);
    expect(() => parseEventLog({ ...data, schemaVersion: 3 })).toThrow(/schemaVersion/);
    expect(() => parseEventLog({ ...data, seed: 'x' })).toThrow(/seed/);
    expect(() => parseEventLog({ ...data, exportedAtTick: 1.5 })).toThrow(/exportedAtTick/);
  });

  it('rulesVersionWarning：不同才警告，相同或沒記錄不警告', () => {
    const current = cp1Content.rules.rulesVersion;
    expect(rulesVersionWarning('a.json', current, current)).toBeNull();
    expect(rulesVersionWarning('a.json', null, current)).toBeNull();
    const warning = rulesVersionWarning('a.json', 'old.0', current);
    expect(warning).toContain('a.json');
    expect(warning).toContain('old.0');
    expect(warning).toContain(current);
  });

  it('CLI：rulesVersion 不符時在 stderr 印警告，仍照常分析並回傳 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'analyze-playtest-'));
    try {
      const data = JSON.parse(readFileSync(sample, 'utf8')) as Record<string, unknown>;
      const mismatched = join(dir, 'old-rules.json');
      writeFileSync(mismatched, JSON.stringify({ ...data, rulesVersion: 'old.0' }));
      const run = spawnSync(process.execPath, [script, mismatched, sample], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain('警告：old-rules.json 的 rulesVersion（old.0）');
      expect(run.stderr).not.toContain('sample-export.json');
      expect(run.stdout).toContain('old-rules.json（玩家');
      expect(run.stdout).toContain('彙總（2 局）');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
