import type { EntityId, OrderId } from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import {
  issueCommand,
  issueDecoy,
  issueHold,
  issueMove,
  issueProduce,
  issueRetreat,
  issueScan,
  type CommandSource,
} from './commands';

function source(): CommandSource {
  let seq = 0;
  return {
    side: 'A',
    currentTick: () => 2400,
    nextCommandMeta: () => {
      seq += 1;
      return { seq, commandId: `cmd-${seq}` };
    },
  };
}

const unit = (id: number) => id as EntityId<'A'>;

describe('Command 產生器', () => {
  it('每筆指令都帶下一 tick、A 方、遞增 seq 與 commandId', () => {
    const commands = source();
    const first = issueMove(commands, [unit(1), unit(2)], 'zone-a');
    const second = issueHold(commands, [unit(1)]);

    expect(first).toEqual({
      tick: 2401,
      side: 'A',
      seq: 1,
      commandId: 'cmd-1',
      kind: 'move',
      payload: { entityIds: [1, 2], zone: 'zone-a' },
    });
    expect(second).toMatchObject({
      tick: 2401,
      side: 'A',
      seq: 2,
      commandId: 'cmd-2',
      kind: 'hold',
    });
  });

  it.each([
    ['retreat', () => issueRetreat(source(), [unit(1)])],
    ['produce', () => issueProduce(source(), 'infantry')],
    ['scan', () => issueScan(source(), 'zone-b')],
    ['decoy', () => issueDecoy(source(), 'zone-c')],
    [
      'cancel',
      () => issueCommand(source(), { kind: 'cancel', payload: { orderId: 3 as OrderId<'A'> } }),
    ],
  ])('%s 使用 contracts 的 kind 與 payload', (_name, build) => {
    const command = build();
    expect(command.side).toBe('A');
    expect(command.tick).toBe(2401);
    expect(command.seq).toBe(1);
    expect(command.commandId).toBe('cmd-1');
  });
});
