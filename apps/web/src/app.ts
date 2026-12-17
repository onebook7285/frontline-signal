import type { ContentBundle } from '@frontline-signal/content';
import type {
  Command,
  CommandBody,
  EntityId,
  PlayerView,
  UnitTypeId,
  ZoneId,
} from '@frontline-signal/sim';
import { createAudioEngine, mountAudioSettings } from './audio';
import { decoyBody, holdBody, moveBody, produceBody, retreatBody, scanBody } from './commands';
import { buildEventExport } from './export';
import { commandKindLabel, formatClock, rejectReasonLabel, ticksToSeconds } from './format';
import type {
  CommandFeedback,
  GameSession,
  MatchResult,
  PlayerSide,
  SessionChange,
} from './game/types';
import { buildHowToContent } from './howto';
import { bindPress } from './press';
import { createBoard, type Board, type TargetingMode } from './render/board';
import { collectIntelMarkers } from './render/intel';
import { createLegend } from './render/legend';
import { renderSettlement } from './render/settlement';

type PauseReason = 'manual' | 'background' | 'howto' | null;

interface UiState {
  selected: Set<EntityId<PlayerSide>>;
  targeting: TargetingMode;
  productionOpen: boolean;
  pauseReason: PauseReason;
  notice: string;
  lastCommand: Command<PlayerSide> | null;
  commandCount: number;
  lastFeedback: CommandFeedback | null;
  picker: readonly EntityId<PlayerSide>[] | null;
  howToOpen: boolean;
  howToResume: boolean;
  intelOpen: boolean;
}

interface ActionSpec {
  readonly action: string;
  readonly label: string;
  readonly meta: string;
}

const ACTION_SPECS: readonly ActionSpec[] = [
  { action: 'hold', label: '固守', meta: '所選單位停止移動' },
  { action: 'retreat', label: '撤回', meta: '回最近己方據點' },
  { action: 'scan', label: '掃描', meta: '揭露指定區' },
  { action: 'decoy', label: '假接觸', meta: '放在曾見過的區' },
  { action: 'produce', label: '生產', meta: '選擇兵種' },
  { action: 'pause', label: '暫停', meta: '背景自動暫停' },
];

interface AppElements {
  readonly shell: HTMLElement;
  readonly clock: HTMLElement;
  readonly tick: HTMLElement;
  readonly supply: HTMLElement;
  readonly population: HTMLElement;
  readonly queue: HTMLElement;
  readonly scan: HTMLElement;
  readonly decoy: HTMLElement;
  readonly status: HTMLElement;
  readonly statusText: HTMLElement;
  readonly clearSelection: HTMLButtonElement;
  readonly intelButton: HTMLButtonElement;
  readonly intelButtonCount: HTMLElement;
  readonly howToButton: HTMLButtonElement;
  readonly pauseBanner: HTMLElement;
  readonly pauseReason: HTMLElement;
  readonly legend: HTMLElement;
  readonly boardWrap: HTMLElement;
  readonly howTo: HTMLElement;
  readonly howToBody: HTMLElement;
  readonly howToMeta: HTMLElement;
  readonly production: HTMLElement;
  readonly productionMeta: HTMLElement;
  readonly productionOptions: HTMLElement;
  readonly intelPanel: HTMLElement;
  readonly intelPanelCount: HTMLElement;
  readonly intelList: HTMLElement;
  readonly unitPicker: HTMLElement;
  readonly unitPickerTitle: HTMLElement;
  readonly unitPickerList: HTMLElement;
  readonly actionBar: HTMLElement;
  readonly sessionBar: HTMLElement;
  readonly rulesVersion: HTMLElement;
  readonly seed: HTMLElement;
  readonly settlement: HTMLElement;
  readonly pauseAction: HTMLButtonElement;
  readonly scanMeta: HTMLElement;
  readonly decoyMeta: HTMLElement;
  readonly productionMetaAction: HTMLElement;
  readonly pauseMeta: HTMLElement;
}

export interface App {
  start(): void;
  destroy(): void;
}

function mustQuery<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`找不到介面元素：${selector}`);
  return element;
}

function makeButton(
  action: string,
  className: string,
  label: string,
  meta?: string,
): { button: HTMLButtonElement; meta: HTMLElement | null } {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('data-action', action);
  const labelElement = document.createElement('span');
  labelElement.className = className === 'action' ? 'action-label' : 'button-label';
  labelElement.textContent = label;
  button.append(labelElement);
  if (meta !== undefined) {
    const metaElement = document.createElement('span');
    metaElement.className = 'action-meta';
    metaElement.textContent = meta;
    button.append(metaElement);
    return { button, meta: metaElement };
  }
  return { button, meta: null };
}

