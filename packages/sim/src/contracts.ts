// 模擬核心的介面契約（cp1-intel-greybox §4.3、§4.4、§4.6；docs/agent-plan.md 第 03 節）。
// 本檔只有型別與常數，不含規則邏輯；CP1-03／04 依這些契約實作 step、buildPlayerView 與 Visibility。
//
// 情報隔離（AGENTS.md 不變式 3）在型別層的做法：
// - 實體 ID 帶有所屬方的品牌：EntityId<'A'> 不能放進要求 EntityId<'B'> 的欄位，反之亦然。
// - PlayerView<S> 只有 ownUnits 帶 EntityId<S>；敵方相關欄位一律用該觀察方自己的
//   IntelMarkerId／ContactId，這些 ID 由情報層另行配發，不得等於或推導出真實 entityId。
// - contracts.test.ts 以型別測試證明 PlayerView<S> 沒有任何欄位能放 EntityId<Opponent<S>>。

export type Side = 'A' | 'B';
export type Opponent<S extends Side> = S extends 'A' ? 'B' : 'A';

export const SIDES = ['A', 'B'] as const satisfies readonly Side[];

declare const entitySide: unique symbol;
declare const contactViewer: unique symbol;
declare const markerViewer: unique symbol;
declare const orderOwner: unique symbol;
declare const decoyOwner: unique symbol;
declare const commandIdBrand: unique symbol;

/** 模擬內的單位實體 ID，帶有所屬方。只有模擬核心與事件流會用到敵方的 EntityId。 */
export type EntityId<S extends Side = Side> = number & { readonly [entitySide]: S };

/** 接觸群 ID：每個觀察方各自配發，消失後再出現就換新（§4.3）。 */
export type ContactId<Viewer extends Side = Side> = string & { readonly [contactViewer]: Viewer };

/** 已確認敵軍與最後已知位置標記的 ID：每個觀察方各自配發，不得等於或推導出真實 entityId。 */
export type IntelMarkerId<Viewer extends Side = Side> = string & {
  readonly [markerViewer]: Viewer;
};

/** 生產訂單 ID，帶有下單方。 */
export type OrderId<S extends Side = Side> = number & { readonly [orderOwner]: S };

/** 假接觸 ID（放置方視角），帶有放置方。 */
export type DecoyId<S extends Side = Side> = number & { readonly [decoyOwner]: S };

/** 指令 ID，由送出指令的一方產生，事件以它回指原指令。 */
export type CommandId = string & { readonly [commandIdBrand]: true };

/** 內容資料的 ID（packages/content）。地圖與兵種是公開資訊，不需要隔離。 */
export type ZoneId = string;
export type UnitTypeId = string;
export type StructureId = string;
export type StructureTypeId = string;
export type SupplyNodeId = string;
/** 接觸群規模（packages/content intel.json 的 contactSizes，CP1 為 small／medium／large）。 */
export type ContactSizeId = string;

// ─── 指令（§4.4） ───────────────────────────────────────────────

export type CommandBody<S extends Side = Side> =
  | { readonly kind: 'move'; readonly payload: MoveCommandPayload<S> }
  | { readonly kind: 'hold'; readonly payload: UnitsCommandPayload<S> }
  | { readonly kind: 'retreat'; readonly payload: UnitsCommandPayload<S> }
  | { readonly kind: 'produce'; readonly payload: { readonly unitType: UnitTypeId } }
  | { readonly kind: 'cancel'; readonly payload: { readonly orderId: OrderId<S> } }
  | { readonly kind: 'scan'; readonly payload: { readonly zone: ZoneId } }
  | { readonly kind: 'decoy'; readonly payload: { readonly zone: ZoneId } };

export interface UnitsCommandPayload<S extends Side = Side> {
  readonly entityIds: readonly EntityId<S>[];
}

export interface MoveCommandPayload<S extends Side = Side> extends UnitsCommandPayload<S> {
  readonly zone: ZoneId;
}

export type CommandKind = CommandBody['kind'];

export const COMMAND_KINDS = [
  'move',
  'hold',
  'retreat',
  'produce',
  'cancel',
  'scan',
  'decoy',
] as const satisfies readonly CommandKind[];

