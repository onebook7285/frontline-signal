# fixtures

種子、指令序列、預期 `PlayerView`／事件與終局快照，用於回歸測試、防作弊驗證與跨平台對齊（見 `docs/agent-plan.md` 第 03 節）。

- `content/`：內容套組（格式見 `packages/content/schema/content.schema.json`）。
  - `valid/`：必須通過驗證。
  - `invalid/`：必須驗證失敗，而且錯誤代碼全部等於檔名（例如 `duplicate-id.json` 只能出現 `duplicate-id`）。新增一種錯誤情境就新增一個以錯誤代碼命名的檔案。
- `playtest/`：試玩事件紀錄（CP1-06 結算頁下載的格式），給 `npm run analyze:playtest` 與 `scripts/analyze-playtest.test.ts` 使用。內容是手寫的範例，不是真人試玩紀錄（真人紀錄不進 repo）。
- 其他 fixture 依各工單加入。

`npm run check:schema` 會檢查本目錄與 `packages/content` 內所有 JSON 檔都能解析，並依上述規則驗證 `content/`。
