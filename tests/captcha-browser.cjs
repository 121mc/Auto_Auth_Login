const { before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

function useCaptchaPage(url, setting) {
  let context, page;
  before(async () => {
    const root = path.resolve(__dirname, '..');
    context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      offline: true,
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await worker.evaluate(key => chrome.storage.local.set({ [key]: true }), setting);
    await context.route(/^https?:/, route => route.request().url() === url
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
      : route.abort());
    page = await context.newPage();
    await page.goto(url);
  });
  after(async () => { await context?.close(); });
  return () => page;
}

async function checkClicks(page, targets, yOffset = 0) {
  await page.waitForFunction(n => window.clicks.length >= n, targets.length, { timeout: 15000 });
  const clicks = await page.evaluate(() => window.clicks);
  assert.equal(clicks.length, targets.length);
  targets.forEach(({ word, bbox }, index) => {
    const [x, y] = clicks[index];
    const [left, top, right, bottom] = bbox;
    assert.ok(x >= left && x <= right && y >= top + yOffset && y <= bottom + yOffset,
      `第 ${index + 1} 次点击「${word}」的坐标 (${x}, ${y}) 超出标注框 [${bbox}]（纵向偏移 ${yOffset}）`);
  });
  return clicks;
}

module.exports = { useCaptchaPage, checkClicks };
