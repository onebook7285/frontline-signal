/// <reference lib="dom" />
// @ts-check
/* global document, requestAnimationFrame */
// 真實遊戲畫面的中局量測；只收畫面幀間隔，不修改模擬規則。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'apps/web/dist');
const output = join(root, 'test-results');
const mime = new Map([
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.css', 'text/css'],
  ['.json', 'application/json'],
]);
execFileSync('npm', ['run', 'build'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_E2E: '1' },
});
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const path = resolve(dist, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
  if (!path.startsWith(dist + sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    if (!(await stat(path)).isFile()) throw new Error('not a file');
    response.writeHead(200, {
      'content-type': mime.get(extname(path)) ?? 'application/octet-stream',
    });
    createReadStream(path).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
const listening = /** @type {Promise<void>} */ (
  new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done());
  })
);
await listening;
const address = server.address();
assert.ok(address && typeof address === 'object');
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${address.port}/?speed=1`, { waitUntil: 'networkidle' });
  await page.locator('[data-action="howto-close"]').click();
  for (let i = 0; i < 3; i += 1) {
    await page.locator('[data-action="produce"]').click();
    await page.locator('[data-produce-unit="infantry"]').click();
  }
  // Playwright 時鐘只用來抵達中局；正式量測前恢復即時時鐘。
  await page.clock.runFor(16000);
  await page.locator('.zone[data-zone-id="a-hq"] [data-token="own"]').first().click();
  await page.locator('#unit-picker [data-unit-id]').first().click();
  await page.locator('.zone[data-zone-id="mid-l"]').click({ position: { x: 8, y: 8 } });
  await page.clock.runFor(45000);
  const initial = await page.locator('[data-field="tick"]').textContent();
  assert.ok(Number(initial) >= 600, `未抵達中局：tick ${initial}`);
  assert.equal(await page.locator('.app-shell').getAttribute('data-session-state'), 'running');
  await page.clock.resume();
  const wallStart = Date.now();
  const measurement = page.evaluate(
    () =>
      new Promise((done) => {
        /** @type {number[]} */
        const intervals = [];
        let start = 0;
        let last = 0;
        let minOwn = Infinity;
        let maxOwn = 0;
        const frame = (/** @type {number} */ now) => {
          if (start === 0) start = now;
          if (last !== 0) intervals.push(now - last);
          last = now;
          if (intervals.length % 60 === 0) {
            const count = [...document.querySelectorAll('[data-token="own"]')].reduce(
              (sum, token) => sum + Number(token.getAttribute('data-count') ?? 0),
              0,
            );
            minOwn = Math.min(minOwn, count);
            maxOwn = Math.max(maxOwn, count);
          }
          if (now - start < 60000) requestAnimationFrame(frame);
          else {
            const sorted = [...intervals].sort((a, b) => a - b);
            done({
              samples: sorted.length,
              p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? null,
              endTick: document.querySelector('[data-field="tick"]')?.textContent,
              state: document.querySelector('.app-shell')?.getAttribute('data-session-state'),
              minOwn,
              maxOwn,
            });
          }
        };
        requestAnimationFrame(frame);
      }),
  );
  // 量測期間持續以實際介面補兵，避免變成只畫空地圖的測試。
  for (let i = 0; i < 5; i += 1) {
    await page.waitForTimeout(10000);
    if ((await page.locator('.app-shell').getAttribute('data-session-state')) !== 'running') break;
    await page.locator('[data-action="produce"]').click();
    await page.locator('[data-produce-unit="infantry"]').click();
  }
  const result = await measurement;
  const evidence = {
    viewport: '1024x768',
    cpuThrottling: 4,
    sampleSeconds: 60,
    startTick: Number(initial),
    wallSeconds: (Date.now() - wallStart) / 1000,
    .../** @type {{samples:number,p95:number|null,endTick:string|null,state:string|null,minOwn:number,maxOwn:number}} */ (
      result
    ),
  };
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, 'wardesk-performance.json'),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  await page.screenshot({ path: join(output, 'wardesk-performance.png'), scale: 'css' });
  console.log('效能量測', JSON.stringify(evidence));
  assert.equal(evidence.state, 'running', '60 秒量測期間對局結束');
  assert.ok(evidence.samples > 1000 && evidence.wallSeconds >= 59, '量測時間或樣本不足');
  assert.ok(evidence.maxOwn >= 3, '中局量測沒有足夠的可見己方單位');
  assert.ok(evidence.p95 !== null && evidence.p95 <= 33.3, 'rAF p95 高於 33.3 ms');
  await context.close();
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
