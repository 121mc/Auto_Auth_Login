const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { useCaptchaPage, checkClicks } = require('./captcha-browser.cjs');

// Both prompt sources run on the same offline page, with the same site switch.
const getPage = useCaptchaPage('https://ggtypt.nju.edu.cn/venue/orders', 'nju_sports_captcha');

function readSample(source, file) {
  const sample = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', source, file), 'utf8'));
  const { image, sha256, words } = sample;
  assert.equal(createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex'), sha256);
  assert.ok(words.length > 0);
  assert.deepEqual(sample.targets.map(target => target.word), words);
  return sample;
}

async function checkSample(source, sample, targets = sample.targets) {
  const page = getPage();
  const embedded = source === 'embedded-prompt';
  await page.evaluate(async ({ image, words, embedded, trim }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + image;
    if (trim) {
      await img.decode();
      // Shorten only the bottom prompt. Each glyph occupies a 23px slot.
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      ctx.fillRect(212 - trim * 23, 100, 38 + trim * 23, 20);
      ctx.drawImage(img, 212, 100, 38, 20, 212 - trim * 23, 100, 38, 20);
      img.src = canvas.toDataURL();
    }
    sessionStorage.removeItem('verifyResult');
    window.clicks = [];
    img.addEventListener('click', event => window.clicks.push([event.offsetX, event.offsetY]));
    if (embedded) {
      img.id = 'vcodeImg';
      document.body.replaceChildren(img);
    } else {
      document.body.innerHTML = `
        <div class="verify-img-out"><div class="verify-img-panel"></div></div>
        <div class="verify-bar-area"><span class="verify-msg"></span></div>`;
      document.querySelector('.verify-msg').textContent = `请依次点击【${words.join('、')}】`;
      document.querySelector('.verify-img-panel').append(img);
    }
  }, {
    image: sample.image, embedded,
    words: embedded ? undefined : targets.map(t => t.word),
    trim: embedded ? sample.words.length - targets.length : 0
  });
  const clicks = await checkClicks(page, targets, embedded ? -11 : 0);
  if (embedded) {
    const recorded = await page.evaluate(() => JSON.parse(sessionStorage.getItem('verifyResult')));
    assert.deepEqual(recorded, clicks.map(([left, top]) => ({ left, top })));
  }
}

for (const [source, label, minimum] of [['embedded-prompt', '图片内提示', 4], ['page-prompt', '页面文字提示', 28]]) {
  const files = readdirSync(path.join(__dirname, 'fixtures', source)).filter(file => file.endsWith('.json')).sort();
  assert.ok(files.length >= minimum, label + '样本缺失');
  for (const file of files) {
    test(label + ' · ' + file, () => checkSample(source, readSample(source, file)));
  }
}

for (const count of [1, 2, 3]) {
  test('图片内提示缩短为 ' + count + ' 字', async () => {
    const sample = readSample('embedded-prompt', 'sample-01.json');
    await checkSample('embedded-prompt', sample, sample.targets.slice(0, count));
  });
}

for (const count of [1, 2, 4]) {
  test('页面文字提示改为 ' + count + ' 字', async () => {
    const sample = readSample('page-prompt', 'sample-01.json');
    await checkSample('page-prompt', sample, sample.characters.slice().reverse().slice(0, count));
  });
}

test('页面文字提示包含八个目标，按逆序点击全部字符', async () => {
  const samples = ['sample-01.json', 'sample-02.json'].map(file => readSample('page-prompt', file));
  const combined = await getPage().evaluate(async samples => {
    const canvas = document.createElement('canvas');
    canvas.width = 310;
    canvas.height = 155;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const targets = [];
    for (const [row, sample] of samples.entries()) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + sample.image;
      await img.decode();
      sample.characters.forEach(({ word, bbox: [x, y, r, b] }, col) => {
        const left = 15 + col * 73, top = 8 + row * 73;
        ctx.drawImage(img, x, y, r - x, b - y, left, top, r - x, b - y);
        targets.push({ word, bbox: [left, top, left + r - x, top + b - y] });
      });
    }
    return { image: canvas.toDataURL().split(',')[1], targets: targets.reverse() };
  }, samples);
  await checkSample('page-prompt', combined);
});
