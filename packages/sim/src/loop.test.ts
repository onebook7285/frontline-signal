import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { createGameLoop } from './loop';
import { runReplay } from './replay';
import { neverConfirmed, ofKind } from './test-helpers';
import { createWorld } from './world';

// cp1-intel-greybox §4.4 暫停：pause／resume 由遊戲迴圈處理，不進模擬指令佇列、不推進 tick；
// 暫停期間送出的指令在恢復後的下一個 tick 依序生效。

describe('遊戲迴圈的暫停', () => {
  it('暫停期間 tick 不前進；送出的指令在恢復後下一個 tick 依序生效', () => {
    const loop = createGameLoop(createWorld(cp1Content, 3), neverConfirmed);
    for (let i = 0; i < 5; i += 1) loop.advance();
    expect(loop.world.tick).toBe(5);

    loop.control({ kind: 'pause' });
    expect(loop.paused).toBe(true);
    loop.submit('A', { kind: 'produce', payload: { unitType: 'infantry' } });
    loop.submit('B', { kind: 'produce', payload: { unitType: 'recon' } });
    loop.submit('A', { kind: 'produce', payload: { unitType: 'armor' } });
    for (let i = 0; i < 3; i += 1) expect(loop.advance()).toEqual([]);
    expect(loop.world.tick).toBe(5);
    expect(loop.world.sides.A.supply).toBe(120);

    loop.control({ kind: 'resume' });
    const events = loop.advance();
    expect(loop.world.tick).toBe(6);
    expect(
      ofKind(events, 'commandAccepted').map((event) => [
        event.tick,
        event.payload.side,
        event.payload.seq,
      ]),
    ).toEqual([
      [6, 'A', 1],
      [6, 'A', 2],
      [6, 'B', 1],
    ]);
    expect(loop.world.sides.A.supply).toBe(20);
    expect(loop.world.sides.B.supply).toBe(75);
  });

  it('pause／resume 不進入指令紀錄，紀錄可重現同樣的事件流', () => {
    const loop = createGameLoop(createWorld(cp1Content, 3), neverConfirmed);
    const events = [];
    loop.submit('A', { kind: 'produce', payload: { unitType: 'infantry' } });
    events.push(...loop.advance());
    loop.control({ kind: 'pause' });
    loop.submit('B', { kind: 'produce', payload: { unitType: 'infantry' } });
    events.push(...loop.advance());
    loop.control({ kind: 'resume' });
    for (let i = 0; i < 80; i += 1) events.push(...loop.advance());

    expect(loop.commandLog.map((entry) => [entry.tick, entry.side, entry.kind])).toEqual([
      [1, 'A', 'produce'],
      [2, 'B', 'produce'],
    ]);
    const replay = runReplay(
      cp1Content,
      { rulesVersion: cp1Content.rules.rulesVersion, seed: 3, commands: loop.commandLog },
      neverConfirmed,
      { untilTick: loop.world.tick },
    );
    expect(replay.events).toEqual(events);
  });
});
