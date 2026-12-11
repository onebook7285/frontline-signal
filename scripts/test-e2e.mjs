/// <reference lib="dom" />
// @ts-check
/* global document, getComputedStyle */
// CP1-06：以 headless Chromium 對 packages/sim 的真資料 GameLoop＋B 方 AI 跑完整灰盒 smoke。
// 流程：開局 → 生產 → 下令 → 暫停／繼續 → 打完一局 → 結算 → 下載事件 JSON → 分析腳本解析。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { analyzeMatch, buildAdjacency, parseEventLog } from './analyze-playtest.mjs';

/** @typedef {import('playwright').Browser} Browser */
/** @typedef {import('playwright').Page} Page */
/** @typedef {import('playwright').Locator} Locator */
/** @typedef {{ position?: { x: number; y: number } }} TapOptions */
/**
 * @typedef {object} Scenario
 * @property {string} name
 * @property {{ width: number; height: number }} viewport
 * @property {boolean} hasTouch
 * @property {boolean} isMobile
 */

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(rootDir, 'apps/web/dist');
const outputDir = join(rootDir, 'test-results');
const mapData = JSON.parse(
  readFileSync(join(rootDir, 'packages/content/data/maps/crossroads-6.json'), 'utf8'),
);
const rulesData = JSON.parse(
  readFileSync(join(rootDir, 'packages/content/data/rules.json'), 'utf8'),
);
const EXPECTED_ZONES = mapData.zones.length;
const TICKS_PER_SECOND = rulesData.ticksPerSecond;
const RULES_VERSION = rulesData.rulesVersion;
/** e2e 加速倍率；只影響前端 tick 排程，不改模擬規則。 */
const SPEED = 10;
const adjacency = buildAdjacency(mapData);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
]);

async function serveDist() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname) === '/' ? '/index.html' : url.pathname;
    const filePath = resolve(distDir, `.${pathname}`);
    if (!filePath.startsWith(distDir + sep)) {
      response.writeHead(403).end('forbidden');
      return;
    }
    try {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error('not a file');
      response.writeHead(200, {
        'content-type': MIME.get(extname(filePath)) ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      createReadStream(filePath).pipe(response);
    } catch {
      response.writeHead(404).end('not found');
    }
  });
  /** @type {Promise<void>} */
  const listening = new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  await listening;
  const address = server.address();
  assert.ok(address && typeof address === 'object', '靜態伺服器沒有取得 port');
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

/**
 * @param {Page} page
 * @param {Locator} locator
 * @param {boolean} hasTouch
 * @param {TapOptions} [options]
 */
async function tapLocator(page, locator, hasTouch, options) {
  if (hasTouch) {
    await locator.tap(options);
  } else {
    await locator.click(options);
  }
}

/**
 * @param {Page} page
 * @param {string} selector
 * @param {boolean} hasTouch
 * @param {TapOptions} [options]
 */
async function tap(page, selector, hasTouch, options) {
  const locator = page.locator(selector).first();
  await tapLocator(page, locator, hasTouch, options);
}

/**
 * 等待某個 data-* 屬性變成指定值；以 Node 端輪詢，避免在瀏覽器 callback 內處理型別。
 * @param {Page} page
 * @param {string} selector
 * @param {string} name camelCase 的 dataset 名稱
 * @param {string} value
 */
