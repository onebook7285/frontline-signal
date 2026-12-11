// 內容資料的 TypeScript 型別，與 ../schema/*.schema.json 一一對應。
// 單位約定：時間以 tick（10 Hz）為單位；HP 與傷害以 1/10 點為單位；倍率以整數分數表示。

export type Side = 'A' | 'B';

/** 整數分數 num/den；套用時先乘後除、無條件捨去。 */
export interface Ratio {
  readonly num: number;
  readonly den: number;
}

interface Versioned {
  readonly schemaVersion: 1;
  readonly rulesVersion: string;
}

export interface RulesFile extends Versioned {
  readonly ticksPerSecond: number;
  readonly maxMatchTicks: number;
  readonly combatIntervalTicks: number;
  readonly startingSupply: number;
  readonly income: {
    readonly intervalTicks: number;
    readonly base: number;
    readonly perControlledNode: number;
  };
  readonly populationCap: number;
  readonly productionQueueLimit: number;
  readonly nodeCaptureTicks: number;
}

export type UnitVision = 'sameZone' | 'sameAndAdjacentZones';
export type UnitAttackRange = 'sameZone' | 'sameAndAdjacentConfirmed';

export interface UnitCounter {
  /** 兵種 ID 或建築類型 ID。 */
  readonly targets: readonly string[];
  readonly multiplier: Ratio;
}

export interface UnitDef {
  readonly id: string;
  readonly name: string;
  readonly cost: number;
  readonly buildTicks: number;
  readonly population: number;
  readonly hpTenths: number;
  readonly damagePerSecondTenths: number;
  readonly moveTimeMultiplier: Ratio;
  readonly vision: UnitVision;
  readonly attackRange: UnitAttackRange;
  readonly counters: readonly UnitCounter[];
}

export type StructureRole = 'hq' | 'outpost';

export interface StructureTypeDef {
  readonly id: string;
  readonly name: string;
  readonly role: StructureRole;
  readonly hpTenths: number;
  readonly firstDestroyBonusSupply: number;
}

export interface UnitsFile extends Versioned {
  readonly units: readonly UnitDef[];
  readonly structures: readonly StructureTypeDef[];
}

export interface LinkKindDef {
  readonly id: string;
  readonly name: string;
  readonly moveTicks: number;
}

export interface ZoneDef {
  readonly id: string;
  readonly name: string;
  /** 對稱對應區：A 方的局面換成 B 方時，這一區對應的區（對應兩次回到自己）。 */
  readonly mirror: string;
  readonly position: { readonly col: number; readonly row: number };
}

/** 雙向連通。 */
export interface LinkDef {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

export interface SupplyNodeDef {
  readonly id: string;
  readonly zone: string;
}

export interface MapStructureDef {
  readonly id: string;
  /** units.json 的建築類型 ID。 */
  readonly type: string;
  readonly side: Side;
  readonly zone: string;
}

export interface SpawnDef {
  readonly side: Side;
  readonly zone: string;
}

export interface MapFile extends Versioned {
  readonly id: string;
  readonly name: string;
  readonly linkKinds: readonly LinkKindDef[];
  readonly zones: readonly ZoneDef[];
  readonly links: readonly LinkDef[];
  readonly supplyNodes: readonly SupplyNodeDef[];
  readonly structures: readonly MapStructureDef[];
  readonly spawns: readonly SpawnDef[];
}

export interface ContactSizeDef {
  readonly id: string;
  readonly name: string;
  readonly minEntities: number;
  /** null＝無上限。 */
  readonly maxEntities: number | null;
}

export interface IntelFile extends Versioned {
  readonly contactSizes: readonly ContactSizeDef[];
  readonly lastKnownFadeTicks: number;
  readonly scan: {
    readonly cost: number;
    readonly cooldownTicks: number;
    readonly revealTicks: number;
    readonly exposedDecoyMarkerTicks: number;
  };
  readonly decoy: {
    readonly cost: number;
    readonly cooldownTicks: number;
    readonly maxActive: number;
    readonly lifetimeTicks: number;
    readonly displaySize: string;
  };
}

export interface AiFile extends Versioned {
  readonly decisionIntervalTicks: number;
  readonly contactSizeEstimates: readonly {
    readonly size: string;
    readonly infantryEquivalents: number;
  }[];
  readonly unitEquivalents: readonly {
    readonly unitType: string;
    readonly infantryEquivalents: Ratio;
  }[];
  readonly reinforcementMargin: number;
  readonly attack: {
    readonly minControlledNodes: number;
    readonly minInfantryEquivalents: number;
  };
  readonly decoyAttemptIntervalTicks: number;
  readonly productionWeights: readonly { readonly unitType: string; readonly weight: number }[];
}

/** 一套完整的規則內容（content.schema.json）。 */
export interface ContentBundle {
  readonly rules: RulesFile;
  readonly units: UnitsFile;
  readonly map: MapFile;
  readonly intel: IntelFile;
  readonly ai: AiFile;
}
