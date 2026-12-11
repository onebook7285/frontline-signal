import { copyIntel, executeIntel, updateIntel, validateIntel, type IntelState } from './intel';
// step：固定 10 Hz 的一個 tick（cp1-intel-greybox §3、§4.1、§4.2、§4.4）。
//
// 一個 tick 的處理順序：
//   1. 指令：依 (tick, side, seq) 穩定排序後逐筆驗證與套用
//   2. 排產：生產中的訂單完成就在己方出生點產出單位
//   3. 移動：抵達的單位換區，有下一段就接著走
//   4. 交戰：每 combatIntervalTicks 結算一次；先選目標、彙總傷害，再同時扣血
//   5. 補給節點占領進度
//   6. 收入：每 income.intervalTicks 一次
//   7. 終局：HQ 歸零判勝負；到 maxMatchTicks 仍未分出勝負才做超時判定
//
// 整數運算：HP 與傷害以 1/10 點為單位，倍率先乘後除、無條件捨去。
// 情報層（掃描、假接觸、buildPlayerView）由 CP1-04 實作；火砲相鄰區射擊透過注入的 Visibility 判定。

import type { UnitDef } from '@frontline-signal/content';
import type {
  Command,
  CommandRecord,
  CommandRejectReason,
  EntityId,
  GameEvent,
  GameEventKind,
  GameEventPayloads,
  Side,
  StructureId,
  UnitTypeId,
  Visibility,
  ZoneId,
} from './contracts';
import {
  compareStrings,
  indexContent,
  opponent,
  populationUsed,
  type ContentIndex,
  type NodeState,
  type ProductionOrderState,
  type StructureState,
  type UnitMovementState,
  type UnitOrder,
  type UnitState,
  type WorldOutcome,
  type WorldState,
} from './world';

export interface StepResult {
  readonly world: WorldState;
  readonly events: readonly GameEvent[];
}

interface MutableSide {
  supply: number;
  queue: ProductionOrderState[];
  usedSeqs: number[];
}

const SIDE_ORDER: readonly Side[] = ['A', 'B'];

/**
 * 推進一個 tick。只套用 tick 等於 world.tick + 1 的指令，其他 tick 的指令以 wrongTick 拒絕。
 * 終局後不再推進 tick，所有指令以 matchEnded 拒絕。傳入的 world 不會被修改。
 */
export function step(
  world: WorldState,
  commands: readonly Command[],
  visibility: Visibility | ((world: WorldState) => Visibility),
): StepResult {
  return new TickRunner(world, visibility).run(commands);
}

class TickRunner {
  private readonly index: ContentIndex;
  private readonly events: GameEvent[] = [];
  private readonly tick: number;
  private nextEventId: number;
  private nextEntityId: number;
  private nextOrderId: number;
  private readonly sides: Record<Side, MutableSide>;
  private units: UnitState[];
  private structures: StructureState[];
  private nodes: NodeState[];
  private outcome: WorldOutcome | null;
  private readonly world: WorldState;
  private readonly visibility: Visibility | ((world: WorldState) => Visibility);
  private readonly intel: IntelState;

  constructor(world: WorldState, visibility: Visibility | ((world: WorldState) => Visibility)) {
    this.world = world;
    this.intel = copyIntel(world.intel);
    this.visibility = visibility;
    this.index = indexContent(world.content);
    this.tick = world.outcome ? world.tick : world.tick + 1;
    this.nextEventId = world.nextEventId;
    this.nextEntityId = world.nextEntityId;
    this.nextOrderId = world.nextOrderId;
    const copySide = (side: Side): MutableSide => ({
      supply: world.sides[side].supply,
      queue: [...world.sides[side].queue],
      usedSeqs: [...world.sides[side].usedSeqs],
    });
    this.sides = { A: copySide('A'), B: copySide('B') };
    this.units = [...world.units];
    this.structures = [...world.structures];
    this.nodes = [...world.nodes];
    this.outcome = world.outcome;
  }

