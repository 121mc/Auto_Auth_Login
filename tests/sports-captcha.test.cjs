const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const fixtureDir = path.join(__dirname, 'fixtures', 'sports');
const url = 'https://ggtypt.nju.edu.cn/venue/orders';
let context, page;

before(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    offline: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({ nju_sports_captcha: true }));

  // Keep the manifest's real URL match, but serve only the local test page.
  await context.route(/^https?:/, route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    : route.abort());
  page = await context.newPage();
  await page.goto(url);
});

after(async () => { await context?.close(); });

for (let n = 1; n <= 28; n++) {
  const file = `sample-${String(n).padStart(2, '0')}.json`;
  test(`体育部预约三字点选 · ${file}`, async () => {
    const { image, sha256, words, targets } = JSON.parse(readFileSync(path.join(fixtureDir, file), 'utf8'));
    assert.equal(createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex'), sha256);
    assert.equal(words.length, 3);
    assert.deepEqual(targets.map(target => target.word), words);

    await page.evaluate(({ image, words }) => {
      document.body.innerHTML = `
        <div class="verify-img-out"><div class="verify-img-panel"><img></div></div>
        <div class="verify-bar-area"><span class="verify-msg"></span></div>`;
      document.querySelector('.verify-msg').textContent = `请依次点击【${words.join('、')}】`;
      const img = document.querySelector('img');
      window.clicks = [];
      img.addEventListener('click', event => window.clicks.push([event.offsetX, event.offsetY]));
      img.src = 'data:image/png;base64,' + image;
    }, { image, words });
    await page.waitForFunction(() => window.clicks.length >= 3, null, { timeout: 15000 });
    const clicks = await page.evaluate(() => window.clicks);
    assert.equal(clicks.length, 3);
    targets.forEach(({ word, bbox }, index) => {
      const [x, y] = clicks[index];
      const [left, top, right, bottom] = bbox;
      assert.ok(x >= left && x <= right && y >= top && y <= bottom,
        `第 ${index + 1} 次点击「${word}」的坐标 (${x}, ${y}) 超出标注框 [${bbox}]`);
    });
  });
}
