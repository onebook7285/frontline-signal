/// <reference lib="dom" />
// @ts-check
/* global document */
// CP1-06：以 headless Chromium 跑灰盒前端 smoke。
// 目前接 packages/sim 的 mock PlayerView（CP1-04／05 合併前）；
// 開局 → 下令 → 暫停 → 繼續 → 結算 的完整真資料版本會在依賴合併後補上。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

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
const EXPECTED_ZONES = mapData.zones.length;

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
async function waitForDataset(page, selector, name, value) {
  const attribute = `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
  const deadline = Date.now() + 3000;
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
  const targets = page.locator('button:visible, [data-touch-target]:visible');
  const count = await targets.count();
  assert.ok(count > 0, `${label}：找不到任何觸控目標`);
  for (let index = 0; index < count; index += 1) {
    const target = targets.nth(index);
    const box = await target.boundingBox();
    assert.ok(box, `${label}：第 ${index + 1} 個觸控目標沒有 bounding box`);
    assert.ok(
      box.width >= 44,
      `${label}：第 ${index + 1} 個觸控目標寬度 ${box.width.toFixed(1)}px < 44px`,
    );
    assert.ok(
      box.height >= 44,
      `${label}：第 ${index + 1} 個觸控目標高度 ${box.height.toFixed(1)}px < 44px`,
    );
  }
  return count;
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

  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('.board');

  assert.match(await page.title(), /Frontline Signal/);
  assert.equal(
    await page.locator('.zone[data-zone-id]').count(),
    EXPECTED_ZONES,
    `${scenario.name}：區域數量應與 content map 一致`,
  );
  assert.ok((await page.locator('[data-token="own"]').count()) > 0);
  assert.ok((await page.locator('[data-token="enemy"]').count()) > 0);
  assert.ok((await page.locator('[data-intel-kind="contact"]').count()) > 0);
  assert.ok((await page.locator('[data-intel-kind="last-known"]').count()) > 0);
  assert.ok((await page.locator('[data-intel-kind="decoy"]').count()) > 0);
  const initialTargets = await assertTouchTargets(page, `${scenario.name} 開局`);

  // 選取我方棋子 → 點另一區 → move
  const firstToken = page.locator('[data-token="own"]').first();
  const tokenZone = await firstToken.getAttribute('data-zone-id');
  await tapLocator(page, firstToken, scenario.hasTouch);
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
  assert.equal(await commandCount(page), 0, `${scenario.name}：拖曳被誤判為下令`);
  assert.equal(
    Number(await page.locator('#status').getAttribute('data-selected-count')),
    selectedUnits,
    `${scenario.name}：拖曳改變了選取`,
  );

  await tapLocator(page, zones.nth(targetIndex), scenario.hasTouch, {
    position: { x: 8, y: 8 },
  });
  await waitForDataset(page, '#status', 'lastCommand', 'move');
  assert.equal(await commandCount(page), 1, `${scenario.name}：move 指令沒有送出`);

  // 固守、撤回
  await tap(page, '[data-action="hold"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'hold');
  assert.equal(await commandCount(page), 2, `${scenario.name}：hold 指令沒有送出`);
  await tap(page, '[data-action="retreat"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'retreat');
  assert.equal(await commandCount(page), 3, `${scenario.name}：retreat 指令沒有送出`);

  // 掃描
  await tap(page, '[data-action="scan"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'scan');
  await tapLocator(page, zones.nth(targetIndex), scenario.hasTouch, {
    position: { x: 8, y: 8 },
  });
  await waitForDataset(page, '#status', 'lastCommand', 'scan');
  assert.equal(await commandCount(page), 4, `${scenario.name}：scan 指令沒有送出`);

  // 假接觸（只點曾見過的區）
  await tap(page, '[data-action="decoy"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'targeting', 'decoy');
  const seenZone = page.locator('.zone[data-seen="true"]').first();
  assert.ok((await seenZone.count()) > 0, `${scenario.name}：沒有可放誘餌的曾見區`);
  await tapLocator(page, seenZone, scenario.hasTouch, { position: { x: 8, y: 8 } });
  await waitForDataset(page, '#status', 'lastCommand', 'decoy');
  assert.equal(await commandCount(page), 5, `${scenario.name}：decoy 指令沒有送出`);

  // 生產
  await tap(page, '[data-action="produce"]', scenario.hasTouch);
  assert.ok(await page.locator('#production').isVisible());
  await assertTouchTargets(page, `${scenario.name} 生產面板`);
  await tap(page, '[data-produce-unit="infantry"]', scenario.hasTouch);
  await waitForDataset(page, '#status', 'lastCommand', 'produce');
  assert.equal(await commandCount(page), 6, `${scenario.name}：produce 指令沒有送出`);

  // 暫停：tick 凍結；暫停中送出的指令排到下一個 tick
  await tap(page, '[data-action="pause"]', scenario.hasTouch);
  await waitForDataset(page, '.app-shell', 'sessionState', 'paused');
  const pausedTick = Number(await page.locator('[data-field="tick"]').textContent());
  await page.waitForTimeout(500);
  assert.equal(
    Number(await page.locator('[data-field="tick"]').textContent()),
    pausedTick,
    `${scenario.name}：暫停時 tick 仍在推進`,
  );
  await tap(page, '[data-action="hold"]', scenario.hasTouch);
  const pausedCommandTick = Number(
    await page.locator('#status').getAttribute('data-last-command-tick'),
  );
  assert.equal(pausedCommandTick, pausedTick + 1, `${scenario.name}：暫停中的指令 tick 不正確`);
  assert.equal(await commandCount(page), 7, `${scenario.name}：暫停中的指令沒有送出`);

  // 繼續：tick 恢復
  await tap(page, '[data-action="pause"]', scenario.hasTouch);
  await waitForDataset(page, '.app-shell', 'sessionState', 'running');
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

  // 結算
  await mkdir(outputDir, { recursive: true });
  await page.screenshot({
    path: join(outputDir, `cp1-06-${scenario.name}-board.png`),
    fullPage: true,
  });
  await tap(page, '[data-action="finish-mock"]', scenario.hasTouch);
  await page.waitForSelector('[data-settlement]');
  assert.equal(await page.locator('#settlement').getAttribute('data-outcome'), 'A');
  assert.equal(await page.locator('.settlement-title').textContent(), '勝利');
  assert.equal(await page.locator('[data-stat-row]').count(), 5); // 4 兵種 + 合計
  assert.equal(await page.locator('[data-decoy-row]').count(), 2);
  const settlementTargets = await assertTouchTargets(page, `${scenario.name} 結算`);
  await page.screenshot({
    path: join(outputDir, `cp1-06-${scenario.name}-settlement.png`),
    fullPage: true,
  });

  // 下載事件 JSON
  const downloadPromise = page.waitForEvent('download');
  await tap(page, '[data-action="download-events"]', scenario.hasTouch);
  const download = await downloadPromise;
  const downloadPath = await download.path();
  assert.ok(downloadPath, `${scenario.name}：下載沒有取得檔案`);
  /** @type {{ schemaVersion: number; viewSide: string; outcome: { winner: string }; events: { kind: string }[]; submittedCommands: unknown[] }} */
  const payload = JSON.parse(await readFile(downloadPath, 'utf8'));
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.viewSide, 'A');
  assert.equal(payload.outcome.winner, 'A');
  assert.ok(payload.events.length > 0, `${scenario.name}：事件 JSON 是空的`);
  assert.ok(payload.events.some((event) => event.kind === 'matchEnded'));
  assert.equal(payload.submittedCommands.length, 7);

  assert.deepEqual(errors, [], `${scenario.name}：瀏覽器有錯誤`);
  await context.close();

  return { initialTargets, settlementTargets };
}

async function main() {
  console.log('test:e2e：建置 web，啟動 headless Chromium。');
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
        `test:e2e：${scenario.name} 通過（開局觸控目標 ${result.initialTargets}、結算 ${result.settlementTargets}；截圖在 test-results/）。`,
      );
    }
    console.log(`test:e2e：全部通過（${EXPECTED_ZONES} 區；mock 開局→下令→暫停→繼續→結算）。`);
  } finally {
    await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