  run(commands: readonly Command[]): StepResult {
    const sorted = [...commands].sort(compareCommands);
    if (this.outcome) {
      for (const command of sorted) this.reject(command, 'matchEnded');
      return { world: this.snapshot(), events: this.events };
    }
    updateIntel(this.snapshot(), this.emit.bind(this));
    for (const command of sorted) this.applyCommand(command);
    this.produce();
    this.move();
    updateIntel(this.snapshot(), this.emit.bind(this));
    if (this.tick % this.rules.combatIntervalTicks === 0) this.fight();
    this.capture();
    if (this.tick % this.rules.income.intervalTicks === 0) this.payIncome();
    this.checkEnd();
    updateIntel(this.snapshot(), this.emit.bind(this), true);
    return { world: this.snapshot(), events: this.events };
  }

  private get rules() {
    return this.world.content.rules;
  }

  private snapshot(): WorldState {
    return {
      content: this.world.content,
      rulesVersion: this.world.rulesVersion,
      seed: this.world.seed,
      tick: this.tick,
      nextEventId: this.nextEventId,
      nextEntityId: this.nextEntityId,
      nextOrderId: this.nextOrderId,
      sides: { A: this.sides.A, B: this.sides.B },
      units: this.units,
      structures: this.structures,
      nodes: this.nodes,
      outcome: this.outcome,
      intel: this.intel,
    };
  }

  private emit<K extends GameEventKind>(kind: K, payload: GameEventPayloads[K]): void {
    this.events.push({ tick: this.tick, id: this.nextEventId, kind, payload } as GameEvent);
    this.nextEventId += 1;
  }

  // ─── 1. 指令 ────────────────────────────────────────────────

  private reject(command: Command, reason: CommandRejectReason): void {
    this.emit('commandRejected', { ...commandRecord(command), reason });
  }

  private applyCommand(command: Command): void {
    if (!isSide(command.side) || !Number.isSafeInteger(command.seq)) {
      this.reject(command, 'invalidPayload');
      return;
    }
    const side = this.sides[command.side];
    if (side.usedSeqs.includes(command.seq)) {
      this.reject(command, 'duplicateSeq');
      return;
    }
    side.usedSeqs.push(command.seq);
    if (command.tick !== this.tick) {
      this.reject(command, 'wrongTick');
      return;
    }
    const reason = this.validate(command);
    if (reason) {
      this.reject(command, reason);
      return;
    }
    this.emit('commandAccepted', commandRecord(command));
    this.execute(command);
  }

  private validate(command: Command): CommandRejectReason | null {
    const payload: unknown = command.payload;
    if (typeof payload !== 'object' || payload === null) return 'invalidPayload';
    switch (command.kind) {
      case 'move': {
        if (typeof command.payload.zone !== 'string') return 'invalidPayload';
        if (!this.index.hasZone(command.payload.zone)) return 'unknownZone';
        return this.validateUnits(command.side, command.payload.entityIds);
      }
      case 'hold':
      case 'retreat':
        return this.validateUnits(command.side, command.payload.entityIds);
      case 'produce': {
        const { unitType } = command.payload;
        if (typeof unitType !== 'string') return 'invalidPayload';
        if (!this.index.hasUnit(unitType)) return 'unknownUnitType';
        const def = this.index.unit(unitType);
        const side = this.sides[command.side];
        if (side.queue.length >= this.rules.productionQueueLimit) return 'queueFull';
        if (this.populationUsed(command.side) + def.population > this.rules.populationCap) {
          return 'populationCap';
        }
        if (side.supply < def.cost) return 'insufficientSupply';
        return null;
      }
      case 'cancel': {
        const { orderId } = command.payload;
        if (!Number.isSafeInteger(orderId)) return 'invalidPayload';
        return this.sides[command.side].queue.some((order) => order.orderId === orderId)
          ? null
          : 'unknownOrder';
      }
      case 'scan':
      case 'decoy':
        return validateIntel(this.snapshot(), command.side, command.kind, command.payload.zone);
      default:
        return 'invalidPayload';
    }
  }

  /**
   * 下令時依的是前一刻的畫面，單位可能已在生效前陣亡：不存在的 ID 直接略過。
   * 帶到存活的敵方單位就整筆拒絕；略過後沒有己方單位可接令才以 unknownEntity 拒絕。
   */
  private validateUnits(side: Side, entityIds: unknown): CommandRejectReason | null {
    if (!Array.isArray(entityIds) || entityIds.length === 0) return 'invalidPayload';
    if (!entityIds.every((id) => Number.isSafeInteger(id))) return 'invalidPayload';
    if (new Set(entityIds).size !== entityIds.length) return 'invalidPayload';
    let own = 0;
    for (const id of entityIds) {
      const unit = this.units.find((candidate) => candidate.entityId === id);
      if (!unit) continue;
      if (unit.side !== side) return 'notOwnEntity';
      own += 1;
    }
    return own === 0 ? 'unknownEntity' : null;
  }

