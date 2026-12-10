// @frontline-signal/sim：決定性模擬核心。
// 規則與契約由 CP1-02／CP1-03 實作；本檔目前只建立套件邊界。
// 純度規則（零 DOM、零牆鐘、零渲染依賴、零 Math.random）由 ESLint 與 tsconfig 強制，
// 見根目錄 eslint.config.mjs 與 AGENTS.md「不可違反的不變式」。

export const SIM_PACKAGE = '@frontline-signal/sim';
