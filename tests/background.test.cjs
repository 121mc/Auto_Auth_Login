const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const login = 'https://authserver.nju.edu.cn/authserver/login';
const success = 'https://authserver.nju.edu.cn/personalInfo/personCenter/index.html';

function setup(overrides = {}) {
  const listeners = {};
  function event(name) {
    listeners[name] = [];
    return { addListener: fn => listeners[name].push(fn) };
  }
  const emit = (name, ...args) => Promise.all(listeners[name].map(fn => fn(...args)));
  const stats = { reads: 0, writes: 0, documents: 0, closes: 0 };
  function storage(data) {
    return {
      data,
      async get(keys) {
        stats.reads++;
        assert.ok(keys, 'unexpected full storage read');
        return structuredClone(Object.fromEntries([].concat(keys).map(key => [key, data[key]])));
      },
      async set(values) { stats.writes++; Object.assign(data, structuredClone(values)); },
      async remove(keys) { for (const key of [].concat(keys)) delete data[key]; },
      async getKeys() { return Object.keys(data); }
    };
  }
  const state = { nju_enabled: true, nju_auth_auto_login: true, nju_username: 'test', nju_password: 'mock', ...overrides };
  const session = {};
  const alarms = new Map();
  const tabs = new Map();
  let hasDocument = false;
  const chrome = {
    runtime: {
      getURL: p => 'chrome-extension://test/' + p,
      getContexts: async () => hasDocument ? [{}] : [],
      onMessage: event('message'), onInstalled: event('install'), onStartup: event('startup'),
      sendMessage: async () => ({ ok: true })
    },
    storage: { local: storage(state), session: storage(session), onChanged: event('storage') },
    alarms: {
      create: async (name, options) => alarms.set(name, options),
      clear: async name => alarms.delete(name), onAlarm: event('alarm')
    },
    tabs: {
      onUpdated: event('updated'), onRemoved: event('removed'),
      async create(options) {
        const tab = { ...options, id: 10 };
        tabs.set(10, tab);
        return tab;
      },
      async update(id, options) {
        assert.equal(session.loginTask.tabId, id);
        return Object.assign(tabs.get(id), options);
      },
      async get(id) { return tabs.get(id); },
      async remove(id) { tabs.delete(id); }
    },
    offscreen: {
      async createDocument() { stats.documents++; hasDocument = true; },
      async closeDocument() { stats.closes++; hasDocument = false; }
    }
  };
  const context = vm.createContext({
    chrome, crypto: webcrypto, TextEncoder, AbortController, setTimeout, clearTimeout,
    console: { error() {} },
    fetch: async () => ({ ok: true, url: login, text: async () => '<div id="loginViewDiv">' }),
    importScripts: (...files) => files.forEach(file => {
      const src = readFileSync(path.resolve(__dirname, '../background', file), 'utf8');
      vm.runInContext(src, context, { filename: file });
    })
  });
  context.importScripts('background.js');
  const message = (data, id = 10) => new Promise(resolve =>
    listeners.message[0](data, { tab: { id }, url: login }, resolve));
  return { context, chrome, stats, alarms, tabs, session, state, emit, message };
}

test('background logins accept only their bound tab and task, once', async () => {
  const m = setup();
  await m.context.reconcileChecks(true);
  const { taskId } = await m.message({ action: 'loginContext' });
  assert.ok(taskId);
  assert.equal((await m.message({ action: 'loginContext' }, 20)).allowed, false);
  const result = { action: 'loginComplete', taskId, success: true };
  m.tabs.set(20, { url: login });
  await m.message(result, 20);
  await m.message({ ...result, taskId: 'stale' });
  await m.message(result);
  assert.equal(m.state.nju_login_count, undefined);
  assert.equal(m.state.nju_status, 'logging_in');
  assert.equal(m.session.loginTask.id, taskId);
  assert.equal(m.tabs.size, 2);
  await Promise.all([m.message(result), m.message(result), m.emit('updated', 10, { url: success })]);
  assert.equal(m.state.nju_login_count, 1);
  assert.equal(m.tabs.has(20), true);
  assert.equal(m.tabs.has(10), false);
  assert.equal(m.session.loginTask, undefined);
});