  private execute(command: Command): void {
    switch (command.kind) {
      case 'move':
        for (const id of command.payload.entityIds) {
          this.updateUnit(id, (unit) =>
            this.routeTo(unit, command.payload.zone, 'command', 'move'),
          );
        }
        return;
      case 'hold':
        for (const id of command.payload.entityIds) {
          this.updateUnit(id, (unit) => ({ ...unit, order: 'hold', movement: null }));
        }
        return;
      case 'retreat':
        for (const id of command.payload.entityIds) {
          this.updateUnit(id, (unit) => {
            const target = this.retreatTarget(unit);
            // 沒有目標、或已經在目標區，就視同 hold（§4.2）。
            if (target === null || target === unit.zone) {
              return { ...unit, order: 'hold', movement: null };
            }
            return this.routeTo(unit, target, 'retreat', 'retreat');
          });
        }
        return;
      case 'produce': {
        const side = this.sides[command.side];
        const def = this.index.unit(command.payload.unitType);
        side.supply -= def.cost;
        side.queue.push({
          orderId: this.nextOrderId as ProductionOrderState['orderId'],
          unitType: def.id,
          completesAtTick: side.queue.length === 0 ? this.tick + def.buildTicks : null,
        });
        this.nextOrderId += 1;
        return;
      }
      case 'cancel': {
        const side = this.sides[command.side];
        const position = side.queue.findIndex((order) => order.orderId === command.payload.orderId);
        const [order] = side.queue.splice(position, 1);
        if (!order) return;
        // 全額退費；人口由佇列長度推導，移除訂單即釋放（§4.1）。
        side.supply += this.index.unit(order.unitType).cost;
        if (position === 0) this.startHead(command.side);
        return;
      }
      case 'scan':
      case 'decoy':
        this.sides[command.side].supply -= executeIntel(
          this.snapshot(),
          command.side,
          command.kind,
          command.payload.zone,
          this.emit.bind(this),
        );
        return;
    }
  }

  private updateUnit(id: EntityId, change: (unit: UnitState) => UnitState): void {
    const position = this.units.findIndex((unit) => unit.entityId === id);
    const unit = this.units[position];
    if (unit) this.units[position] = change(unit);
  }

  /**
   * 取消現行路線，從目前所屬區重算最短路徑（§4.2）。
   * 新路線的第一段與正在走的這一段相同時，保留原本的抵達 tick，只換後面的路線；
   * 否則重複對同一目的地下令會讓這一段的進度一直歸零。
   */
  private routeTo(
    unit: UnitState,
    destination: ZoneId,
    cause: UnitMovementState['cause'],
    order: UnitOrder,
  ): UnitState {
    const route = this.index.pathsFrom(unit.side, unit.unitType, unit.zone).get(destination);
    const path = route ? route.path.slice(1) : [];
    const next = path[0];
    if (next === undefined) return { ...unit, order: 'idle', movement: null };
    const arrivesAtTick =
      unit.movement?.path[0] === next
        ? unit.movement.arrivesAtTick
        : this.tick + this.segmentTicks(unit.unitType, unit.zone, next);
    return { ...unit, order, movement: { path, arrivesAtTick, cause } };
  }

  /** 移動時間最短的己方 HQ 或己方控制節點所在區；平手取己方視角區域 ID 較小者（§4）。 */
  private retreatTarget(unit: UnitState): ZoneId | null {
    const candidates = new Set<ZoneId>();
    for (const structure of this.structures) {
      const role = this.index.structureType(structure.structureType).role;
      if (structure.side === unit.side && role === 'hq' && structure.hpTenths > 0) {
        candidates.add(structure.zone);
      }
    }
    for (const node of this.nodes) if (node.owner === unit.side) candidates.add(node.zone);
    const paths = this.index.pathsFrom(unit.side, unit.unitType, unit.zone);
    let best: { zone: ZoneId; cost: number } | null = null;
    for (const zone of candidates) {
      const route = paths.get(zone);
      if (!route) continue;
      if (
        best === null ||
        route.cost < best.cost ||
        (route.cost === best.cost &&
          compareStrings(
            this.index.tieKey(unit.side, zone),
            this.index.tieKey(unit.side, best.zone),
          ) < 0)
      ) {
        best = { zone, cost: route.cost };
      }
    }
    return best ? best.zone : null;
  }

