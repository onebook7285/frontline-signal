import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp1Content } from '@frontline-signal/content';
import {
  createVisibility,
  hashEvents,
  runReplay,
  type EntityId,
  type Replay,
} from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import { holdBody, moveBody, produceBody } from '../apps/web/src/commands';
import { buildEventExport, type EventExport } from '../apps/web/src/export';
import { analyzeMatch, buildAdjacency, parseEventLog } from './analyze-playtest.mjs';
import { ReplayInputError, checkReplay } from './replay-check';
import { buildReplayFixture, playSessionMatch } from './session-match';

// CP1-07b：結算頁下載的 schemaVersion 2 匯出要能用 runReplay 完整重現（AGENTS.md 不變式 2）。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('./replay-playtest.mjs', import.meta.url));
const analyzeCli = fileURLToPath(new URL('./analyze-playtest.mjs', import.meta.url));
const replayFixture = `${rootDir}fixtures/playtest/replay-export.json`;
const schema1Fixture = `${rootDir}fixtures/playtest/sample-export.json`;
const adjacency = buildAdjacency(cp1Content.map);
const ticksPerSecond = cp1Content.rules.ticksPerSecond;

/** 模擬下載：序列化成 JSON 再讀回。 */
function download(payload: EventExport): EventExport {
  return JSON.parse(JSON.stringify(payload)) as EventExport;
}

function replayHash(replay: Replay): string {
  return hashEvents(runReplay(cp1Content, replay, createVisibility).events);
}

function runCli(...files: string[]) {
  return spawnSync(process.execPath, [cli, ...files], { encoding: 'utf8', cwd: rootDir });
}

