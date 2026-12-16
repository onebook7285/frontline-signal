import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import { segmentProgress } from './motion';

describe('沿道路的移動插值', () => {
  it('以 sim 的抵達 tick 與內容中的路段時間計算，並限制在 0–1', () => {
    const unit = {
      unitType: 'infantry',
      zone: 'a-hq',
      movement: { nextZone: 'a-l', destination: 'mid-l', arrivesAtTick: 101 },
    };
    expect(segmentProgress(cp1Content, unit, 1, false)).toBe(0);
    expect(segmentProgress(cp1Content, unit, 51, false)).toBe(0.5);
    expect(segmentProgress(cp1Content, unit, 101, false)).toBe(1);
    expect(segmentProgress(cp1Content, unit, 200, false)).toBe(1);
  });
  it('減少動態不做位置插值', () => {
    const unit = {
      unitType: 'infantry',
      zone: 'a-hq',
      movement: { nextZone: 'a-l', destination: 'a-l', arrivesAtTick: 101 },
    };
    expect(segmentProgress(cp1Content, unit, 51, true)).toBe(0);
  });
});

it('棋子從原位置接入道路，沿道路前進並回到目的區位置', async () => {
  const { routePoint } = await import('./motion');
  const from = { x: 1, y: 2 };
  const roadFrom = { x: 10, y: 20 };
  const roadTo = { x: 110, y: 20 };
  const to = { x: 101, y: 2 };
  expect(routePoint(from, roadFrom, roadTo, to, 0)).toEqual(from);
  expect(routePoint(from, roadFrom, roadTo, to, 0.1)).toEqual(roadFrom);
  expect(routePoint(from, roadFrom, roadTo, to, 0.5)).toEqual({ x: 60, y: 20 });
  expect(routePoint(from, roadFrom, roadTo, to, 1)).toEqual(to);
});
