// A06：瀏覽器裡跑 sim 壓測（和 npm run bench:sim 同一組情境），給 CP2 在 iPad 上量 sim 本身的成本。
// 只在 dev server（apps/web/bench.html）或 VITE_E2E=1 的建置存在；正式建置（npm run build／build:pages）
// 不含這一頁，見 vite.config.ts 與 scripts/bench-entry.test.ts。
// 這頁不載入遊戲畫面與 styles.css，只用最少的行內樣式。

import { cp1Content } from '@frontline-signal/content';
import { BENCH_SCENARIOS, runBenchScenario, type BenchResult } from '@frontline-signal/sim/bench';

const root = document.querySelector<HTMLElement>('#bench');
if (!root) throw new Error('找不到 #bench');
const allowed = import.meta.env.DEV || import.meta.env['VITE_E2E'] === '1';

function text(tag: string, content: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = content;
  return element;
}

function environment(): Record<string, string> {
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: String(navigator.hardwareConcurrency ?? 'unknown'),
    devicePixelRatio: String(window.devicePixelRatio),
    viewport: `${window.innerWidth}×${window.innerHeight}`,
  };
}

function resultTable(results: readonly BenchResult[]): HTMLTableElement {
  const table = document.createElement('table');
  table.setAttribute('data-bench-results', '');
  table.style.borderCollapse = 'collapse';
  const header = [
    '情境',
    '單位（平均／最少）',
    'tick 數',
    'p50 ms',
    'p95 ms',
    'max ms',
    '事件數',
    'event hash',
  ];
  const rows = results.map((result) => [
    `${result.name}（${result.targetUnits}）`,
    `${result.units.mean.toFixed(1)}／${result.units.min}`,
    String(result.measuredTicks),
    result.tickMs?.p50.toFixed(3) ?? '-',
    result.tickMs?.p95.toFixed(3) ?? '-',
    result.tickMs?.max.toFixed(3) ?? '-',
    String(result.events),
    result.eventHash,
  ]);
  for (const [index, cells] of [header, ...rows].entries()) {
    const row = table.insertRow();
    for (const cell of cells) {
      const element = text(index === 0 ? 'th' : 'td', cell);
      element.style.border = '1px solid currentColor';
      element.style.padding = '4px 8px';
      row.append(element);
    }
  }
  return table;
}

function render(target: HTMLElement): void {
  target.style.fontFamily = 'system-ui, sans-serif';
  target.style.padding = '16px';
  target.append(text('h1', 'sim 壓測（開發用）'));
  if (!allowed) {
    target.append(text('p', '這一頁只在開發或 e2e 建置可用。'));
    return;
  }
  target.append(
    text(
      'p',
      '每 tick 計時 step＋雙方 buildPlayerView，情境與 npm run bench:sim 相同。量測時請保持頁面在前景、不要操作。',
    ),
  );
  const env = document.createElement('pre');
  env.textContent = JSON.stringify(environment(), null, 2);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '開始量測';
  button.setAttribute('data-action', 'run-bench');
  button.style.minHeight = '44px';
  button.style.padding = '0 16px';
  const status = text('p', '');
  status.setAttribute('data-bench-status', '');
  const output = document.createElement('div');
  const json = document.createElement('pre');
  json.setAttribute('data-bench-json', '');

  button.addEventListener('click', () => {
    button.disabled = true;
    output.replaceChildren();
    json.textContent = '';
    status.textContent = '量測中…';
    const results: BenchResult[] = [];
    const runNext = (index: number): void => {
      const scenario = BENCH_SCENARIOS[index];
      if (!scenario) {
        output.append(resultTable(results));
        json.textContent = JSON.stringify(
          { tool: 'bench-page', environment: environment(), scenarios: results },
          null,
          2,
        );
        status.textContent = '完成。';
        button.disabled = false;
        return;
      }
      status.textContent = `量測中：${scenario.name}…`;
      // 讓狀態文字先畫出來，再跑（每個情境先不計時跑一次熱身）。
      setTimeout(() => {
        runBenchScenario(cp1Content, scenario);
        results.push(runBenchScenario(cp1Content, scenario, () => performance.now()));
        runNext(index + 1);
      }, 50);
    };
    runNext(0);
  });

  target.append(env, button, status, output, json);
}

render(root);
