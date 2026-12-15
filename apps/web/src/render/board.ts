import type { ContentBundle, UnitDef, ZoneDef } from '@frontline-signal/content';
import type {
  EntityId,
  OwnUnitView,
  PlayerView,
  Side,
  UnitTypeId,
  ZoneId,
} from '@frontline-signal/sim';
import { lastKnownOpacity, lastKnownRemainingSeconds, ticksToSeconds } from '../format';
import type { PlayerSide } from '../game/types';
import { INTEL_OVERFLOW_WIDTH, intelPillWidth, layoutIntelPills } from './intel';

const SVG_NS = 'http://www.w3.org/2000/svg';

const ZONE_W = 220;
const ZONE_H = 150;
const CELL_W = 240;
const CELL_H = 170;
const PAD = 10;
const TOKEN = 44;
const TOKEN_GAP = 4;
const TOKEN_X = 6;
const OWN_ROW_Y = 44;
const ENEMY_ROW_Y = 96;

export type TargetingMode = 'none' | 'scan' | 'decoy';

export interface BoardState {
  readonly selected: ReadonlySet<EntityId<PlayerSide>>;
  readonly targeting: TargetingMode;
}

export interface BoardHandlers {
  onToken(entityIds: readonly EntityId<PlayerSide>[]): void;
  onZone(zoneId: ZoneId): void;
}

export interface Board {
  readonly element: SVGSVGElement;
  update(view: PlayerView<PlayerSide>, state: BoardState): void;
  /** 只更新倒數與淡化，不重建棋子；供每個 tick 的輕量更新使用。 */
  updateTiming(view: PlayerView<PlayerSide>): void;
}

interface ZoneParts {
  readonly def: ZoneDef;
  readonly group: SVGGElement;
  readonly structureLayer: SVGGElement;
  readonly intelLayer: SVGGElement;
  readonly tokenLayer: SVGGElement;
  readonly nodeLayer: SVGGElement;
}

function svg<K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

function label(text: string, attrs: Record<string, string | number>): SVGTextElement {
  const element = svg('text', attrs);
  element.textContent = text;
  return element;
}

function shapeFor(unitType: UnitTypeId): SVGElement {
  switch (unitType) {
    case 'infantry':
      return svg('circle', { class: 'token-shape', cx: 13, cy: 15, r: 7 });
    case 'recon':
      return svg('polygon', { class: 'token-shape', points: '13,6 20,23 6,23' });
    case 'armor':
      return svg('rect', { class: 'token-shape', x: 6, y: 8, width: 14, height: 14, rx: 2 });
    case 'artillery':
      return svg('polygon', { class: 'token-shape', points: '13,5 21,15 13,25 5,15' });
    default:
      return svg('rect', { class: 'token-shape', x: 6, y: 8, width: 14, height: 14, rx: 7 });
  }
}

function hpBar(x: number, y: number, width: number, hpPercent: number, side: Side): SVGGElement {
  const group = svg('g', { class: 'hp-bar' });
  group.append(svg('rect', { class: 'hp-track', x, y, width, height: 3, rx: 1.5 }));
  const clamped = Math.max(0, Math.min(100, hpPercent));
  if (clamped > 0) {
    group.append(
      svg('rect', {
        class: `hp-fill side-${side === 'A' ? 'own' : 'enemy'}`,
        x,
        y,
        width: (width * clamped) / 100,
        height: 3,
        rx: 1.5,
      }),
    );
  }
  return group;
}

interface TokenSpec {
  readonly zone: ZoneId;
  readonly unit: UnitDef;
  readonly side: Side;
  readonly count: number;
  readonly hpPercent: number;
  readonly entityIds: readonly EntityId<PlayerSide>[] | null;
  readonly selectedCount: number;
  readonly moving: boolean;
  readonly x: number;
  readonly y: number;
}

