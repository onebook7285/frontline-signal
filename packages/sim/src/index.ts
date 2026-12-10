// @frontline-signal/sim：決定性模擬核心。
// 介面契約在 contracts.ts（CP1-02）；規則由 CP1-03／CP1-04 實作。
// 純度規則（零 DOM、零牆鐘、零渲染依賴、零 Math.random）由 ESLint 與 tsconfig 強制，
// 見根目錄 eslint.config.mjs 與 AGENTS.md「不可違反的不變式」。

export * from './contracts';
export { mockFinishedPlayerView, mockPlayerView } from './mocks/player-view';

export const SIM_PACKAGE = '@frontline-signal/sim';
