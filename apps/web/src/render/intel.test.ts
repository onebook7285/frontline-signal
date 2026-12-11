import { cp1Content } from '@frontline-signal/content';
import {
  mockPlayerView,
  type ContactId,
  type DecoyId,
  type IntelMarkerId,
} from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import {
  INTEL_OVERFLOW_WIDTH,
  collectIntelMarkers,
  intelPillWidth,
  layoutIntelPills,
} from './intel';

const zone = cp1Content.map.zones[0]?.id;
if (!zone) throw new Error('content map 沒有區域');

describe('完整情報列表', () => {
  it('同區多個接觸、最後已知與誘餌全部保留，不截斷', () => {
    const contacts = Array.from({ length: 8 }, (_, index) => ({
      contactId: `c${index}` as ContactId<'A'>,
      zone,
      size: 'medium',
      scanVerdict: null,
    }));
    const lastKnown = Array.from({ length: 3 }, (_, index) => ({
      markerId: `m${index}` as IntelMarkerId<'A'>,
      zone,
      lastSeenTick: mockPlayerView.tick,
    }));
    const ownDecoys = Array.from({ length: 2 }, (_, index) => ({
      decoyId: (index + 1) as DecoyId<'A'>,
      zone,
      placedAtTick: mockPlayerView.tick,
      expiresAtTick: mockPlayerView.tick + 100,
    }));

    const view = {
      ...mockPlayerView,
      contacts,
      lastKnown,
      ownDecoys,
      seenZones: [...mockPlayerView.seenZones, zone],
      intel: {
        ...mockPlayerView.intel,
        scan: {
          cooldownRemainingTicks: 0,
          active: [{ zone, endsAtTick: mockPlayerView.tick + 100 }],
        },
      },
    };

    const entries = collectIntelMarkers(view, cp1Content);
    expect(entries).toHaveLength(8 + 3 + 2 + 1);
    expect(entries.every((entry) => entry.zone === zone)).toBe(true);
    expect(entries.filter((entry) => entry.kind === 'contact')).toHaveLength(8);
    expect(entries.filter((entry) => entry.kind === 'last-known')).toHaveLength(3);
    expect(entries.filter((entry) => entry.kind === 'decoy')).toHaveLength(2);
    expect(entries.filter((entry) => entry.kind === 'scan')).toHaveLength(1);
  });

  it('單列放不下時一定保留 +N 提示，不會整批消失', () => {
    const widths = Array.from({ length: 8 }, () => intelPillWidth('? 無實體'));
    const layout = layoutIntelPills(widths, { maxX: 212, overflowWidth: INTEL_OVERFLOW_WIDTH });

    expect(layout.overflow).not.toBeNull();
    expect(layout.overflow?.hidden).toBeGreaterThan(0);
    expect(layout.pills.length + (layout.overflow?.hidden ?? 0)).toBe(widths.length);
    expect((layout.overflow?.x ?? 0) + INTEL_OVERFLOW_WIDTH).toBeLessThanOrEqual(212);
  });

  it('全部放得下時沒有 +N', () => {
    const layout = layoutIntelPills([intelPillWidth('? 中')], {
      maxX: 212,
      overflowWidth: INTEL_OVERFLOW_WIDTH,
    });
    expect(layout.pills).toHaveLength(1);
    expect(layout.overflow).toBeNull();
  });
});

describe('棋盤情報丸子排版', () => {
  it('一列放不下時保留 +N，不讓情報整批消失', () => {
    // 重現：掃描 + 兩個「無實體」接觸 + 我方誘餌，寬度超過單列。
    const widths = ['掃描中 1s', '? 無實體', '? 無實體', '誘餌 33s'].map(intelPillWidth);
    const layout = layoutIntelPills(widths, { maxX: 220 - 8 });

    expect(layout.pills.length).toBeGreaterThan(0);
    expect(layout.overflow).not.toBeNull();
    expect(layout.overflow?.hidden).toBe(widths.length - layout.pills.length);
    expect(layout.overflow?.hidden).toBeGreaterThan(0);
    const overflowX = layout.overflow?.x ?? Number.POSITIVE_INFINITY;
    expect(overflowX + INTEL_OVERFLOW_WIDTH).toBeLessThanOrEqual(220 - 8);
  });

  it('全部放得下時不顯示 +N', () => {
    const layout = layoutIntelPills([30, 30], { maxX: 220 - 8 });
    expect(layout.pills).toHaveLength(2);
    expect(layout.overflow).toBeNull();
  });

  it('第一顆就過寬時仍保留 +N', () => {
    const layout = layoutIntelPills([500, 30], { maxX: 220 - 8 });
    expect(layout.pills).toHaveLength(0);
    expect(layout.overflow).toMatchObject({ hidden: 2, x: 8 });
  });
});
