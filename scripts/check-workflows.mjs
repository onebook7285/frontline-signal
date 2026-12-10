// @ts-check
// CP1-01：CI 只能用 GitHub-hosted runner（AGENTS.md「公開 repo 規則」）。
// 檢查 .github/workflows/ 下每個 workflow 的每個 job：runs-on 只要出現 self-hosted、
// 不在下方清單的標籤、runner group，或無法靜態判定的運算式，就失敗。

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

/**
 * 免費標準 GitHub-hosted runner 的官方標籤。GitHub 新增標準標籤時在這裡補上。
 * 來源：GitHub Docs「GitHub-hosted runners」公開 repo 的標準 runner 表（2026-12 對照）；
 * 已退役的標籤（例如 macos-13）不收，job 會因 runner 不存在而失敗。
 * 不收 larger runner（例如 macos-*-large／-xlarge）：會另外計費。
 */
export const GITHUB_HOSTED_LABELS = new Set([
  'ubuntu-latest',
  'ubuntu-slim',
  'ubuntu-26.04',
  'ubuntu-24.04',
  'ubuntu-22.04',
  'ubuntu-26.04-arm',
  'ubuntu-24.04-arm',
  'ubuntu-22.04-arm',
  'windows-latest',
  'windows-2025',
  'windows-2025-vs2026',
  'windows-2022',
  'windows-11-arm',
  'windows-11-vs2026-arm',
  'macos-latest',
  'macos-26',
  'macos-15',
  'xcode-27',
  'macos-26-intel',
  'macos-15-intel',
]);

const EXPRESSION = /^\$\{\{\s*(.*?)\s*\}\}$/s;
const MATRIX_REF = /^matrix\.([A-Za-z_][\w-]*)$/;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把 `${{ matrix.<key> }}` 展開成 matrix 內的所有字面值；無法靜態判定時回傳 null。
 * @param {string} key
 * @param {unknown} strategy
 * @returns {unknown[] | null}
 */
function matrixValues(key, strategy) {
  if (!isRecord(strategy) || !isRecord(strategy['matrix'])) return null;
  const matrix = strategy['matrix'];
  /** @type {unknown[]} */
  const values = [];
  const axis = matrix[key];
  if (axis !== undefined) {
    if (!Array.isArray(axis)) return null;
    values.push(...axis);
  }
  const include = matrix['include'];
  if (include !== undefined) {
    if (!Array.isArray(include)) return null;
    for (const entry of include) {
      if (!isRecord(entry)) return null;
      if (entry[key] !== undefined) values.push(entry[key]);
    }
  }
  return values.length > 0 ? values : null;
}

/**
 * 檢查單一 runner 標籤或標籤陣列，回傳錯誤訊息。
 * @param {unknown} runsOn
 * @param {unknown} strategy
 * @param {string} where
 * @returns {string[]}
 */
function checkRunsOn(runsOn, strategy, where) {
  if (runsOn === undefined || runsOn === null) {
    return [`${where}：缺少 runs-on`];
  }
  if (Array.isArray(runsOn)) {
    if (runsOn.length === 0) return [`${where}：runs-on 是空陣列`];
    return runsOn.flatMap((label) => checkRunsOn(label, strategy, where));
  }
  if (isRecord(runsOn)) {
    /** @type {string[]} */
    const errors = [];
    if (runsOn['group'] !== undefined) {
      errors.push(`${where}：不得使用 runner group（${JSON.stringify(runsOn['group'])}）`);
    }
    if (runsOn['labels'] === undefined) {
      errors.push(`${where}：runs-on 物件缺少 labels`);
    } else {
      errors.push(...checkRunsOn(runsOn['labels'], strategy, where));
    }
    return errors;
  }
  if (typeof runsOn !== 'string') {
    return [`${where}：無法辨識的 runs-on（${JSON.stringify(runsOn)}）`];
  }
  const label = runsOn.trim();
  const expression = EXPRESSION.exec(label);
  if (expression) {
    const ref = MATRIX_REF.exec(expression[1] ?? '');
    const values = ref?.[1] ? matrixValues(ref[1], strategy) : null;
    if (!values) {
      return [`${where}：runs-on 運算式無法靜態判定（${label}），請改用字面標籤或 matrix 字面值`];
    }
    return values.flatMap((value) => checkRunsOn(value, strategy, `${where}（${label}）`));
  }
  if (label.toLowerCase() === 'self-hosted') {
    return [`${where}：不得使用 self-hosted runner`];
  }
  if (!GITHUB_HOSTED_LABELS.has(label)) {
    return [
      `${where}：runs-on 標籤「${label}」不在允許清單（免費標準 GitHub-hosted runner 的官方標籤）`,
    ];
  }
  return [];
}

/**
 * 檢查一份 workflow 的 YAML 文字，回傳錯誤訊息（空陣列代表通過）。
 * @param {string} text
 * @param {string} [name]
 * @returns {string[]}
 */
export function checkWorkflowText(text, name = 'workflow') {
  /** @type {unknown} */
  let doc;
  try {
    doc = parse(text);
  } catch (error) {
    return [`${name}：YAML 解析失敗（${error instanceof Error ? error.message : String(error)}）`];
  }
  if (!isRecord(doc) || !isRecord(doc['jobs'])) {
    return [`${name}：找不到 jobs`];
  }
  /** @type {string[]} */
  const errors = [];
  for (const [jobId, job] of Object.entries(doc['jobs'])) {
    const where = `${name} › jobs.${jobId}`;
    if (!isRecord(job)) {
      errors.push(`${where}：job 格式錯誤`);
      continue;
    }
    // 呼叫可重用 workflow 的 job 沒有 runs-on；被呼叫的 workflow 若在本 repo 會另外被檢查。
    if (job['uses'] !== undefined && job['runs-on'] === undefined) continue;
    errors.push(...checkRunsOn(job['runs-on'], job['strategy'], where));
  }
  return errors;
}

/**
 * 檢查某個目錄下所有 workflow 檔。
 * @param {string} workflowsDir
 * @param {string} [rootDir]
 * @returns {{ files: string[], errors: string[] }}
 */
export function checkWorkflowsDir(workflowsDir, rootDir = process.cwd()) {
  const files = readdirSync(workflowsDir)
    .filter((file) => /\.ya?ml$/i.test(file))
    .sort()
    .map((file) => join(workflowsDir, file));
  const errors = files.flatMap((file) =>
    checkWorkflowText(readFileSync(file, 'utf8'), relative(rootDir, file)),
  );
  return { files, errors };
}

function main() {
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const { files, errors } = checkWorkflowsDir(join(rootDir, '.github', 'workflows'), rootDir);
  if (files.length === 0) {
    console.error('check:workflows：.github/workflows/ 沒有任何 workflow 檔');
    process.exit(1);
  }
  if (errors.length > 0) {
    console.error('check:workflows 失敗：CI 只能用 GitHub-hosted runner（見 AGENTS.md）');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`check:workflows 通過：${files.length} 個 workflow 只使用 GitHub-hosted runner`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