function withTempFile<T>(name: string, data: unknown, use: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'replay-playtest-'));
  try {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(data));
    return use(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('AI 對 AI 完整對局經前端 session 匯出後可重現', () => {
  it.each([1, 7, 42])('seed %i：runReplay 的 hashEvents 與匯出事件流一致', (seed) => {
    const result = playSessionMatch(cp1Content, seed);
    const payload = download(buildEventExport(result.view, result.events, result.replay));

    expect(payload.schemaVersion).toBe(2);
    expect(payload.seed).toBe(seed);
    expect(payload.replay).toMatchObject({ rulesVersion: cp1Content.rules.rulesVersion, seed });
    expect(payload.events.at(-1)?.kind).toBe('matchEnded');
    // 雙方的指令都在序列裡（B 方是 SimSession 內建 AI）。
    expect(payload.replay.commands.some((command) => command.side === 'A')).toBe(true);
    expect(payload.replay.commands.some((command) => command.side === 'B')).toBe(true);

    expect(replayHash(payload.replay)).toBe(hashEvents(payload.events));
    expect(checkReplay(payload, cp1Content)).toMatchObject({
      ok: true,
      events: payload.events.length,
      commands: payload.replay.commands.length,
    });
  });
});

describe('玩家中途下令、暫停、恢復', () => {
  it('暫停／恢復不進指令序列；暫停中下的指令記成實際生效的 tick，重跑一致', () => {
    let unitId: EntityId<'A'> | null = null;
    let pausedTick = -1;
    const pausedSubmits: number[] = [];
    const result = playSessionMatch(cp1Content, 5, {
      aiPlaysA: false,
      beforeFrame(session, frame) {
        if (frame === 0) {
          session.submit(produceBody('infantry'));
          session.submit(produceBody('recon'));
        }
        const own = session.getView().ownUnits[0];
        if (unitId === null && own) {
          unitId = own.entityId;
          const destination = cp1Content.map.zones.find((zone) => zone.id !== own.zone)?.id;
          if (destination) session.submit(moveBody([own.entityId], destination));
        }
        if (frame === 200) {
          session.control({ kind: 'pause' });
          pausedTick = session.getView().tick;
        }
        if (frame === 205 && unitId !== null) {
          pausedSubmits.push(session.submit(holdBody([unitId])).seq);
          pausedSubmits.push(session.submit(produceBody('infantry')).seq);
        }
        if (frame === 230) session.control({ kind: 'resume' });
      },
    });
    const payload = download(buildEventExport(result.view, result.events, result.replay));

    expect(pausedTick).toBeGreaterThan(0);
    const kinds = new Set(payload.replay.commands.map((command) => command.kind));
    expect(kinds.has('pause' as never)).toBe(false);
    expect(kinds.has('resume' as never)).toBe(false);
    const playerCommands = payload.replay.commands.filter((command) => command.side === 'A');
    expect(playerCommands.map((command) => command.kind)).toEqual([
      'produce',
      'produce',
      'move',
      'hold',
      'produce',
    ]);
    for (const seq of pausedSubmits) {
      expect(playerCommands.find((command) => command.seq === seq)?.tick).toBe(pausedTick + 1);
    }
    expect(
      payload.events.some(
        (event) =>
          event.kind === 'commandAccepted' &&
          event.payload.side === 'A' &&
          event.payload.command.kind === 'hold',
      ),
    ).toBe(true);

    expect(replayHash(payload.replay)).toBe(hashEvents(payload.events));
  });
});

describe('npm run replay:playtest', () => {
  const fixture = JSON.parse(readFileSync(replayFixture, 'utf8')) as EventExport;

  it('schema 2 fixture 和用 session 路徑重新產生的內容相同（npm run fixture:replay）', () => {
    expect(download(buildReplayFixture(cp1Content))).toEqual(fixture);
  });

  it('schema 2 fixture：一致，回傳 0', () => {
    const run = runCli(replayFixture);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('一致');
    expect(run.stdout).toContain(hashEvents(fixture.events));
  });

  it('竄改一條指令的 tick：回傳非 0，並指出第一個分歧的事件', () => {
    const tampered = structuredClone(fixture) as unknown as {
      replay: { commands: { tick: number }[] };
    };
    const target = tampered.replay.commands.findIndex((command) => command.tick > 100);
    expect(target).toBeGreaterThanOrEqual(0);
    const command = tampered.replay.commands[target];
    if (!command) return;
    const originalTick = command.tick;
    command.tick += 1;

    const check = checkReplay(tampered, cp1Content);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    const { index, recorded } = check.firstDivergence;
    // 分歧之前的事件都相同；第一個分歧的事件不早於被竄改指令原本的 tick。
    expect(JSON.stringify(fixture.events.slice(0, index))).toBe(
      JSON.stringify(
        runReplay(cp1Content, tampered.replay as unknown as Replay, createVisibility).events.slice(
          0,
          index,
        ),
      ),
    );
    expect((recorded as { tick: number }).tick).toBeGreaterThanOrEqual(originalTick);

    withTempFile('tampered.json', tampered, (file) => {
      const run = runCli(file);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('不一致');
      expect(run.stderr).toContain(`第一個分歧的事件：第 ${index} 筆`);
      expect(run.stderr).toContain(JSON.stringify(recorded));
    });
  });

  it('rulesVersion 不同：直接報錯、不重跑，回傳非 0', () => {
    const other = {
      ...fixture,
      rulesVersion: 'old.0',
      replay: { ...fixture.replay, rulesVersion: 'old.0' },
    };
    expect(() => checkReplay(other, cp1Content)).toThrow(ReplayInputError);
    expect(() => checkReplay(other, cp1Content)).toThrow(/不重跑/);
    withTempFile('old-rules.json', other, (file) => {
      const run = runCli(file);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('rulesVersion 不同');
      expect(run.stdout).not.toContain('一致');
    });
  });

  it('schema 1 沒有指令序列：說明不能重跑，回傳非 0；沒給檔案時印用法', () => {
    const run = runCli(schema1Fixture);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('schemaVersion');
    const usage = runCli();
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain('用法');
  });
});

describe('分析腳本同時讀 schema 1 與 2', () => {
  it('schema 1 fixture 加上 replay 欄位變成 schema 2，分析結果不變', () => {
    const schema1 = JSON.parse(readFileSync(schema1Fixture, 'utf8')) as Record<string, unknown>;
    const options = { playerSide: 'A' as const, adjacency, ticksPerSecond };
    const before = analyzeMatch(parseEventLog(schema1).events, options);
    const schema2 = {
      ...schema1,
      schemaVersion: 2,
      replay: { rulesVersion: schema1['rulesVersion'], seed: schema1['seed'], commands: [] },
    };
    expect(parseEventLog(schema2).schemaVersion).toBe(2);
    expect(analyzeMatch(parseEventLog(schema2).events, options)).toEqual(before);
  });

  it('CLI 一次讀 schema 1 與 schema 2 fixture', () => {
    const run = spawnSync(process.execPath, [analyzeCli, '--json', schema1Fixture, replayFixture], {
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    const output = JSON.parse(run.stdout) as {
      matches: { analysis: ReturnType<typeof analyzeMatch> }[];
    };
    expect(output.matches).toHaveLength(2);
    const fixture = JSON.parse(readFileSync(replayFixture, 'utf8')) as EventExport;
    expect(output.matches[1]?.analysis.matchLength?.endTick).toBe(fixture.exportedAtTick);
  });
});
