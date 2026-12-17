# AGENTS.md — coding agents 工作規則

## 開工前必讀（依序）

1. `docs/product-brief.md`：需求基準（REQ／H／DEC ID）。
2. `docs/adr/`：已做的方向與架構決策。
3. `docs/agent-plan.md`：規則參數、架構邊界、工單。
4. 目前 checkpoint 文件（`docs/checkpoints/`）與你被派的工單。

需求以 `docs/product-brief.md` 為唯一基準；其他文件引用 ID，不另外維護一份需求。

## 不可違反的不變式

這些規則都要有自動化測試保護。改到相關程式時，測試必須跟著存在且通過。

1. **模擬純度**：`packages/sim` 零 DOM、零牆鐘（`Date.now`／`performance.now`）、零渲染依賴。只用種子 RNG、整數運算、穩定排序。
2. **決定性**：同 `rulesVersion`＋同種子＋同指令序列 → 完全相同的事件流與終局快照。
3. **情報隔離**：UI 與 AI 只能讀 `PlayerView`。`buildPlayerView(world, side)` 的輸出不得包含對該方未曝光的敵方實體或其真實屬性。
4. **誘餌語意**：假接觸不造成傷害、不占點、不計入擊毀統計、不給補給；結算時才向雙方揭露。
5. **終局**：終局後拒收所有指令；統計由事件流推導並以 `entityId` 去重。

## 標準指令

實際內容以根目錄 `package.json` 的 `scripts` 為準。

| 指令 | 用途 |
|---|---|
| `npm ci` | 安裝相依 |
| `npm run dev` | 本機開發伺服器 |
| `npm run verify` | lint＋typecheck＋workflow 與 schema 檢查＋單元測試（PR 必過） |
| `npm run test:e2e` | 瀏覽器 smoke（headless Chromium 灰盒流程；PR CI 會跑） |
| `npm run build` | 產出靜態檔 |
| `npm run build:pages` | 以 GitHub Pages 子路徑 `/frontline-signal/` 建置試玩版（`pages.yml` 與本機驗證共用） |
| `npm run analyze:playtest` | 試玩指標分析：`npm run analyze:playtest -- <事件紀錄.json>…`（情報影響部署、欺敵有效、局長） |
| `npm run replay:playtest` | 試玩匯出重現：`npm run replay:playtest -- <事件紀錄.json>…`，用 `runReplay` 重跑 schema 2 匯出的指令序列並比對 `hashEvents`（一致回傳 0） |
| `npm run fixture:replay` | 重新產生 `fixtures/playtest/replay-export.json`（規則、AI 或匯出格式變動後） |
| `npm run bench:sim` | sim 壓測基準：正常負載 60／高負載 120 可動單位，每 tick（step＋`buildPlayerView`）耗時 p50／p95／max 與事件數；`-- --json` 印 JSON、`-- --out <檔>` 另存。CI 數字只作參考。瀏覽器版在 dev server 的 `/bench.html`（只有 dev 與 `VITE_E2E=1` 建置有） |

## 公開 repo 規則

- 本 repo 公開、MIT。**不得**提交：主機名稱、內網位址、runner 或機器規格、內部帳號、token、金鑰、`.env` 檔（公開的 GitHub 帳號，例如 CODEOWNERS，不在此限）。
- 不得提交試玩者個資或原始試玩紀錄；只收去識別化的彙總結果。
- 不得提交來源或授權不明的素材（見 README「素材與授權」）。
- CI 只用免費的標準 GitHub-hosted runner（`runs-on: ubuntu-latest` 等官方標籤，不用另外計費的 larger runner）；**不得**使用 `self-hosted` runner，也不得新增會在 fork PR 上取得 secrets 的觸發（例如 `pull_request_target`）。
- 唯一的部署是 GitHub Pages 試玩版（`.github/workflows/pages.yml`，CP1-07 起）；其他部署、預覽環境與私有 CI 不在本 repo 管理範圍。

## 工單

本節與下一節適用於 coding agents；人類貢獻者照 `CONTRIBUTING.md`。

- 只做維護者指派的工單（GitHub issue，標題 `CPx-yy｜…`）。工單由維護者開立與修改，coding agent **不自行開 issue、不改工單內容**（包括試玩報告等需要新 issue 的產出：把內容貼在工單留言，由維護者建立）。
- 需要新工作、發現範圍外問題、工單有矛盾或缺少決策（DEC／ADR）時，在該工單或 PR 留言說明（附證據），等維護者裁定，不要自行假設。
- 依賴以 checkpoint 文件第 5 節為準，「合併」才算完成。允許分階段的工單（例如先用 mock 開發）可以先做到該階段為止。依賴未完成時在工單留言說明卡在哪裡。
- 需要實機（iPad）、真人試玩或內部資源的驗收項目，agent 做不到時在 PR 標為 `NOT VERIFIED` 並寫原因，交給維護者；不得用模擬或 CI 結果宣稱實機驗收通過。

## 交付與 review

- 一張工單一個 branch、一個 PR；PR 描述寫 `Closes #N`，逐條對照工單驗收條件，附 `npm run verify` 結果；沒跑的驗證寫 `NOT RUN` 與原因，不能寫成通過。
- 規則參數變動要同步更新 `docs/agent-plan.md`；方向或架構變動另開 ADR（由維護者決定）。
- 不擴大工單範圍。
- 每個 PR 至少要有一位維護者 review approve 才能 merge；merge 由維護者以 squash merge 進行，作者不 merge 自己的 PR。
- review 意見逐條回覆：已修正（附 commit）或說明不修的理由；不要自行 resolve 別人開的討論。修正後重跑相關驗證、更新 PR 描述中的證據，再請求重新 review。最新 commit 的 CI 綠燈且有有效 approve，才算可以 merge。