async function waitForDataset(page, selector, name, value, timeout = 5000) {
  const attribute = `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const current = await page.locator(selector).first().getAttribute(attribute);
    if (current === value) return;
    await page.waitForTimeout(25);
  }
  throw new Error(`等待 ${selector} 的 ${name}=${value} 逾時`);
}

/** @param {Page} page */
async function commandCount(page) {
  return Number(await page.locator('#status').getAttribute('data-command-count'));
}

/** @param {Page} page */
async function waitForSelection(page) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = Number(await page.locator('#status').getAttribute('data-selected-count'));
    if (value > 0) return value;
    await page.waitForTimeout(25);
  }
  throw new Error('等待選取單位逾時');
}

/**
 * @param {Page} page
 * @param {string} label
 */
async function assertTouchTargets(page, label) {
  // 一次 evaluate 內同步量測，避免重繪讓 locator 在兩次呼叫之間失效。
  const targets = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button, [data-touch-target]'))
      .filter((element) => {
        const style = getComputedStyle(element);
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          element.getClientRects().length > 0
        );
      })
      .map((element) => {
        const box = element.getBoundingClientRect();
        const text = (element.getAttribute('aria-label') ?? element.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40);
        return { label: text || element.tagName, width: box.width, height: box.height };
      }),
  );
  assert.ok(targets.length > 0, `${label}：找不到任何觸控目標`);
  targets.forEach((target, index) => {
    assert.ok(
      target.width >= 44,
      `${label}：第 ${index + 1} 個觸控目標「${target.label}」寬度 ${target.width.toFixed(1)}px < 44px`,
    );
    assert.ok(
      target.height >= 44,
      `${label}：第 ${index + 1} 個觸控目標「${target.label}」高度 ${target.height.toFixed(1)}px < 44px`,
    );
  });
  return targets.length;
}

/**
 * @param {Browser} browser
 * @param {string} baseUrl
 * @param {Scenario} scenario
 */
async function runScenario(browser, baseUrl, scenario) {
  const context = await browser.newContext({
    viewport: scenario.viewport,
    hasTouch: scenario.hasTouch,
    isMobile: scenario.isMobile,
    deviceScaleFactor: scenario.hasTouch ? 2 : 1,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.goto(`${baseUrl}?speed=${SPEED}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.board');

  assert.match(await page.title(), /Frontline Signal/);
  assert.equal(
    await page.locator('.zone[data-zone-id]').count(),
    EXPECTED_ZONES,
    `${scenario.name}：區域數量應與 content map 一致`,
  );
  assert.equal(await page.locator('[data-token="own"]').count(), 0);
  const initialTargets = await assertTouchTargets(page, `${scenario.name} 開局`);

  // 開局沒有單位；先生產步兵，等 packages/sim 真的把它生出來。
  await tap(page, '[data-action="produce"]', scenario.hasTouch);
  assert.ok(await page.locator('#production').isVisible());
  await assertTouchTargets(page, `${scenario.name} 生產面板`);
  await tap(page, '[data-produce-unit="infantry"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'produce');
  assert.equal(await commandCount(page), 1, `${scenario.name}：produce 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'produce', 3000);
  assert.equal(
    await page.locator('#status').getAttribute('data-last-feedback'),
    'accepted',
    `${scenario.name}：produce 沒有被模擬核心接受`,
  );

  const ownToken = page.locator('[data-token="own"]').first();
  await page.waitForSelector('[data-token="own"]', { timeout: 20000 });
  const tokenZone = await ownToken.getAttribute('data-zone-id');
  assert.ok(tokenZone, `${scenario.name}：我方單位沒有所在區`);
  assert.equal(await page.locator('[data-token="own"]').count(), 1);

  await tapLocator(page, ownToken, scenario.hasTouch);
  const selectedUnits = await waitForSelection(page);
  assert.ok(selectedUnits > 0, `${scenario.name}：點選棋子後沒有選取單位`);
  await assertTouchTargets(page, `${scenario.name} 選取後`);

  const zones = page.locator('.zone[data-zone-id]');
  let targetIndex = -1;
  for (let index = 0; index < EXPECTED_ZONES; index += 1) {
    const zoneId = await zones.nth(index).getAttribute('data-zone-id');
    if (zoneId !== tokenZone) {
      targetIndex = index;
      break;
    }
  }
  assert.ok(targetIndex >= 0, `${scenario.name}：找不到可移動的目標區`);

  // 拖曳／捲動不應被當成點擊（避免觸控滑動時誤下 move）
  const zoneBox = await zones.nth(targetIndex).boundingBox();
  assert.ok(zoneBox, `${scenario.name}：目標區沒有 bounding box`);
  await page.mouse.move(zoneBox.x + 20, zoneBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(zoneBox.x + 80, zoneBox.y + 40, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(await commandCount(page), 1, `${scenario.name}：拖曳被誤判為下令`);
  assert.equal(
    Number(await page.locator('#status').getAttribute('data-selected-count')),
    selectedUnits,
    `${scenario.name}：拖曳改變了選取`,
  );

  // 移動、固守、撤回、掃描、假接觸
  await tapLocator(page, zones.nth(targetIndex), scenario.hasTouch, {
    position: { x: 8, y: 8 },
  });
  await waitForDataset(page, '#status', 'lastCommand', 'move');
  assert.equal(await commandCount(page), 2, `${scenario.name}：move 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'move', 3000);
  assert.equal(
    await page.locator('#status').getAttribute('data-last-feedback'),
    'accepted',
    `${scenario.name}：move 沒有被模擬核心接受`,
  );
  await waitForDataset(page, '[data-token="own"]', 'moving', 'true', 3000);

  await tap(page, '[data-action="hold"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'hold');
  assert.equal(await commandCount(page), 3, `${scenario.name}：hold 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'hold', 3000);
  await waitForDataset(page, '[data-token="own"]', 'moving', 'false', 3000);

  await tap(page, '[data-action="retreat"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'retreat');
  assert.equal(await commandCount(page), 4, `${scenario.name}：retreat 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'retreat', 3000);

  await tap(page, '[data-action="scan"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'scan');
  await tapLocator(page, zones.nth(1), scenario.hasTouch, { position: { x: 8, y: 8 } });
  await waitForDataset(page, '#status', 'lastCommand', 'scan');
  assert.equal(await commandCount(page), 5, `${scenario.name}：scan 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'scan', 3000);

  await tap(page, '[data-action="decoy"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'decoy');
  const seenZone = page.locator('.zone[data-seen="true"]').first();
  assert.ok((await seenZone.count()) > 0, `${scenario.name}：沒有可放誘餌的曾見區`);
  await tapLocator(page, seenZone, scenario.hasTouch, { position: { x: 8, y: 8 } });
  await waitForDataset(page, '#status', 'lastCommand', 'decoy');
  assert.equal(await commandCount(page), 6, `${scenario.name}：decoy 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'decoy', 3000);

  // 暫停：tick 凍結；暫停中送出的指令在恢復後由模擬核心接受。
  await tap(page, '[data-action="pause"]', scenario.hasTouch);
  await waitForDataset(page, '.app-shell', 'sessionState', 'paused');
  const pausedTick = Number(await page.locator('[data-field="tick"]').textContent());
  await page.waitForTimeout(500);
  assert.equal(
    Number(await page.locator('[data-field="tick"]').textContent()),
    pausedTick,
    `${scenario.name}：暫停時 tick 仍在推進`,
  );
  await assertTouchTargets(page, `${scenario.name} 暫停橫幅`);

  await tap(page, '[data-action="hold"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'hold');
  const pausedCommandTick = Number(
    await page.locator('#status').getAttribute('data-last-command-tick'),
  );
  assert.equal(pausedCommandTick, pausedTick + 1, `${scenario.name}：暫停中的指令 tick 不正確`);
  assert.equal(await commandCount(page), 7, `${scenario.name}：暫停中的指令沒有送出`);

  await tap(page, '[data-action="pause"]', scenario.hasTouch);
  await waitForDataset(page, '.app-shell', 'sessionState', 'running');
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'hold', 3000);
  await page.waitForTimeout(500);
  assert.ok(
    Number(await page.locator('[data-field="tick"]').textContent()) > pausedTick,
    `${scenario.name}：繼續後 tick 沒有恢復`,
  );

  // 背景自動暫停
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitForDataset(page, '.app-shell', 'sessionState', 'paused');
  assert.equal(await page.locator('.app-shell').getAttribute('data-pause-reason'), 'background');
  assert.ok(await page.locator('#pause-banner').isVisible());
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator('.app-shell').getAttribute('data-session-state'),
    'paused',
    `${scenario.name}：背景自動暫停後自行恢復了`,
  );
  await tap(page, '[data-action="resume-from-banner"]', scenario.hasTouch);
  await waitForDataset(page, '.app-shell', 'sessionState', 'running');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  // 讓 AI 打完；結算頁必須自己出現。
  await mkdir(outputDir, { recursive: true });
  await page.screenshot({
    path: join(outputDir, `cp1-06-${scenario.name}-board.png`),
    fullPage: true,
  });
  await page.waitForSelector('[data-settlement]', { timeout: 120000 });
  assert.match(
    (await page.locator('#settlement').getAttribute('data-outcome')) ?? '',
    /^(A|B|draw)$/,
  );
  assert.match((await page.locator('.settlement-title').textContent()) ?? '', /^(勝利|敗北|平局)$/);
  assert.equal(await page.locator('[data-stat-row]').count(), 5); // 4 兵種 + 合計
  await assertTouchTargets(page, `${scenario.name} 結算`);
  await page.screenshot({
    path: join(outputDir, `cp1-06-${scenario.name}-settlement.png`),
    fullPage: true,
  });

  // 下載事件 JSON，確認分析腳本可讀。
  const downloadPromise = page.waitForEvent('download');
  await tap(page, '[data-action="download-events"]', scenario.hasTouch);
  const download = await downloadPromise;
  const downloadPath = await download.path();
  assert.ok(downloadPath, `${scenario.name}：下載沒有取得檔案`);
  /** @type {{ rulesVersion: string, viewSide: string, outcome: { winner: string | null } | null, events: { kind: string, payload: { side?: string } }[] }} */
  const payload = JSON.parse(await readFile(downloadPath, 'utf8'));
  assert.equal(payload.rulesVersion, RULES_VERSION);
  assert.equal(payload.viewSide, 'A');
  assert.ok(payload.events.length > 0, `${scenario.name}：事件 JSON 是空的`);
  assert.ok(payload.events.some((event) => event.kind === 'matchEnded'));
  assert.ok(
    payload.events.some((event) => event.kind === 'commandAccepted' && event.payload.side === 'B'),
    `${scenario.name}：事件 JSON 沒有 B 方 AI 指令`,
  );
  assert.ok(
    payload.events.some((event) => event.kind === 'unitSpawned' && event.payload.side === 'B'),
    `${scenario.name}：事件 JSON 沒有 B 方單位`,
  );

  const parsed = parseEventLog(payload);
  assert.equal(parsed.playerSide, 'A');
  assert.equal(parsed.rulesVersion, RULES_VERSION);
  assert.equal(parsed.events.length, payload.events.length);
  const analysis = analyzeMatch(parsed.events, {
    playerSide: 'A',
    adjacency,
    ticksPerSecond: TICKS_PER_SECOND,
  });
  assert.ok(analysis.matchLength, `${scenario.name}：分析腳本沒有讀到局長`);
  if (!analysis.matchLength) throw new Error(`${scenario.name}：分析腳本沒有讀到局長`);
  assert.ok(analysis.matchLength.minutes > 0);

  assert.deepEqual(errors, [], `${scenario.name}：瀏覽器有錯誤`);
  await context.close();

  return { initialTargets, outcome: payload.outcome?.winner ?? 'draw' };
}

async function main() {
  console.log('test:e2e：建置 web，啟動 headless Chromium（真資料 GameLoop＋AI）。');
  execFileSync('npm', ['run', 'build'], { cwd: rootDir, stdio: 'inherit' });

  const { server, url } = await serveDist();
  const browser = await chromium.launch({ headless: true });
  try {
    /** @type {Scenario[]} */
    const scenarios = [
      {
        name: 'desktop-chromium',
        viewport: { width: 1280, height: 900 },
        hasTouch: false,
        isMobile: false,
      },
      {
        name: 'touch-768',
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        isMobile: true,
      },
    ];
    for (const scenario of scenarios) {
      const result = await runScenario(browser, url, scenario);
      console.log(
        `test:e2e：${scenario.name} 通過（開局觸控目標 ${result.initialTargets}；結果 ${result.outcome}；截圖在 test-results/）。`,
      );
    }
    console.log(
      `test:e2e：全部通過（${EXPECTED_ZONES} 區；真資料＋AI 開局→下令→暫停→繼續→結算→下載）。`,
    );
  } finally {
    await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
