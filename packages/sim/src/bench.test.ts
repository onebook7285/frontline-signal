import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import {
  BENCH_SCENARIOS,
  type BenchScenario,
  benchContent,
  percentile,
  runBenchScenario,
  summarize,
} from './bench';

// A06：壓測情境必須決定性（同情境跑兩次事件流完全相同），而且真的達到目標負載。
// 這個測試在 npm run test（因此在 npm run verify）裡跑；計時只在 npm run bench:sim 與瀏覽器開發頁。

function scenario(id: string): BenchScenario {
  const found = BENCH_SCENARIOS.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no scenario ${id}`);
  return found;
}
const NORMAL = scenario('normal');
const HIGH = scenario('high');

describe('sim 壓測情境', () => {
  it.each(BENCH_SCENARIOS)('$name（$movableUnits 單位）跑兩次事件 hash 相同', (scenario) => {
    const first = runBenchScenario(cp1Content, scenario);
    const second = runBenchScenario(cp1Content, scenario);
    expect(second.eventHash).toBe(first.eventHash);
    expect(second).toEqual(first);
    expect(first.tickMs).toBeNull();
  });

  it.each(BENCH_SCENARIOS)(
    '$name：量測期間維持目標單位數，含多區交戰、掃描與假接觸',
    (scenario) => {
      const result = runBenchScenario(cp1Content, scenario);
      expect(result.measuredTicks).toBe(scenario.measureTicks);
      expect(result.units.max).toBe(scenario.movableUnits);
      expect(result.units.min).toBeGreaterThanOrEqual(scenario.movableUnits * 0.9);
      expect(result.combatZones.length).toBeGreaterThanOrEqual(2);
      expect(result.scans).toBeGreaterThan(0);
      expect(result.decoys).toBeGreaterThan(0);
      expect(result.events).toBeGreaterThan(0);
    },
  );

  it('注入時鐘時回報每 tick 耗時的 p50、p95、max', () => {
    let now = 0;
    const result = runBenchScenario(cp1Content, NORMAL, () => (now += 1), {
      measureTicks: 50,
    });
    expect(result.tickMs).toEqual({ p50: 1, p95: 1, max: 1, mean: 1 });
  });

  it('只覆寫壓測用內容，正式 content 不變', () => {
    const before = JSON.stringify(cp1Content);
    const high = benchContent(cp1Content, HIGH);
    expect(high.rules.populationCap).toBe(60);
    expect(high.rules.rulesVersion).toBe(`${cp1Content.rules.rulesVersion}+bench-high`);
    expect(JSON.stringify(cp1Content)).toBe(before);
  });

  it('percentile 用 nearest-rank', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(95);
    expect(percentile([3], 95)).toBe(3);
    expect(summarize([4, 1, 3, 2])).toEqual({ p50: 2, p95: 4, max: 4, mean: 2.5 });
    expect(() => percentile([], 50)).toThrow();
  });
});
