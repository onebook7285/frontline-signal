import { cp1Content, type ContentBundle } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { buildHowToContent } from './howto';

function text(content: ContentBundle): string {
  return buildHowToContent(content)
    .sections.flatMap((section) => [section.title, ...section.lines])
    .join('\n');
}

describe('遊戲內說明', () => {
  it('包含勝利、敵我、操作、補給與情報五個主題', () => {
    const howTo = buildHowToContent(cp1Content);
    expect(howTo.sections.map((section) => section.id)).toEqual([
      'victory',
      'sides',
      'controls',
      'supply',
      'intel',
    ]);
    expect(howTo.meta).toContain(cp1Content.rules.rulesVersion);
  });

  it('數值直接來自 content，改 content 文案跟著變', () => {
    const changed = structuredClone(cp1Content) as unknown as {
      rules: {
        startingSupply: number;
        maxMatchTicks: number;
        income: { intervalTicks: number; base: number; perControlledNode: number };
        populationCap: number;
        productionQueueLimit: number;
      };
      intel: {
        scan: { cost: number; revealTicks: number; cooldownTicks: number };
        decoy: { cost: number; maxActive: number; lifetimeTicks: number };
      };
      units: {
        structures: { role: string; hpTenths: number }[];
        units: { name: string; cost: number }[];
      };
    };
    changed.rules.startingSupply = 999;
    changed.rules.maxMatchTicks = 3000;
    changed.rules.income.base = 77;
    changed.rules.income.perControlledNode = 33;
    changed.rules.populationCap = 42;
    changed.rules.productionQueueLimit = 9;
    changed.intel.scan.cost = 88;
    changed.intel.scan.revealTicks = 30;
    changed.intel.decoy.cost = 66;
    changed.intel.decoy.maxActive = 7;
    changed.intel.decoy.lifetimeTicks = 500;
    const hq = changed.units.structures.find((structure) => structure.role === 'hq');
    if (hq) hq.hpTenths = 12340;
    const infantry = changed.units.units[0];
    if (infantry) infantry.cost = 123;

    const output = text(changed as unknown as ContentBundle);
    expect(output).toContain('999');
    expect(output).toContain('77');
    expect(output).toContain('33');
    expect(output).toContain('42');
    expect(output).toContain('9');
    expect(output).toContain('88');
    expect(output).toContain('66');
    expect(output).toContain('7 個');
    expect(output).toContain('1234');
    expect(output).toContain('123');
    expect(output).toContain('5 分鐘');
  });
});
