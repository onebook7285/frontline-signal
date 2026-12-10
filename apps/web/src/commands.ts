import type { Command, CommandBody, EntityId, UnitTypeId, ZoneId } from '@frontline-signal/sim';
import type { PlayerSide } from './game/types';

/** 提供指令標頭需要的時鐘與序號；由對局 session 實作。 */
export interface CommandSource {
  readonly side: PlayerSide;
  currentTick(): number;
  nextCommandMeta(): { readonly seq: number; readonly commandId: string };
}

/**
 * 把 UI 的動作組成 packages/sim 的 Command。
 * 指令排在下一 tick 生效（暫停期間送出的指令也一樣，恢復後才套用）。
 */
export function issueCommand(
  source: CommandSource,
  body: CommandBody<PlayerSide>,
): Command<PlayerSide> {
  const { seq, commandId } = source.nextCommandMeta();
  return {
    tick: source.currentTick() + 1,
    side: source.side,
    seq,
    commandId,
    ...body,
  } as Command<PlayerSide>;
}

export function issueMove(
  source: CommandSource,
  entityIds: readonly EntityId<PlayerSide>[],
  zone: ZoneId,
): Command<PlayerSide> {
  return issueCommand(source, { kind: 'move', payload: { entityIds, zone } });
}

export function issueHold(
  source: CommandSource,
  entityIds: readonly EntityId<PlayerSide>[],
): Command<PlayerSide> {
  return issueCommand(source, { kind: 'hold', payload: { entityIds } });
}

export function issueRetreat(
  source: CommandSource,
  entityIds: readonly EntityId<PlayerSide>[],
): Command<PlayerSide> {
  return issueCommand(source, { kind: 'retreat', payload: { entityIds } });
}

export function issueProduce(source: CommandSource, unitType: UnitTypeId): Command<PlayerSide> {
  return issueCommand(source, { kind: 'produce', payload: { unitType } });
}

export function issueScan(source: CommandSource, zone: ZoneId): Command<PlayerSide> {
  return issueCommand(source, { kind: 'scan', payload: { zone } });
}

export function issueDecoy(source: CommandSource, zone: ZoneId): Command<PlayerSide> {
  return issueCommand(source, { kind: 'decoy', payload: { zone } });
}
