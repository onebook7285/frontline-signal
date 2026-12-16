/// <reference lib="dom" />
// @ts-check
/* global document, getComputedStyle, HTMLButtonElement, HTMLElement, MutationObserver, PointerEvent, innerHeight, innerWidth */
// CP1-06：以 headless Chromium 對 packages/sim 的真資料 GameLoop＋B 方 AI 跑完整灰盒 smoke。
// 流程：開局 → 生產 → 下令 → 暫停／繼續 → 打完一局 → 結算 → 下載事件 JSON → 分析腳本解析。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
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
 * @property {boolean} [recordEvidence]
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
async function selectedCount(page) {
  return Number(await page.locator('#status').getAttribute('data-selected-count'));
}

/** @param {Page} page */
async function waitForSelection(page) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = await selectedCount(page);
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
  if (scenario.recordEvidence) await mkdir(outputDir, { recursive: true });
  const context = await browser.newContext({
    viewport: scenario.viewport,
    hasTouch: scenario.hasTouch,
    isMobile: scenario.isMobile,
    deviceScaleFactor: scenario.hasTouch ? 2 : 1,
    acceptDownloads: true,
    ...(scenario.recordEvidence
      ? { recordVideo: { dir: outputDir, size: scenario.viewport } }
      : {}),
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

  // CP1-06b：開局自動顯示說明並暫停；按「開始」後才開始計時。
  await page.waitForSelector('#howto:not([hidden])');
  const howToTick = Number(await page.locator('[data-field="tick"]').textContent());
  await page.waitForTimeout(300);
  assert.equal(
    Number(await page.locator('[data-field="tick"]').textContent()),
    howToTick,
    `${scenario.name}：說明面板開啟時 tick 仍在推進`,
  );
  await tap(page, '[data-action="howto-close"]', scenario.hasTouch);
  await page.locator('#howto').waitFor({ state: 'hidden' });
  await waitForDataset(page, '.app-shell', 'sessionState', 'running');
  if (scenario.recordEvidence)
    await page.screenshot({ path: join(outputDir, 'wardesk-opening.png'), scale: 'css' });

  assert.match(await page.title(), /Frontline Signal/);
  assert.equal(
    await page.locator('.zone[data-zone-id]').count(),
    EXPECTED_ZONES,
    `${scenario.name}：區域數量應與 content map 一致`,
  );
  assert.equal(await page.locator('[data-token="own"]').count(), 0);
  const initialTargets = await assertTouchTargets(page, `${scenario.name} 開局`);

  // P2：從按鈕外拖入放開，不能觸發按鈕。
  const produceButton = page.locator('[data-action="produce"]');
  const produceBox = await produceButton.boundingBox();
  const boardBox = await page.locator('.board').boundingBox();
  assert.ok(produceBox, `${scenario.name}：生產按鈕沒有 bounding box`);
  assert.ok(boardBox, `${scenario.name}：棋盤沒有 bounding box`);
  await page.mouse.move(boardBox.x + 40, boardBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(produceBox.x + produceBox.width / 2, produceBox.y + produceBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(await commandCount(page), 0, `${scenario.name}：拖入按鈕誤觸指令`);
  assert.equal(
    await page.locator('#production').isVisible(),
    false,
    `${scenario.name}：拖入按鈕開啟了生產面板`,
  );

  // 反向：從按鈕內按下、拖出後放開，也不能觸發。
  const pauseDragButton = page.locator('[data-action="pause"]');
  const pauseDragBox = await pauseDragButton.boundingBox();
  assert.ok(pauseDragBox, `${scenario.name}：暫停按鈕沒有 bounding box`);
  await page.mouse.move(
    pauseDragBox.x + pauseDragBox.width / 2,
    pauseDragBox.y + pauseDragBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(boardBox.x + 40, boardBox.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('.app-shell').getAttribute('data-session-state'),
    'running',
    `${scenario.name}：拖出按鈕誤觸了暫停`,
  );

  // 觸控取消：pointercancel 後同一個 pointerup 不能觸發。
  await page.evaluate(() => {
    const button = document.querySelector('[data-action="pause"]');
    if (!(button instanceof HTMLButtonElement)) throw new Error('找不到暫停按鈕');
    const init = { bubbles: true, pointerId: 42, pointerType: 'touch' };
    button.dispatchEvent(new PointerEvent('pointerdown', init));
    button.dispatchEvent(new PointerEvent('pointercancel', init));
    button.dispatchEvent(new PointerEvent('pointerup', init));
  });
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('.app-shell').getAttribute('data-session-state'),
    'running',
    `${scenario.name}：pointercancel 後仍誤觸暫停`,
  );

  // 開局沒有單位；先生產兩個步兵，驗證同區同兵種可分別選取。
  for (const expectedCount of [1, 2]) {
    await tap(page, '[data-action="produce"]', scenario.hasTouch);
    assert.ok(await page.locator('#production').isVisible());
    if (expectedCount === 1) {
      await assertTouchTargets(page, `${scenario.name} 生產面板`);
      // 從生產選項外拖入放開，也不能下令。
      const infantryOption = page.locator('[data-produce-unit="infantry"]');
      const infantryBox = await infantryOption.boundingBox();
      assert.ok(infantryBox, `${scenario.name}：步兵選項沒有 bounding box`);
      await page.mouse.move(boardBox.x + 40, boardBox.y + 40);
      await page.mouse.down();
      await page.mouse.move(
        infantryBox.x + infantryBox.width / 2,
        infantryBox.y + infantryBox.height / 2,
        { steps: 8 },
      );
      await page.mouse.up();
      await page.waitForTimeout(100);
      assert.equal(await commandCount(page), 0, `${scenario.name}：拖入生產選項誤觸生產`);
      assert.ok(await page.locator('#production').isVisible());
    }
    await tap(page, '[data-produce-unit="infantry"]', scenario.hasTouch);
    await waitForDataset(page, '#status', 'lastCommand', 'produce');
    assert.equal(
      await commandCount(page),
      expectedCount,
      `${scenario.name}：第 ${expectedCount} 個 produce 指令沒有送出`,
    );
    await waitForDataset(page, '#status', 'lastFeedbackCommand', 'produce', 3000);
    assert.equal(
      await page.locator('#status').getAttribute('data-last-feedback'),
      'accepted',
      `${scenario.name}：produce 沒有被模擬核心接受`,
    );
  }

  await page.waitForSelector('[data-token="own"][data-count="2"]', { timeout: 20000 });
  const ownToken = page.locator('[data-token="own"]').first();
  const tokenZone = await ownToken.getAttribute('data-zone-id');
  const entityIds = ((await ownToken.getAttribute('data-entity-ids')) ?? '')
    .split(',')
    .filter(Boolean);
  assert.ok(tokenZone, `${scenario.name}：我方單位沒有所在區`);
  assert.equal(entityIds.length, 2, `${scenario.name}：同區同兵種沒有兩個單位`);

  const zones = page.locator('.zone[data-zone-id]');
  let targetIndex = -1;
  let secondTargetIndex = -1;
  for (let index = 0; index < EXPECTED_ZONES; index += 1) {
    const zoneId = await zones.nth(index).getAttribute('data-zone-id');
    if (zoneId !== tokenZone && targetIndex < 0) {
      targetIndex = index;
    } else if (zoneId !== tokenZone && index !== targetIndex) {
      secondTargetIndex = index;
      break;
    }
  }
  assert.ok(targetIndex >= 0, `${scenario.name}：找不到第一個目標區`);
  assert.ok(secondTargetIndex >= 0, `${scenario.name}：找不到第二個目標區`);
  const firstTargetZone = await zones.nth(targetIndex).getAttribute('data-zone-id');
  const secondTargetZone = await zones.nth(secondTargetIndex).getAttribute('data-zone-id');
  assert.ok(firstTargetZone && secondTargetZone);

  // 點群組棋子 → 單位名單；逐一選取並派往不同區。
  await tapLocator(page, ownToken, scenario.hasTouch);
  await page.waitForSelector('#unit-picker:not([hidden])');
  await assertTouchTargets(page, `${scenario.name} 單位名單`);
  assert.equal(await page.locator('#unit-picker [data-unit-id]').count(), 2);
  assert.equal(await selectedCount(page), entityIds.length);
  await mkdir(outputDir, { recursive: true });
  await page.screenshot({
    path: join(outputDir, `cp1-06-${scenario.name}-picker.png`),
  });

  await tap(page, `#unit-picker [data-unit-id="${entityIds[0]}"]`, scenario.hasTouch);
  await waitForSelection(page);
  assert.equal(await selectedCount(page), 1);
  await assertTouchTargets(page, `${scenario.name} 選取後`);

  // 拖曳／捲動不應被當成點擊（避免觸控滑動時誤下 move）
  const zoneBox = await zones.nth(targetIndex).boundingBox();
  assert.ok(zoneBox, `${scenario.name}：目標區沒有 bounding box`);
  await page.mouse.move(zoneBox.x + 20, zoneBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(zoneBox.x + 80, zoneBox.y + 40, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(await commandCount(page), 2, `${scenario.name}：拖曳被誤判為下令`);
  assert.equal(
    Number(await page.locator('#status').getAttribute('data-selected-count')),
    1,
    `${scenario.name}：拖曳改變了選取`,
  );

  if (scenario.recordEvidence) {
    await page.evaluate(() => {
      const board = document.querySelector('.board');
      if (!board) throw new Error('找不到地圖');
      let started = 0;
      board.addEventListener(
        'pointerup',
        () => {
          started = performance.now();
        },
        { capture: true, once: true },
      );
      const observer = new MutationObserver(() => {
        if (started && board.querySelector('.order-ack')) {
          document.body.setAttribute('data-order-feedback-ms', String(performance.now() - started));
          observer.disconnect();
        }
      });
      observer.observe(board, { childList: true, subtree: true });
    });
  }
  await tapLocator(page, zones.nth(targetIndex), scenario.hasTouch, {
    position: { x: 8, y: 8 },
  });
  if (scenario.recordEvidence) {
    await page.waitForFunction(() => document.body.hasAttribute('data-order-feedback-ms'));
    const feedbackMs = Number(await page.locator('body').getAttribute('data-order-feedback-ms'));
    assert.ok(feedbackMs < 100, `下令後視覺回饋逾時：${feedbackMs} ms`);
    console.log(`test:e2e：下令視覺回饋 ${feedbackMs.toFixed(1)} ms。`);
  }
  await waitForDataset(page, '#status', 'lastCommand', 'move');
  assert.equal(await commandCount(page), 3, `${scenario.name}：第一個 move 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'move', 3000);
  assert.equal(
    await page.locator('#status').getAttribute('data-last-feedback'),
    'accepted',
    `${scenario.name}：第一個 move 沒有被模擬核心接受`,
  );
  await page.waitForSelector('[data-token="own"][data-moving="true"]', { timeout: 3000 });
  if (scenario.recordEvidence) {
    const moving = page.locator('.moving-token').first();
    const before = await moving.getAttribute('transform');
    await page.waitForTimeout(180);
    const after = await moving.getAttribute('transform');
    assert.notEqual(after, before, '一般動態下移動棋子沒有沿道路前進');
    assert.ok((await page.locator('.unit-route').count()) > 0, '移動路段沒有路徑線');
  }
  if (scenario.recordEvidence)
    await page.screenshot({ path: join(outputDir, 'wardesk-movement.png'), scale: 'css' });

  // 第二個同兵種單位：若第一個還在同區，從名單單獨選取；若已離開，點單一棋子即可。
  const zoneToken = page.locator(`.zone[data-zone-id="${tokenZone}"] [data-token="own"]`).first();
  await tapLocator(page, zoneToken, scenario.hasTouch);
  if (await page.locator('#unit-picker').isVisible()) {
    await tap(page, `#unit-picker [data-unit-id="${entityIds[1]}"]`, scenario.hasTouch);
  }
  await waitForSelection(page);
  assert.equal(await selectedCount(page), 1);
  await tapLocator(page, zones.nth(secondTargetIndex), scenario.hasTouch, {
    position: { x: 8, y: 8 },
  });
  await waitForDataset(page, '#status', 'lastCommand', 'move');
  assert.equal(await commandCount(page), 4, `${scenario.name}：第二個 move 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'move', 3000);
  assert.equal(
    await page.locator('#status').getAttribute('data-last-feedback'),
    'accepted',
    `${scenario.name}：第二個 move 沒有被模擬核心接受`,
  );

  await tap(page, '[data-action="hold"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'hold');
  assert.equal(await commandCount(page), 5, `${scenario.name}：hold 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'hold', 3000);

  await tap(page, '[data-action="retreat"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'retreat');
  assert.equal(await commandCount(page), 6, `${scenario.name}：retreat 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'retreat', 3000);

  await tap(page, '[data-action="scan"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'scan');
  await tapLocator(page, zones.nth(1), scenario.hasTouch, { position: { x: 8, y: 8 } });
  await waitForDataset(page, '#status', 'lastCommand', 'scan');
  assert.equal(await commandCount(page), 7, `${scenario.name}：scan 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'scan', 3000);
  if (scenario.recordEvidence)
    await page.screenshot({ path: join(outputDir, 'wardesk-scan.png'), scale: 'css' });

  await tap(page, '[data-action="decoy"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'decoy');
  const seenZone = page.locator('.zone[data-seen="true"]').first();
  assert.ok((await seenZone.count()) > 0, `${scenario.name}：沒有可放誘餌的曾見區`);
  await tapLocator(page, seenZone, scenario.hasTouch, { position: { x: 8, y: 8 } });
  await waitForDataset(page, '#status', 'lastCommand', 'decoy');
  assert.equal(await commandCount(page), 8, `${scenario.name}：decoy 指令沒有送出`);
  await waitForDataset(page, '#status', 'lastFeedbackCommand', 'decoy', 3000);

  // 情報列表必須列出計數中的每一筆，不能因同區過多而消失。
  await tap(page, '[data-action="toggle-intel"]', scenario.hasTouch);
  await page.waitForSelector('#intel-panel:not([hidden])');
  const intelEntries = await page.locator('#intel-list [data-intel-entry]').count();
  const intelCount = Number.parseInt(
    (await page.locator('[data-field="intel-count"]').textContent()) ?? '0',
    10,
  );
  assert.equal(intelEntries, intelCount, `${scenario.name}：情報列表筆數與計數不一致`);
  await tap(page, '[data-action="close-intel"]', scenario.hasTouch);
  await page.locator('#intel-panel').waitFor({ state: 'hidden' });

  // 從暫停按鈕外拖入放開，不能觸發暫停。
  const pauseButton = page.locator('[data-action="pause"]');
  const pauseBox = await pauseButton.boundingBox();
  assert.ok(pauseBox, `${scenario.name}：暫停按鈕沒有 bounding box`);
  await page.mouse.move(boardBox.x + 60, boardBox.y + 60);
  await page.mouse.down();
  await page.mouse.move(pauseBox.x + pauseBox.width / 2, pauseBox.y + pauseBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('.app-shell').getAttribute('data-session-state'),
    'running',
    `${scenario.name}：拖入暫停按鈕誤觸暫停`,
  );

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
  assert.equal(await commandCount(page), 9, `${scenario.name}：暫停中的指令沒有送出`);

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
  if (scenario.recordEvidence) await captureBattleEvidence(page);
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
  if (scenario.recordEvidence)
    await page.screenshot({ path: join(outputDir, 'wardesk-settlement.png'), scale: 'css' });

  // 下載事件 JSON，確認分析腳本可讀。
  const downloadPromise = page.waitForEvent('download');
  await tap(page, '[data-action="download-events"]', scenario.hasTouch);
  const download = await downloadPromise;
  const downloadPath = await download.path();
  assert.ok(downloadPath, `${scenario.name}：下載沒有取得檔案`);
  /** @type {{ rulesVersion: string, viewSide: string, outcome: { winner: string | null } | null, events: { kind: string, payload: { side?: string, command?: { kind?: string, payload?: { entityIds?: number[], zone?: string } } } }[] }} */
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

  // 同區同兵種的兩個單位必須各自被選取、派往不同區。
  const playerMoves = payload.events
    .filter(
      (event) =>
        event.kind === 'commandAccepted' &&
        event.payload.side === 'A' &&
        event.payload.command?.kind === 'move',
    )
    .map((event) => ({
      entityIds: event.payload.command?.payload?.entityIds ?? [],
      zone: event.payload.command?.payload?.zone ?? '',
    }));
  assert.ok(playerMoves.length >= 2, `${scenario.name}：玩家 move 指令不足兩筆`);
  assert.equal(playerMoves[0]?.entityIds.length, 1);
  assert.equal(playerMoves[1]?.entityIds.length, 1);
  assert.notEqual(playerMoves[0]?.entityIds[0], playerMoves[1]?.entityIds[0]);
  assert.notEqual(playerMoves[0]?.zone, playerMoves[1]?.zone);
  assert.deepEqual(
    new Set(playerMoves.slice(0, 2).map((move) => move.zone)),
    new Set([firstTargetZone, secondTargetZone]),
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
  const video = scenario.recordEvidence ? page.video() : null;
  await context.close();
  if (video) await rename(await video.path(), join(outputDir, 'wardesk-play.webm'));

  return { initialTargets, outcome: payload.outcome?.winner ?? 'draw' };
}

/** 從真實對局擷取各種情報和戰鬥狀態；未出現的狀態明確列出。
 * @param {Page} page
 */
async function captureBattleEvidence(page) {
  const captured = new Set();
  const checks = [
    ['contact', '.contact-real'],
    ['last-known', '.marker-last-known'],
    ['combat', '.hit-flash'],
    ['destroyed', '.destroyed-marker'],
  ];
  const deadline = Date.now() + 120000;
  const cdp = await page.context().newCDPSession(page);
  while (Date.now() < deadline && !(await page.locator('[data-settlement]').count())) {
    for (const [name, selector] of checks) {
      if (!name || !selector || captured.has(name)) continue;
      if (await page.locator(selector).count()) {
        await page.screenshot({ path: join(outputDir, `wardesk-${name}.png`), scale: 'css' });
        captured.add(name);
      }
    }
    if (
      !captured.has('grayscale') &&
      (await page.locator('[data-token="own"]').count()) &&
      (await page.locator('[data-token="enemy"]').count())
    ) {
      await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
      await page.screenshot({ path: join(outputDir, 'wardesk-grayscale.png'), scale: 'css' });
      await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
      captured.add('grayscale');
    }
    await page.waitForTimeout(100);
  }
  await cdp.detach();
  const missing = ['contact', 'last-known', 'combat', 'destroyed', 'grayscale'].filter(
    (name) => !captured.has(name),
  );
  console.log(
    `test:e2e：1024×768 對局證據：${[...captured].join('、') || '無'}；未出現：${missing.join('、') || '無'}。`,
  );
  assert.deepEqual(missing, [], '1024×768 對局未產生全部必要狀態的截圖');
}

/**
 * CP1-06b：三種尺寸都要一眼看到整張地圖；說明面板開啟／關閉各留一張截圖。
 * 驗收：8 個區的 bounding box 都在 viewport 內，且不與狀態列、按鈕列重疊。
 * @param {Browser} browser
 * @param {string} baseUrl
 */
async function runLayoutScenarios(browser, baseUrl) {
  const scenarios = [
    { name: '1280x800', viewport: { width: 1280, height: 800 }, hasTouch: false },
    { name: '1024x768', viewport: { width: 1024, height: 768 }, hasTouch: true },
    { name: '768x1024', viewport: { width: 768, height: 1024 }, hasTouch: true },
  ];
  await mkdir(outputDir, { recursive: true });

  for (const scenario of scenarios) {
    const context = await browser.newContext({
      viewport: scenario.viewport,
      hasTouch: scenario.hasTouch,
      isMobile: scenario.hasTouch,
      deviceScaleFactor: scenario.hasTouch ? 2 : 1,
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
    assert.ok(
      (await page.locator('.map-contours path').count()) >= 4,
      `${scenario.name}：紙圖缺少等高線`,
    );
    await page.waitForSelector('#howto:not([hidden])');

    // 說明面板要在同一個畫面內讀完，且遊戲暫停。
    const howToBox = await page.evaluate(() => {
      const card = document.querySelector('.howto-card');
      if (!(card instanceof HTMLElement)) return null;
      const rect = card.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight,
      };
    });
    assert.ok(howToBox, `${scenario.name}：找不到說明面板`);
    assert.ok(howToBox.top >= 0, `${scenario.name}：說明面板超出畫面上緣`);
    assert.ok(
      howToBox.bottom <= scenario.viewport.height,
      `${scenario.name}：說明面板超出畫面下緣`,
    );
    assert.ok(
      howToBox.scrollHeight <= howToBox.clientHeight + 1,
      `${scenario.name}：說明面板需要捲動才讀得完`,
    );
    const tickAtOpen = Number(await page.locator('[data-field="tick"]').textContent());
    await page.waitForTimeout(350);
    assert.equal(
      Number(await page.locator('[data-field="tick"]').textContent()),
      tickAtOpen,
      `${scenario.name}：說明面板開啟時 tick 仍在推進`,
    );
    await page.screenshot({
      path: join(outputDir, `cp1-06b-${scenario.name}-howto.png`),
    });

    await tap(page, '[data-action="howto-close"]', scenario.hasTouch);
    await page.locator('#howto').waitFor({ state: 'hidden' });
    await waitForDataset(page, '.app-shell', 'sessionState', 'running');
    await page.waitForTimeout(300);
    assert.ok(
      Number(await page.locator('[data-field="tick"]').textContent()) > tickAtOpen,
      `${scenario.name}：關閉說明後 tick 沒有開始推進`,
    );

    const layout = await page.evaluate(() => {
      /** @param {Element} element */
      const box = (element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      };
      const status = document.querySelector('#status');
      const action = document.querySelector('#action-bar');
      if (!(status instanceof HTMLElement) || !(action instanceof HTMLElement)) return null;
      return {
        viewport: { width: innerWidth, height: innerHeight },
        status: box(status),
        action: box(action),
        zones: [...document.querySelectorAll('.zone[data-zone-id]')].map((zone) => ({
          id: zone.getAttribute('data-zone-id'),
          ...box(zone),
        })),
        targets: [...document.querySelectorAll('button, [data-touch-target]')]
          .filter(
            /** @param {Element} element */ (element) => {
              const style = getComputedStyle(element);
              return (
                style.display !== 'none' &&
                style.visibility !== 'hidden' &&
                element.getClientRects().length > 0
              );
            },
          )
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              label: (element.getAttribute('aria-label') ?? element.textContent ?? '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 30),
              width: rect.width,
              height: rect.height,
            };
          }),
      };
    });
    assert.ok(layout, `${scenario.name}：找不到狀態列或按鈕列`);
    assert.equal(layout.zones.length, EXPECTED_ZONES, `${scenario.name}：區域數量不正確`);
    for (const zone of layout.zones) {
      assert.ok(zone.x >= 0 && zone.y >= 0, `${scenario.name}：${zone.id} 超出畫面左上緣`);
      assert.ok(
        zone.right <= layout.viewport.width && zone.bottom <= layout.viewport.height,
        `${scenario.name}：${zone.id} 超出畫面右下緣`,
      );
      assert.ok(zone.y >= layout.status.bottom, `${scenario.name}：${zone.id} 與頂部狀態列重疊`);
      assert.ok(zone.bottom <= layout.action.y, `${scenario.name}：${zone.id} 與底部按鈕列重疊`);
    }
    layout.targets.forEach((target, index) => {
      assert.ok(
        target.width >= 44 && target.height >= 44,
        `${scenario.name}：第 ${index + 1} 個觸控目標「${target.label}」小於 44 px`,
      );
    });
    await page.screenshot({
      path: join(outputDir, `cp1-06b-${scenario.name}-board.png`),
    });
    if (scenario.name === '1024x768') {
      await page.screenshot({ path: join(outputDir, 'cp1-06c-1024x768-wip.png'), scale: 'css' });
    }

    // 隨時重開說明：開啟時暫停，關閉後恢復。
    await tap(page, '[data-action="howto"]', scenario.hasTouch);
    await page.waitForSelector('#howto:not([hidden])');
    const tickBeforeReopen = Number(await page.locator('[data-field="tick"]').textContent());
    await page.waitForTimeout(300);
    assert.equal(
      Number(await page.locator('[data-field="tick"]').textContent()),
      tickBeforeReopen,
      `${scenario.name}：重開說明時 tick 仍在推進`,
    );
    await tap(page, '[data-action="howto-close"]', scenario.hasTouch);
    await page.locator('#howto').waitFor({ state: 'hidden' });
    await waitForDataset(page, '.app-shell', 'sessionState', 'running');
    await page.waitForTimeout(300);
    assert.ok(
      Number(await page.locator('[data-field="tick"]').textContent()) > tickBeforeReopen,
      `${scenario.name}：關閉重開的說明後 tick 沒有恢復`,
    );

    assert.deepEqual(errors, [], `${scenario.name}：瀏覽器有錯誤`);
    await context.close();
    console.log(`test:e2e：${scenario.name} 地圖與說明面板通過。`);
  }
}

/**
 * 頁面一開就在背景時，app 必須直接進背景暫停；恢復後 tick 才能推進。
 * @param {Browser} browser
 * @param {string} baseUrl
 */
/**
 * 頁面一開就在背景時，app 必須直接進背景暫停；恢復後 tick 才能推進。
 * @param {Browser} browser
 * @param {string} baseUrl
 */
async function runInitialHiddenScenario(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  });
  await page.goto(`${baseUrl}?speed=${SPEED}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.board');
  await page.waitForSelector('#howto:not([hidden])');
  await waitForDataset(page, '.app-shell', 'sessionState', 'paused');
  assert.equal(await page.locator('.app-shell').getAttribute('data-pause-reason'), 'background');
  const tickBefore = Number(await page.locator('[data-field="tick"]').textContent());
  await page.waitForTimeout(400);
  assert.equal(
    Number(await page.locator('[data-field="tick"]').textContent()),
    tickBefore,
    '初始背景暫停時 tick 仍在推進',
  );
  await tap(page, '[data-action="howto-close"]', false);
  await page.locator('#howto').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await tap(page, '[data-action="resume-from-banner"]', false);
  await waitForDataset(page, '.app-shell', 'sessionState', 'running');
  await page.waitForTimeout(300);
  assert.ok(
    Number(await page.locator('[data-field="tick"]').textContent()) > tickBefore,
    '初始背景恢復後 tick 沒有推進',
  );
  await context.close();
}

/**
 * 減少動態：移動在抵達前保持原位，掃描波只做透明度變化。
 * @param {Browser} browser
 * @param {string} baseUrl
 */
async function runReducedMotionScenario(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}?speed=${SPEED}`, { waitUntil: 'networkidle' });
  await tap(page, '[data-action="howto-close"]', false);
  await tap(page, '[data-action="produce"]', false);
  await tap(page, '[data-produce-unit="infantry"]', false);
  await page.waitForSelector('[data-token="own"]', { timeout: 20000 });
  await tap(page, '[data-token="own"]', false);
  await tap(page, '.zone[data-zone-id="a-l"]', false, { position: { x: 8, y: 8 } });
  await page.waitForSelector('.moving-token');
  const first = await page.locator('.moving-token').first().getAttribute('transform');
  await page.waitForTimeout(250);
  assert.equal(
    await page.locator('.moving-token').first().getAttribute('transform'),
    first,
    '減少動態時棋子仍在插值移動',
  );
  await tap(page, '[data-action="scan"]', false);
  await tap(page, '.zone[data-zone-id="b-l"]', false, { position: { x: 8, y: 8 } });
  await page.waitForSelector('.scan-wave');
  const scan = await page.locator('.scan-wave').evaluate(
    /** @param {Element} element */ (element) => ({
      name: getComputedStyle(element).animationName,
      transforms: element
        .getAnimations()
        .flatMap(
          (animation) =>
            /** @type {KeyframeEffect | null} */ (animation.effect)
              ?.getKeyframes()
              .filter((frame) => frame['transform'] !== undefined) ?? [],
        ),
    }),
  );
  assert.equal(scan.name, 'fade-in-only', '減少動態時掃描不是淡入淡出');
  assert.equal(scan.transforms.length, 0, '減少動態時掃描仍有位移或縮放');
  const effects = await page.evaluate(() => {
    const container = document.createElement('div');
    container.innerHTML =
      '<i class="order-ack"></i><i class="intel-new"></i><i class="intel-erased"></i><i class="contact-loss"></i><i class="destroyed-marker"><i></i></i><i class="order-bounce"><i></i></i><i class="hit-flash"><i class="token-hit"></i></i>';
    document.body.append(container);
    const targets = [
      ...container.querySelectorAll(
        '.order-ack, .intel-new, .intel-erased, .contact-loss, .destroyed-marker, .order-bounce > *, .hit-flash > .token-hit',
      ),
    ];
    return targets.map((element) => ({
      name: getComputedStyle(element).animationName,
      frames: element
        .getAnimations()
        .flatMap(
          (animation) =>
            /** @type {KeyframeEffect | null} */ (animation.effect)?.getKeyframes() ?? [],
        ),
    }));
  });
  for (const effect of effects) {
    assert.ok(
      ['fade-in-only', 'fade-away'].includes(effect.name),
      '減少動態的視覺回饋應只淡入淡出',
    );
    assert.ok(
      effect.frames.every(
        (frame) =>
          frame['transform'] === undefined &&
          frame['filter'] === undefined &&
          frame['clipPath'] === undefined,
      ),
      '減少動態含位移、閃爍或擦除動畫',
    );
  }
  await context.close();
}

async function main() {
  console.log('test:e2e：建置 web，啟動 headless Chromium（真資料 GameLoop＋AI）。');
  // e2e 需要 ?speed= 加速完整對局；正式建置（含 Pages）會忽略這個參數。
  execFileSync('npm', ['run', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, VITE_E2E: '1' },
  });

  const { server, url } = await serveDist();
  const browser = await chromium.launch({ headless: true });
  try {
    await runLayoutScenarios(browser, url);
    await runReducedMotionScenario(browser, url);
    console.log('test:e2e：減少動態通過。');
    /** @type {Scenario[]} */
    const scenarios = [
      {
        name: 'desktop-chromium',
        viewport: { width: 1280, height: 900 },
        hasTouch: false,
        isMobile: false,
      },
      {
        name: 'wardesk-1024x768',
        viewport: { width: 1024, height: 768 },
        hasTouch: false,
        isMobile: false,
        recordEvidence: true,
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
    await runInitialHiddenScenario(browser, url);
    console.log('test:e2e：初始背景暫停通過。');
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
