import type { ContentBundle } from '@frontline-signal/content';
import type { GameEvent, MatchStats, PlayerView } from '@frontline-signal/sim';
import { formatClock } from '../format';
import type { PlayerSide } from '../game/types';

const REASON_LABELS: Record<string, string> = {
  hqDestroyed: 'HQ 被擊破',
  bothHqDestroyed: '雙方 HQ 同時擊破，判平局',
  timeoutHqHp: '超時：以 HQ 血量百分比判定',
  timeoutNodes: '超時：以控制節點數判定',
  timeoutDraw: '超時：平局',
};

export interface SettlementData {
  readonly view: PlayerView<PlayerSide>;
  readonly stats: MatchStats;
  readonly events: readonly GameEvent[];
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function table(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  rowAttributes: readonly (readonly (readonly [string, string])[])[] = [],
): HTMLElement {
  const wrapper = element('div', 'table-wrap');
  const tableElement = element('table');
  const head = element('thead');
  const headRow = element('tr');
  for (const header of headers) headRow.append(element('th', undefined, header));
  head.append(headRow);
  const body = element('tbody');
  rows.forEach((row, index) => {
    const tr = element('tr');
    for (const [name, value] of rowAttributes[index] ?? []) {
      tr.setAttribute(`data-${name}`, value);
    }
    for (const cell of row) tr.append(element('td', undefined, cell));
    body.append(tr);
  });
  tableElement.append(head, body);
  wrapper.append(tableElement);
  return wrapper;
}

export function renderSettlement(
  container: HTMLElement,
  content: ContentBundle,
  data: SettlementData,
  onDownload: () => void,
): void {
  const { view, stats, events } = data;
  const outcome = view.outcome;
  if (!outcome) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }

  const zoneNames = new Map(content.map.zones.map((zone) => [zone.id, zone.name]));
  const ticksPerSecond = content.rules.ticksPerSecond;
  const opponent = view.side === 'A' ? 'B' : 'A';
  const result = outcome.winner === null ? '平局' : outcome.winner === view.side ? '勝利' : '敗北';
  const resultClass =
    outcome.winner === null ? 'is-draw' : outcome.winner === view.side ? 'is-victory' : 'is-defeat';

  const playerStats = stats.sides[view.side];
  const opponentStats = stats.sides[opponent];
  const statRows = content.units.units.map((unit) => [
    unit.name,
    String(playerStats.kills[unit.id] ?? 0),
    String(opponentStats.kills[unit.id] ?? 0),
  ]);
  const playerKills = content.units.units.reduce(
    (total, unit) => total + (playerStats.kills[unit.id] ?? 0),
    0,
  );
  const opponentKills = content.units.units.reduce(
    (total, unit) => total + (opponentStats.kills[unit.id] ?? 0),
    0,
  );

  container.replaceChildren();
  container.hidden = false;
  container.setAttribute('data-outcome', outcome.winner ?? 'draw');
  container.setAttribute('data-decoy-rows', String(outcome.decoyRecords.length));

  const card = element('div', `settlement-card ${resultClass}`);
  card.setAttribute('data-settlement', '');

  card.append(element('p', 'eyebrow', '對局結束'));
  card.append(element('h2', 'settlement-title', result));
  card.append(
    element(
      'p',
      'settlement-reason',
      `${REASON_LABELS[outcome.reason] ?? outcome.reason} · 結束於 ${formatClock(
        outcome.endedAtTick,
        ticksPerSecond,
      )}（tick ${outcome.endedAtTick}）`,
    ),
  );
  card.append(
    element('p', 'settlement-meta', `rulesVersion ${view.rulesVersion} · 玩家陣營 ${view.side}`),
  );

  const statsSection = element('section', 'settlement-section');
  statsSection.append(element('h3', undefined, '擊毀統計'));
  statsSection.append(
    table(
      ['兵種', '我方擊毀', '敵方擊毀'],
      [...statRows, ['合計', String(playerKills), String(opponentKills)]],
      [
        ...content.units.units.map((unit) => [['stat-row', unit.id]] as const),
        [['stat-row', 'total']] as const,
      ],
    ),
  );
  statsSection.setAttribute('data-stat-rows', String(content.units.units.length));
  card.append(statsSection);

  const decoySection = element('section', 'settlement-section');
  decoySection.append(element('h3', undefined, '雙方假接觸紀錄'));
  if (outcome.decoyRecords.length === 0) {
    decoySection.append(element('p', 'muted', '本局沒有任何假接觸紀錄。'));
  } else {
    decoySection.append(
      table(
        ['放置方', '區域', '放置', '結束', '被掃描識破', '是否調動對手'],
        outcome.decoyRecords.map((record) => [
          record.ownerSide === view.side ? '我方' : '敵方',
          zoneNames.get(record.zone) ?? record.zone,
          formatClock(record.placedAtTick, ticksPerSecond),
          formatClock(record.endedAtTick, ticksPerSecond),
          record.exposed ? '是' : '否',
          record.luredOpponent === null ? '未判定' : record.luredOpponent ? '是' : '否',
        ]),
        outcome.decoyRecords.map((record) => [['decoy-row', record.zone]] as const),
      ),
    );
  }
  card.append(decoySection);

  const exportSection = element('section', 'settlement-section');
  exportSection.append(element('h3', undefined, '事件紀錄'));
  const accepted = events.filter((event) => event.kind === 'commandAccepted').length;
  exportSection.append(
    element(
      'p',
      'muted',
      `${events.length} 筆事件、${accepted} 筆已接受指令；下載後可交給分析腳本。`,
    ),
  );
  const download = element('button', 'primary-action', '下載事件紀錄（JSON）');
  download.type = 'button';
  download.setAttribute('data-action', 'download-events');
  download.addEventListener('pointerup', (event) => {
    event.preventDefault();
    onDownload();
  });
  exportSection.append(download);
  card.append(exportSection);

  container.append(card);
}