async function debugLogin(manual = false) {
  const m = setup({ nju_debug_session_id: 'run', nju_debug_mode: true, nju_debug_index: [] });
  if (!manual) await m.context.reconcileChecks(true);
  const { taskId } = await m.message({ action: 'loginContext' });
  const row = {
    action: 'recordSliderCaptchaDebug', sessionId: 'run', recordId: 'attempt', taskId,
    status: 'pending', debugDetails: { outcome: { type: 'success-class' } }
  };
  const record = () => m.state[m.state.nju_debug_index[0].key];
  return { ...m, taskId, row, record };
}

test('slider verification survives a later login failure without counting success', async () => {
  const m = await debugLogin();
  assert.equal((await m.message(m.row)).ok, true);
  assert.equal(m.record().status, 'pending');
  await m.message({ action: 'loginComplete', taskId: m.taskId, success: false, message: '登录被拒绝' });
  assert.equal(m.state.nju_status, 'error');
  assert.equal(m.record().debugDetails.outcome.type, 'success-class');
  assert.equal(m.record().debugDetails.loginOutcome.type, 'failed');
  assert.equal(m.record().error, '登录被拒绝');
  assert.equal((await m.message(m.row)).ok, false);
  await m.emit('updated', 10, { url: success });
  assert.equal(m.state.nju_login_count, undefined);
});

test('page login finalizes pending debug once after navigation and worker restart', async () => {
  const m = await debugLogin(true);
  m.tabs.set(10, { url: login, active: false });
  await m.message(m.row);
  await m.message({ action: 'loginComplete', taskId: m.taskId, success: true });
  assert.equal(m.state.nju_login_count, undefined);
  vm.runInContext('currentLogin = undefined; pageLogins = undefined', m.context);
  await Promise.all([m.emit('updated', 10, { url: success + '?ok' }), m.emit('updated', 10, { url: success })]);
  assert.equal(m.state.nju_login_count, 1);
  assert.equal(m.record().status, 'success');
  assert.equal(m.record().debugDetails.loginOutcome.type, 'confirmed');
  assert.equal(m.alarms.size, 0);
  assert.ok(m.tabs.has(10));
});

test('debug replies reflect committed storage, stale sessions and write errors', async () => {
  const m = await debugLogin();
  const stale = await m.message({ ...m.row, sessionId: 'old' });
  assert.equal(stale.ok, false);
  assert.equal(stale.skipped, true);
  const original = m.chrome.storage.local.set;
  let release;
  m.chrome.storage.local.set = values => new Promise(resolve => {
    release = () => resolve(original(values));
  });
  let replied = false;
  const response = m.message(m.row).then(value => { replied = true; return value; });
  await new Promise(setImmediate);
  assert.equal(replied, false);
  release();
  assert.equal((await response).ok, true);
  m.chrome.storage.local.set = async () => { throw Error('quota'); };
  const failure = await m.message(m.row);
  assert.equal(failure.ok, false);
  assert.match(failure.error, /quota/);
  m.chrome.storage.local.set = original;
  await m.emit('updated', 10, { url: success });
  assert.equal(m.record().status, 'success');
});

test('expired navigation, disabling and timeouts never validate a pending slider', async () => {
  for (const event of ['expired', 'disabled', 'timeout']) {
    const m = await debugLogin();
    await m.message(m.row);
    if (event === 'expired') {
      vm.runInContext('currentLogin.expires = 0', m.context);
      await m.emit('updated', 10, { url: success });
    } else if (event === 'disabled') {
      m.state.nju_enabled = false;
      await m.emit('storage', { nju_enabled: {} }, 'local');
    } else {
      await m.message({ action: 'loginComplete', success: false, unconfirmed: true, taskId: m.taskId, message: '超时' });
    }
    assert.equal(m.session.loginTask, undefined);
    assert.equal(m.state.nju_login_count, undefined);
    assert.equal(m.state.nju_status, event === 'disabled' ? 'disabled' : 'unconfirmed');
    assert.equal(m.record().status, event === 'disabled' ? 'cancelled' : 'unconfirmed');
  }
});

