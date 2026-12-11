import { cp1Content } from '@frontline-signal/content';
import { describe, expect, it } from 'vitest';
import type { Side, UnitTypeId, ZoneId } from './contracts';
import { step } from './step';
import { command, ids, neverConfirmed, placeUnit, setNodeOwner, unitById } from './test-helpers';
import { createWorld, indexContent } from './world';

// cp1-intel-greybox §4：區域 ID 平手用己方視角（A 用原 ID，B 用地圖宣告的對應區 ID），
// 同樣的指令在兩方要得到互為對稱的結果。這裡把地圖上所有組合都跑一遍。

const index = indexContent(cp1Content);
const zones = cp1Content.map.zones.map((zone) => zone.id as ZoneId);
const unitTypes = cp1Content.units.units.map((unit) => unit.id as UnitTypeId);
const mirror = (zone: ZoneId): ZoneId => index.mirrorZone(zone);
const nodes = cp1Content.map.supplyNodes;
const mirrorNode = (nodeId: string): string => {
  const node = nodes.find((entry) => entry.id === nodeId);
  const mirrored = nodes.find((entry) => node !== undefined && entry.zone === mirror(node.zone));
  if (!mirrored) throw new Error(`節點 ${nodeId} 沒有對應節點`);
  return mirrored.id;
};

describe('路徑平手對兩方對稱', () => {
  it('所有起點區 × 目的區 × 兵種：B 的路徑等於 A 的路徑逐區取對應', () => {
    let checked = 0;
    for (const unitType of unitTypes) {
      for (const from of zones) {
        const pathsA = index.pathsFrom('A', unitType, from);
        const pathsB = index.pathsFrom('B', unitType, mirror(from));
        for (const to of zones) {
          const a = pathsA.get(to);
          const b = pathsB.get(mirror(to));
          expect(a).toBeDefined();
          expect(b?.cost).toBe(a?.cost);
          expect(b?.path).toEqual(a?.path.map(mirror));
          checked += 1;
        }
      }
    }
    expect(checked).toBe(unitTypes.length * zones.length * zones.length);
  });

  it('移動指令：A 打 B 的 HQ 與 B 打 A 的 HQ 走互為對稱的路線', () => {
    const hq = (side: Side) =>
      cp1Content.map.structures.find(
        (structure) => structure.side === side && structure.type === 'hq',
      )?.zone as ZoneId;
    const moved = (side: Side) => {
      const placed = placeUnit(createWorld(cp1Content, 1), {
        side,
        unitType: 'infantry' as UnitTypeId,
        zone: hq(side),
      });
      const other: Side = side === 'A' ? 'B' : 'A';
      const result = step(
        placed.world,
        [
          command(1, side, 1, {
            kind: 'move',
            payload: { entityIds: ids(placed.entityId), zone: hq(other) },
          }),
        ],
        neverConfirmed,
      );
      return unitById(result.world, placed.entityId)?.movement?.path ?? [];
    };
    const pathA = moved('A');
    expect(pathA.length).toBeGreaterThan(1);
    expect(moved('B')).toEqual(pathA.map(mirror));
  });
});

describe('retreat 目標平手對兩方對稱', () => {
  // 每個起點區 × 補給節點控制組合（含都沒控制）：B 在對應區、控制對應節點時，撤退終點是 A 終點的對應區。
  const ownership = Array.from({ length: 2 ** nodes.length }, (_, mask) =>
    nodes.filter((_node, i) => (mask >> i) & 1).map((node) => node.id),
  );

  function retreatDestination(side: Side, zone: ZoneId, owned: readonly string[]) {
    let world = createWorld(cp1Content, 1);
    for (const nodeId of owned) world = setNodeOwner(world, nodeId, side);
    const placed = placeUnit(world, { side, unitType: 'infantry' as UnitTypeId, zone });
    const result = step(
      placed.world,
      [command(1, side, 1, { kind: 'retreat', payload: { entityIds: ids(placed.entityId) } })],
      neverConfirmed,
    );
    const unit = unitById(result.world, placed.entityId);
    return unit?.movement ? unit.movement.path[unit.movement.path.length - 1] : unit?.zone;
  }

  it('所有起點區 × 節點控制組合', () => {
    let checked = 0;
    for (const zone of zones) {
      for (const owned of ownership) {
        const a = retreatDestination('A', zone, owned);
        const b = retreatDestination('B', mirror(zone), owned.map(mirrorNode));
        expect(a).toBeDefined();
        expect(b).toBe(a === undefined ? undefined : mirror(a));
        checked += 1;
      }
    }
    expect(checked).toBe(zones.length * ownership.length);
  });
});
