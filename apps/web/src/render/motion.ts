import type { ContentBundle } from '@frontline-signal/content';
import type { OwnUnitView, Side } from '@frontline-signal/sim';

/** 從公開內容資料與 PlayerView 的抵達 tick 推導當前路段進度。 */
export function segmentProgress(
  content: ContentBundle,
  unit: Pick<OwnUnitView<Side>, 'unitType' | 'zone' | 'movement'>,
  tick: number,
  reducedMotion: boolean,
): number {
  if (reducedMotion || !unit.movement) return 0;
  const edge = content.map.links.find(
    (link) =>
      (link.from === unit.zone && link.to === unit.movement?.nextZone) ||
      (link.to === unit.zone && link.from === unit.movement?.nextZone),
  );
  const base = content.map.linkKinds.find((kind) => kind.id === edge?.kind)?.moveTicks;
  const multiplier = content.units.units.find(
    (entry) => entry.id === unit.unitType,
  )?.moveTimeMultiplier;
  if (base === undefined || !multiplier) return 0;
  const duration = Math.max(1, Math.floor((base * multiplier.num) / multiplier.den));
  return Math.max(0, Math.min(1, (tick - (unit.movement.arrivesAtTick - duration)) / duration));
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** 棋子先從區內位置接入道路，走完主道路後再進入目的區。 */
export function routePoint(
  from: Point,
  roadFrom: Point,
  roadTo: Point,
  to: Point,
  progress: number,
): Point {
  const p = Math.max(0, Math.min(1, progress));
  if (p === 0) return from;
  if (p === 1) return to;
  const mix = (a: Point, b: Point, t: number): Point => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  if (p <= 0.1) return mix(from, roadFrom, p / 0.1);
  if (p >= 0.9) return mix(roadTo, to, (p - 0.9) / 0.1);
  return mix(roadFrom, roadTo, (p - 0.1) / 0.8);
}
