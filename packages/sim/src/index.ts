// @frontline-signal/sim：決定性模擬核心。
// 介面契約在 contracts.ts（CP1-02）；模擬核心（CP1-03）在 world.ts、step.ts、stats.ts、replay.ts、loop.ts；
// 情報層由 CP1-04 實作；AI v0（CP1-05）在 ai/，只讀 PlayerView。
// 純度規則（零 DOM、零牆鐘、零渲染依賴、零 Math.random）由 ESLint 與 tsconfig 強制，
// 見根目錄 eslint.config.mjs 與 AGENTS.md「不可違反的不變式」。

export * from './contracts';
export { mockFinishedPlayerView, mockPlayerView } from './mocks/player-view';
export { createAi, createAiRng } from './ai';
export type { AiPlayer, AiRng } from './ai';
export { createWorld, populationUsed } from './world';
export type {
  NodeState,
  ProductionOrderState,
  SideState,
  StructureState,
  UnitMovementState,
  UnitOrder,
  UnitState,
  WorldOutcome,
  WorldState,
} from './world';
export { step } from './step';
export type { StepResult } from './step';
export { deriveMatchStats } from './stats';
export type { MatchStats, MatchStatsOutcome, SideMatchStats } from './stats';
export { hashEvents, runReplay } from './replay';
export type { ReplayOptions, ReplayResult } from './replay';
export { createGameLoop } from './loop';
export type { GameLoop } from './loop';

export const SIM_PACKAGE = '@frontline-signal/sim';

export { buildPlayerView, createVisibility } from './intel';
export type { IntelState } from './intel';
