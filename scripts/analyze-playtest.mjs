// @ts-check
// CP1-07：試玩指標分析腳本。讀事件紀錄 JSON（cp1-intel-greybox §4.6 的事件流），
// 依 §5 CP1-07 的配對規則算出三項指標：
// - 情報影響部署：玩家方每次 contactAppeared（非自己放的）或 scanResolved 後 20 秒內，
//   玩家首次 commandAccepted（kind＝move，目標區為該區或其相鄰區）即配對一次；每個情報事件最多配對一次。
//   這是訪談的交叉檢查，不是因果證明。
// - 欺敵有效：AI 方的 contactAppeared（isDecoy＝true、decoyOwnerSide＝玩家）後 20 秒內，
//   AI 的 commandAccepted（kind＝move，目標為該區或其相鄰區）即算一次；AI 的掃描不算。
//   沒使用假接觸的局不計入分母；分母為 0 記 NOT MEASURED。
// - 局長：matchEnded 的 tick ÷ 600（＝ticksPerSecond × 60）。
//
// 「之後」以事件流順序判定（事件 id 較大），所以同一 tick 內、在情報事件之前套用的指令不算。
// 地圖相鄰關係與 ticksPerSecond 讀 packages/content 的資料表，程式中不寫死地圖。
//
// 用法：npm run analyze:playtest -- [--player A|B] [--json] [--map <地圖.json>] [--rules <rules.json>] <事件紀錄.json>…
// 事件紀錄可以是事件陣列，或 CP1-06 結算頁下載的物件（含 events，玩家方取 viewSide 或 playerSide）。
// 事件紀錄的 rulesVersion 與目前 packages/content 不同時，在 stderr 印警告，照常分析。

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INTEL_WINDOW_SECONDS = 20;
export const NOT_MEASURED = 'NOT MEASURED';
/**
 * 分析腳本支援的前端匯出格式版本（apps/web/src/export.ts 的 schemaVersion）。
 * 2 只多了 replay（指令序列，給 npm run replay:playtest 用）；分析只讀 events，兩版結果相同。
 */
export const SUPPORTED_EXPORT_SCHEMAS = Object.freeze([1, 2]);

const DEFAULT_MAP = fileURLToPath(
  new URL('../packages/content/data/maps/crossroads-6.json', import.meta.url),
);
const DEFAULT_RULES = fileURLToPath(
  new URL('../packages/content/data/rules.json', import.meta.url),
);

/** @typedef {'A' | 'B'} Side */
/**
 * 分析只用到事件的這幾個欄位；完整型別見 packages/sim/src/contracts.ts 的 GameEvent。
 * @typedef {{ tick: number, id: number, kind: string, payload: Record<string, unknown> }} EventLike
 */
/**
 * analyzeMatch 的輸入：GameEvent[] 或 parseEventLog 的結果都可以。
 * @typedef {{ readonly tick: number, readonly id: number, readonly kind: string, readonly payload: object }} EventInput
 */
/** @typedef {ReadonlyMap<string, ReadonlySet<string>>} Adjacency */
/**
 * @typedef {object} AnalyzeOptions
 * @property {Side} playerSide 真人玩家這一方；另一方是 AI。
 * @property {Adjacency} adjacency 區域相鄰表（buildAdjacency）。
 * @property {number} ticksPerSecond
 */
/**
 * @typedef {object} Pair
 * @property {number} intelEventId 情報事件（或 AI 看到的假接觸事件）的事件 id。
 * @property {string} intelKind
 * @property {string} zone 情報事件所在區。
 * @property {number} commandEventId 配對到的 commandAccepted 事件 id。
 * @property {string} moveTo move 指令的目標區。
 * @property {number} delayTicks
 */
/**
 * @typedef {object} MatchAnalysis
 * @property {Side} playerSide
 * @property {Side} aiSide
 * @property {{ intelEvents: number, matched: number, atLeastOnce: boolean, pairs: Pair[] }} intelInfluence
 * @property {{ decoysPlaced: number, decoyContactsSeenByAi: number, lured: number,
 *   atLeastOnce: boolean | null, status: 'MEASURED' | 'NOT MEASURED', pairs: Pair[] }} decoyEffect
 * @property {{ endTick: number, minutes: number } | null} matchLength
 */
/**
 * @typedef {object} Summary
 * @property {number} matches
 * @property {{ matchesWithPair: number, rate: number | null }} intelInfluence
 * @property {{ denominator: number, numerator: number, rate: number | 'NOT MEASURED' }} decoyEffect
 * @property {{ measured: number, medianMinutes: number | 'NOT MEASURED' }} matchLength
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is Side}
 */
