import type { ContentBundle } from '@frontline-signal/content';
import { ticksToSeconds } from './format';

export interface HowToSection {
  readonly id: string;
  readonly title: string;
  readonly lines: readonly string[];
}

export interface HowToContent {
  readonly title: string;
  readonly subtitle: string;
  readonly sections: readonly HowToSection[];
  readonly meta: string;
}

/**
 * 遊戲內規則說明。所有數值都從 ContentBundle 讀取，content 改值時文案跟著變；
 * 這裡只講規則，不給策略建議。
 */
export function buildHowToContent(content: ContentBundle): HowToContent {
  const { rules, intel } = content;
  const seconds = (ticks: number) => ticksToSeconds(ticks, rules.ticksPerSecond);
  const minutes = Math.max(1, Math.round(rules.maxMatchTicks / rules.ticksPerSecond / 60));
  const hq = content.units.structures.find((structure) => structure.role === 'hq');
  const hqHp = hq ? hq.hpTenths / 10 : null;
  const incomeSeconds = seconds(rules.income.intervalTicks);
  const scanSeconds = seconds(intel.scan.revealTicks);
  const scanCooldown = seconds(intel.scan.cooldownTicks);
  const decoyLifetime = seconds(intel.decoy.lifetimeTicks);
  const contactSizes = intel.contactSizes.map((size) => size.name).join('／');
  const unitCosts = content.units.units.map((unit) => `${unit.name} ${unit.cost}`).join('、');

  return {
    title: '怎麼玩',
    subtitle: 'Frontline Signal · CP1 情報灰盒',
    sections: [
      {
        id: 'victory',
        title: '勝利條件',
        lines: [
          hqHp === null
            ? '擊破敵方指揮部（HQ）即獲勝。'
            : `擊破敵方指揮部（HQ，${hqHp} HP）即獲勝。`,
          `${minutes} 分鐘未分勝負：先比 HQ 血量百分比，再比控制節點數，最後平局。`,
        ],
      },
      {
        id: 'sides',
        title: '敵我位置',
        lines: ['我方（A）在地圖下方；敵方（B）在上方。藍色是我方，紅色是敵方。'],
      },
      {
        id: 'controls',
        title: '操作',
        lines: [
          `生產（補給 ${unitCosts}）：單位從我方 HQ 出生。`,
          '點選我方棋子或區內單位，再點目標區＝移動；也可用固守、撤回停止或脫離戰鬥。',
          '暫停可隨時使用；頁面切到背景也會自動暫停。',
        ],
      },
      {
        id: 'supply',
        title: '補給',
        lines: [
          `開局 ${rules.startingSupply}；每 ${incomeSeconds} 秒基礎 +${rules.income.base}，每控制 1 個補給節點額外 +${rules.income.perControlledNode}。`,
          `人口上限 ${rules.populationCap}；生產佇列最多 ${rules.productionQueueLimit} 筆。`,
        ],
      },
      {
        id: 'intel',
        title: '情報',
        lines: [
          `實心棋子＝已確認敵軍；問號＋規模（${contactSizes}）＝未確認接觸；淡化＋秒數＝最後已知位置。`,
          `掃描：費用 ${intel.scan.cost}，揭露 ${scanSeconds} 秒，冷卻 ${scanCooldown} 秒。`,
          `假接觸：費用 ${intel.decoy.cost}，同時最多 ${intel.decoy.maxActive} 個，存活 ${decoyLifetime} 秒；對手看到的是問號。`,
        ],
      },
    ],
    meta: `${content.map.name} · rulesVersion ${rules.rulesVersion}`,
  };
}