function buildShell(root: HTMLElement): {
  elements: AppElements;
  actionButtons: Map<string, HTMLButtonElement>;
} {
  root.innerHTML = `
    <div class="app-shell" data-session-state="running" data-pause-reason="">
      <header class="hud">
        <div class="hud-title">
          <h1>Frontline Signal</h1>
          <span class="subtitle">CP1 情報灰盒</span>
        </div>
        <div class="chips">
          <span class="chip">玩家 <strong data-field="side"></strong></span>
          <span class="chip">時間 <strong data-field="clock"></strong></span>
          <span class="chip">tick <strong data-field="tick"></strong></span>
          <span class="chip">補給 <strong data-field="supply"></strong></span>
          <span class="chip">人口 <strong data-field="population"></strong></span>
          <span class="chip">佇列 <strong data-field="queue"></strong></span>
          <span class="chip">掃描 <strong data-field="scan"></strong></span>
          <span class="chip">假接觸 <strong data-field="decoy"></strong></span>
        </div>
      </header>
      <div class="status" id="status">
        <span class="status-text" data-field="status"></span>
        <div class="status-actions">
          <button type="button" class="ghost-action" data-action="toggle-intel">情報 <strong data-field="intel-count">0</strong></button>
          <button type="button" class="ghost-action" data-action="howto">說明</button>
          <button type="button" class="ghost-action" data-action="clear-selection" hidden>取消</button>
        </div>
      </div>
      <div class="pause-banner" id="pause-banner" hidden>
        <span data-field="pause-reason"></span>
        <button type="button" class="ghost-action" data-action="resume-from-banner">繼續</button>
      </div>
      <div class="legend" id="legend" aria-label="地圖圖例"></div>
      <main class="board-wrap" id="board-wrap"></main>
      <section class="intel-panel" id="intel-panel" hidden>
        <div class="intel-panel-head">
          <h2>情報標記</h2>
          <span data-field="intel-panel-count"></span>
          <button type="button" class="ghost-action" data-action="close-intel">關閉</button>
        </div>
        <ul class="intel-list" id="intel-list"></ul>
      </section>
      <section class="unit-picker" id="unit-picker" hidden>
        <div class="unit-picker-head">
          <h2 data-field="unit-picker-title">選擇單位</h2>
          <div class="unit-picker-actions">
            <button type="button" class="ghost-action" data-action="select-picker-all">全選</button>
            <button type="button" class="ghost-action" data-action="close-unit-picker">關閉</button>
          </div>
        </div>
        <div class="unit-picker-list" id="unit-picker-list"></div>
      </section>
      <section class="production-panel" id="production" hidden>
        <div class="production-head">
          <h2>生產</h2>
          <span class="production-meta" data-field="production-meta"></span>
        </div>
        <div class="production-options" id="production-options"></div>
      </section>
      <nav class="action-bar" id="action-bar" aria-label="指令"></nav>
      <footer class="session-bar" id="session-bar">
        <span>rulesVersion <strong data-field="rules-version"></strong> · seed <strong data-field="seed"></strong></span>
        <span>B 方 AI v0（只讀自己的 PlayerView）。</span>
      </footer>
      <section class="howto-overlay" id="howto" hidden>
        <div class="howto-card" role="dialog" aria-modal="true" aria-labelledby="howto-title">
          <div class="howto-head">
            <div>
              <p class="eyebrow">遊戲內說明</p>
              <h2 id="howto-title">怎麼玩</h2>
            </div>
            <span class="howto-meta" data-field="howto-meta"></span>
          </div>
          <div class="howto-body" id="howto-body"></div>
          <div class="howto-foot">
            <span>只講規則，不給策略提示。</span>
            <button type="button" class="primary-action" data-action="howto-close">開始</button>
          </div>
        </div>
      </section>
      <section class="settlement" id="settlement" hidden></section>
    </div>
  `;

  const shell = mustQuery<HTMLElement>(root, '.app-shell');
  const actionBar = mustQuery<HTMLElement>(shell, '#action-bar');
  const actionButtons = new Map<string, HTMLButtonElement>();
  const actionMetas = new Map<string, HTMLElement>();
  for (const spec of ACTION_SPECS) {
    const { button, meta } = makeButton(spec.action, 'action', spec.label, spec.meta);
    actionBar.append(button);
    actionButtons.set(spec.action, button);
    if (meta) actionMetas.set(spec.action, meta);
  }

  const requiredButton = (action: string): HTMLButtonElement => {
    const button = actionButtons.get(action);
    if (!button) throw new Error(`找不到按鈕：${action}`);
    return button;
  };
  const requiredMeta = (action: string): HTMLElement => {
    const meta = actionMetas.get(action);
    if (!meta) throw new Error(`找不到按鈕說明：${action}`);
    return meta;
  };

  return {
    actionButtons,
    elements: {
      shell,
      clock: mustQuery<HTMLElement>(shell, '[data-field="clock"]'),
      tick: mustQuery<HTMLElement>(shell, '[data-field="tick"]'),
      supply: mustQuery<HTMLElement>(shell, '[data-field="supply"]'),
      population: mustQuery<HTMLElement>(shell, '[data-field="population"]'),
      queue: mustQuery<HTMLElement>(shell, '[data-field="queue"]'),
      scan: mustQuery<HTMLElement>(shell, '[data-field="scan"]'),
      decoy: mustQuery<HTMLElement>(shell, '[data-field="decoy"]'),
      status: mustQuery<HTMLElement>(shell, '#status'),
      statusText: mustQuery<HTMLElement>(shell, '[data-field="status"]'),
      clearSelection: mustQuery<HTMLButtonElement>(shell, '[data-action="clear-selection"]'),
      intelButton: mustQuery<HTMLButtonElement>(shell, '[data-action="toggle-intel"]'),
      intelButtonCount: mustQuery<HTMLElement>(shell, '[data-field="intel-count"]'),
      howToButton: mustQuery<HTMLButtonElement>(shell, '[data-action="howto"]'),
      pauseBanner: mustQuery<HTMLElement>(shell, '#pause-banner'),
      pauseReason: mustQuery<HTMLElement>(shell, '[data-field="pause-reason"]'),
      legend: mustQuery<HTMLElement>(shell, '#legend'),
      boardWrap: mustQuery<HTMLElement>(shell, '#board-wrap'),
      howTo: mustQuery<HTMLElement>(shell, '#howto'),
      howToBody: mustQuery<HTMLElement>(shell, '#howto-body'),
      howToMeta: mustQuery<HTMLElement>(shell, '[data-field="howto-meta"]'),
      production: mustQuery<HTMLElement>(shell, '#production'),
      productionMeta: mustQuery<HTMLElement>(shell, '[data-field="production-meta"]'),
      productionOptions: mustQuery<HTMLElement>(shell, '#production-options'),
      intelPanel: mustQuery<HTMLElement>(shell, '#intel-panel'),
      intelPanelCount: mustQuery<HTMLElement>(shell, '[data-field="intel-panel-count"]'),
      intelList: mustQuery<HTMLElement>(shell, '#intel-list'),
      unitPicker: mustQuery<HTMLElement>(shell, '#unit-picker'),
      unitPickerTitle: mustQuery<HTMLElement>(shell, '[data-field="unit-picker-title"]'),
      unitPickerList: mustQuery<HTMLElement>(shell, '#unit-picker-list'),
      actionBar,
      sessionBar: mustQuery<HTMLElement>(shell, '#session-bar'),
      rulesVersion: mustQuery<HTMLElement>(shell, '[data-field="rules-version"]'),
      seed: mustQuery<HTMLElement>(shell, '[data-field="seed"]'),
      settlement: mustQuery<HTMLElement>(shell, '#settlement'),
      pauseAction: requiredButton('pause'),
      scanMeta: requiredMeta('scan'),
      decoyMeta: requiredMeta('decoy'),
      productionMetaAction: requiredMeta('produce'),
      pauseMeta: requiredMeta('pause'),
    },
  };
}

