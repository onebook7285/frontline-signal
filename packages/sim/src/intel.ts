import type {
  CommandRejectReason,
  ContactId,
  DecoyId,
  EntityId,
  GameEventKind,
  GameEventPayloads,
  IntelMarkerId,
  PlayerView,
  Side,
  Visibility,
  ZoneId,
} from './contracts';
import { compareStrings, indexContent, opponent, populationUsed, type WorldState } from './world';

interface Marker {
  entityId: EntityId;
  markerId: IntelMarkerId;
  zone: ZoneId;
  lastSeenTick: number;
  confirmed: boolean;
}
interface Contact {
  zone: ZoneId;
  contactId: ContactId;
  size: string;
}
interface Scan {
  zone: ZoneId;
  endsAtTick: number;
}
interface Decoy {
  decoyId: DecoyId;
  owner: Side;
  contactId: ContactId;
  zone: ZoneId;
  placedAtTick: number;
  expiresAtTick: number;
  exposedAtTick: number | null;
  shown: boolean;
  renewOnShow: boolean;
}
interface IntelSide {
  nextContact: number;
  nextMarker: number;
  scanReady: number;
  decoyReady: number;
  scans: Scan[];
  seenZones: ZoneId[];
  markers: Marker[];
  contacts: Contact[];
}
export interface IntelState {
  sides: Record<Side, IntelSide>;
  decoys: Decoy[];
  nextDecoy: number;
}
type Emit = <K extends GameEventKind>(kind: K, payload: GameEventPayloads[K]) => void;
const sides: Side[] = ['A', 'B'];

