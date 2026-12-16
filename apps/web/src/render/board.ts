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
import { unitShape } from './shapes';
import { createTerrain } from './terrain';
import { routePoint, segmentProgress } from './motion';

const SVG_NS = 'http://www.w3.org/2000/svg';

// CP1-06b：3 欄 × 5 列的密集版型。區塊縮短、敵我棋子並排，
// 讓 1280×800／1024×768／768×1024 都能在不捲動的情況下看到整張地圖。
const ZONE_W = 235;
const ZONE_H = 94;
const CELL_W = 245;
const CELL_H = 101;
const PAD = 6;
const TOKEN = 46;
const TOKEN_GAP = 4;
const OWN_TOKEN_X = 6;
const TOKEN_Y = 18;
const INTEL_Y = 70;
const ENEMY_MARKER_W = 30;
const ENEMY_MARKER_GAP = 2;

export type TargetingMode = 'none' | 'scan' | 'decoy';

export interface BoardState {
  readonly selected: ReadonlySet<EntityId<PlayerSide>>;
  readonly targeting: TargetingMode;
  readonly paused: boolean;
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
  acknowledgeOrder(
    view: PlayerView<PlayerSide>,
    ids: readonly EntityId<PlayerSide>[],
    zone: ZoneId,
  ): void;
  dispose(): void;
}

interface ZoneParts {
  readonly def: ZoneDef;
  readonly group: SVGGElement;
  readonly structureLayer: SVGGElement;
  readonly intelLayer: SVGGElement;
  readonly tokenLayer: SVGGElement;
  readonly nodeLayer: SVGGElement;
  readonly scanLayer: SVGGElement;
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
  return unitShape(unitType);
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

