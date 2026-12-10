import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatSeconds,
  lastKnownOpacity,
  lastKnownRemainingSeconds,
  ticksToSeconds,
} from './format';

describe('tick 顯示', () => {
  it('formatClock 以 10 Hz 換算 mm:ss', () => {
    expect(formatClock(0, 10)).toBe('00:00');
    expect(formatClock(2400, 10)).toBe('04:00');
    expect(formatClock(2459, 10)).toBe('04:05');
    expect(formatClock(7200, 10)).toBe('12:00');
  });

  it('ticksToSeconds 無條件進位，負值視為 0', () => {
    expect(ticksToSeconds(1, 10)).toBe(1);
    expect(ticksToSeconds(450, 10)).toBe(45);
    expect(ticksToSeconds(-5, 10)).toBe(0);
  });

  it('最後已知位置剩下秒數與淡化程度', () => {
    expect(lastKnownRemainingSeconds(2210, 2400, 300, 10)).toBe(11);
    expect(lastKnownRemainingSeconds(2000, 2400, 300, 10)).toBe(0);
    expect(lastKnownOpacity(2400, 2400, 300)).toBe(1);
    expect(lastKnownOpacity(2250, 2400, 300)).toBeCloseTo(0.625);
    expect(lastKnownOpacity(2100, 2400, 300)).toBe(0.25);
  });

  it('formatSeconds 顯示整數秒', () => {
    expect(formatSeconds(4.2)).toBe('5 秒');
    expect(formatSeconds(-1)).toBe('0 秒');
  });
});
