# fixtures

種子、指令序列、預期 `PlayerView`／事件與終局快照，用於回歸測試、防作弊驗證與跨平台對齊（見 `docs/agent-plan.md` 第 03 節）。

- `content/`：內容 schema 的有效與無效資料（CP1-02）。
- 其他 fixture 依各工單加入。

`npm run check:schema` 會檢查本目錄與 `packages/content` 內所有 JSON 檔都能解析。