  if (spec.count > 1) {
    group.append(
      svg('rect', {
        class: 'token-stack-shadow',
        x: 3,
        y: 3,
        width: TOKEN - 3,
        height: TOKEN - 3,
        rx: 4,
      }),
    );
  }
  group.append(
    svg('rect', {
      class: 'token-hit',
      width: spec.count > 1 ? TOKEN - 3 : TOKEN,
      height: spec.count > 1 ? TOKEN - 3 : TOKEN,
      rx: 4,
    }),
  );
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

/** 敵方棋子只供辨識，不是觸控目標；用 30 px 寬的緊湊標記和己方並排。 */
function createEnemyMarker(
  zone: ZoneId,
  unit: UnitDef,
  side: Side,
  count: number,
  hpPercent: number,
  x: number,
): SVGGElement {
  const group = svg('g', {
    class: 'token enemy compact',
    transform: `translate(${x} ${TOKEN_Y})`,
    'data-token': 'enemy',
    'data-zone-id': zone,
    'data-unit-type': unit.id,
    'data-count': String(count),
    'aria-label': `敵方 ${unit.name} ×${count}，HP ${Math.round(hpPercent)}%`,
  });
  group.append(
    svg('polygon', { class: 'token-hit', points: `15,0 ${ENEMY_MARKER_W},22 15,44 0,22` }),
  );
  group.append(shapeFor(unit.id));
  group.append(
    label(`×${count}`, {
      class: 'token-count',
      x: 23,
      y: 12,
      'text-anchor': 'middle',
    }),
  );
  group.append(
    label(unit.name, {
      class: 'token-name',
      x: 15,
      y: 27,
      'text-anchor': 'middle',
    }),
  );
  group.append(hpBar(2, 38, 26, hpPercent, side));
  return group;
}

/** 己方同一區超過兩種兵種時，第二格彙總其餘兵種；點擊仍可開啟完整單位名單。 */
function createStackToken(
  zone: ZoneId,
  groups: number,
  units: readonly OwnUnitView<PlayerSide>[],
  selectedCount: number,
  moving: boolean,
  x: number,
): SVGGElement {
  const count = units.length;
  const group = svg('g', {
    class: 'token own stack',
    transform: `translate(${x} ${TOKEN_Y})`,
    'data-token': 'own',
    'data-zone-id': zone,
    'data-entity-ids': units.map((unit) => unit.entityId).join(','),
    'data-touch-target': '',
    'data-moving': String(moving),
    'data-count': String(count),
    'aria-label': `我方其他 ${groups} 種兵種，共 ${count} 個單位`,
  });
  if (selectedCount > 0) {
    group.classList.add(selectedCount >= count ? 'is-selected' : 'is-partial');
  }
  group.append(svg('rect', { class: 'token-hit', width: TOKEN, height: TOKEN, rx: 9 }));
  group.append(
    label(`+${groups}`, {
      class: 'token-count stack-count',
      x: 22,
      y: 21,
      'text-anchor': 'middle',
    }),
  );
  group.append(
    label('其他', {
      class: 'token-name',
      x: 22,
      y: 33,
      'text-anchor': 'middle',
    }),
  );
  if (moving) group.append(label('→', { class: 'token-move', x: 4, y: 10 }));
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
  if (spec.kind === 'contact') {
    group.append(
      svg('ellipse', { class: 'intel-bg', cx: width / 2, cy: 7.5, rx: width / 2 - 1, ry: 7 }),
    );
  } else {
    group.append(svg('rect', { class: 'intel-bg', width, height: 15, rx: 7.5 }));
  }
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

  root.append(createTerrain(width, height, content.map.name));

  const linkLayer = svg('g', { class: 'links' });
  root.append(linkLayer);

  const zoneLayer = svg('g', { class: 'zones' });
  root.append(zoneLayer);
  const routeLayer = svg('g', { class: 'route-layer', 'pointer-events': 'none' });
  const movingLayer = svg('g', { class: 'moving-layer' });
  const effectLayer = svg('g', { class: 'effect-layer', 'pointer-events': 'none' });
  root.append(routeLayer, movingLayer, effectLayer);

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
    if (kind && kind.moveTicks === maxLinkTicks) line.classList.add('link-lateral');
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
    const scanLayer = svg('g', { class: 'scan-layer', 'pointer-events': 'none' });
    const structureLayer = svg('g', { class: 'zone-structures' });
    const intelLayer = svg('g', { class: 'zone-intel' });
    const tokenLayer = svg('g', { class: 'zone-tokens' });
    const nodeLayer = svg('g', { class: 'zone-node' });
    group.append(
      svg('path', {
        class: 'zone-control',
        d: `M 9 29 Q 10 13 36 14 L 58 7 Q 83 1 108 10 L 151 5 Q 175 5 ${ZONE_W - 28} 14 L ${ZONE_W - 9} 24 Q ${ZONE_W - 2} 38 ${ZONE_W - 14} 49 L ${ZONE_W - 9} 65 Q ${ZONE_W - 22} ${ZONE_H - 8} ${ZONE_W - 51} ${ZONE_H - 12} L 142 ${ZONE_H - 5} Q 119 ${ZONE_H - 1} 94 ${ZONE_H - 10} L 50 ${ZONE_H - 6} Q 22 ${ZONE_H - 5} 12 ${ZONE_H - 20} Z`,
      }),
      svg('rect', { class: 'zone-rect', width: ZONE_W, height: ZONE_H, rx: 12 }),
      scanLayer,
      label(zone.name, { class: 'zone-name', x: 20, y: 13 }),
      structureLayer,
      intelLayer,
      tokenLayer,
      nodeLayer,
    );
    zoneLayer.append(group);
    parts.set(zone.id, {
      def: zone,
      group,
      structureLayer,
      intelLayer,
      tokenLayer,
      nodeLayer,
      scanLayer,
    });
  }