function isSide(value) {
  return value === 'A' || value === 'B';
}

/**
 * @param {Side} side
 * @returns {Side}
 */
function opponent(side) {
  return side === 'A' ? 'B' : 'A';
}

/**
 * 由地圖資料表（packages/content map.schema.json 格式）建立雙向相鄰表。
 * @param {unknown} map
 * @returns {Adjacency}
 */
export function buildAdjacency(map) {
  if (!isRecord(map) || !Array.isArray(map['zones']) || !Array.isArray(map['links'])) {
    throw new Error('地圖格式錯誤：需要 zones 與 links 陣列');
  }
  /** @type {Map<string, Set<string>>} */
  const adjacency = new Map();
  for (const zone of map['zones']) {
    if (!isRecord(zone) || typeof zone['id'] !== 'string')
      throw new Error('地圖格式錯誤：zone 缺 id');
    adjacency.set(zone['id'], new Set());
  }
  for (const link of map['links']) {
    if (!isRecord(link) || typeof link['from'] !== 'string' || typeof link['to'] !== 'string') {
      throw new Error('地圖格式錯誤：link 缺 from／to');
    }
    const from = adjacency.get(link['from']);
    const to = adjacency.get(link['to']);
    if (!from || !to)
      throw new Error(`地圖格式錯誤：link 引用不存在的區（${link['from']}↔${link['to']}）`);
    from.add(link['to']);
    to.add(link['from']);
  }
  return adjacency;
}

/**
 * @typedef {object} EventLog
 * @property {EventLike[]} events
 * @property {Side | null} playerSide
 * @property {string | null} rulesVersion
 * @property {number | null} schemaVersion 前端匯出格式版本（apps/web/src/export.ts）。
 * @property {number | null} seed
 * @property {number | null} exportedAtTick
 */

/**
 * 物件欄位若存在就必須是安全整數；不存在回傳 null。
 * @param {Record<string, unknown>} data
 * @param {string} key
 * @returns {number | null}
 */
function optionalInteger(data, key) {
  const value = data[key];
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value)) {
    throw new Error(`事件紀錄的 ${key} 不是整數：${JSON.stringify(value)}`);
  }
  return /** @type {number} */ (value);
}

/**
 * 讀進來的 JSON 轉成事件陣列，並取出檔案內記錄的玩家方、rulesVersion、seed 等欄位。
 * 前端匯出格式見 apps/web/src/export.ts（schemaVersion、rulesVersion、viewSide、seed、
 * exportedAtTick、outcome、events；schemaVersion 2 另有 replay）；分析只用 events 與玩家方，
 * 其餘欄位原樣帶進報告。
 * @param {unknown} data
 * @returns {EventLog}
 */
export function parseEventLog(data) {
  /** @type {unknown} */
  let events = data;
  /** @type {Side | null} */
  let playerSide = null;
  /** @type {string | null} */
  let rulesVersion = null;
  /** @type {number | null} */
  let schemaVersion = null;
  /** @type {number | null} */
  let seed = null;
  /** @type {number | null} */
  let exportedAtTick = null;
  if (isRecord(data)) {
    events = data['events'];
    const side = data['playerSide'] ?? data['viewSide'];
    if (side !== undefined) {
      if (!isSide(side)) throw new Error(`事件紀錄的玩家方不是 A 或 B：${JSON.stringify(side)}`);
      playerSide = side;
    }
    if (typeof data['rulesVersion'] === 'string') rulesVersion = data['rulesVersion'];
    schemaVersion = optionalInteger(data, 'schemaVersion');
    if (schemaVersion !== null && !SUPPORTED_EXPORT_SCHEMAS.includes(schemaVersion)) {
      throw new Error(
        `事件紀錄的 schemaVersion ${schemaVersion} 不支援（分析腳本支援 ${SUPPORTED_EXPORT_SCHEMAS.join('、')}）`,
      );
    }
    seed = optionalInteger(data, 'seed');
    exportedAtTick = optionalInteger(data, 'exportedAtTick');
  }
  if (!Array.isArray(events)) {
    throw new Error('事件紀錄格式錯誤：需要事件陣列，或含 events 陣列的物件');
  }
  /** @type {EventLike[]} */
  const parsed = [];
  let previousId = -1;
  for (const [index, event] of events.entries()) {
    if (
      !isRecord(event) ||
      !Number.isSafeInteger(event['tick']) ||
      !Number.isSafeInteger(event['id']) ||
      typeof event['kind'] !== 'string' ||
      !isRecord(event['payload'])
    ) {
      throw new Error(`事件紀錄格式錯誤：第 ${index} 筆不是 { tick, id, kind, payload }`);
    }
    const id = /** @type {number} */ (event['id']);
    if (id <= previousId) {
      throw new Error(`事件紀錄格式錯誤：事件 id 必須遞增（第 ${index} 筆 id=${id}）`);
    }
    previousId = id;
    parsed.push({
      tick: /** @type {number} */ (event['tick']),
      id,
      kind: event['kind'],
      payload: event['payload'],
    });
  }
  return { events: parsed, playerSide, rulesVersion, schemaVersion, seed, exportedAtTick };
}