export function createApp(root: HTMLElement, session: GameSession, content: ContentBundle): App {
  const state: UiState = {
    selected: new Set(),
    targeting: 'none',
    productionOpen: false,
    pauseReason: null,
    notice: '',
    lastCommand: null,
    commandCount: 0,
    lastFeedback: null,
    picker: null,
    howToOpen: false,
    howToResume: false,
    intelOpen: false,
  };

  const zoneNames = new Map(content.map.zones.map((zone) => [zone.id, zone.name]));
  const unitNames = new Map(content.units.units.map((unit) => [unit.id, unit.name]));
  const ticksPerSecond = content.rules.ticksPerSecond;
  const { elements, actionButtons } = buildShell(root);
  let lastBoardSignature = '';
  let lastPickerKey = '';

  const board: Board = createBoard(content, {
    onToken: (entityIds) => handleToken(entityIds),
    onZone: (zoneId) => handleZone(zoneId),
  });
  elements.boardWrap.append(board.element);
  elements.legend.append(createLegend(content));

  const howTo = buildHowToContent(content);
  elements.howToMeta.textContent = howTo.meta;
  elements.howToBody.replaceChildren(
    ...howTo.sections.map((section) => {
      const block = document.createElement('section');
      block.className = 'howto-section';
      block.setAttribute('data-howto-section', section.id);
      const heading = document.createElement('h3');
      heading.textContent = section.title;
      block.append(heading);
      const list = document.createElement('ul');
      for (const line of section.lines) {
        const item = document.createElement('li');
        item.textContent = line;
        list.append(item);
      }
      block.append(list);
      return block;
    }),
  );

  const audio = createAudioEngine();
  mountAudioSettings(elements.howToBody, audio);
  if (import.meta.env['VITE_E2E'] === '1') {
    (window as unknown as { __frontlineAudio?: typeof audio }).__frontlineAudio = audio;
  }

  for (const [action, button] of actionButtons) {
    bindPress(button, () => handleAction(action));
  }
  bindPress(elements.clearSelection, () => handleAction('clear-selection'));
  bindPress(elements.intelButton, () => handleAction('toggle-intel'));
  bindPress(elements.howToButton, () => handleAction('howto'));
  bindPress(mustQuery<HTMLButtonElement>(elements.howTo, '[data-action="howto-close"]'), () =>
    handleAction('howto-close'),
  );
  bindPress(mustQuery<HTMLButtonElement>(elements.intelPanel, '[data-action="close-intel"]'), () =>
    handleAction('close-intel'),
  );
  bindPress(
    mustQuery<HTMLButtonElement>(elements.pauseBanner, '[data-action="resume-from-banner"]'),
    () => handleAction('resume-from-banner'),
  );
  bindPress(
    mustQuery<HTMLButtonElement>(elements.unitPicker, '[data-action="close-unit-picker"]'),
    () => handleAction('close-unit-picker'),
  );
  bindPress(
    mustQuery<HTMLButtonElement>(elements.unitPicker, '[data-action="select-picker-all"]'),
    () => handleAction('select-picker-all'),
  );

  for (const unit of content.units.units) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'prod-option';
    button.setAttribute('data-produce-unit', unit.id);
    const name = document.createElement('span');
    name.className = 'prod-name';
    name.textContent = unit.name;
    const cost = document.createElement('span');
    cost.className = 'prod-cost';
    cost.textContent = `補給 ${unit.cost}`;
    button.append(name, cost);
    bindPress(button, () => handleProduce(unit.id));
    elements.productionOptions.append(button);
  }

  function zoneName(zoneId: ZoneId): string {
    return zoneNames.get(zoneId) ?? zoneId;
  }

  function unitName(unitType: UnitTypeId): string {
    return unitNames.get(unitType) ?? unitType;
  }

  function pruneSelection(view: PlayerView<PlayerSide>): void {
    const ownIds = new Set(view.ownUnits.map((unit) => unit.entityId));
    for (const id of [...state.selected]) {
      if (!ownIds.has(id)) state.selected.delete(id);
    }
    if (state.picker) {
      const alive = state.picker.filter((id) => ownIds.has(id));
      state.picker = alive.length > 0 ? alive : null;
    }
  }

  function orderLabel(order: 'idle' | 'hold' | 'move' | 'retreat'): string {
    switch (order) {
      case 'idle':
        return '待命';
      case 'hold':
        return '固守';
      case 'move':
        return '移動中';
      case 'retreat':
        return '撤回中';
    }
  }

  function unitOptionLabel(unit: PlayerView<PlayerSide>['ownUnits'][number]): string {
    const hp = unit.maxHpTenths > 0 ? Math.round((unit.hpTenths / unit.maxHpTenths) * 100) : 0;
    return `${unitName(unit.unitType)} #${unit.entityId} · HP ${hp}% · ${orderLabel(unit.order)}`;
  }

  function cooldownLabel(remainingTicks: number): string {
    return remainingTicks <= 0
      ? '就緒'
      : `冷卻 ${ticksToSeconds(remainingTicks, ticksPerSecond)} 秒`;
  }

  /** 棋盤內容的簽章；tick 本身不算，倒數交給 board.updateTiming。 */
  function boardSignature(view: PlayerView<PlayerSide>): string {
    return JSON.stringify({
      ownUnits: view.ownUnits.map((unit) => [
        unit.entityId,
        unit.unitType,
        unit.zone,
        unit.hpTenths,
        unit.order,
        unit.movement?.nextZone ?? null,
        unit.movement?.destination ?? null,
      ]),
      enemyUnits: view.enemyUnits.map((unit) => [
        unit.markerId,
        unit.unitType,
        unit.zone,
        unit.hpPercent,
      ]),
      contacts: view.contacts.map((contact) => [
        contact.contactId,
        contact.zone,
        contact.size,
        contact.scanVerdict,
      ]),
      lastKnown: view.lastKnown.map((marker) => [
        marker.markerId,
        marker.zone,
        marker.lastSeenTick,
      ]),
      ownDecoys: view.ownDecoys.map((decoy) => [
        decoy.decoyId,
        decoy.zone,
        decoy.placedAtTick,
        decoy.expiresAtTick,
      ]),
      seenZones: view.seenZones,
      supplyNodes: view.supplyNodes.map((node) => [
        node.nodeId,
        node.owner,
        node.capture?.side ?? null,
        node.capture?.progressTicks ?? null,
      ]),
      structures: view.structures.map((structure) => [
        structure.structureId,
        structure.side,
        structure.zone,
        structure.hpPercent,
      ]),
      scan: view.intel.scan.active.map((scan) => [scan.zone, scan.endsAtTick]),
      decoyActive: view.intel.decoy.activeCount,
      selected: [...state.selected].sort((left, right) => left - right),
      targeting: state.targeting,
      outcome: view.outcome,
    });
  }

  function submit(body: CommandBody<PlayerSide>, notice: string): void {
    state.commandCount += 1;
    state.notice = notice;
    state.lastFeedback = null;
    const command = session.submit(body);
    state.lastCommand = command;
    render();
  }

  function handleToken(entityIds: readonly EntityId<PlayerSide>[]): void {
    const view = session.getView();
    if (view.outcome) return;

    if (entityIds.length > 1) {
      // 同區同兵種可能有多個單位；先整組選取，同時展開名單讓玩家逐一調整。
      state.picker = [...entityIds];
      state.selected = new Set(entityIds);
      const first = view.ownUnits.find((unit) => unit.entityId === entityIds[0]);
      state.notice = first
        ? `已選取 ${zoneName(first.zone)} 的 ${entityIds.length} 個單位；可用下方單位列分開選取。`
        : '已選取單位；可用下方單位列分開選取。';
      render();
      return;
    }

    const id = entityIds[0];
    if (id === undefined) return;
    if (state.selected.size === 1 && state.selected.has(id)) {
      state.selected.clear();
      state.notice = '已取消選取。';
    } else {
      state.selected = new Set([id]);
      const unit = view.ownUnits.find((entry) => entry.entityId === id);
      state.notice = `已選取 ${unit ? unitName(unit.unitType) : '單位'} #${id}。`;
    }
    render();
  }

  function handlePickerUnit(entityId: EntityId<PlayerSide>): void {
    const view = session.getView();
    if (view.outcome) return;
    if (state.selected.size === 1 && state.selected.has(entityId)) {
      state.selected.clear();
      state.notice = '已取消選取。';
    } else {
      state.selected = new Set([entityId]);
      const unit = view.ownUnits.find((entry) => entry.entityId === entityId);
      state.notice = `已選取 ${unit ? unitName(unit.unitType) : '單位'} #${entityId}。`;
    }
    state.picker = null;
    render();
  }

  function handleZone(zoneId: ZoneId): void {
    const view = session.getView();
    if (view.outcome) return;

    if (state.targeting === 'scan') {
      state.targeting = 'none';
      state.picker = null;
      submit(scanBody(zoneId), `已送出掃描：${zoneName(zoneId)}。`);
      return;
    }

    if (state.targeting === 'decoy') {
      if (!view.seenZones.includes(zoneId)) {
        state.notice = '假接觸只能放在曾見過的區，請改選有標示的區。';
        render();
        return;
      }
      state.targeting = 'none';
      state.picker = null;
      submit(decoyBody(zoneId), `已送出假接觸：${zoneName(zoneId)}。`);
      return;
    }

    const ownInZone = view.ownUnits.filter((unit) => unit.zone === zoneId);

    if (state.selected.size > 0) {
      const sameSelection =
        ownInZone.length === state.selected.size &&
        ownInZone.every((unit) => state.selected.has(unit.entityId));
      if (sameSelection) {
        state.selected.clear();
        state.picker = null;
        state.notice = `已取消選取 ${zoneName(zoneId)} 的單位。`;
        render();
        return;
      }
      const count = state.selected.size;
      state.picker = null;
      submit(
        moveBody([...state.selected], zoneId),
        `已送出移動：${count} 個單位 → ${zoneName(zoneId)}。`,
      );
      return;
    }

    if (ownInZone.length === 0) {
      state.notice = '此區沒有我方單位可選。';
      render();
      return;
    }

    state.picker = null;
    state.selected = new Set(ownInZone.map((unit) => unit.entityId));
    state.notice = `已選取 ${zoneName(zoneId)} 的 ${ownInZone.length} 個單位。`;
    render();
  }

  function handleProduce(unitType: UnitTypeId): void {
    const view = session.getView();
    if (view.outcome) return;
    state.productionOpen = false;
    state.picker = null;
    submit(produceBody(unitType), `已送出 ${unitName(unitType)} 生產。`);
  }

  function handleAction(action: string): void {
    const view = session.getView();
    if (view.outcome) return;

    switch (action) {
      case 'howto':
        openHowTo();
        return;
      case 'howto-close':
        closeHowTo();
        return;
      case 'toggle-intel':
        state.intelOpen = !state.intelOpen;
        render();
        return;
      case 'close-intel':
        state.intelOpen = false;
        render();
        return;
      case 'clear-selection':
        state.selected.clear();
        state.targeting = 'none';
        state.productionOpen = false;
        state.picker = null;
        state.notice = '已取消選取與目標。';
        render();
        return;
      case 'close-unit-picker':
        state.picker = null;
        state.notice = '已關閉單位選擇。';
        render();
        return;
      case 'select-picker-all':
        if (!state.picker) return;
        state.selected = new Set(state.picker);
        state.picker = null;
        state.notice = `已選取 ${state.selected.size} 個單位。`;
        render();
        return;
      case 'hold':
        if (state.selected.size === 0) return;
        state.picker = null;
        submit(holdBody([...state.selected]), `已送出固守：${state.selected.size} 個單位。`);
        return;
      case 'retreat':
        if (state.selected.size === 0) return;
        state.picker = null;
        submit(retreatBody([...state.selected]), `已送出撤回：${state.selected.size} 個單位。`);
        return;
      case 'scan':
        state.productionOpen = false;
        state.picker = null;
        state.targeting = state.targeting === 'scan' ? 'none' : 'scan';
        state.notice =
          state.targeting === 'scan'
            ? '掃描：點選要掃描的區（再按一次掃描取消）。'
            : '已取消掃描。';
        render();
        return;
      case 'decoy':
        state.productionOpen = false;
        state.picker = null;
        state.targeting = state.targeting === 'decoy' ? 'none' : 'decoy';
        state.notice =
          state.targeting === 'decoy'
            ? '假接觸：點選曾見過的區（再按一次假接觸取消）。'
            : '已取消假接觸。';
        render();
        return;
      case 'produce':
        state.targeting = 'none';
        state.picker = null;
        state.productionOpen = !state.productionOpen;
        state.notice = state.productionOpen ? '選擇要生產的兵種。' : '已關閉生產面板。';
        render();
        return;
      case 'pause':
        togglePause();
        return;
      case 'resume-from-banner':
        resume();
        return;
      default:
        return;
    }
  }

  function togglePause(): void {
    if (session.isPaused()) {
      resume();
      return;
    }
    state.pauseReason = 'manual';
    state.notice = '已暫停；恢復後指令會依序生效。';
    session.control({ kind: 'pause' });
    render();
  }

  function resume(): void {
    if (!session.isPaused()) return;
    state.pauseReason = null;
    state.notice = '已繼續。';
    session.control({ kind: 'resume' });
    render();
  }

  function pauseForBackground(notice: string): void {
    if (!document.hidden) return;
    const view = session.getView();
    if (view.outcome || session.isPaused()) return;
    state.pauseReason = 'background';
    state.notice = notice;
    session.control({ kind: 'pause' });
    render();
  }

  function openHowTo(): void {
    const view = session.getView();
    if (view.outcome || state.howToOpen) return;
    state.howToOpen = true;
    state.howToResume = !session.isPaused();
    if (!session.isPaused()) {
      state.pauseReason = 'howto';
      state.notice = '說明面板開啟，對局暫停。';
      session.control({ kind: 'pause' });
    }
    render();
  }

  function closeHowTo(): void {
    if (!state.howToOpen) return;
    const view = session.getView();
    state.howToOpen = false;
    const shouldResume = state.howToResume && !document.hidden && !view.outcome;
    state.howToResume = false;
    if (shouldResume && session.isPaused()) {
      state.pauseReason = null;
      state.notice = '說明已關閉，對局開始。';
      session.control({ kind: 'resume' });
    } else if (document.hidden && session.isPaused() && state.pauseReason === 'howto') {
      state.pauseReason = 'background';
      state.notice = '頁面在背景，維持暫停。';
    }
    render();
  }

  function onVisibilityChange(): void {
    pauseForBackground('頁面切到背景，已自動暫停。');
  }

  function downloadEvents(result: MatchResult): void {
    const payload = buildEventExport(result.view, result.events, session.seed);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `frontline-signal-events-${result.view.tick}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderHud(view: PlayerView<PlayerSide>): void {
    elements.clock.textContent = formatClock(view.tick, ticksPerSecond);
    elements.tick.textContent = String(view.tick);
    elements.supply.textContent = String(view.supply);
    elements.population.textContent = `${view.population.used}/${view.population.cap}`;
    const firstOrder = view.productionQueue[0];
    const queueSuffix =
      firstOrder?.remainingTicks !== null && firstOrder?.remainingTicks !== undefined
        ? ` · ${ticksToSeconds(firstOrder.remainingTicks, ticksPerSecond)} 秒`
        : '';
    elements.queue.textContent = `${view.productionQueue.length}/${content.rules.productionQueueLimit}${queueSuffix}`;
    elements.scan.textContent = cooldownLabel(view.intel.scan.cooldownRemainingTicks);
    elements.decoy.textContent = cooldownLabel(view.intel.decoy.cooldownRemainingTicks);
    elements.rulesVersion.textContent = view.rulesVersion;
    elements.seed.textContent = String(session.seed);
  }

  function renderActionMeta(view: PlayerView<PlayerSide>): void {
    const paused = session.isPaused();
    elements.scanMeta.textContent = `${cooldownLabel(view.intel.scan.cooldownRemainingTicks)} · 費用 ${content.intel.scan.cost}`;
    elements.decoyMeta.textContent = `${view.intel.decoy.activeCount}/${view.intel.decoy.maxActive} · ${cooldownLabel(view.intel.decoy.cooldownRemainingTicks)}`;
    elements.productionMetaAction.textContent = `佇列 ${view.productionQueue.length}/${content.rules.productionQueueLimit}`;
    elements.pauseMeta.textContent = paused ? '目前暫停中' : '背景自動暫停';
  }

  function render(): void {
    const view = session.getView();
    pruneSelection(view);
    const outcome = view.outcome;
    const paused = session.isPaused();
    const selectedCount = state.selected.size;

    audio.update({ view, feedback: state.lastFeedback, paused });

    elements.shell.setAttribute(
      'data-session-state',
      outcome ? 'finished' : paused ? 'paused' : 'running',
    );
    elements.shell.setAttribute('data-pause-reason', paused ? (state.pauseReason ?? 'manual') : '');
    elements.shell.setAttribute('data-howto', String(state.howToOpen));
    elements.shell.setAttribute('data-intel-open', String(state.intelOpen));
    elements.shell.setAttribute('data-tick', String(view.tick));
    elements.shell.setAttribute('data-command-count', String(state.commandCount));
    elements.shell.classList.toggle('is-finished', outcome !== null);

    renderHud(view);
    renderActionMeta(view);

    const noUnits = view.ownUnits.length === 0 && view.productionQueue.length === 0;
    const producing = view.ownUnits.length === 0 && view.productionQueue.length > 0;
    const baseText =
      selectedCount > 0
        ? '點目標區移動，或使用下方指令。'
        : noUnits
          ? '尚無我方單位：先按「生產」建立部隊。'
          : producing
            ? '單位生產中：完成後可點選。'
            : '點選我方棋子或區域選取單位。';
    const modeText =
      state.targeting === 'scan'
        ? '掃描：點選要掃描的區。'
        : state.targeting === 'decoy'
          ? '假接觸：只可放在曾見過的區。'
          : state.picker
            ? '從單位名單選擇，再點目標區。'
            : '';
    const text = outcome
      ? '對局結束。'
      : [state.notice, modeText, baseText].filter(Boolean).join(' ｜ ');
    elements.statusText.textContent = text;
    elements.status.setAttribute('data-selected-count', String(selectedCount));
    elements.status.setAttribute('data-targeting', state.targeting);
    elements.status.setAttribute('data-last-command', state.lastCommand?.kind ?? '');
    elements.status.setAttribute(
      'data-last-command-tick',
      state.lastCommand ? String(state.lastCommand.tick) : '',
    );
    elements.status.setAttribute('data-command-count', String(state.commandCount));
    elements.status.setAttribute('data-last-feedback', state.lastFeedback?.kind ?? '');
    elements.status.setAttribute(
      'data-last-feedback-command',
      state.lastFeedback?.commandKind ?? '',
    );
    elements.status.setAttribute('data-last-feedback-reason', state.lastFeedback?.reason ?? '');
    elements.clearSelection.hidden =
      outcome !== null ||
      (selectedCount === 0 && state.targeting === 'none' && !state.productionOpen && !state.picker);

    elements.pauseBanner.hidden = !paused || outcome !== null || state.howToOpen;
    elements.pauseReason.textContent =
      state.pauseReason === 'background'
        ? '頁面切到背景，已自動暫停；確認後再繼續。'
        : state.pauseReason === 'howto'
          ? '說明面板開啟中，關閉後繼續。'
          : '已暫停；指令會排到下一個 tick。';

    elements.howTo.hidden = outcome !== null || !state.howToOpen;
    elements.production.hidden = outcome !== null || !state.productionOpen;
    elements.productionMeta.textContent = `佇列 ${view.productionQueue.length}/${content.rules.productionQueueLimit} · 補給 ${view.supply}`;
    elements.sessionBar.hidden = outcome !== null;

    const intel = collectIntelMarkers(view, content);
    elements.intelButtonCount.textContent = String(intel.length);
    elements.intelPanel.hidden = outcome !== null || !state.intelOpen;
    elements.intelPanelCount.textContent = `${intel.length} 筆`;
    elements.intelList.replaceChildren();
    for (const entry of intel) {
      const item = document.createElement('li');
      item.className = `intel-entry intel-${entry.kind}`;
      item.setAttribute('data-intel-entry', entry.key);
      item.setAttribute('data-intel-kind', entry.kind);
      item.setAttribute('data-zone-id', entry.zone);
      item.textContent = entry.label;
      elements.intelList.append(item);
    }

    const pickerUnits = state.picker
      ? state.picker
          .map((id) => view.ownUnits.find((unit) => unit.entityId === id))
          .filter((unit): unit is PlayerView<PlayerSide>['ownUnits'][number] => unit !== undefined)
      : [];
    elements.unitPicker.hidden = outcome !== null || pickerUnits.length === 0;
    elements.status.setAttribute('data-picker-count', String(pickerUnits.length));
    if (pickerUnits.length === 0) {
      elements.unitPickerList.replaceChildren();
      lastPickerKey = '';
    } else {
      const first = pickerUnits[0];
      elements.unitPickerTitle.textContent = `選擇單位 · ${first ? zoneName(first.zone) : ''}`;
      const key = `${pickerUnits.map((unit) => unit.entityId).join(',')}|${[...state.selected]
        .sort((left, right) => left - right)
        .join(',')}`;
      if (key !== lastPickerKey) {
        lastPickerKey = key;
        elements.unitPickerList.replaceChildren();
        for (const unit of pickerUnits) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'unit-option';
          button.setAttribute('data-unit-id', String(unit.entityId));
          button.setAttribute('data-selected', String(state.selected.has(unit.entityId)));
          button.textContent = unitOptionLabel(unit);
          bindPress(button, () => handlePickerUnit(unit.entityId));
          elements.unitPickerList.append(button);
        }
      } else {
        for (const [index, unit] of pickerUnits.entries()) {
          const button = elements.unitPickerList.children[index];
          if (button instanceof HTMLButtonElement) {
            button.setAttribute('data-selected', String(state.selected.has(unit.entityId)));
            button.textContent = unitOptionLabel(unit);
          }
        }
      }
    }

    const signature = boardSignature(view);
    if (signature !== lastBoardSignature) {
      lastBoardSignature = signature;
      board.update(view, { selected: state.selected, targeting: state.targeting });
    } else {
      board.updateTiming(view);
    }

    for (const [action, button] of actionButtons) {
      const disabled =
        outcome !== null || ((action === 'hold' || action === 'retreat') && selectedCount === 0);
      button.disabled = disabled;
    }
    const pauseLabel = elements.pauseAction.querySelector('.action-label');
    if (pauseLabel) pauseLabel.textContent = paused ? '繼續' : '暫停';
    elements.pauseMeta.textContent = paused ? '目前暫停中' : '背景自動暫停';
    elements.pauseAction.setAttribute('aria-pressed', String(paused));
    elements.pauseAction.setAttribute('data-paused', String(paused));

    const scanButton = actionButtons.get('scan');
    if (scanButton) scanButton.setAttribute('data-active', String(state.targeting === 'scan'));
    const decoyButton = actionButtons.get('decoy');
    if (decoyButton) decoyButton.setAttribute('data-active', String(state.targeting === 'decoy'));

    const result = outcome ? session.getMatchResult() : null;
    if (result) {
      renderSettlement(
        elements.settlement,
        content,
        {
          view: result.view,
          stats: result.stats,
          events: result.events,
        },
        () => downloadEvents(result),
      );
    } else {
      elements.settlement.hidden = true;
      elements.settlement.replaceChildren();
    }
  }

  function renderTick(): void {
    const feedback = session.takeFeedback();
    if (feedback) {
      state.lastFeedback = feedback;
      state.notice =
        feedback.kind === 'accepted'
          ? `指令已接受：${commandKindLabel(feedback.commandKind)}。`
          : `指令被拒絕：${commandKindLabel(feedback.commandKind)}（${
              feedback.reason ? rejectReasonLabel(feedback.reason) : '未知原因'
            }）。`;
    }
    // 每個 tick 都重新從 buildPlayerView 的視圖繪製；避免只更新時鐘而讓生產／情報畫面停住。
    render();
  }

  const unsubscribe = session.subscribe((change: SessionChange) => {
    if (change === 'tick') renderTick();
    else render();
  });

  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    start(): void {
      session.start();
      pauseForBackground('頁面在背景，已自動暫停。');
      openHowTo();
      render();
    },
    destroy(): void {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      audio.dispose();
      unsubscribe();
      session.dispose();
    },
  };
}
