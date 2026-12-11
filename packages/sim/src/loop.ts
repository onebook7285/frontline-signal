// 單機遊戲迴圈（cp1-intel-greybox §4.4）：pause／resume 不進入模擬指令佇列、不推進 tick。
// 暫停期間送出的遊戲指令排入下一個 tick，恢復後依序生效。前端以固定 10 Hz 呼叫 advance()。

import type { Command, CommandBody, GameEvent, LoopControl, Side, Visibility } from './contracts';
import { step } from './step';
import type { WorldState } from './world';

export interface GameLoop {
  readonly world: WorldState;
  readonly paused: boolean;
  /** 至今送進模擬的指令（可存成 Replay）。 */
  readonly commandLog: readonly Command[];
  control(control: LoopControl): void;
  /** 排入下一個 tick；暫停中也一樣，恢復後依序生效。回傳實際送出的指令。 */
  submit<S extends Side>(side: S, body: CommandBody<S>): Command<S>;
  /** 推進一個 tick 並回傳事件；暫停中不推進，回傳空陣列。 */
  advance(): readonly GameEvent[];
}

export function createGameLoop(
  initial: WorldState,
  visibility: Visibility | ((world: WorldState) => Visibility),
): GameLoop {
  let world = initial;
  let paused = false;
  let pending: Command[] = [];
  const log: Command[] = [];
  const nextSeq: Record<Side, number> = { A: 1, B: 1 };
  return {
    get world() {
      return world;
    },
    get paused() {
      return paused;
    },
    get commandLog() {
      return log;
    },
    control(control) {
      paused = control.kind === 'pause';
    },
    submit(side, body) {
      const seq = nextSeq[side];
      nextSeq[side] = seq + 1;
      const command = {
        tick: world.tick + 1,
        side,
        seq,
        commandId: `${side}-${seq}`,
        ...body,
      } as unknown as Command<typeof side>;
      pending.push(command);
      return command;
    },
    advance() {
      if (paused) return [];
      const tick = world.tick + 1;
      // 暫停期間排入的指令帶的是當時的下一個 tick；tick 沒前進，所以仍是現在這一個。
      const commands = pending.map((command) =>
        command.tick === tick ? command : { ...command, tick },
      );
      pending = [];
      log.push(...commands);
      const result = step(world, commands, visibility);
      world = result.world;
      return result.events;
    },
  };
}