export function createIntel(world: Pick<WorldState, 'structures'>): IntelState {
  const make = (side: Side): IntelSide => ({
    nextContact: 1,
    nextMarker: 1,
    scanReady: 0,
    decoyReady: 0,
    scans: [],
    seenZones: [
      ...new Set(world.structures.filter((s) => s.side === side).map((s) => s.zone)),
    ].sort(compareStrings),
    markers: [],
    contacts: [],
  });
  return { sides: { A: make('A'), B: make('B') }, decoys: [], nextDecoy: 1 };
}
export function copyIntel(intel: IntelState): IntelState {
  const copy = (s: IntelSide): IntelSide => ({
    ...s,
    scans: s.scans.map((x) => ({ ...x })),
    seenZones: [...s.seenZones],
    markers: s.markers.map((x) => ({ ...x })),
    contacts: s.contacts.map((x) => ({ ...x })),
  });
  return {
    sides: { A: copy(intel.sides.A), B: copy(intel.sides.B) },
    decoys: intel.decoys.map((x) => ({ ...x })),
    nextDecoy: intel.nextDecoy,
  };
}
function contactId(intel: IntelState, viewer: Side): ContactId {
  return `${viewer.toLowerCase()}-c${intel.sides[viewer].nextContact++}` as ContactId;
}
function markerId(intel: IntelState, viewer: Side): IntelMarkerId {
  return `${viewer.toLowerCase()}-m${intel.sides[viewer].nextMarker++}` as IntelMarkerId;
}
export function visibleZones(world: WorldState, side: Side): Set<string> {
  const index = indexContent(world.content);
  const result = new Set<string>();
  for (const unit of world.units)
    if (unit.side === side) {
      result.add(unit.zone);
      if (index.unit(unit.unitType).vision === 'sameAndAdjacentZones')
        for (const n of index.neighbors(unit.zone)) result.add(n.zone);
    }
  for (const scan of world.intel.sides[side].scans)
    if (world.tick < scan.endsAtTick) result.add(scan.zone);
  return result;
}
export function createVisibility(world: WorldState): Visibility {
  const zones = { A: visibleZones(world, 'A'), B: visibleZones(world, 'B') };
  return {
    isConfirmed: (side, id) =>
      world.units.some((u) => u.entityId === id && u.side !== side && zones[side].has(u.zone)),
  };
}
export function validateIntel(
  world: WorldState,
  side: Side,
  kind: 'scan' | 'decoy',
  zone: unknown,
): CommandRejectReason | null {
  if (typeof zone !== 'string') return 'invalidPayload';
  if (!indexContent(world.content).hasZone(zone)) return 'unknownZone';
  const state = world.intel.sides[side];
  const rule = world.content.intel[kind];
  if (world.tick < (kind === 'scan' ? state.scanReady : state.decoyReady)) return 'onCooldown';
  if (world.sides[side].supply < rule.cost) return 'insufficientSupply';
  if (kind === 'decoy') {
    if (
      world.intel.decoys.filter((d) => d.owner === side && world.tick < d.expiresAtTick).length >=
      world.content.intel.decoy.maxActive
    )
      return 'decoyLimit';
    if (!state.seenZones.includes(zone)) return 'zoneNeverSeen';
  }
  return null;
}
export function executeIntel(
  world: WorldState,
  side: Side,
  kind: 'scan' | 'decoy',
  zone: string,
  emit: Emit,
): number {
  const intel = world.intel;
  const state = intel.sides[side];
  const rules = world.content.intel;
  if (kind === 'scan') {
    state.scanReady = world.tick + rules.scan.cooldownTicks;
    state.scans.push({ zone, endsAtTick: world.tick + rules.scan.revealTicks });
    state.markers = state.markers.filter((m) => m.confirmed || m.zone !== zone);
    emit('scanStarted', { side, zone, endsAtTick: world.tick + rules.scan.revealTicks });
    let count = 0;
    for (const d of intel.decoys)
      if (
        d.owner !== side &&
        d.zone === zone &&
        world.tick < d.expiresAtTick &&
        d.exposedAtTick === null
      ) {
        expose(d, world.tick, emit, intel);
        count++;
      }
    emit('scanResolved', {
      side,
      zone,
      confirmedCount: world.units.filter((u) => u.side !== side && u.zone === zone).length,
      decoysExposed: count,
    });
    return rules.scan.cost;
  }
  state.decoyReady = world.tick + rules.decoy.cooldownTicks;
  const d: Decoy = {
    decoyId: intel.nextDecoy++ as DecoyId,
    owner: side,
    contactId: contactId(intel, opponent(side)),
    zone,
    placedAtTick: world.tick,
    expiresAtTick: world.tick + rules.decoy.lifetimeTicks,
    exposedAtTick: null,
    shown: false,
    renewOnShow: false,
  };
  intel.decoys.push(d);
  emit('decoyPlaced', {
    side,
    decoyId: d.decoyId,
    contactId: d.contactId,
    zone,
  } as GameEventPayloads['decoyPlaced']);
  return rules.decoy.cost;
}
function renewContact(d: Decoy, intel: IntelState): void {
  if (!d.renewOnShow) return;
  d.contactId = contactId(intel, opponent(d.owner));
  d.renewOnShow = false;
}
function expose(d: Decoy, tick: number, emit: Emit, intel: IntelState): void {
  renewContact(d, intel);
  d.exposedAtTick = tick;
  emit('decoyExposed', {
    side: d.owner,
    decoyId: d.decoyId,
    contactId: d.contactId,
    zone: d.zone,
    exposedBySide: opponent(d.owner),
  } as GameEventPayloads['decoyExposed']);
}
export function updateIntel(world: WorldState, emit: Emit, lifecycle = false): void {
  const intel = world.intel;
  const index = indexContent(world.content);
  const rules = world.content.intel;
  for (const side of sides) {
    const state = intel.sides[side];
    state.scans = state.scans.filter((s) => world.tick < s.endsAtTick);
    const visible = visibleZones(world, side);
    for (const s of world.structures) if (s.side === side) visible.add(s.zone);
    state.seenZones = [...new Set([...state.seenZones, ...visible])].sort(compareStrings);
    const adjacent = new Set<string>();
    for (const u of world.units)
      if (u.side === side) for (const n of index.neighbors(u.zone)) adjacent.add(n.zone);
    const enemies = world.units.filter((u) => u.side !== side);
    const confirmedZones = visibleZones(world, side);
    for (const u of enemies)
      if (confirmedZones.has(u.zone)) {
        let marker = state.markers.find((m) => m.entityId === u.entityId);
        if (!marker) {
          marker = {
            entityId: u.entityId,
            markerId: markerId(intel, side),
            zone: u.zone,
            lastSeenTick: world.tick,
            confirmed: true,
          };
          state.markers.push(marker);
        }
        Object.assign(marker, { zone: u.zone, lastSeenTick: world.tick, confirmed: true });
      }
    state.markers = state.markers.filter((m) => {
      const u = enemies.find((e) => e.entityId === m.entityId);
      if (u && confirmedZones.has(u.zone)) return true;
      if (u && adjacent.has(u.zone)) return false;
      if (!u && confirmedZones.has(m.zone)) return false;
      if (m.confirmed) m.confirmed = false;
      return world.tick - m.lastSeenTick < rules.lastKnownFadeTicks;
    });
    const groups = new Map<string, number>();
    for (const u of enemies)
      if (!confirmedZones.has(u.zone) && adjacent.has(u.zone))
        groups.set(u.zone, (groups.get(u.zone) ?? 0) + 1);
    for (const old of state.contacts)
      if (!groups.has(old.zone))
        emit('contactCleared', {
          viewerSide: side,
          contactId: old.contactId,
          zone: old.zone,
          size: old.size,
          isDecoy: false,
          decoyOwnerSide: null,
        } as GameEventPayloads['contactCleared']);
    const next: Contact[] = [];
    for (const [zone, count] of [...groups].sort((a, b) => compareStrings(a[0], b[0]))) {
      const size = rules.contactSizes.find(
        (s) => count >= s.minEntities && (s.maxEntities === null || count <= s.maxEntities),
      )?.id;
      if (!size) throw new Error('Missing contact size');
      const old = state.contacts.find((c) => c.zone === zone);
      const entry = { zone, size, contactId: old?.contactId ?? contactId(intel, side) };
      next.push(entry);
      if (!old)
        emit('contactAppeared', {
          viewerSide: side,
          contactId: entry.contactId,
          zone,
          size,
          isDecoy: false,
          decoyOwnerSide: null,
        } as GameEventPayloads['contactAppeared']);
    }
    state.contacts = next;
    for (const d of intel.decoys) {
      if (d.owner === side) continue;
      if (
        world.tick < d.expiresAtTick &&
        d.exposedAtTick === null &&
        state.scans.some((s) => s.zone === d.zone)
      )
        expose(d, world.tick, emit, intel);
      const shown =
        d.exposedAtTick === null
          ? world.tick < d.expiresAtTick && adjacent.has(d.zone) && !confirmedZones.has(d.zone)
          : world.tick < d.exposedAtTick + rules.scan.exposedDecoyMarkerTicks;
      if (shown !== d.shown) {
        if (shown) renewContact(d, intel);
        emit(shown ? 'contactAppeared' : 'contactCleared', {
          viewerSide: side,
          contactId: d.contactId,
          zone: d.zone,
          size: rules.decoy.displaySize,
          isDecoy: true,
          decoyOwnerSide: d.owner,
        } as GameEventPayloads['contactAppeared']);
        d.shown = shown;
        if (!shown) d.renewOnShow = true;
      }
    }
  }
  if (lifecycle)
    for (const d of intel.decoys) {
      if (world.tick === d.expiresAtTick)
        emit('decoyExpired', {
          side: d.owner,
          decoyId: d.decoyId,
          contactId: d.contactId,
          zone: d.zone,
        } as GameEventPayloads['decoyExpired']);
    }
}
export function buildPlayerView<S extends Side>(world: WorldState, side: S): PlayerView<S> {
  const index = indexContent(world.content);
  const state = world.intel.sides[side];
  const visible = visibleZones(world, side);
  const rule = world.content.intel;
  const pct = (hp: number, max: number) => Math.floor((100 * hp) / max);
  return {
    rulesVersion: world.rulesVersion,
    tick: world.tick,
    side,
    supply: world.sides[side].supply,
    population: { used: populationUsed(world, side), cap: world.content.rules.populationCap },
    productionQueue: world.sides[side].queue.map((o) => ({
      orderId: o.orderId as PlayerView<S>['productionQueue'][number]['orderId'],
      unitType: o.unitType,
      remainingTicks:
        o.completesAtTick === null ? null : Math.max(0, o.completesAtTick - world.tick),
    })),
    ownUnits: world.units
      .filter((u) => u.side === side)
      .map((u) => ({
        entityId: u.entityId as EntityId<S>,
        unitType: u.unitType,
        zone: u.zone,
        hpTenths: u.hpTenths,
        maxHpTenths: index.unit(u.unitType).hpTenths,
        order: u.order,
        movement: u.movement
          ? {
              nextZone: u.movement.path[0] ?? u.zone,
              destination: u.movement.path[u.movement.path.length - 1] ?? u.zone,
              arrivesAtTick: u.movement.arrivesAtTick,
            }
          : null,
      })),
    enemyUnits: state.markers
      .filter((m) => m.confirmed)
      .flatMap((m) => {
        const u = world.units.find(
          (u) => u.entityId === m.entityId && u.side !== side && visible.has(u.zone),
        );
        return u
          ? [
              {
                markerId: m.markerId as IntelMarkerId<S>,
                unitType: u.unitType,
                zone: u.zone,
                hpPercent: pct(u.hpTenths, index.unit(u.unitType).hpTenths),
              },
            ]
          : [];
      }),
    contacts: [
      ...state.contacts.map((c) => ({
        contactId: c.contactId as ContactId<S>,
        zone: c.zone,
        size: c.size,
        scanVerdict: null,
      })),
      ...world.intel.decoys
        .filter((d) => d.owner !== side && d.shown)
        .map((d) => ({
          contactId: d.contactId as ContactId<S>,
          zone: d.zone,
          size: rule.decoy.displaySize,
          scanVerdict: d.exposedAtTick === null ? null : ('noEntity' as const),
        })),
    ],
    lastKnown: state.markers
      .filter((m) => !m.confirmed)
      .map((m) => ({
        markerId: m.markerId as IntelMarkerId<S>,
        zone: m.zone,
        lastSeenTick: m.lastSeenTick,
      })),
    ownDecoys: world.intel.decoys
      .filter((d) => d.owner === side && world.tick < d.expiresAtTick)
      .map((d) => ({
        decoyId: d.decoyId as DecoyId<S>,
        zone: d.zone,
        placedAtTick: d.placedAtTick,
        expiresAtTick: d.expiresAtTick,
      })),
    seenZones: [...state.seenZones],
    supplyNodes: world.nodes.map((n) => ({
      ...n,
      capture:
        n.capture && (n.capture.side === side || visible.has(n.zone)) ? { ...n.capture } : null,
    })),
    structures: world.structures.map((s) => ({
      structureId: s.structureId,
      structureType: s.structureType,
      side: s.side,
      zone: s.zone,
      hpPercent:
        s.side === side || visible.has(s.zone)
          ? pct(s.hpTenths, index.structureType(s.structureType).hpTenths)
          : null,
    })),
    intel: {
      scan: {
        cooldownRemainingTicks: Math.max(0, state.scanReady - world.tick),
        active: state.scans.map((s) => ({ ...s })),
      },
      decoy: {
        cooldownRemainingTicks: Math.max(0, state.decoyReady - world.tick),
        activeCount: world.intel.decoys.filter(
          (d) => d.owner === side && world.tick < d.expiresAtTick,
        ).length,
        maxActive: rule.decoy.maxActive,
      },
    },
    outcome: world.outcome
      ? {
          ...world.outcome,
          decoyRecords: world.intel.decoys.map((d) => ({
            ownerSide: d.owner,
            zone: d.zone,
            placedAtTick: d.placedAtTick,
            endedAtTick: Math.min(d.expiresAtTick, world.tick),
            exposed: d.exposedAtTick !== null,
            luredOpponent: null,
          })),
        }
      : null,
  };
}