function createToken(spec: TokenSpec): SVGGElement {
  const own = spec.entityIds !== null;
  const group = svg('g', {
    class: `token ${own ? 'own' : 'enemy'}`,
    transform: `translate(${spec.x} ${spec.y})`,
    'data-token': own ? 'own' : 'enemy',
    'data-zone-id': spec.zone,
    'data-unit-type': spec.unit.id,
    'aria-label': `${own ? '我方' : '敵方'} ${spec.unit.name} ×${spec.count}，HP ${Math.round(spec.hpPercent)}%`,
  });

  if (own && spec.entityIds) {
    group.setAttribute('data-entity-ids', spec.entityIds.join(','));
    group.setAttribute('data-touch-target', '');
    group.setAttribute('data-moving', String(spec.moving));
    group.setAttribute('data-count', String(spec.count));
  }
  if (spec.selectedCount > 0) {
    group.classList.add(spec.selectedCount >= spec.count ? 'is-selected' : 'is-partial');
  }

  group.append(svg('rect', { class: 'token-hit', width: TOKEN, height: TOKEN, rx: 9 }));
  group.append(shapeFor(spec.unit.id));
  group.append(
    label(`×${spec.count}`, {
      class: 'token-count',
      x: 31,
      y: 16,
      'text-anchor': 'middle',
    }),
  );
  group.append(
    label(spec.unit.name, {
      class: 'token-name',
      x: 22,
      y: 33,
      'text-anchor': 'middle',
    }),
  );
  group.append(label(own ? '我' : '敵', { class: 'token-side', x: 39, y: 8 }));
  if (spec.moving) group.append(label('→', { class: 'token-move', x: 4, y: 10 }));
  group.append(hpBar(5, 37, 34, spec.hpPercent, spec.side));
  return group;
}

interface IntelPillSpec {
  readonly kind: 'contact' | 'last-known' | 'decoy' | 'scan';
  readonly label: string;
  readonly key: string;
  readonly lastSeenTick?: number;
  readonly expiresAtTick?: number;
  readonly opacity?: number;
  readonly className?: string;
}

function createIntelPill(spec: IntelPillSpec, x: number, y: number): SVGGElement {
  const group = svg('g', {
    class: `intel-pill ${spec.className ?? ''}`.trim(),
    transform: `translate(${x} ${y})`,
    'data-intel-kind': spec.kind,
    'data-intel-key': spec.key,
  });
  if (spec.lastSeenTick !== undefined) {
    group.setAttribute('data-last-seen-tick', String(spec.lastSeenTick));
  }
  if (spec.expiresAtTick !== undefined) {
    group.setAttribute('data-expires-at-tick', String(spec.expiresAtTick));
  }
  if (spec.opacity !== undefined) group.setAttribute('opacity', spec.opacity.toFixed(2));
  const width = Math.max(30, spec.label.length * 10 + 8);
  group.append(svg('rect', { class: 'intel-bg', width, height: 15, rx: 7.5 }));
  group.append(
    label(spec.label, {
      class: 'intel-label',
      x: width / 2,
      y: 10.5,
      'text-anchor': 'middle',
    }),
  );
  return group;
}

function averageHp(units: readonly OwnUnitView<PlayerSide>[]): number {
  const max = units.reduce((total, unit) => total + unit.maxHpTenths, 0);
  const hp = units.reduce((total, unit) => total + unit.hpTenths, 0);
  return max > 0 ? (hp / max) * 100 : 0;
}

