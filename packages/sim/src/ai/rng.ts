// AI 自己的種子 RNG（cp1-intel-greybox §4.5：使用自己的種子 RNG）。
// 與模擬核心分開，AI 的隨機選擇不會影響模擬的決定性。

/** 每次呼叫回傳 [0, 2^32) 的整數。 */
export type AiRng = () => number;

/** mulberry32：決定性的 32 位元整數 RNG。 */
export function createAiRng(seed: number): AiRng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** 從 count 個候選中取一個索引（count ≥ 1）。 */
export function pickIndex(rng: AiRng, count: number): number {
  return rng() % count;
}
