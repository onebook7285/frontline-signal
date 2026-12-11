// 版本頁（CP1-07）：顯示試玩版的 commit 與 rulesVersion，試玩紀錄表照抄這兩個值。

const root = document.querySelector<HTMLElement>('#version');
if (!root) throw new Error('找不到 #version');

const heading = document.createElement('h1');
heading.textContent = 'Frontline Signal 試玩版';

const list = document.createElement('dl');
const rows: readonly (readonly [string, string, string])[] = [
  ['commit', __APP_COMMIT__, 'commit'],
  ['rulesVersion', __RULES_VERSION__, 'rules-version'],
];
for (const [label, value, key] of rows) {
  const term = document.createElement('dt');
  term.textContent = label;
  const detail = document.createElement('dd');
  detail.textContent = value;
  detail.dataset['buildInfo'] = key;
  list.append(term, detail);
}

const back = document.createElement('a');
back.href = './';
back.textContent = '回到遊戲';

root.append(heading, list, back);