export function createBoard(content: ContentBundle, handlers: BoardHandlers): Board {
  const zoneById = new Map(content.map.zones.map((zone) => [zone.id, zone]));
  const unitById = new Map(content.units.units.map((unit) => [unit.id, unit]));
  const structureById = new Map(
    content.units.structures.map((structure) => [structure.id, structure]),
  );
  const contactSizeById = new Map(content.intel.contactSizes.map((size) => [size.id, size]));
  const unitRank = new Map(content.units.units.map((unit, index) => [unit.id, index]));
  const ticksPerSecond = content.rules.ticksPerSecond;
  const fadeTicks = content.intel.lastKnownFadeTicks;

  const columns = Math.max(...content.map.zones.map((zone) => zone.position.col)) + 1;
  const rows = Math.max(...content.map.zones.map((zone) => zone.position.row)) + 1;
  const width = columns * CELL_W;
  const height = rows * CELL_H;

  const root = svg('svg', {
    class: 'board',
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: 'xMidYMid meet',
    'aria-label': `${content.map.name} 區域圖`,
  });

  const linkLayer = svg('g', { class: 'links' });
  root.append(linkLayer);

  const zoneLayer = svg('g', { class: 'zones' });
  root.append(zoneLayer);

  const zoneX = (zone: ZoneDef) => PAD + zone.position.col * CELL_W;
  const zoneY = (zone: ZoneDef) => PAD + zone.position.row * CELL_H;
  const centerX = (zone: ZoneDef) => zoneX(zone) + ZONE_W / 2;
  const centerY = (zone: ZoneDef) => zoneY(zone) + ZONE_H / 2;

  const maxLinkTicks = Math.max(...content.map.linkKinds.map((kind) => kind.moveTicks));
  for (const link of content.map.links) {
    const from = zoneById.get(link.from);
    const to = zoneById.get(link.to);
    if (!from || !to) continue;
    const kind = content.map.linkKinds.find((entry) => entry.id === link.kind);
    const line = svg('line', {
      class: 'link',
      x1: centerX(from),
      y1: centerY(from),
      x2: centerX(to),
      y2: centerY(to),
      'data-link-kind': link.kind,
    });
    if (kind && kind.moveTicks === maxLinkTicks) line.setAttribute('stroke-dasharray', '9 7');
    linkLayer.append(line);
  }

  const parts = new Map<ZoneId, ZoneParts>();
  for (const zone of content.map.zones) {
    const group = svg('g', {
      class: 'zone',
      'data-zone-id': zone.id,
      'data-touch-target': '',
      transform: `translate(${zoneX(zone)} ${zoneY(zone)})`,
    });
    const structureLayer = svg('g', { class: 'zone-structures' });
    const intelLayer = svg('g', { class: 'zone-intel' });
    const tokenLayer = svg('g', { class: 'zone-tokens' });
    const nodeLayer = svg('g', { class: 'zone-node' });
    group.append(
      svg('rect', { class: 'zone-rect', width: ZONE_W, height: ZONE_H, rx: 12 }),
      label(zone.name, { class: 'zone-name', x: 10, y: 18 }),
      structureLayer,
      intelLayer,
      tokenLayer,
      nodeLayer,
    );
    zoneLayer.append(group);
    parts.set(zone.id, { def: zone, group, structureLayer, intelLayer, tokenLayer, nodeLayer });
  }

  let state: BoardState = { selected: new Set(), targeting: 'none' };
  const pointerStarts = new Map<number, { x: number; y: number }>();

  root.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointerStarts.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });

  root.addEventListener('pointercancel', (event) => {
    pointerStarts.delete(event.pointerId);
  });

  root.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const start = pointerStarts.get(event.pointerId);
    pointerStarts.delete(event.pointerId);
    if (!start) return;
    // 觸控捲動不是點擊：手指移動超過門檻就不下令，避免滑動地圖時誤觸。
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const zoneElement = target.closest('[data-zone-id]');
    const zoneId = zoneElement?.getAttribute('data-zone-id');
    if (!zoneId) return;

    if (state.targeting !== 'none') {
      handlers.onZone(zoneId);
      return;
    }

    const token = target.closest('[data-entity-ids]');
    const rawIds = token?.getAttribute('data-entity-ids');
    if (rawIds) {
      const entityIds = rawIds
        .split(',')
        .filter(Boolean)
        .map((id) => Number(id) as EntityId<PlayerSide>);
      handlers.onToken(entityIds);
      return;
    }

    handlers.onZone(zoneId);
  });

  function renderStructures(part: ZoneParts, view: PlayerView<PlayerSide>): void {
    const structures = view.structures.filter((structure) => structure.zone === part.def.id);
    part.structureLayer.replaceChildren();
    if (structures.length === 0) return;
    const text = structures
      .map((structure) => {
        const def = structureById.get(structure.structureType);
        const name = def?.name ?? structure.structureType;
        const hp = structure.hpPercent === null ? '?' : `${Math.round(structure.hpPercent)}%`;
        return `${name} ${hp}`;
      })
      .join(' · ');
    const side = structures[0]?.side ?? view.side;
    part.structureLayer.append(
      label(text, {
        class: `structure-chip ${side === view.side ? 'side-own' : 'side-enemy'}`,
        x: ZONE_W - 10,
        y: 16,
        'text-anchor': 'end',
      }),
    );
  }

  function renderIntel(part: ZoneParts, view: PlayerView<PlayerSide>): void {
    part.intelLayer.replaceChildren();
    const specs: IntelPillSpec[] = [];

    const scanActive = view.intel.scan.active.find((scan) => scan.zone === part.def.id);
    if (scanActive) {
      specs.push({
        kind: 'scan',
        label: `掃描中 ${ticksToSeconds(scanActive.endsAtTick - view.tick, ticksPerSecond)}s`,
        key: part.def.id,
        expiresAtTick: scanActive.endsAtTick,
        className: 'contact-scan',
      });
    }

    for (const contact of view.contacts.filter((entry) => entry.zone === part.def.id)) {
      const size = contactSizeById.get(contact.size)?.name ?? contact.size;
      specs.push({
        kind: 'contact',
        label: contact.scanVerdict === 'noEntity' ? '? 無實體' : `? ${size}`,
        key: contact.contactId,
        className: contact.scanVerdict === 'noEntity' ? 'contact-no-entity' : 'contact-real',
      });
    }

    for (const marker of view.lastKnown.filter((entry) => entry.zone === part.def.id)) {
      const remaining = lastKnownRemainingSeconds(
        marker.lastSeenTick,
        view.tick,
        fadeTicks,
        ticksPerSecond,
      );
      specs.push({
        kind: 'last-known',
        label: `上次 ${remaining}s`,
        key: marker.markerId,
        lastSeenTick: marker.lastSeenTick,
        opacity: lastKnownOpacity(marker.lastSeenTick, view.tick, fadeTicks),
        className: 'marker-last-known',
      });
    }

    for (const ownDecoy of view.ownDecoys.filter((entry) => entry.zone === part.def.id)) {
      specs.push({
        kind: 'decoy',
        label: `誘餌 ${ticksToSeconds(ownDecoy.expiresAtTick - view.tick, ticksPerSecond)}s`,
        key: String(ownDecoy.decoyId),
        expiresAtTick: ownDecoy.expiresAtTick,
        className: 'marker-decoy',
      });
    }

    const layout = layoutIntelPills(
      specs.map((spec) => intelPillWidth(spec.label)),
      {
        maxX: ZONE_W - 8,
        overflowWidth: INTEL_OVERFLOW_WIDTH,
      },
    );
    for (const placement of layout.pills) {
      const spec = specs[placement.index];
      if (spec) part.intelLayer.append(createIntelPill(spec, placement.x, 24));
    }
    if (layout.overflow) {
      const more = createIntelPill(
        {
          kind: 'contact',
          label: `+${layout.overflow.hidden}`,
          key: 'more',
        },
        layout.overflow.x,
        24,
      );
      more.setAttribute('data-intel-more', String(layout.overflow.hidden));
      more.setAttribute(
        'aria-label',
        `還有 ${layout.overflow.hidden} 個情報標記，完整清單見下方情報列表`,
      );
      part.intelLayer.append(more);
    }
  }

  function renderTokens(part: ZoneParts, view: PlayerView<PlayerSide>): void {
    part.tokenLayer.replaceChildren();
    const own = view.ownUnits.filter((unit) => unit.zone === part.def.id);
    const enemy = view.enemyUnits.filter((unit) => unit.zone === part.def.id);

    const ownGroups = new Map<string, OwnUnitView<PlayerSide>[]>();
    for (const unit of own) {
      const group = ownGroups.get(unit.unitType) ?? [];
      group.push(unit);
      ownGroups.set(unit.unitType, group);
    }
    const ownEntries = [...ownGroups.entries()].sort(
      ([left], [right]) => (unitRank.get(left) ?? 0) - (unitRank.get(right) ?? 0),
    );
    ownEntries.forEach(([unitType, units], index) => {
      const def = unitById.get(unitType);
      if (!def) return;
      const selectedCount = units.filter((unit) => state.selected.has(unit.entityId)).length;
      part.tokenLayer.append(
        createToken({
          zone: part.def.id,
          unit: def,
          side: view.side,
          count: units.length,
          hpPercent: averageHp(units),
          entityIds: units.map((unit) => unit.entityId),
          selectedCount,
          moving: units.some((unit) => unit.movement !== null),
          x: TOKEN_X + index * (TOKEN + TOKEN_GAP),
          y: OWN_ROW_Y,
        }),
      );
    });

    const enemyGroups = new Map<string, { unitType: UnitTypeId; hp: number; count: number }>();
    for (const unit of enemy) {
      const group = enemyGroups.get(unit.unitType) ?? {
        unitType: unit.unitType,
        hp: 0,
        count: 0,
      };
      group.hp += unit.hpPercent;
      group.count += 1;
      enemyGroups.set(unit.unitType, group);
    }
    const enemyEntries = [...enemyGroups.values()].sort(
      (left, right) => (unitRank.get(left.unitType) ?? 0) - (unitRank.get(right.unitType) ?? 0),
    );
    enemyEntries.forEach((unit, index) => {
      const def = unitById.get(unit.unitType);
      if (!def) return;
      part.tokenLayer.append(
        createToken({
          zone: part.def.id,
          unit: def,
          side: view.side === 'A' ? 'B' : 'A',
          count: unit.count,
          hpPercent: unit.hp / unit.count,
          entityIds: null,
          selectedCount: 0,
          moving: false,
          x: TOKEN_X + index * (TOKEN + TOKEN_GAP),
          y: ENEMY_ROW_Y,
        }),
      );
    });
  }

  function renderNode(part: ZoneParts, view: PlayerView<PlayerSide>): void {
    part.nodeLayer.replaceChildren();
    const node = view.supplyNodes.find((entry) => entry.zone === part.def.id);
    if (!node) return;
    const owner = node.owner === null ? '中立' : node.owner === view.side ? '我方' : '敵方';
    let text = `◆ ${owner}`;
    if (node.capture) {
      const percent = Math.max(
        0,
        Math.min(
          100,
          Math.round((node.capture.progressTicks / content.rules.nodeCaptureTicks) * 100),
        ),
      );
      text += ` ${percent}%`;
    }
    part.nodeLayer.append(
      label(text, {
        class: `node-chip ${node.owner === null ? 'owner-neutral' : node.owner === view.side ? 'owner-own' : 'owner-enemy'}`,
        x: 10,
        y: ZONE_H - 6,
      }),
    );
  }

  function update(view: PlayerView<PlayerSide>, nextState: BoardState): void {
    state = nextState;
    for (const [zoneId, part] of parts) {
      const ownUnits = view.ownUnits.filter((unit) => unit.zone === zoneId);
      const seen = view.seenZones.includes(zoneId);
      part.group.setAttribute('data-seen', seen ? 'true' : 'false');
      part.group.classList.toggle('is-seen', seen);
      part.group.classList.toggle(
        'is-scanned',
        view.intel.scan.active.some((s) => s.zone === zoneId),
      );
      part.group.classList.toggle(
        'is-selected',
        ownUnits.some((unit) => state.selected.has(unit.entityId)),
      );
      part.group.classList.toggle(
        'is-target',
        state.targeting === 'scan' || (state.targeting === 'decoy' && seen),
      );
      part.group.classList.toggle('is-target-blocked', state.targeting === 'decoy' && !seen);
      renderStructures(part, view);
      renderIntel(part, view);
      renderTokens(part, view);
      renderNode(part, view);
    }
  }

  function updateTiming(view: PlayerView<PlayerSide>): void {
    for (const pill of root.querySelectorAll<SVGGElement>('[data-last-seen-tick]')) {
      const lastSeenTick = Number(pill.getAttribute('data-last-seen-tick'));
      if (!Number.isFinite(lastSeenTick)) continue;
      const remaining = lastKnownRemainingSeconds(
        lastSeenTick,
        view.tick,
        fadeTicks,
        ticksPerSecond,
      );
      pill.setAttribute('opacity', lastKnownOpacity(lastSeenTick, view.tick, fadeTicks).toFixed(2));
      const text = pill.querySelector('.intel-label');
      if (text) text.textContent = `上次 ${remaining}s`;
    }
    for (const pill of root.querySelectorAll<SVGGElement>('[data-expires-at-tick]')) {
      const expiresAtTick = Number(pill.getAttribute('data-expires-at-tick'));
      if (!Number.isFinite(expiresAtTick)) continue;
      const remaining = ticksToSeconds(expiresAtTick - view.tick, ticksPerSecond);
      const text = pill.querySelector('.intel-label');
      if (!text) continue;
      const kind = pill.getAttribute('data-intel-kind');
      if (kind === 'decoy') text.textContent = `誘餌 ${remaining}s`;
      if (kind === 'scan') text.textContent = `掃描中 ${remaining}s`;
    }
  }

  return { element: root, update, updateTiming };
}
