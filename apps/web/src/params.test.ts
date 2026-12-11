import { describe, expect, it } from 'vitest';
import { integerParam, resolveSpeed } from './params';

describe('URL 參數', () => {
  it('integerParam 只接受安全整數且不低於下限', () => {
    expect(integerParam('7', 1, 0)).toBe(7);
    expect(integerParam('0', 1, 0)).toBe(0);
    expect(integerParam('-1', 5, 0)).toBe(5);
    expect(integerParam('1.5', 5, 0)).toBe(5);
    expect(integerParam('abc', 5, 0)).toBe(5);
    expect(integerParam(null, 5, 0)).toBe(5);
  });

  it('正式建置忽略 ?speed=，不讓試玩資料被加速', () => {
    expect(resolveSpeed('10', false)).toBe(1);
    expect(resolveSpeed('60', false)).toBe(1);
    expect(resolveSpeed(null, false)).toBe(1);
  });

  it('dev／e2e 建置才接受 ?speed=', () => {
    expect(resolveSpeed('10', true)).toBe(10);
    expect(resolveSpeed('60', true)).toBe(60);
    expect(resolveSpeed('0', true)).toBe(1);
    expect(resolveSpeed('abc', true)).toBe(1);
    expect(resolveSpeed(null, true)).toBe(1);
  });
});