interface CommandHeader<S extends Side> {
  /** 生效的 tick；每 tick 開頭依 (tick, side, seq) 穩定排序後套用。 */
  readonly tick: number;
  readonly side: S;
  /** 該方指令序號；重複的 seq 會被拒絕。 */
  readonly seq: number;
  readonly commandId: CommandId;
}

/**
 * 進入模擬指令佇列的遊戲指令。Command 等於 Command<'A'> | Command<'B'>，
 * 一方的指令只能引用自己的單位與訂單。
 */
export type Command<S extends Side = Side> = S extends Side
  ? CommandHeader<S> & CommandBody<S>
  : never;

/** 單機的暫停／恢復：由前端遊戲迴圈處理，不進入模擬指令佇列、不推進 tick（§4.4）。 */
export type LoopControl = { readonly kind: 'pause' } | { readonly kind: 'resume' };

/** commandRejected 的原因；CP1-03／04 實作時可依需要增補。 */
export type CommandRejectReason =
  | 'matchEnded'
  | 'duplicateSeq'
  | 'invalidPayload'
  | 'unknownEntity'
  | 'notOwnEntity'
  | 'unknownZone'
  | 'unknownUnitType'
  | 'unknownOrder'
  | 'insufficientSupply'
  | 'populationCap'
  | 'queueFull'
  | 'onCooldown'
  | 'decoyLimit'
  | 'zoneNeverSeen'
  /** 指令的 tick 不是這次 step 處理的 tick。 */
  | 'wrongTick'
  /** 掃描與假接觸由 CP1-04 實作；在那之前一律拒絕。 */
  | 'notImplemented';

// ─── 事件（§4.6） ───────────────────────────────────────────────

export type MatchEndReason =
  'hqDestroyed' | 'bothHqDestroyed' | 'timeoutHqHp' | 'timeoutNodes' | 'timeoutDraw';

export type CommandRecord<S extends Side = Side> = S extends Side
  ? {
      readonly side: S;
      readonly seq: number;
      readonly commandId: CommandId;
      /** 原指令的 kind 與 payload（目標區、兵種等）。 */
      readonly command: CommandBody<S>;
    }
  : never;

export type ContactEventPayload<Viewer extends Side = Side> = Viewer extends Side
  ? {
      readonly viewerSide: Viewer;
      readonly contactId: ContactId<Viewer>;
      readonly zone: ZoneId;
      readonly size: ContactSizeId;
      /** 僅供事後分析；對局中 UI 與 AI 不得讀事件流。 */
      readonly isDecoy: boolean;
      /** 僅供事後分析；真實接觸為 null。 */
      readonly decoyOwnerSide: Side | null;
    }
  : never;

export type DecoyEventPayload<S extends Side = Side> = S extends Side
  ? {
      /** 放置方。 */
      readonly side: S;
      readonly decoyId: DecoyId<S>;
      /** 對手畫面上的接觸 ID。 */
      readonly contactId: ContactId<Opponent<S>>;
      readonly zone: ZoneId;
    }
  : never;

