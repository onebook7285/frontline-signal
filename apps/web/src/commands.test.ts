import type { EntityId } from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import { decoyBody, holdBody, moveBody, produceBody, retreatBody, scanBody } from './commands';

const unit = (id: number) => id as EntityId<'A'>;

describe('CommandBody 產生器', () => {
  it('移動與單位指令只帶 contracts 定義的 payload', () => {
    expect(moveBody([unit(1), unit(2)], 'zone-a')).toEqual({
      kind: 'move',
      payload: { entityIds: [1, 2], zone: 'zone-a' },
    });
    expect(holdBody([unit(1)])).toEqual({
      kind: 'hold',
      payload: { entityIds: [1] },
    });
    expect(retreatBody([unit(1)])).toEqual({
      kind: 'retreat',
      payload: { entityIds: [1] },
    });
  });

  it('生產與情報指令帶對應目標', () => {
    expect(produceBody('infantry')).toEqual({
      kind: 'produce',
      payload: { unitType: 'infantry' },
    });
    expect(scanBody('zone-b')).toEqual({ kind: 'scan', payload: { zone: 'zone-b' } });
    expect(decoyBody('zone-c')).toEqual({ kind: 'decoy', payload: { zone: 'zone-c' } });
  });
});
