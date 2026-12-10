# @frontline-signal/content

規則內容的資料表與 JSON Schema。數值來源是 `docs/checkpoints/cp1-intel-greybox.md`（灰盒預設值，可調）；改數值時兩邊同步，並更新 `rulesVersion`。

## 檔案

| 檔案 | 內容 | Schema |
|---|---|---|
| `data/rules.json` | tick 頻率、經濟、排產、占點、終局時間 | `schema/rules.schema.json` |
| `data/units.json` | 兵種與建築類型（HQ、前哨） | `schema/units.schema.json` |
| `data/maps/crossroads-6.json` | Crossroads-6：區、連通、移動時間、補給節點、建築、出生點、前端排版格位 | `schema/map.schema.json` |
| `data/intel.json` | 接觸群規模、掃描、假接觸、最後已知位置 | `schema/intel.schema.json` |
| `data/ai.json` | AI v0 決策頻率與估算參數 | `schema/ai.schema.json` |

五個檔案合起來是一套內容（`schema/content.schema.json`，程式中為 `cp1Content`）；`fixtures/content/` 也用這個格式。每個檔案都帶 `schemaVersion`（格式版本）與 `rulesVersion`（數值版本），一套內容裡必須一致。

## 單位約定

- 時間一律以 tick 表示（10 Hz，`ticksPerSecond`）：8 秒寫成 `80`。
- HP 與傷害以 1/10 點儲存（`hpTenths`、`damagePerSecondTenths`）：HP 100 寫成 `1000`。
- 倍率是整數分數 `{ "num": 3, "den": 2 }`，套用時先乘後除、無條件捨去。移動倍率與克制倍率的 `num` 至少為 1（`positiveRatio`），避免瞬移或傷害歸零。
- 連通是雙向的；實際移動時間＝連通類型的 `moveTicks` × 兵種的 `moveTimeMultiplier`。
- 地圖完全由資料表達：程式不得寫死區、節點或建築 ID（`scripts/contracts-spec.test.ts` 會檢查）。

## 驗證

`npm run check:schema`（`verify` 的一部分）會：

1. 用 `schema/*.schema.json` 檢查結構：型別、必要欄位、未知欄位、負值、ID 格式。
2. 結構正確後做跨表檢查：重複 ID、缺引用、自連或重複連通、地圖連通與雙方各一個 HQ／出生點、接觸群規模區間連續、AI 對照表涵蓋每個兵種與規模、版本一致。
3. 確認 `fixtures/content/valid/` 全部通過、`fixtures/content/invalid/` 每一份都只出現與檔名相同的錯誤代碼。

驗證器在 `src/validate.mjs`，是不依賴套件的小型實作，只支援 `SUPPORTED_SCHEMA_KEYWORDS` 列出的關鍵字；schema 用到其他關鍵字會直接報錯。錯誤代碼見 `ContentErrorCode`。