  let state: BoardState = { selected: new Set(), targeting: 'none', paused: false };
  let previousView: PlayerView<PlayerSide> | null = null;
  let motionView: PlayerView<PlayerSide> | null = null;
  let tickAt = performance.now();
  let lastVisualTick = 0;
  let animationFrame: number | null = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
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
        const icon = def?.role === 'hq' ? '⌂' : '▣';
        return `${icon} ${name} ${hp}`;
      })
      .join(' · ');
    const side = structures[0]?.side ?? view.side;
    part.structureLayer.append(
      label(text, {
        class: `structure-chip ${side === view.side ? 'side-own' : 'side-enemy'}`,
        x: ZONE_W - 7,
        y: 12,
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
      if (!spec) continue;
      const pill = createIntelPill(spec, placement.x, INTEL_Y);
      if (spec.kind === 'contact') {
        const current = view.contacts.find((entry) => entry.contactId === spec.key);
        const previous = previousView?.contacts.find((entry) => entry.contactId === spec.key);
        if (current?.scanVerdict === 'noEntity' && previous?.scanVerdict !== 'noEntity') {
          pill.classList.add('intel-erased');
        } else if (current && !previous) {
          pill.classList.add('intel-new');
        }
      }
      part.intelLayer.append(pill);
    }
    if (layout.overflow) {
      const more = createIntelPill(
        {
          kind: 'contact',
          label: `+${layout.overflow.hidden}`,
          key: 'more',
        },
        layout.overflow.x,
        INTEL_Y,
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
    const own = view.ownUnits.filter((unit) => unit.zone === part.def.id && unit.movement === null);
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

    if (ownEntries.length > 2) {
      const [firstType, firstUnits] = ownEntries[0] ?? [];
      const restEntries = ownEntries.slice(1);
      const restUnits = restEntries.flatMap(([, units]) => units);
      const firstDef = firstType ? unitById.get(firstType) : undefined;
      if (firstDef && firstUnits) {
        const selectedCount = firstUnits.filter((unit) => state.selected.has(unit.entityId)).length;
        part.tokenLayer.append(
          createToken({
            zone: part.def.id,
            unit: firstDef,
            side: view.side,
            count: firstUnits.length,
            hpPercent: averageHp(firstUnits),
            entityIds: firstUnits.map((unit) => unit.entityId),
            selectedCount,
            moving: firstUnits.some((unit) => unit.movement !== null),
            x: OWN_TOKEN_X,
            y: TOKEN_Y,
          }),
        );
      }
      const selectedRest = restUnits.filter((unit) => state.selected.has(unit.entityId)).length;
      part.tokenLayer.append(
        createStackToken(
          part.def.id,
          restEntries.length,
          restUnits,
          selectedRest,
          restUnits.some((unit) => unit.movement !== null),
          OWN_TOKEN_X + TOKEN + TOKEN_GAP,
        ),
      );
    } else {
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
            x: OWN_TOKEN_X + index * (TOKEN + TOKEN_GAP),
            y: TOKEN_Y,
          }),
        );
      });
    }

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
    const markerCount = Math.min(enemyEntries.length, 4);
    const enemyStartX =
      ZONE_W - OWN_TOKEN_X - markerCount * ENEMY_MARKER_W - (markerCount - 1) * ENEMY_MARKER_GAP;
    enemyEntries.slice(0, 4).forEach((unit, index) => {
      const def = unitById.get(unit.unitType);
      if (!def) return;
      part.tokenLayer.append(
        createEnemyMarker(
          part.def.id,
          def,
          view.side === 'A' ? 'B' : 'A',
          unit.count,
          unit.hp / unit.count,
          enemyStartX + index * (ENEMY_MARKER_W + ENEMY_MARKER_GAP),
        ),
      );
    });
  }

  function renderNode(part: ZoneParts, view: PlayerView<PlayerSide>): void {
    part.nodeLayer.replaceChildren();
    const node = view.supplyNodes.find((entry) => entry.zone === part.def.id);
    if (!node) return;
    const owner = node.owner === null ? '中立' : node.owner === view.side ? '我方' : '敵方';
    const percent = node.capture
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round((node.capture.progressTicks / content.rules.nodeCaptureTicks) * 100),
          ),
        )
      : null;
    const mark = label('⬡', {
      class: `node-mark ${node.owner === null ? 'owner-neutral' : node.owner === view.side ? 'owner-own' : 'owner-enemy'}`,
      x: 7,
      y: 12,
    });
    const title = svg('title');
    title.textContent = `補給節點：${owner}${percent === null ? '' : `（佔領 ${percent}%）`}`;
    mark.append(title);
    part.nodeLayer.append(mark);
    if (percent !== null) {
      part.nodeLayer.append(
        label(`占領 ${percent}%`, {
          class: 'node-progress',
          x: ZONE_W - 7,
          y: 12,
          'text-anchor': 'end',
        }),
      );
    }
  }

  /** 實際路段只依玩家視圖繪製；各個同路段單位堆成一個可點選棋子。 */
  function renderMoving(view: PlayerView<PlayerSide>): void {
    routeLayer.replaceChildren();
    movingLayer.replaceChildren();
    const groups = new Map<string, OwnUnitView<PlayerSide>[]>();
    for (const unit of view.ownUnits) {
      if (!unit.movement) continue;
      const key = JSON.stringify([
        unit.zone,
        unit.unitType,
        unit.movement.nextZone,
        unit.movement.arrivesAtTick,
      ]);
      const list = groups.get(key) ?? [];
      list.push(unit);
      groups.set(key, list);
    }
    for (const units of groups.values()) {
      const first = units[0];
      const from = first && zoneById.get(first.zone);
      const to = first?.movement && zoneById.get(first.movement.nextZone);
      const def = first && unitById.get(first.unitType);
      if (!first || !from || !to || !def) continue;
      routeLayer.append(
        svg('path', {
          class: 'unit-route',
          d: `M ${zoneX(from) + OWN_TOKEN_X + TOKEN / 2} ${zoneY(from) + TOKEN_Y + TOKEN / 2} L ${centerX(from)} ${centerY(from)} L ${centerX(to)} ${centerY(to)} L ${zoneX(to) + OWN_TOKEN_X + TOKEN / 2} ${zoneY(to) + TOKEN_Y + TOKEN / 2}`,
        }),
      );
      const token = createToken({
        zone: first.zone,
        unit: def,
        side: view.side,
        count: units.length,
        hpPercent: averageHp(units),
        entityIds: units.map((unit) => unit.entityId),
        selectedCount: units.filter((unit) => state.selected.has(unit.entityId)).length,
        moving: true,
        x: zoneX(from) + OWN_TOKEN_X,
        y: zoneY(from) + TOKEN_Y,
      });
      token.classList.add('moving-token');
      token.setAttribute('data-motion-id', String(first.entityId));
      movingLayer.append(token);
    }
  }

  function rememberView(view: PlayerView<PlayerSide>): void {
    if (!motionView || view.tick !== motionView.tick) tickAt = performance.now();
    motionView = view;
  }

  function motionFrame(now: number): void {
    animationFrame = null;
    const view = motionView;
    if (!view) return;
    const tick = state.paused
      ? Math.max(view.tick, Math.min(view.tick + 1, lastVisualTick))
      : view.tick + Math.min(1, Math.max(0, (now - tickAt) / 100));
    lastVisualTick = tick;
    for (const token of movingLayer.querySelectorAll<SVGGElement>('[data-motion-id]')) {
      const id = Number(token.getAttribute('data-motion-id'));
      const unit = view.ownUnits.find((entry) => entry.entityId === id);
      const from = unit && zoneById.get(unit.zone);
      const to = unit?.movement && zoneById.get(unit.movement.nextZone);
      if (!unit || !from || !to) continue;
      const progress = segmentProgress(content, unit, tick, reducedMotion.matches);
      const point = routePoint(
        { x: zoneX(from) + OWN_TOKEN_X, y: zoneY(from) + TOKEN_Y },
        { x: centerX(from) - TOKEN / 2, y: centerY(from) - TOKEN / 2 },
        { x: centerX(to) - TOKEN / 2, y: centerY(to) - TOKEN / 2 },
        { x: zoneX(to) + OWN_TOKEN_X, y: zoneY(to) + TOKEN_Y },
        progress,
      );
      token.setAttribute('transform', `translate(${point.x} ${point.y})`);
    }
    if (
      !state.paused &&
      !reducedMotion.matches &&
      view.ownUnits.some((unit) => unit.movement !== null)
    ) {
      animationFrame = requestAnimationFrame(motionFrame);
    }
  }

  function scheduleMotion(): void {
    if (animationFrame === null) animationFrame = requestAnimationFrame(motionFrame);
  }

  function animateViewChanges(view: PlayerView<PlayerSide>): void {
    if (!previousView || view.tick === previousView.tick) return;
    const priorUnits = previousView.ownUnits;
    const removed = priorUnits.filter(
      (unit) => !view.ownUnits.some((next) => next.entityId === unit.entityId),
    );
    for (const unit of removed) {
      const zone = zoneById.get(unit.zone);
      if (!zone) continue;
      const marker = svg('g', {
        class: 'destroyed-marker',
        transform: `translate(${centerX(zone)} ${centerY(zone)})`,
      });
      marker.append(svg('rect', { x: -12, y: -9, width: 24, height: 18, rx: 2 }));
      marker.append(label('失能', { x: 0, y: 4, 'text-anchor': 'middle' }));
      effectLayer.append(marker);
      marker.addEventListener('animationend', () => marker.remove(), { once: true });
      window.setTimeout(() => marker.remove(), 1200);
    }
    // 敵方離開視野與擊毀無法由 PlayerView 區分；只做中性淡出，不宣稱擊毀。
    for (const enemy of previousView.enemyUnits) {
      if (view.enemyUnits.some((entry) => entry.markerId === enemy.markerId)) continue;
      const zone = zoneById.get(enemy.zone);
      if (!zone) continue;
      const marker = svg('polygon', {
        class: 'contact-loss',
        points: `${centerX(zone)},${centerY(zone) - 12} ${centerX(zone) + 12},${centerY(zone)} ${centerX(zone)},${centerY(zone) + 12} ${centerX(zone) - 12},${centerY(zone)}`,
      });
      effectLayer.append(marker);
      marker.addEventListener('animationend', () => marker.remove(), { once: true });
      window.setTimeout(() => marker.remove(), 1200);
    }
    const hurtOwn = new Set(
      view.ownUnits
        .filter((unit) => {
          const prior = priorUnits.find((entry) => entry.entityId === unit.entityId);
          return prior && unit.hpTenths < prior.hpTenths;
        })
        .map((unit) => String(unit.entityId)),
    );
    for (const token of root.querySelectorAll<SVGGElement>('[data-entity-ids]')) {
      if ((token.getAttribute('data-entity-ids') ?? '').split(',').some((id) => hurtOwn.has(id)))
        token.classList.add('hit-flash');
    }
    for (const unit of view.enemyUnits) {
      const prior = previousView.enemyUnits.find((entry) => entry.markerId === unit.markerId);
      if (!prior || unit.hpPercent >= prior.hpPercent) continue;
      for (const token of root.querySelectorAll<SVGGElement>('[data-token="enemy"]')) {
        if (
          token.getAttribute('data-zone-id') === unit.zone &&
          token.getAttribute('data-unit-type') === unit.unitType
        )
          token.classList.add('hit-flash');
      }
    }
  }

  function acknowledgeOrder(
    view: PlayerView<PlayerSide>,
    ids: readonly EntityId<PlayerSide>[],
    zone: ZoneId,
  ): void {
    const target = zoneById.get(zone);
    if (target) {
      const mark = svg('circle', {
        class: 'order-ack',
        cx: centerX(target),
        cy: centerY(target),
        r: 13,
      });
      effectLayer.append(mark);
      mark.addEventListener('animationend', () => mark.remove(), { once: true });
      window.setTimeout(() => mark.remove(), 1200);
    }
    for (const token of root.querySelectorAll<SVGGElement>('[data-entity-ids]')) {
      const selected = (token.getAttribute('data-entity-ids') ?? '').split(',');
      if (
        view.ownUnits.some(
          (unit) => ids.includes(unit.entityId) && selected.includes(String(unit.entityId)),
        )
      ) {
        token.classList.remove('order-bounce');
        void token.getBoundingClientRect();
        token.classList.add('order-bounce');
      }
    }
  }

  function update(view: PlayerView<PlayerSide>, nextState: BoardState): void {
    state = nextState;
    rememberView(view);
    for (const [zoneId, part] of parts) {
      const ownUnits = view.ownUnits.filter((unit) => unit.zone === zoneId);
      const seen = view.seenZones.includes(zoneId);
      const zoneStructures = view.structures.filter((structure) => structure.zone === zoneId);
      const hq = zoneStructures.find(
        (structure) => structureById.get(structure.structureType)?.role === 'hq',
      );
      const node = view.supplyNodes.find((entry) => entry.zone === zoneId);
      const control = zoneStructures.some((structure) => structure.side === view.side)
        ? 'own'
        : zoneStructures.some((structure) => structure.side !== view.side)
          ? 'enemy'
          : node?.owner === view.side
            ? 'own'
            : node?.owner
              ? 'enemy'
              : 'neutral';
      part.group.setAttribute('data-hq', hq ? (hq.side === view.side ? 'own' : 'enemy') : 'false');
      part.group.setAttribute('data-control', control);
      part.group.setAttribute('data-node-owner', node?.owner ?? 'none');
      part.group.setAttribute('data-seen', seen ? 'true' : 'false');
      part.group.classList.toggle('is-seen', seen);
      const scanning = view.intel.scan.active.some((scan) => scan.zone === zoneId);
      part.group.classList.toggle('is-scanned', scanning);
      if (scanning && !part.scanLayer.firstChild) {
        part.scanLayer.append(
          svg('circle', { class: 'scan-wave', cx: ZONE_W / 2, cy: ZONE_H / 2, r: 24 }),
        );
      } else if (!scanning) part.scanLayer.replaceChildren();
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
    renderMoving(view);
    animateViewChanges(view);
    previousView = view;
    scheduleMotion();
  }

  function updateTiming(view: PlayerView<PlayerSide>): void {
    rememberView(view);
    scheduleMotion();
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

  return {
    element: root,
    update,
    updateTiming,
    acknowledgeOrder,
    dispose() {
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    },
  };
}