test('unrelated updates do no storage I/O and unknown navigation never counts as success', async () => {
  const m = setup();
  for (let i = 0; i < 100; i++) await m.emit('updated', 11, { title: 'changed' });
  assert.equal(m.stats.reads, 0);
  await m.context.reconcileChecks(true);
  await m.emit('updated', 10, { url: 'https://example.invalid/' });
  assert.equal(m.state.nju_status, 'unconfirmed');
  assert.equal(m.state.nju_login_count, undefined);
  assert.ok(m.tabs.has(10));
  assert.equal(m.session.loginTask, undefined);
});

test('creation failure, closed tabs and expiry release the task', async () => {
  const m = setup();
  const create = m.chrome.tabs.create;
  m.chrome.tabs.create = async () => { throw Error('mock'); };
  await m.context.reconcileChecks(true);
  assert.equal(m.state.nju_status, 'error');
  assert.equal(m.session.loginTask, undefined);
  m.chrome.tabs.create = create;
  await m.context.reconcileChecks(true);
  await m.emit('removed', 10);
  assert.equal(m.session.loginTask, undefined);
  await m.context.reconcileChecks(true);
  vm.runInContext('currentLogin.expires = 0', m.context);
  await m.emit('alarm', { name: 'nju_login_timeout' });
  assert.equal(m.session.loginTask, undefined);
  assert.ok(m.alarms.has('nju_auth_check'));
});

test('saving credentials resumes checking, bad responses retain the alarm, disabling cancels it', async () => {
  const m = setup({ nju_username: '' });
  await m.context.reconcileChecks(true);
  assert.ok(m.alarms.has('nju_auth_check'));
  m.state.nju_username = 'test';
  m.context.fetch = async () => ({ ok: true, url: success });
  await m.emit('storage', { nju_username: {} }, 'local');
  assert.equal(m.state.nju_status, 'active');
  m.context.fetch = async () => ({ ok: true, url: 'https://example.invalid/' });
  await m.emit('alarm', { name: 'nju_auth_check' });
  assert.equal(m.state.nju_status, 'error');
  assert.ok(m.alarms.has('nju_auth_check'));
  m.state.nju_enabled = false;
  await m.emit('storage', { nju_enabled: {} }, 'local');
  assert.equal(m.alarms.size, 0);
  assert.equal(m.state.nju_next_check, null);
});

test('a setting change cancels a pending network check', async () => {
  const m = setup();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  m.context.fetch = (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('cancelled')));
    started();
  });
  const pending = m.context.reconcileChecks(true);
  await ready;
  m.state.nju_enabled = false;
  await m.emit('storage', { nju_enabled: {} }, 'local');
  await pending;
  assert.equal(m.state.nju_status, 'disabled');
  assert.equal(m.tabs.size, 0);
});

test('offscreen creation retries after failure, shares concurrent opens and closes on idle', async () => {
  const m = setup();
  const create = m.chrome.offscreen.createDocument;
  m.chrome.offscreen.createDocument = async () => { throw Error('first attempt'); };
  await assert.rejects(m.context.ensureOffscreenDocument(), /first attempt/);
  m.chrome.offscreen.createDocument = create;
  await Promise.all([m.context.ensureOffscreenDocument(), m.context.ensureOffscreenDocument()]);
  assert.equal(m.stats.documents, 1);
  await m.message({ action: 'prewarmClickCaptcha' });
  await m.emit('alarm', { name: 'nju_offscreen_idle' });
  assert.equal(m.stats.closes, 0);
  vm.runInContext('idleDeadline = 0', m.context);
  await m.emit('alarm', { name: 'nju_offscreen_idle' });
  assert.equal(m.stats.closes, 1);
});

