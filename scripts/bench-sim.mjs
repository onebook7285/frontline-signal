// @ts-check
// A06：sim 壓測基準。跑 packages/sim/src/bench.ts 的兩個情境（正常負載 60、高負載 120 可動單位），
// 報告每 tick 的 step＋雙方 buildPlayerView 耗時 p50／p95／max 與事件數，並記錄 Node 版本與 CPU 型號。
// CI 上的數字只作參考，不當門檻（docs/agent-plan.md 第 07 節 A06：不以 CI 數據冒充真機）。
//
// 用法：npm run bench:sim [-- --json] [-- --out <結果.json>]
//   預設印人讀表格；--json 改印 JSON；--out 另把 JSON 寫到檔案。
// 每個情境先不計時跑一次讓 JIT 熱身，再計時跑一次。

import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runnerImport } from 'vite';

const rootDir = fileURLToPath(new URL('..', import.meta.url));

/**
 * @param {number} value
 * @returns {string}
 */
function ms(value) {
  return value.toFixed(3);
}

/**
 * @param {import('../packages/sim/src/bench').BenchResult[]} results
 * @param {{ node: string, cpu: string }} environment
 * @returns {string}
 */
export function formatTable(results, environment) {
  const header = [
    '情境',
    '單位（平均／最少）',
    'tick 數',
    'p50 ms',
    'p95 ms',
    'max ms',
    '事件數',
    '掃描',
    '假接觸',
    '交戰區',
    'event hash',
  ];
  const rows = results.map((result) => [
    `${result.name}（${result.targetUnits}）`,
    `${result.units.mean.toFixed(1)}／${result.units.min}`,
    String(result.measuredTicks),
    result.tickMs ? ms(result.tickMs.p50) : '-',
    result.tickMs ? ms(result.tickMs.p95) : '-',
    result.tickMs ? ms(result.tickMs.max) : '-',
    String(result.events),
    String(result.scans),
    String(result.decoys),
    result.combatZones.join('、'),
    result.eventHash,
  ]);
  const lines = [header, ...rows].map((cells) => `| ${cells.join(' | ')} |`);
  lines.splice(1, 0, `|${header.map(() => '---').join('|')}|`);
  return [
    `sim 壓測（每 tick＝step＋雙方 buildPlayerView）；Node ${environment.node}；CPU ${environment.cpu}`,
    '',
    ...lines,
    '',
    'CI 數字只作參考，不是真機結果。',
  ].join('\n');
}

/**
 * @param {string[]} args
 * @returns {Promise<number>}
 */
export async function main(args) {
  let json = false;
  /** @type {string | null} */
  let out = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') continue;
    if (arg === '--json') json = true;
    else if (arg === '--out' && args[i + 1]) {
      out = args[i + 1] ?? null;
      i += 1;
    } else {
      console.error('用法：npm run bench:sim [-- --json] [-- --out <結果.json>]');
      return 2;
    }
  }
  const inline = {
    configFile: /** @type {false} */ (false),
    logLevel: /** @type {const} */ ('silent'),
    root: rootDir,
  };
  /** @type {{ module: typeof import('../packages/sim/src/bench') }} */
  const bench = await runnerImport('@frontline-signal/sim/bench', inline);
  /** @type {{ module: typeof import('@frontline-signal/content') }} */
  const content = await runnerImport('@frontline-signal/content', inline);
  const { BENCH_SCENARIOS, runBenchScenario } = bench.module;
  const { cp1Content } = content.module;

  const environment = {
    node: process.version,
    cpu: cpus()[0]?.model.trim() ?? 'unknown',
    cpuCount: cpus().length,
  };
  const results = BENCH_SCENARIOS.map((scenario) => {
    runBenchScenario(cp1Content, scenario); // JIT 熱身，不計時
    return runBenchScenario(cp1Content, scenario, () => performance.now());
  });
  const report = { tool: 'bench:sim', environment, scenarios: results };
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(json ? JSON.stringify(report, null, 2) : formatTable(results, environment));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