export interface GameEventPayloads {
  readonly commandAccepted: CommandRecord;
  readonly commandRejected: CommandRecord & { readonly reason: CommandRejectReason };
  readonly unitSpawned: {
    readonly entityId: EntityId;
    readonly side: Side;
    readonly unitType: UnitTypeId;
    readonly zone: ZoneId;
  };
  readonly unitDestroyed: {
    readonly entityId: EntityId;
    readonly side: Side;
    readonly unitType: UnitTypeId;
    readonly zone: ZoneId;
    readonly killerSide: Side;
  };
  readonly unitMoved: {
    readonly entityId: EntityId;
    readonly side: Side;
    readonly from: ZoneId;
    readonly to: ZoneId;
    readonly cause: 'command' | 'retreat';
  };
  readonly nodeCaptured: {
    readonly nodeId: SupplyNodeId;
    readonly zone: ZoneId;
    /** 新的控制方。 */
    readonly side: Side;
    readonly previousOwner: Side | null;
  };
  readonly outpostDestroyed: {
    readonly structureId: StructureId;
    /** 前哨所屬方。 */
    readonly side: Side;
    readonly attackerSide: Side;
    /** 給攻方的一次性補給；同一座前哨只發一次。 */
    readonly bonusSupply: number;
  };
  readonly hqDamaged: {
    readonly structureId: StructureId;
    /** HQ 所屬方。 */
    readonly side: Side;
    readonly attackerSide: Side;
    readonly damageTenths: number;
    readonly remainingHpTenths: number;
  };
  readonly matchEnded: {
    /** null＝平局。 */
    readonly winner: Side | null;
    readonly reason: MatchEndReason;
  };
  readonly contactAppeared: ContactEventPayload;
  readonly contactCleared: ContactEventPayload;
  readonly scanStarted: {
    readonly side: Side;
    readonly zone: ZoneId;
    readonly endsAtTick: number;
  };
  readonly scanResolved: {
    readonly side: Side;
    readonly zone: ZoneId;
    readonly confirmedCount: number;
    readonly decoysExposed: number;
  };
  readonly decoyPlaced: DecoyEventPayload;
  readonly decoyExpired: DecoyEventPayload;
  readonly decoyExposed: DecoyEventPayload & { readonly exposedBySide: Side };
}

export type GameEventKind = keyof GameEventPayloads;

export const GAME_EVENT_KINDS = [
  'commandAccepted',
  'commandRejected',
  'unitSpawned',
  'unitDestroyed',
  'unitMoved',
  'nodeCaptured',
  'outpostDestroyed',
  'hqDamaged',
  'matchEnded',
  'contactAppeared',
  'contactCleared',
  'scanStarted',
  'scanResolved',
  'decoyPlaced',
  'decoyExpired',
  'decoyExposed',
] as const satisfies readonly GameEventKind[];

/** 事件流的一筆：tick 與流內序號 id，加上依 kind 區分的 payload。 */
export type GameEvent<K extends GameEventKind = GameEventKind> = K extends GameEventKind
  ? {
      readonly tick: number;
      /** 事件在事件流中的序號，從 0 起連續遞增。 */
      readonly id: number;
      readonly kind: K;
      readonly payload: GameEventPayloads[K];
    }
  : never;

/** 規格中的名稱是 `Event`；前端請以 GameEvent 匯入，避免和 DOM 的 Event 撞名。 */
export type { GameEvent as Event };

// ─── 可見性查詢（CP1-03 以替身測火砲射程，CP1-04 接上真實實作） ─────

export interface Visibility {
  /** entityId 對 viewer 而言是否為「已確認」（§4.3 優先 1）。 */
  isConfirmed(viewer: Side, entityId: EntityId): boolean;
}

// ─── 回放 ───────────────────────────────────────────────────────

/** 同 rulesVersion＋同 seed＋同指令序列 → 完全相同的事件流（AGENTS.md 不變式 2）。 */
export interface Replay {
  readonly rulesVersion: string;
  readonly seed: number;
  readonly commands: readonly Command[];
}

// ─── 單方視圖（§4.3）：UI 與 AI 只能讀這個 ──────────────────────

export interface PlayerView<S extends Side> {
  readonly rulesVersion: string;
  readonly tick: number;
  readonly side: S;
  readonly supply: number;
  readonly population: { readonly used: number; readonly cap: number };
  readonly productionQueue: readonly ProductionOrderView<S>[];
  readonly ownUnits: readonly OwnUnitView<S>[];
  /** 已確認的敵方單位（優先 1）。 */
  readonly enemyUnits: readonly ConfirmedEnemyView<S>[];
  /** 未確認接觸群，含對手放的假接觸（優先 2）。 */
  readonly contacts: readonly ContactView<S>[];
  /** 最後已知位置（優先 3）。 */
  readonly lastKnown: readonly LastKnownView<S>[];
  /** 自己放的假接觸。放置方不會得知是否被識破。 */
  readonly ownDecoys: readonly OwnDecoyView<S>[];
  /**
   * 己方曾見過的區（§4.3：假接觸只能放在這些區，否則 decoy 指令以 zoneNeverSeen 拒絕）。
   * 曾有己方單位或建築在場、在己方視野內或被己方掃描過的區都算；只增不減、不重複，順序不具意義。
   */
  readonly seenZones: readonly ZoneId[];
  readonly supplyNodes: readonly SupplyNodeView[];
  readonly structures: readonly StructureView[];
  readonly intel: IntelStatusView;
  /** 對局進行中為 null；終局後才揭露雙方假接觸紀錄。 */
  readonly outcome: MatchOutcomeView | null;
}

