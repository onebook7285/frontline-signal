import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  COMMAND_KINDS,
  GAME_EVENT_KINDS,
  type Command,
  type CommandKind,
  type ContactId,
  type EntityId,
  type GameEvent,
  type GameEventKind,
  type IntelMarkerId,
  type Opponent,
  type OwnUnitView,
  type PlayerView,
  type Side,
} from './contracts';
import { mockFinishedPlayerView, mockPlayerView } from './mocks/player-view';

// ─── 型別工具：找出一個型別裡所有能放 EntityId<Enemy> 的欄位 ─────────

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

/** 展開物件與陣列，取得所有葉節點型別（帶品牌的 ID 視為葉節點）。 */
type Leaves<T> = T extends Primitive
  ? T
  : T extends readonly (infer Item)[]
    ? Leaves<Item>
    : T extends object
      ? { [K in keyof T]-?: Leaves<T[K]> }[keyof T]
      : T;

/** 葉節點能不能放敵方 EntityId；一般的 number 欄位（tick、HP 等）不算，unknown／any 算。 */
type IsEnemyIdSlot<Leaf, Enemy extends Side> = [EntityId<Enemy>] extends [Leaf]
  ? [NonNullable<Leaf>] extends [number]
    ? number extends NonNullable<Leaf>
      ? false
      : true
    : true
  : false;

type AcceptsEnemyEntityId<T, Enemy extends Side> = true extends (
  Leaves<T> extends infer Leaf ? (Leaf extends unknown ? IsEnemyIdSlot<Leaf, Enemy> : never) : never
)
  ? true
  : false;

type AcceptsEntityIdOf<T, S extends Side> = AcceptsEnemyEntityId<T, S>;

describe('PlayerView 情報隔離（型別）', () => {
  it('PlayerView<S> 沒有任何欄位能放敵方真實 entityId', () => {
    expectTypeOf<AcceptsEnemyEntityId<PlayerView<'A'>, Opponent<'A'>>>().toEqualTypeOf<false>();
    expectTypeOf<AcceptsEnemyEntityId<PlayerView<'B'>, Opponent<'B'>>>().toEqualTypeOf<false>();
  });

  it('只有自己的單位帶 entityId', () => {
    expectTypeOf<AcceptsEntityIdOf<PlayerView<'A'>, 'A'>>().toEqualTypeOf<true>();
    expectTypeOf<
      AcceptsEntityIdOf<Omit<PlayerView<'A'>, 'ownUnits' | 'productionQueue'>, 'A'>
    >().toEqualTypeOf<false>();
  });

  it('檢查工具本身會抓到洩漏：不帶方別的 EntityId、unknown 欄位都算', () => {
    type LeakyById = { enemies: readonly { entityId: EntityId }[] };
    type LeakyByUnknown = { debug: unknown };
    type LeakyNested = { a: { b: readonly (readonly EntityId<'B'>[])[] } | null };
    expectTypeOf<AcceptsEnemyEntityId<LeakyById, 'B'>>().toEqualTypeOf<true>();
    expectTypeOf<AcceptsEnemyEntityId<LeakyByUnknown, 'B'>>().toEqualTypeOf<true>();
    expectTypeOf<AcceptsEnemyEntityId<LeakyNested, 'B'>>().toEqualTypeOf<true>();
    expectTypeOf<
      AcceptsEnemyEntityId<{ hp: number; tick: number | null; id: string }, 'B'>
    >().toEqualTypeOf<false>();
  });

  it('不同方、不同用途的 ID 不能互換', () => {
    expectTypeOf<EntityId<'B'>>().not.toExtend<EntityId<'A'>>();
    expectTypeOf<ContactId<'B'>>().not.toExtend<ContactId<'A'>>();
    expectTypeOf<IntelMarkerId<'A'>>().not.toExtend<ContactId<'A'>>();
    expectTypeOf<number>().not.toExtend<EntityId<'A'>>();
    expectTypeOf<EntityId<'A'>>().toExtend<EntityId>();
  });

  it('編譯器拒絕把敵方 entityId 放進 PlayerView', () => {
    const enemyId = 3 as EntityId<'B'>;
    const own: OwnUnitView<'A'> = {
      // @ts-expect-error 敵方的 EntityId 不能當成自己的單位
      entityId: enemyId,
      unitType: 'infantry',
      zone: 'mid-l',
      hpTenths: 1000,
      maxHpTenths: 1000,
      order: 'idle',
      movement: null,
    };
    const view: PlayerView<'A'> = {
      ...mockPlayerView,
      enemyUnits: [
        {
          markerId: 'm1' as IntelMarkerId<'A'>,
          unitType: 'armor',
          zone: 'mid-l',
          hpPercent: 100,
          // @ts-expect-error 已確認敵軍沒有 entityId 欄位
          entityId: enemyId,
        },
      ],
    };
    expect(own.zone).toBe('mid-l');
    expect(view.enemyUnits).toHaveLength(1);
  });
});

