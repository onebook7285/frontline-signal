/** tick 與秒數的顯示工具；模擬本身只用 tick，換算只在畫面層發生。 */

export function formatClock(tick: number, ticksPerSecond: number): string {
  const totalSeconds = Math.max(0, Math.floor(tick / ticksPerSecond));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function ticksToSeconds(tickDelta: number, ticksPerSecond: number): number {
  return Math.max(0, Math.ceil(tickDelta / ticksPerSecond));
}

export function lastKnownRemainingSeconds(
  lastSeenTick: number,
  nowTick: number,
  fadeTicks: number,
  ticksPerSecond: number,
): number {
  return ticksToSeconds(Math.max(0, fadeTicks - (nowTick - lastSeenTick)), ticksPerSecond);
}

export function lastKnownOpacity(lastSeenTick: number, nowTick: number, fadeTicks: number): number {
  if (fadeTicks <= 0) return 0.25;
  const remaining = Math.max(0, Math.min(fadeTicks, fadeTicks - (nowTick - lastSeenTick)));
  return 0.25 + 0.75 * (remaining / fadeTicks);
}

export function formatSeconds(seconds: number): string {
  return `${Math.max(0, Math.ceil(seconds))} 秒`;
}
