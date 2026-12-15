import type { ContentBundle } from '@frontline-signal/content';
import type { PlayerView } from '@frontline-signal/sim';
import { lastKnownRemainingSeconds, ticksToSeconds } from '../format';
import type { PlayerSide } from '../game/types';

export type IntelMarkerKind = 'scan' | 'contact' | 'last-known' | 'decoy';

export interface IntelMarkerEntry {
  readonly key: string;
  readonly kind: IntelMarkerKind;
  readonly zone: string;
  readonly label: string;
}

export interface IntelPillPlacement {
  readonly index: number;
  readonly x: number;
}

export interface IntelPillLayout {
  readonly pills: readonly IntelPillPlacement[];
  readonly overflow: { readonly hidden: number; readonly x: number } | null;
}

/** 情報丸子的寬度；board 與排版共用，避免量測與實際繪製不一致。 */
export function intelPillWidth(label: string): number {
  return Math.max(30, label.length * 10 + 8);
}

/** `+N` 丸子至少要有這麼寬，才能容納到三位數的隱藏數量（`+100`）。 */
export const INTEL_OVERFLOW_WIDTH = 48;

/**
 * 把情報丸子排進單一列；若放不下，保留空間給 `+N`，保證至少有一個
 * 「還有 N 筆」的可見提示，不會整批消失。完整內容另由情報列表呈現。
 */
export function layoutIntelPills(
  widths: readonly number[],
  options: {
    readonly left?: number;
    readonly maxX?: number;
    readonly gap?: number;
    readonly overflowWidth?: number;
  } = {},
): IntelPillLayout {
  const left = options.left ?? 8;
  const maxX = options.maxX ?? 212;
  const gap = options.gap ?? 4;
  const overflowWidth = options.overflowWidth ?? INTEL_OVERFLOW_WIDTH;

  const pills: IntelPillPlacement[] = [];
  let x = left;
  let index = 0;

  while (index < widths.length) {
    const remainingWidth = widths
      .slice(index)
      .reduce((total, width, offset) => total + width + (offset > 0 ? gap : 0), 0);
    if (x + remainingWidth <= maxX) {
      for (; index < widths.length; index += 1) {
        pills.push({ index, x });
        x += (widths[index] ?? 0) + gap;
      }
      break;
    }

    const width = widths[index] ?? 0;
    // 先預留 `+N` 的空間；寧可少放一顆，也不要讓提示消失。
    if (index + 1 < widths.length && x + width + gap + overflowWidth <= maxX) {
      pills.push({ index, x });
      x += width + gap;
      index += 1;
      continue;
    }
    break;
  }

  const hidden = widths.length - index;
  return {
    pills,
    overflow: hidden > 0 ? { hidden, x: Math.min(x, Math.max(left, maxX - overflowWidth)) } : null,
  };
}

/**
 * 收集同一個 PlayerView 的所有情報標記。回傳完整清單，不截斷；
 * 地圖上的單列標記只是摘要，完整內容由情報列表呈現。
 */
export function collectIntelMarkers(
  view: PlayerView<PlayerSide>,
  content: ContentBundle,
): IntelMarkerEntry[] {
  const zoneOrder = new Map(content.map.zones.map((zone, index) => [zone.id, index]));
  const zoneName = new Map(content.map.zones.map((zone) => [zone.id, zone.name]));
  const sizeName = new Map(content.intel.contactSizes.map((size) => [size.id, size.name]));
  const ticksPerSecond = content.rules.ticksPerSecond;

  const entries: IntelMarkerEntry[] = [];
  for (const scan of view.intel.scan.active) {
    entries.push({
      key: `scan:${scan.zone}`,
      kind: 'scan',
      zone: scan.zone,
      label: `${zoneName.get(scan.zone) ?? scan.zone} · 掃描中 · 剩 ${ticksToSeconds(
        scan.endsAtTick - view.tick,
        ticksPerSecond,
      )} 秒`,
    });
  }
  for (const contact of view.contacts) {
    const size = sizeName.get(contact.size) ?? contact.size;
    entries.push({
      key: `contact:${contact.contactId}`,
      kind: 'contact',
      zone: contact.zone,
      label:
        contact.scanVerdict === 'noEntity'
          ? `${zoneName.get(contact.zone) ?? contact.zone} · 接觸 · 無實體`
          : `${zoneName.get(contact.zone) ?? contact.zone} · 未確認接觸（${size}）`,
    });
  }
  for (const marker of view.lastKnown) {
    entries.push({
      key: `last-known:${marker.markerId}`,
      kind: 'last-known',
      zone: marker.zone,
      label: `${zoneName.get(marker.zone) ?? marker.zone} · 最後已知 · 剩 ${lastKnownRemainingSeconds(
        marker.lastSeenTick,
        view.tick,
        content.intel.lastKnownFadeTicks,
        ticksPerSecond,
      )} 秒`,
    });
  }
  for (const decoy of view.ownDecoys) {
    entries.push({
      key: `decoy:${decoy.decoyId}`,
      kind: 'decoy',
      zone: decoy.zone,
      label: `${zoneName.get(decoy.zone) ?? decoy.zone} · 我方誘餌 · 剩 ${ticksToSeconds(
        decoy.expiresAtTick - view.tick,
        ticksPerSecond,
      )} 秒`,
    });
  }

  return entries.sort((left, right) => {
    const zoneDiff = (zoneOrder.get(left.zone) ?? 0) - (zoneOrder.get(right.zone) ?? 0);
    if (zoneDiff !== 0) return zoneDiff;
    return left.key.localeCompare(right.key);
  });
}