/**
 * 事件紀錄的 rulesVersion 與目前內容資料不同時回傳警告文字（不中斷分析）；相同或檔案沒記錄時回傳 null。
 * @param {string} file
 * @param {string | null} logRulesVersion
 * @param {unknown} contentRulesVersion
 * @returns {string | null}
 */
export function rulesVersionWarning(file, logRulesVersion, contentRulesVersion) {
  if (logRulesVersion === null || logRulesVersion === contentRulesVersion) return null;
  return `警告：${file} 的 rulesVersion（${logRulesVersion}）與目前內容資料（${String(contentRulesVersion)}）不同，相鄰關係與 tick 換算可能不符；仍照目前內容資料分析`;
}

/**
 * commandAccepted 若是指定方的 move，回傳目標區；否則 null。
 * @param {EventLike} event
 * @param {Side} side
 * @returns {string | null}
 */
function acceptedMoveZone(event, side) {
  if (event.kind !== 'commandAccepted' || event.payload['side'] !== side) return null;
  const command = event.payload['command'];
  if (!isRecord(command) || command['kind'] !== 'move' || !isRecord(command['payload'])) {
    return null;
  }
  const zone = command['payload']['zone'];
  return typeof zone === 'string' ? zone : null;
}

/**
 * 對每個觸發事件找「之後 windowTicks 內、該方第一個目標為該區或相鄰區的 move」。
 * @param {readonly EventLike[]} events
 * @param {readonly EventLike[]} triggers
 * @param {Side} moverSide
 * @param {Adjacency} adjacency
 * @param {number} windowTicks
 * @returns {Pair[]}
 */
function pairWithMoves(events, triggers, moverSide, adjacency, windowTicks) {
  /** @type {Pair[]} */
  const pairs = [];
  for (const trigger of triggers) {
    const zone = /** @type {string} */ (trigger.payload['zone']);
    const near = adjacency.get(zone);
    for (const event of events) {
      if (event.id <= trigger.id) continue;
      if (event.tick - trigger.tick > windowTicks) break;
      const moveTo = acceptedMoveZone(event, moverSide);
      if (moveTo !== null && (moveTo === zone || near?.has(moveTo) === true)) {
        pairs.push({
          intelEventId: trigger.id,
          intelKind: trigger.kind,
          zone,
          commandEventId: event.id,
          moveTo,
          delayTicks: event.tick - trigger.tick,
        });
        break;
      }
    }
  }
  return pairs;
}

/**
 * 分析一局的事件流。
 * @param {readonly EventInput[]} events
 * @param {AnalyzeOptions} options
 * @returns {MatchAnalysis}
 */