  private segmentTicks(unitType: UnitTypeId, from: ZoneId, to: ZoneId): number {
    const link = this.index.neighbors(from).find((neighbor) => neighbor.zone === to);
    if (!link) throw new Error(`${from} 與 ${to} 不相鄰`);
    return this.index.unitMoveTicks(unitType, link.moveTicks);
  }

  private populationUsed(side: Side): number {
    return populationUsed(this.snapshot(), side);
  }

  // ─── 2. 排產 ────────────────────────────────────────────────

  /** 讓佇列第一筆從現在開始計時（下單、取消或前一筆完成時）。 */
  private startHead(side: Side): void {
    const queue = this.sides[side].queue;
    const head = queue[0];
    if (head && head.completesAtTick === null) {
      queue[0] = {
        ...head,
        completesAtTick: this.tick + this.index.unit(head.unitType).buildTicks,
      };
    }
  }

  private produce(): void {
    for (const sideId of SIDE_ORDER) {
      const queue = this.sides[sideId].queue;
      for (;;) {
        const head = queue[0];
        if (!head || head.completesAtTick === null || head.completesAtTick > this.tick) break;
        queue.shift();
        this.spawn(sideId, head.unitType);
        this.startHead(sideId);
      }
    }
  }

  private spawn(side: Side, unitType: UnitTypeId): void {
    const def = this.index.unit(unitType);
    const zone = this.index.spawnZone(side);
    const entityId = this.nextEntityId as EntityId;
    this.nextEntityId += 1;
    this.units.push({
      entityId,
      side,
      unitType: def.id,
      zone,
      hpTenths: def.hpTenths,
      order: 'idle',
      movement: null,
    });
    this.emit('unitSpawned', { entityId, side, unitType: def.id, zone });
  }

  // ─── 3. 移動 ────────────────────────────────────────────────

  private move(): void {
    this.units = this.units.map((unit) => {
      const movement = unit.movement;
      const to = movement?.path[0];
      if (!movement || to === undefined || movement.arrivesAtTick > this.tick) return unit;
      this.emit('unitMoved', {
        entityId: unit.entityId,
        side: unit.side,
        from: unit.zone,
        to,
        cause: movement.cause,
      });
      const rest = movement.path.slice(1);
      const next = rest[0];
      if (next === undefined) return { ...unit, zone: to, order: 'idle', movement: null };
      return {
        ...unit,
        zone: to,
        movement: {
          ...movement,
          path: rest,
          arrivesAtTick: this.tick + this.segmentTicks(unit.unitType, to, next),
        },
      };
    });
  }

  // ─── 4. 交戰 ────────────────────────────────────────────────

