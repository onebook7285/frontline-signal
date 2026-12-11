// 建置時由 apps/web/vite.config.ts 的 define 注入（CP1-07 版本頁）。

/** 建置的 git commit（完整 SHA）；取不到時為 'unknown'。 */
declare const __APP_COMMIT__: string;

/** 建置時 packages/content/data/rules.json 的 rulesVersion。 */
declare const __RULES_VERSION__: string;
