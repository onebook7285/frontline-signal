# fixtures

種子、指令序列、預期 `PlayerView`／事件與終局快照，用於回歸測試、防作弊驗證與跨平台對齊（見 `docs/agent-plan.md` 第 03 節）。

- `content/`：內容套組（格式見 `packages/content/schema/content.schema.json`）。
  - `valid/`：必須通過驗證。
  - `invalid/`：必須驗證失敗，而且錯誤代碼全部等於檔名（例如 `duplicate-id.json` 只能出現 `duplicate-id`）。新增一種錯誤情境就新增一個以錯誤代碼命名的檔案。
- `playtest/`：試玩事件紀錄（CP1-06 結算頁下載的格式，`apps/web/src/export.ts`），給 `npm run analyze:playtest` 與 `scripts/analyze-playtest.test.ts` 使用。`sample-export.json` 是前端 `SimSession`（10 Hz，seed 1，A 方由測試腳本下指令、B 方為 AI v0）跑完一局後用 `buildEventExport` 產生的匯出，為了縮短只保留 tick 2200 以前的事件加上原本的 `matchEnded`；其餘欄位（`outcome`、`exportedAtTick` 等）照原樣。不是真人試玩紀錄（真人紀錄不進 repo）。這份是 `schemaVersion: 1`（沒有指令序列），保留給分析腳本的回歸測試。
  - `replay-export.json`：`schemaVersion: 2` 的完整對局匯出（CP1-07b），多了 `replay`（rulesVersion、seed、雙方實際送進 sim 的全部指令，暫停／恢復不在其中），`npm run replay:playtest -- fixtures/playtest/replay-export.json` 會重跑並比對事件流。產生方式和前端相同：`scripts/session-match.ts` 用 `SimSession`（seed 1，A 方由 AI v0 經 `session.submit` 下令、B 方為 SimSession 內建 AI，第 300 個 frame 暫停、第 320 個 frame 恢復）跑完整局，再用 `buildEventExport` 匯出，不需要瀏覽器。規則、AI 或匯出格式變動後執行 `npm run fixture:replay` 重新產生；`scripts/replay-playtest.test.ts` 會檢查檔案和重新產生的內容一致。
- 其他 fixture 依各工單加入。

`npm run check:schema` 會檢查本目錄與 `packages/content` 內所有 JSON 檔都能解析，並依上述規則驗證 `content/`。