describe('指令與事件契約', () => {
  it('COMMAND_KINDS 與 Command 的 kind 完全一致', () => {
    expectTypeOf<(typeof COMMAND_KINDS)[number]>().toEqualTypeOf<CommandKind>();
    expectTypeOf<Command['kind']>().toEqualTypeOf<CommandKind>();
    expect(new Set(COMMAND_KINDS).size).toBe(COMMAND_KINDS.length);
  });

  it('GAME_EVENT_KINDS 與 GameEvent 的 kind 完全一致', () => {
    expectTypeOf<(typeof GAME_EVENT_KINDS)[number]>().toEqualTypeOf<GameEventKind>();
    expectTypeOf<GameEvent['kind']>().toEqualTypeOf<GameEventKind>();
    expect(new Set(GAME_EVENT_KINDS).size).toBe(GAME_EVENT_KINDS.length);
  });

  it('一方的指令只能引用自己的單位', () => {
    const own = 1 as EntityId<'A'>;
    const enemy = 2 as EntityId<'B'>;
    const ok: Command = {
      tick: 10,
      side: 'A',
      seq: 0,
      commandId: 'A-0' as Command['commandId'],
      kind: 'move',
      payload: { entityIds: [own], zone: 'mid-l' },
    };
    // @ts-expect-error A 方的指令不能帶 B 方的 entityId
    const bad: Command = {
      tick: 10,
      side: 'A',
      seq: 1,
      commandId: 'A-1' as Command['commandId'],
      kind: 'hold',
      payload: { entityIds: [enemy] },
    };
    expect([ok.kind, bad.kind]).toEqual(['move', 'hold']);
  });

  it('commandAccepted 帶原指令的 kind 與 payload，可依 kind 收窄', () => {
    const event: GameEvent<'commandAccepted'> = {
      tick: 10,
      id: 0,
      kind: 'commandAccepted',
      payload: {
        side: 'A',
        seq: 0,
        commandId: 'A-0' as Command['commandId'],
        command: { kind: 'scan', payload: { zone: 'mid-r' } },
      },
    };
    const { command } = event.payload;
    expect(command.kind === 'scan' ? command.payload.zone : null).toBe('mid-r');
  });
});

describe('mock PlayerView', () => {
  /** 走訪整個物件，回傳所有出現 entityId 欄位的路徑。 */
  function entityIdPaths(value: unknown, path = ''): string[] {
    if (Array.isArray(value))
      return value.flatMap((item, index) => entityIdPaths(item, `${path}/${index}`));
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, child]) => [
      ...(key === 'entityId' ? [`${path}/${key}`] : []),
      ...entityIdPaths(child, `${path}/${key}`),
    ]);
  }

  it.each<[string, PlayerView<'A'>]>([
    ['進行中', mockPlayerView],
    ['終局', mockFinishedPlayerView],
  ])('%s：entityId 只出現在 ownUnits', (_name, view) => {
    const paths = entityIdPaths(view);
    expect(paths.length).toBe(view.ownUnits.length);
    for (const path of paths) expect(path).toMatch(/^\/ownUnits\/\d+\/entityId$/);
  });

  it('進行中沒有 outcome，終局才揭露假接觸紀錄', () => {
    expect(mockPlayerView.outcome).toBeNull();
    expect(mockFinishedPlayerView.outcome?.decoyRecords.length).toBeGreaterThan(0);
  });

  it('情報標記 ID 不等於任何實體 ID', () => {
    const entityIds = new Set(mockPlayerView.ownUnits.map((unit) => String(unit.entityId)));
    const markerIds = [
      ...mockPlayerView.enemyUnits.map((enemy) => enemy.markerId),
      ...mockPlayerView.lastKnown.map((marker) => marker.markerId),
      ...mockPlayerView.contacts.map((contact) => contact.contactId),
    ];
    for (const id of markerIds) expect(entityIds.has(id)).toBe(false);
  });
});