  private fight(): void {
    const unitDamage = new Map<EntityId, number>();
    const structureDamage = new Map<StructureId, number>();
    for (const attacker of this.units) {
      const def = this.index.unit(attacker.unitType);
      const target = this.pickUnitTarget(attacker, def);
      if (target) {
        const amount = this.damage(def, target.unitType);
        unitDamage.set(target.entityId, (unitDamage.get(target.entityId) ?? 0) + amount);
        continue;
      }
      const structure = this.pickStructureTarget(attacker, def);
      if (structure) {
        const amount = this.damage(def, structure.structureType);
        structureDamage.set(
          structure.structureId,
          (structureDamage.get(structure.structureId) ?? 0) + amount,
        );
      }
    }

    // 同時扣血：全部攻擊者選完目標才套用，同 tick 互殺成立。
    const survivors: UnitState[] = [];
    for (const unit of this.units) {
      const hpTenths = unit.hpTenths - (unitDamage.get(unit.entityId) ?? 0);
      if (hpTenths > 0) {
        survivors.push(hpTenths === unit.hpTenths ? unit : { ...unit, hpTenths });
        continue;
      }
      this.emit('unitDestroyed', {
        entityId: unit.entityId,
        side: unit.side,
        unitType: unit.unitType,
        zone: unit.zone,
        killerSide: opponent(unit.side),
      });
    }
    this.units = survivors;

    this.structures = this.structures.map((structure) => {
      const amount = structureDamage.get(structure.structureId) ?? 0;
      if (amount === 0) return structure;
      const hpTenths = Math.max(0, structure.hpTenths - amount);
      const type = this.index.structureType(structure.structureType);
      const attackerSide = opponent(structure.side);
      if (type.role === 'hq') {
        this.emit('hqDamaged', {
          structureId: structure.structureId,
          side: structure.side,
          attackerSide,
          damageTenths: structure.hpTenths - hpTenths,
          remainingHpTenths: hpTenths,
        });
      } else if (hpTenths === 0) {
        // 已摧毀的建築不再是目標，所以首次摧毀獎勵只會發一次。
        this.sides[attackerSide].supply += type.firstDestroyBonusSupply;
        this.emit('outpostDestroyed', {
          structureId: structure.structureId,
          side: structure.side,
          attackerSide,
          bonusSupply: type.firstDestroyBonusSupply,
        });
      }
      return { ...structure, hpTenths };
    });
  }

  /** 射程內的敵方單位，依「克制優先 → 最低 HP → 最小 entityId」取第一個。 */
  private pickUnitTarget(attacker: UnitState, def: UnitDef): UnitState | null {
    let best: UnitState | null = null;
    for (const enemy of this.units) {
      if (enemy.side === attacker.side || !this.inRange(attacker, def, enemy)) continue;
      if (
        best === null ||
        compareTargets(
          { counter: counters(def, enemy.unitType), hp: enemy.hpTenths, id: enemy.entityId },
          { counter: counters(def, best.unitType), hp: best.hpTenths, id: best.entityId },
        ) < 0
      ) {
        best = enemy;
      }
    }
    return best;
  }

  private inRange(attacker: UnitState, def: UnitDef, enemy: UnitState): boolean {
    if (enemy.zone === attacker.zone) return true;
    return (
      def.attackRange === 'sameAndAdjacentConfirmed' &&
      this.index.isAdjacent(attacker.zone, enemy.zone) &&
      (typeof this.visibility === 'function'
        ? this.visibility(this.snapshot())
        : this.visibility
      ).isConfirmed(attacker.side, enemy.entityId)
    );
  }

  /**
   * 射程內沒有敵方單位時才打建築（§4.2）。建築位置是公開的地圖資訊，
   * 對火砲一律視為已確認，所以火砲也打相鄰區的建築，不經過 Visibility。
   */
  private pickStructureTarget(attacker: UnitState, def: UnitDef): StructureState | null {
    let best: StructureState | null = null;
    for (const structure of this.structures) {
      if (structure.side === attacker.side || structure.hpTenths <= 0) continue;
      const inRange =
        structure.zone === attacker.zone ||
        (def.attackRange === 'sameAndAdjacentConfirmed' &&
          this.index.isAdjacent(attacker.zone, structure.zone));
      if (!inRange) continue;
      if (
        best === null ||
        compareTargets(
          {
            counter: counters(def, structure.structureType),
            hp: structure.hpTenths,
            id: structure.structureId,
          },
          { counter: counters(def, best.structureType), hp: best.hpTenths, id: best.structureId },
        ) < 0
      ) {
        best = structure;
      }
    }
    return best;
  }

  /** 一次交戰結算的傷害：每秒傷害 × 結算間隔，乘上克制倍率；先乘後除、無條件捨去。 */
  private damage(def: UnitDef, targetType: string): number {
    const counter = def.counters.find((entry) => entry.targets.includes(targetType));
    const num = counter ? counter.multiplier.num : 1;
    const den = counter ? counter.multiplier.den : 1;
    return Math.floor(
      (def.damagePerSecondTenths * this.rules.combatIntervalTicks * num) /
        (this.rules.ticksPerSecond * den),
    );
  }

  // ─── 5. 補給節點 ────────────────────────────────────────────

