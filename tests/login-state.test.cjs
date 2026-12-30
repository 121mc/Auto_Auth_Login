const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(t) {
  const timers = new Map();
  const frames = new Set();
  const listeners = new Set();
  let now = 0;
  const window = new EventTarget();
  const loginUrl = 'https://example.invalid/login';
  window.location = { href: loginUrl + '?service=test' };
  const document = { body: { querySelector: () => null }, querySelector: () => null };
  const env = vm.createContext({
    window, document, AbortController, Date: { now: () => now },
    chrome: { storage: { onChanged: {
      addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn)
    } } },
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame: fn => frames.delete(fn)
  });
  for (const file of ['common.js', 'login-state.js']) {
    vm.runInContext(readFileSync(path.join(__dirname, '../content', file), 'utf8'), env);
  }
  const observer = env.createLoginObserver({ expires: 120000, loginUrl });
  function advance(ms) {
    now += ms;
    for (const [fn, due] of timers) {
      if (due <= now) {
        timers.delete(fn);
        fn();
      }
    }
  }
  t.after(() => {
    observer.dispose();
    assert.equal(timers.size, 0);
    assert.equal(frames.size, 0);
    assert.equal(listeners.size, 0);
  });
  return { observer, advance, window, document, listeners, env, frames };
}

test('a passed slider and a missing dialog do not confirm login', async t => {
  const { observer, advance } = setup(t);
  const container = { classList: { contains: name => name === 'sliderContainer_success' } };
  assert.equal((await observer.waitForVerification(container)).type, 'success-class');
  const pending = observer.waitForLoginOutcome();
  advance(6000);
  await assert.rejects(pending, { unconfirmed: true });
});

test('an explicit login error after verification is not a timeout', async t => {
  const { observer, advance, document } = setup(t);
  const pending = observer.waitForLoginOutcome();
  document.querySelector = () => ({ textContent: '登录被拒绝' });
  advance(100);
  await assert.rejects(pending, /登录被拒绝/);
});

test('a frame delayed beyond ten seconds can still complete before the global deadline', async t => {
  const { observer, advance, frames } = setup(t);
  let calls = 0;
  const pending = observer.waitForFrames(() => { calls++; return true; });
  advance(11000);
  assert.equal(observer.signal.aborted, false);
  assert.equal(frames.size, 1);
  const [frame] = frames;
  frame(11000);
  await pending;
  assert.equal(calls, 1);
});

test('paused frames share the original 120-second task deadline and ignore late callbacks', async t => {
  const { observer, advance, frames } = setup(t);
  advance(5000);
  let calls = 0;
  const pending = observer.waitForFrames(() => { calls++; return true; });
  const [lateFrame] = frames;
  advance(114999);
  assert.equal(observer.signal.aborted, false);
  advance(1);
  await assert.rejects(pending, /登录任务超时/);
  assert.equal(frames.size, 0);
  lateFrame(120001);
  assert.equal(calls, 0);
  assert.ok(observer.signal.aborted);
});

test('leaving a page stops outstanding waits without reporting a login failure', async t => {
  const { observer, window } = setup(t);
  const pending = observer.waitForLoginOutcome();
  window.dispatchEvent(new Event('pagehide'));
  await assert.rejects(pending, /登录页面已离开/);
  assert.equal(observer.leaving, true);
});

test('switching off automation releases the DOM observer and its timeout', async t => {
  const { observer, listeners, env, document } = setup(t);
  let disconnected = false;
  env.MutationObserver = class {
    observe() {}
    disconnect() { disconnected = true; }
  };
  const pending = env.waitForElement('#missing', 5000, document.body, { signal: observer.signal });
  for (const listener of listeners) listener({ nju_auth_auto_login: {} }, 'local');
  await assert.rejects(pending, /登录设置已变更/);
  assert.equal(disconnected, true);
});
