// 回放：同 rulesVersion＋同 seed＋同指令序列 → 完全相同的事件流（AGENTS.md 不變式 2）。

import type { ContentBundle } from '@frontline-signal/content';
import type { Command, GameEvent, Replay, Visibility } from './contracts';
import { step } from './step';
import { createWorld, type WorldState } from './world';

export interface ReplayResult {
  readonly world: WorldState;
  readonly events: readonly GameEvent[];
}

export interface ReplayOptions {
  /** 跑到這個 tick 就停（含）；預設跑到終局。 */
  readonly untilTick?: number;
}

/**
 * 從開局重跑一份回放。每個 tick 只送出 tick 相符的指令；tick 不是正整數的指令在第一個 tick 送出
 * （會以 wrongTick 拒絕）；終局後還沒送出的指令最後一次送出（會以 matchEnded 拒絕）。
 */
export function runReplay(
  content: ContentBundle,
  replay: Replay,
  visibility: Visibility | ((world: WorldState) => Visibility),
  options: ReplayOptions = {},
): ReplayResult {
  if (replay.rulesVersion !== content.rules.rulesVersion) {
    throw new Error(
      `回放的 rulesVersion（${replay.rulesVersion}）與內容（${content.rules.rulesVersion}）不同`,
    );
  }
  const byTick = new Map<number, Command[]>();
  const stray: Command[] = [];
  for (const command of replay.commands) {
    if (!Number.isSafeInteger(command.tick) || command.tick < 1) {
      stray.push(command);
      continue;
    }
    const list = byTick.get(command.tick);
    if (list) list.push(command);
    else byTick.set(command.tick, [command]);
  }
  const untilTick = options.untilTick ?? Number.POSITIVE_INFINITY;
  let world = createWorld(content, replay.seed);
  const events: GameEvent[] = [];
  while (!world.outcome && world.tick < untilTick) {
    const tick = world.tick + 1;
    const commands = byTick.get(tick) ?? [];
    byTick.delete(tick);
    const result = step(world, tick === 1 ? [...stray, ...commands] : commands, visibility);
    world = result.world;
    events.push(...result.events);
  }
  if (world.outcome && byTick.size > 0) {
    const rest = [...byTick.values()].flat();
    const result = step(world, rest, visibility);
    world = result.world;
    events.push(...result.events);
  }
  return { world, events };
}

/** 事件流的雜湊（cyrb53 over JSON），用於決定性測試與回放比對。 */
export function hashEvents(events: readonly GameEvent[]): string {
  const text = JSON.stringify(events);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