test('ten concurrent logs use one read and write and clear cannot resurrect old entries', async () => {
  const m = setup();
  await Promise.all(Array.from({ length: 10 }, (_, i) =>
    m.message({ action: 'contentLog', msg: 'test ' + i + ' 123456789' })));
  await m.context.flushLogs();
  assert.equal(m.state.nju_logs.length, 10);
  assert.equal(m.stats.reads, 1);
  assert.equal(m.stats.writes, 1);
  assert.doesNotMatch(JSON.stringify(m.state.nju_logs), /123456789/);
  m.context.addLog('stale');
  await m.message({ action: 'clearLogs' });
  await m.context.flushLogs();
  assert.equal(m.state.nju_logs.length, 0);
});

test('debug data is bounded, redacted, updatable and isolated by session', async () => {
  const m = setup({ nju_debug_session_id: 'run', nju_debug_mode: true });
  const row = { sessionId: 'run', captchaType: 'slider', status: 'pending', startedAt: Date.now(),
    context: { pageUrl: 'https://example.invalid/?token=test' }, debugDetails: { message: '学号 123456789' } };
  for (let i = 0; i <= 100; i++) await m.context.saveDebug({ ...row, recordId: String(i) });
  assert.equal(m.state.nju_debug_index.length, 100);
  assert.equal(m.state.nju_debug_record_run_0, undefined);
  await m.context.saveDebug({ ...row, recordId: '100', status: 'success' });
  assert.equal(m.state.nju_debug_record_run_100.status, 'success');
  assert.equal(m.state.nju_debug_index.length, 100);
  assert.doesNotMatch(JSON.stringify(m.state), /123456789|example.invalid/);
  await m.context.startDebugSession();
  await m.context.saveDebug(row);
  assert.equal(m.state.nju_debug_index.length, 100);
  assert.equal(m.state.nju_debug_record_run_100.status, 'success');
});

test('worker restart restores a task and leaves a foreground tab open', async () => {
  const m = setup();
  m.session.loginTask = { tabId: 15, id: 'persisted', expires: Date.now() + 30000 };
  m.tabs.set(15, { url: success, active: true });
  await m.emit('updated', 15, { url: success + '?from=login' });
  assert.equal(m.state.nju_status, 'active');
  assert.equal(m.session.loginTask, undefined);
  assert.ok(m.tabs.has(15));
});

test('startup resets stale transient status and restores scheduling', async () => {
  const m = setup({ nju_status: 'logging_in', nju_auto_login_pending: true, nju_auto_login_tab_id: 55 });
  await m.emit('install');
  await m.emit('startup');
  assert.equal(m.state.nju_status, 'idle');
  assert.equal(m.state.nju_auto_login_pending, undefined);
  assert.equal(m.state.nju_auto_login_tab_id, undefined);
  assert.ok(m.alarms.has('nju_auth_check'));
  assert.equal(m.tabs.size, 0);
});

test('an idle alarm never closes a document during an outstanding request', async () => {
  const m = setup();
  let release;
  m.chrome.runtime.sendMessage = () => new Promise(resolve => { release = resolve; });
  const pending = m.message({ action: 'prewarmClickCaptcha' });
  await new Promise(setImmediate);
  await m.emit('alarm', { name: 'nju_offscreen_idle' });
  assert.equal(m.stats.closes, 0);
  release({ ok: true });
  await pending;
  assert.ok(m.alarms.has('nju_offscreen_idle'));
});