export function analyzeMatch(events, options) {
  const { playerSide, adjacency, ticksPerSecond } = options;
  const aiSide = opponent(playerSide);
  const windowTicks = INTEL_WINDOW_SECONDS * ticksPerSecond;
  const ordered = /** @type {EventLike[]} */ ([...events]).sort((a, b) => a.id - b.id);

  // 情報影響部署：玩家看到的接觸（排除自己放的假接觸）與玩家的掃描結果。
  const intelTriggers = ordered.filter(
    (event) =>
      (event.kind === 'contactAppeared' &&
        event.payload['viewerSide'] === playerSide &&
        !(event.payload['isDecoy'] === true && event.payload['decoyOwnerSide'] === playerSide) &&
        typeof event.payload['zone'] === 'string') ||
      (event.kind === 'scanResolved' &&
        event.payload['side'] === playerSide &&
        typeof event.payload['zone'] === 'string'),
  );
  const intelPairs = pairWithMoves(ordered, intelTriggers, playerSide, adjacency, windowTicks);

  // 欺敵有效：AI 看到玩家放的假接觸。
  const decoyTriggers = ordered.filter(
    (event) =>
      event.kind === 'contactAppeared' &&
      event.payload['viewerSide'] === aiSide &&
      event.payload['isDecoy'] === true &&
      event.payload['decoyOwnerSide'] === playerSide &&
      typeof event.payload['zone'] === 'string',
  );
  const decoyPairs = pairWithMoves(ordered, decoyTriggers, aiSide, adjacency, windowTicks);
  const decoysPlaced = ordered.filter(
    (event) => event.kind === 'decoyPlaced' && event.payload['side'] === playerSide,
  ).length;
  const usedDecoy = decoysPlaced > 0 || decoyTriggers.length > 0;

  const ended = ordered.find((event) => event.kind === 'matchEnded');
  const ticksPerMinute = ticksPerSecond * 60;

  return {
    playerSide,
    aiSide,
    intelInfluence: {
      intelEvents: intelTriggers.length,
      matched: intelPairs.length,
      atLeastOnce: intelPairs.length > 0,
      pairs: intelPairs,
    },
    decoyEffect: {
      decoysPlaced,
      decoyContactsSeenByAi: decoyTriggers.length,
      lured: decoyPairs.length,
      atLeastOnce: usedDecoy ? decoyPairs.length > 0 : null,
      status: usedDecoy ? 'MEASURED' : NOT_MEASURED,
      pairs: decoyPairs,
    },
    matchLength: ended ? { endTick: ended.tick, minutes: ended.tick / ticksPerMinute } : null,
  };
}

/**
 * @param {readonly number[]} values
 * @returns {number}
 */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = /** @type {number} */ (sorted[mid]);
  if (sorted.length % 2 === 1) return upper;
  const lower = /** @type {number} */ (sorted[mid - 1]);
  return (lower + upper) / 2;
}

/**
 * 多局彙總（以「局」為單位；§6 gate 以「人」計的換算見試玩紀錄表）。
 * @param {readonly MatchAnalysis[]} matches
 * @returns {Summary}
 */
export function summarize(matches) {
  const withPair = matches.filter((match) => match.intelInfluence.atLeastOnce).length;
  const measuredDecoy = matches.filter((match) => match.decoyEffect.status === 'MEASURED');
  const lured = measuredDecoy.filter((match) => match.decoyEffect.atLeastOnce === true).length;
  const lengths = matches.flatMap((match) =>
    match.matchLength ? [match.matchLength.minutes] : [],
  );
  return {
    matches: matches.length,
    intelInfluence: {
      matchesWithPair: withPair,
      rate: matches.length > 0 ? withPair / matches.length : null,
    },
    decoyEffect: {
      denominator: measuredDecoy.length,
      numerator: lured,
      rate: measuredDecoy.length > 0 ? lured / measuredDecoy.length : NOT_MEASURED,
    },
    matchLength: {
      measured: lengths.length,
      medianMinutes: lengths.length > 0 ? median(lengths) : NOT_MEASURED,
    },
  };
}

/**
 * @param {number} value
 * @returns {string}
 */
function percent(value) {
  return `${Math.round(value * 100)}%`;
}

/**
 * @param {{ file: string, rulesVersion: string | null, seed?: number | null, exportedAtTick?: number | null, analysis: MatchAnalysis }[]} results
 * @param {Summary} summary
 * @returns {string}
 */
