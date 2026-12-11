import type { CommandKind, CommandRejectReason } from '@frontline-signal/sim';

/** tick 與秒數的顯示工具；模擬本身只用 tick，換算只在畫面層發生。 */

const COMMAND_LABELS: Record<CommandKind, string> = {
  move: '移動',
  hold: '固守',
  retreat: '撤回',
  produce: '生產',
  cancel: '取消訂單',
  scan: '掃描',
  decoy: '假接觸',
};

const REJECT_LABELS: Record<CommandRejectReason, string> = {
  matchEnded: '對局已結束',
  duplicateSeq: '重複的指令序號',
  invalidPayload: '指令內容無效',
  unknownEntity: '找不到單位',
  notOwnEntity: '不是自己的單位',
  unknownZone: '未知的區域',
  unknownUnitType: '未知的兵種',
  unknownOrder: '找不到生產訂單',
  insufficientSupply: '補給不足',
  populationCap: '人口已滿',
  queueFull: '生產佇列已滿',
  onCooldown: '仍在冷卻',
  decoyLimit: '假接觸數量已達上限',
  zoneNeverSeen: '這個區還沒見過',
  wrongTick: '指令 tick 不符',
};

export function commandKindLabel(kind: CommandKind): string {
  return COMMAND_LABELS[kind];
}

export function rejectReasonLabel(reason: CommandRejectReason): string {
  return REJECT_LABELS[reason];
}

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