test('the debug index migrates legacy records, excludes payloads and enforces the byte budget', async () => {
  const m = setup({
    nju_debug_session_id: 'run', nju_debug_mode: true,
    nju_debug_record_old: { id: 'old', sessionId: 'run', status: 'success', imageData: 'mock',
      context: { pageUrl: 'https://example.invalid/?private=1' } }
  });
  const view = await m.message({ action: 'debugSnapshot' });
  assert.equal(view.nju_debug_index.length, 1);
  assert.doesNotMatch(JSON.stringify(view), /imageData|private|pageUrl/);
  m.state.nju_debug_index[0].bytes = 32 * 1024 * 1024;
  await m.context.saveDebug({ sessionId: 'run', recordId: 'fresh', startedAt: Date.now() });
  assert.equal(m.state.nju_debug_index.length, 1);
  assert.equal(m.state.nju_debug_record_old, undefined);
  assert.ok(m.state.nju_debug_record_run_fresh);
});

test('a new session preserves even unindexed legacy records and their original session time', async () => {
  const m = setup({
    nju_debug_session_id: 'legacy', nju_debug_started_at: 1,
    nju_debug_record_old: { id: 'old', sessionId: 'legacy', startedAt: 2, finishedAt: 3 }
  });
  await m.context.startDebugSession();
  const snapshot = await m.message({ action: 'debugSnapshot' });
  assert.notEqual(snapshot.nju_debug_session_id, 'legacy');
  assert.equal(snapshot.nju_debug_index[0].sessionStartedAt, 1);
  assert.equal(snapshot.nju_debug_index[0].key, 'nju_debug_record_old');
  assert.ok(m.state.nju_debug_record_old);
});

test('session deletion is scoped even for equal record IDs and late messages', async () => {
  const m = setup();
  await m.context.startDebugSession();
  const first = m.state.nju_debug_session_id;
  const row = { recordId: 'same', sessionId: first, imageData: 'a' };
  await m.context.saveDebug(row);
  await m.context.startDebugSession();
  const second = m.state.nju_debug_session_id;
  await m.context.saveDebug({ ...row, sessionId: second, imageData: 'b' });
  const [newer, older] = m.state.nju_debug_index;
  assert.equal(m.state[older.key].imageData, 'a');
  assert.equal(m.state[newer.key].imageData, 'b');
  await m.message({ action: 'deleteDebugSession', sessionId: first });
  assert.equal(m.state.nju_debug_session_id, second);
  assert.equal(m.state[older.key], undefined);
  assert.equal(m.state[newer.key].imageData, 'b');
  await m.message({ action: 'deleteDebugSession', sessionId: second });
  assert.notEqual(m.state.nju_debug_session_id, second);
  assert.equal(m.state.nju_debug_mode, true);
  await m.context.saveDebug({ ...row, sessionId: second });
  assert.equal(m.state.nju_debug_index.length, 0);
  assert.equal(m.state[newer.key], undefined);
});

test('capacity eviction crosses session boundaries without erasing an entire session', async () => {
  const m = setup();
  await m.context.startDebugSession();
  const first = m.state.nju_debug_session_id;
  await m.context.saveDebug({ sessionId: first, recordId: 'first', startedAt: 1 });
  await m.context.saveDebug({ sessionId: first, recordId: 'second', startedAt: 2 });
  await m.context.saveDebug({ sessionId: first, recordId: 'first', startedAt: 3, status: 'success' });
  const [keep, evict] = m.state.nju_debug_index;
  assert.equal(evict.startedAt, 1);
  await m.context.startDebugSession();
  m.state.nju_debug_index[1].bytes = 32 * 1024 * 1024 - keep.bytes;
  assert.equal(m.state.nju_debug_index.length, 2);
  await m.context.saveDebug({ sessionId: m.state.nju_debug_session_id, recordId: 'third', startedAt: 4 });
  assert.equal(m.state.nju_debug_index.length, 2);
  assert.equal(m.state[evict.key], undefined);
  assert.equal(m.state[keep.key].sessionId, first);
});

test('deleting the last selected session while disabled does not restart recording', async () => {
  const m = setup({ nju_debug_session_id: 'old', nju_debug_mode: false, nju_debug_index: [] });
  await m.message({ action: 'deleteDebugSession', sessionId: 'old' });
  assert.equal(m.state.nju_debug_mode, false);
  assert.equal(m.state.nju_debug_session_id, null);
});