  /** 區內只有單一方的作戰單位（不含移動中）持續 nodeCaptureTicks 即易手（§3）。 */
  private capture(): void {
    this.nodes = this.nodes.map((node) => {
      const present = new Set<Side>();
      for (const unit of this.units) {
        if (unit.zone === node.zone && unit.movement === null) present.add(unit.side);
      }
      if (present.size === 0) return node.capture ? { ...node, capture: null } : node;
      if (present.size > 1) return node; // 雙方同在：進度凍結
      const [side] = present;
      if (side === undefined || side === node.owner) {
        return node.capture ? { ...node, capture: null } : node;
      }
      const progressTicks = (node.capture?.side === side ? node.capture.progressTicks : 0) + 1;
      if (progressTicks < this.rules.nodeCaptureTicks) {
        return { ...node, capture: { side, progressTicks } };
      }
      this.emit('nodeCaptured', {
        nodeId: node.nodeId,
        zone: node.zone,
        side,
        previousOwner: node.owner,
      });
      return { ...node, owner: side, capture: null };
    });
  }

  // ─── 6. 收入 ────────────────────────────────────────────────

  private payIncome(): void {
    const { base, perControlledNode } = this.rules.income;
    for (const side of SIDE_ORDER) {
      const controlled = this.nodes.filter((node) => node.owner === side).length;
      this.sides[side].supply += base + perControlledNode * controlled;
    }
  }

  // ─── 7. 終局 ────────────────────────────────────────────────

  private checkEnd(): void {
    const hq = { A: { hp: 0, max: 0, alive: true }, B: { hp: 0, max: 0, alive: true } };
    for (const structure of this.structures) {
      const type = this.index.structureType(structure.structureType);
      if (type.role !== 'hq') continue;
      const entry = hq[structure.side];
      entry.hp += structure.hpTenths;
      entry.max += type.hpTenths;
      if (structure.hpTenths <= 0) entry.alive = false;
    }
    let result: Omit<WorldOutcome, 'endedAtTick'> | null = null;
    if (!hq.A.alive && !hq.B.alive) {
      result = { winner: null, reason: 'bothHqDestroyed' };
    } else if (!hq.A.alive || !hq.B.alive) {
      result = { winner: hq.A.alive ? 'A' : 'B', reason: 'hqDestroyed' };
    } else if (this.tick >= this.rules.maxMatchTicks) {
      // 超時三層判定：HQ 血量百分比（以交叉相乘精確比較）→ 控制節點數 → 平局。
      const ratio = hq.A.hp * hq.B.max - hq.B.hp * hq.A.max;
      const nodes =
        this.nodes.filter((node) => node.owner === 'A').length -
        this.nodes.filter((node) => node.owner === 'B').length;
      if (ratio !== 0) result = { winner: ratio > 0 ? 'A' : 'B', reason: 'timeoutHqHp' };
      else if (nodes !== 0) result = { winner: nodes > 0 ? 'A' : 'B', reason: 'timeoutNodes' };
      else result = { winner: null, reason: 'timeoutDraw' };
    }
    if (!result) return;
    this.outcome = { ...result, endedAtTick: this.tick };
    this.emit('matchEnded', result);
  }
}

// ─── 共用小工具 ─────────────────────────────────────────────────

function isSide(value: unknown): value is Side {
  return value === 'A' || value === 'B';
}

function compareCommands(a: Command, b: Command): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  if (a.side !== b.side) return compareStrings(a.side, b.side);
  return a.seq - b.seq;
}

function commandRecord(command: Command): CommandRecord {
  return {
    side: command.side,
    seq: command.seq,
    commandId: command.commandId,
    command: { kind: command.kind, payload: command.payload },
  } as CommandRecord;
}

function counters(def: UnitDef, targetType: string): boolean {
  return def.counters.some((entry) => entry.targets.includes(targetType));
}

interface TargetKey {
  readonly counter: boolean;
  readonly hp: number;
  readonly id: number | string;
}

/** 克制優先 → 最低 HP → 最小 ID。 */
function compareTargets(a: TargetKey, b: TargetKey): number {
  if (a.counter !== b.counter) return a.counter ? -1 : 1;
  if (a.hp !== b.hp) return a.hp - b.hp;
  if (typeof a.id === 'number' && typeof b.id === 'number') return a.id - b.id;
  return compareStrings(String(a.id), String(b.id));
}