export interface ProductionOrderView<S extends Side> {
  readonly orderId: OrderId<S>;
  readonly unitType: UnitTypeId;
  /** 佇列第一筆才在生產，其餘為 null。 */
  readonly remainingTicks: number | null;
}

export interface OwnUnitView<S extends Side> {
  readonly entityId: EntityId<S>;
  readonly unitType: UnitTypeId;
  /** 所屬區；移動中的單位在抵達前仍屬於出發區。 */
  readonly zone: ZoneId;
  readonly hpTenths: number;
  readonly maxHpTenths: number;
  readonly order: 'idle' | 'hold' | 'move' | 'retreat';
  /** 移動中才有；停止時為 null。 */
  readonly movement: UnitMovementView | null;
}

export interface UnitMovementView {
  /** 這一段的下一個區。 */
  readonly nextZone: ZoneId;
  /** 最終目的地。 */
  readonly destination: ZoneId;
  readonly arrivesAtTick: number;
}

export interface ConfirmedEnemyView<S extends Side> {
  readonly markerId: IntelMarkerId<S>;
  readonly unitType: UnitTypeId;
  readonly zone: ZoneId;
  /** 0–100 的整數。 */
  readonly hpPercent: number;
}

export interface ContactView<S extends Side> {
  readonly contactId: ContactId<S>;
  readonly zone: ZoneId;
  readonly size: ContactSizeId;
  /** 只有掃描方會看到被識破的假接觸標示 'noEntity'，短暫後移除；其他情況為 null。 */
  readonly scanVerdict: 'noEntity' | null;
}

export interface LastKnownView<S extends Side> {
  readonly markerId: IntelMarkerId<S>;
  readonly zone: ZoneId;
  readonly lastSeenTick: number;
}

export interface OwnDecoyView<S extends Side> {
  readonly decoyId: DecoyId<S>;
  readonly zone: ZoneId;
  readonly placedAtTick: number;
  readonly expiresAtTick: number;
}

export interface SupplyNodeView {
  readonly nodeId: SupplyNodeId;
  readonly zone: ZoneId;
  readonly owner: Side | null;
  /**
   * 占領進度；沒有人在占領時為 null。
   * 對手的占領進度等於透露「該區只有對手的作戰單位」，所以只有該區此刻對觀察方可見時才提供，
   * 否則一律為 null（由 CP1-04 實作與測試）。
   */
  readonly capture: { readonly side: Side; readonly progressTicks: number } | null;
}

export interface StructureView {
  readonly structureId: StructureId;
  readonly structureType: StructureTypeId;
  readonly side: Side;
  readonly zone: ZoneId;
  /** 0–100 的整數；看不到的敵方建築為 null（何時可見由 CP1-04 決定）。 */
  readonly hpPercent: number | null;
}

export interface IntelStatusView {
  readonly scan: {
    readonly cooldownRemainingTicks: number;
    readonly active: readonly { readonly zone: ZoneId; readonly endsAtTick: number }[];
  };
  readonly decoy: {
    readonly cooldownRemainingTicks: number;
    readonly activeCount: number;
    readonly maxActive: number;
  };
}

export interface MatchOutcomeView {
  /** null＝平局。 */
  readonly winner: Side | null;
  readonly reason: MatchEndReason;
  readonly endedAtTick: number;
  /** 結算揭露：雙方完整的假接觸紀錄（§4.3）。 */
  readonly decoyRecords: readonly DecoyRecordView[];
}

export interface DecoyRecordView {
  readonly ownerSide: Side;
  readonly zone: ZoneId;
  readonly placedAtTick: number;
  readonly endedAtTick: number;
  /** 被對手掃描識破為 true。 */
  readonly exposed: boolean;
  /** 是否調動了對手；判定規則尚未定案時為 null。 */
  readonly luredOpponent: boolean | null;
}
