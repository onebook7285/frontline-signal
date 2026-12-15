/** URL 參數解析：只接受安全整數，否則退回預設值。 */
export function integerParam(value: string | null, fallback: number, minimum: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback;
}

/**
 * 只有 dev server 或 e2e 建置能加速；正式試玩版忽略 `?speed=`，
 * 避免試玩資料被非預期的時間倍率扭曲。
 */
export function resolveSpeed(value: string | null, allowed: boolean): number {
  return allowed ? integerParam(value, 1, 1) : 1;
}