export function formatReport(results, summary) {
  /** @type {string[]} */
  const lines = [];
  for (const { file, rulesVersion, seed, exportedAtTick, analysis } of results) {
    const intel = analysis.intelInfluence;
    const decoy = analysis.decoyEffect;
    const extras = [
      seed === null || seed === undefined ? null : `seed ${seed}`,
      exportedAtTick === null || exportedAtTick === undefined
        ? null
        : `匯出於 tick ${exportedAtTick}`,
    ].filter((part) => part !== null);
    lines.push(
      `${file}（玩家 ${analysis.playerSide}，AI ${analysis.aiSide}，rulesVersion ${rulesVersion ?? '未記錄'}${extras.map((part) => `，${part}`).join('')}）`,
    );
    lines.push(
      `  情報影響部署：情報事件 ${intel.intelEvents} 筆，配對 ${intel.matched} 筆（至少一次：${intel.atLeastOnce ? '是' : '否'}）`,
    );
    lines.push(
      decoy.status === NOT_MEASURED
        ? `  欺敵有效：${NOT_MEASURED}（玩家沒有使用假接觸）`
        : `  欺敵有效：玩家放了 ${decoy.decoysPlaced} 個假接觸，AI 看到 ${decoy.decoyContactsSeenByAi} 筆，被調動 ${decoy.lured} 筆（至少一次：${decoy.atLeastOnce ? '是' : '否'}）`,
    );
    lines.push(
      analysis.matchLength
        ? `  局長：${analysis.matchLength.minutes.toFixed(2)} 分鐘（tick ${analysis.matchLength.endTick}）`
        : `  局長：${NOT_MEASURED}（事件紀錄沒有 matchEnded）`,
    );
  }
  lines.push(`彙總（${summary.matches} 局）`);
  lines.push(
    `  情報影響部署：至少一次配對的局 ${summary.intelInfluence.matchesWithPair}/${summary.matches}` +
      (summary.intelInfluence.rate === null ? '' : `（${percent(summary.intelInfluence.rate)}）`),
  );
  const decoyRate = summary.decoyEffect.rate;
  lines.push(
    typeof decoyRate === 'number'
      ? `  欺敵有效：至少一次調動 AI 的局 ${summary.decoyEffect.numerator}/${summary.decoyEffect.denominator}（${percent(decoyRate)}）`
      : `  欺敵有效：${NOT_MEASURED}（沒有使用假接觸的局）`,
  );
  const medianMinutes = summary.matchLength.medianMinutes;
  lines.push(
    typeof medianMinutes === 'number'
      ? `  局長中位數：${medianMinutes.toFixed(2)} 分鐘（${summary.matchLength.measured} 局）`
      : `  局長中位數：${NOT_MEASURED}`,
  );
  return lines.join('\n');
}

/**
 * @param {string} path
 * @returns {unknown}
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * @param {readonly string[]} argv
 * @returns {{ files: string[], player: Side | null, json: boolean, map: string, rules: string }}
 */
export function parseArgs(argv) {
  /** @type {string[]} */
  const files = [];
  /** @type {Side | null} */
  let player = null;
  let json = false;
  let map = DEFAULT_MAP;
  let rules = DEFAULT_RULES;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} 需要一個值`);
      i += 1;
      return value;
    };
    if (arg === '--json') json = true;
    else if (arg === '--player') {
      const value = next();
      if (!isSide(value)) throw new Error(`--player 只能是 A 或 B：${value}`);
      player = value;
    } else if (arg === '--map') map = next();
    else if (arg === '--rules') rules = next();
    else if (arg?.startsWith('--')) throw new Error(`不認得的選項：${arg}`);
    else if (arg !== undefined) files.push(arg);
  }
  return { files, player, json, map, rules };
}

/**
 * @param {readonly string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  const args = parseArgs(argv);
  if (args.files.length === 0) {
    console.error(
      '用法：npm run analyze:playtest -- [--player A|B] [--json] [--map <地圖.json>] [--rules <rules.json>] <事件紀錄.json>…',
    );
    return 2;
  }
  const adjacency = buildAdjacency(readJson(args.map));
  const rules = readJson(args.rules);
  const ticksPerSecond = isRecord(rules) ? rules['ticksPerSecond'] : undefined;
  if (typeof ticksPerSecond !== 'number' || !(ticksPerSecond > 0)) {
    throw new Error('rules 缺 ticksPerSecond');
  }
  const contentRulesVersion = isRecord(rules) ? rules['rulesVersion'] : undefined;
  const results = args.files.map((file) => {
    const log = parseEventLog(readJson(file));
    const playerSide = args.player ?? log.playerSide;
    if (!playerSide) {
      throw new Error(`${file}：事件紀錄沒有記錄玩家方，請加 --player A 或 --player B`);
    }
    const warning = rulesVersionWarning(basename(file), log.rulesVersion, contentRulesVersion);
    if (warning !== null) console.error(warning);
    return {
      file: basename(file),
      rulesVersion: log.rulesVersion,
      schemaVersion: log.schemaVersion,
      seed: log.seed,
      exportedAtTick: log.exportedAtTick,
      analysis: analyzeMatch(log.events, { playerSide, adjacency, ticksPerSecond }),
    };
  });
  const summary = summarize(results.map((result) => result.analysis));
  console.log(
    args.json
      ? JSON.stringify({ matches: results, summary }, null, 2)
      : formatReport(results, summary),
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(
      `analyze:playtest 失敗：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
