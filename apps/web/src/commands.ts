import type { CommandBody, EntityId, UnitTypeId, ZoneId } from '@frontline-signal/sim';
import type { PlayerSide } from './game/types';

// UI 只組 CommandBody；tick／seq／commandId 由 packages/sim 的 GameLoop.submit 產生。

export function moveBody(
  entityIds: readonly EntityId<PlayerSide>[],
  zone: ZoneId,
): CommandBody<PlayerSide> {
  return { kind: 'move', payload: { entityIds, zone } };
}

export function holdBody(entityIds: readonly EntityId<PlayerSide>[]): CommandBody<PlayerSide> {
  return { kind: 'hold', payload: { entityIds } };
}

export function retreatBody(entityIds: readonly EntityId<PlayerSide>[]): CommandBody<PlayerSide> {
  return { kind: 'retreat', payload: { entityIds } };
}

export function produceBody(unitType: UnitTypeId): CommandBody<PlayerSide> {
  return { kind: 'produce', payload: { unitType } };
}

export function scanBody(zone: ZoneId): CommandBody<PlayerSide> {
  return { kind: 'scan', payload: { zone } };
}

export function decoyBody(zone: ZoneId): CommandBody<PlayerSide> {
  return { kind: 'decoy', payload: { zone } };
}
