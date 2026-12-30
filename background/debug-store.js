const DEBUG_PREFIX = 'nju_debug_record_';
const DEBUG_LIMIT = 100;
const DEBUG_BYTES = 32 * 1024 * 1024;
const runDebugEvent = serialQueue();

function summary(record, key) {
  const { id, sessionId, status, captchaType, source, startedAt, finishedAt, durationMs } = record;
  const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
  return {
    id, key, sessionId, status, captchaType, source, startedAt, finishedAt, durationMs,
    bytes, revision: crypto.randomUUID()
  };
}

async function readDebugState() {
  const data = await chrome.storage.local.get([
    'nju_debug_mode', 'nju_debug_session_id', 'nju_debug_started_at', 'nju_debug_index'
  ]);
  let rows = data.nju_debug_index;
  if (rows && rows.every(row => row.key && row.sessionStartedAt != null)) return data;

  // Read old payloads only on installations that predate the summary index.
  if (!rows) {
    rows = [];
    const keys = chrome.storage.local.getKeys
      ? await chrome.storage.local.getKeys()
      : Object.keys(await chrome.storage.local.get());
    for (const key of keys.filter(key => key.startsWith(DEBUG_PREFIX))) {
      const record = (await chrome.storage.local.get(key))[key];
      if (record?.sessionId) rows.push(summary(redactDebug(record), key));
    }
  }
  const starts = new Map();
  for (const row of rows) {
    const time = row.sessionStartedAt ?? row.startedAt ?? row.finishedAt;
    starts.set(row.sessionId, Math.min(starts.get(row.sessionId) ?? time, time));
  }
  for (const row of rows) {
    row.key ??= DEBUG_PREFIX + row.id;
    row.startedAt ??= row.finishedAt - (row.durationMs || 0);
    row.sessionStartedAt ??= (row.sessionId === data.nju_debug_session_id && data.nju_debug_started_at)
      || starts.get(row.sessionId);
  }
  data.nju_debug_index = rows.sort((a, b) => b.startedAt - a.startedAt);
  await chrome.storage.local.set({ nju_debug_index: rows });
  return data;
}

function newSession() {
  return { nju_debug_mode: true, nju_debug_session_id: crypto.randomUUID(), nju_debug_started_at: Date.now() };
}

function startDebugSession() {
  return runDebugEvent(async () => {
    // Capture the old session's start time before replacing the active pointer.
    await readDebugState();
    await chrome.storage.local.set(newSession());
  });
}

function deleteDebugSession(sessionId) {
  return runDebugEvent(async () => {
    if (!sessionId || typeof sessionId !== 'string') throw new Error('请选择要删除的会话');
    const data = await readDebugState();
    const rows = data.nju_debug_index;
    const keys = rows.filter(row => row.sessionId === sessionId).map(row => row.key);
    const next = { nju_debug_index: rows.filter(row => row.sessionId !== sessionId) };
    if (sessionId === data.nju_debug_session_id) {
      Object.assign(next, data.nju_debug_mode ? newSession() : {
        nju_debug_session_id: null, nju_debug_started_at: null
      });
    }
    await chrome.storage.local.set(next);
    if (keys.length) await chrome.storage.local.remove(keys);
  });
}

function saveDebug(details, loginOutcome = null) {
  const finishedAt = Date.now();
  return runDebugEvent(async () => {
    const data = await readDebugState();
    const sessionId = data.nju_debug_session_id;
    if (!data.nju_debug_mode || !sessionId || details.sessionId !== sessionId) {
      return { ok: false, skipped: true, error: '调试会话已结束' };
    }
    const id = details.recordId || crypto.randomUUID();
    const previous = data.nju_debug_index.find(row => row.sessionId === sessionId && row.id === id);
    const key = previous?.key ?? DEBUG_PREFIX + sessionId + '_' + id;
    if (loginOutcome) {
      if (previous?.status !== 'pending') return { ok: false, skipped: true };
      const saved = (await chrome.storage.local.get(key))[key];
      if (!saved || saved.sessionId !== sessionId) return { ok: false, skipped: true };
      details = {
        ...saved,
        status: ({ confirmed: 'success', failed: 'error' })[loginOutcome.type] || loginOutcome.type,
        error: loginOutcome.type === 'confirmed' ? '' : loginOutcome.message,
        debugDetails: {
          ...saved.debugDetails, loginOutcome, stage: '登录流程已结束',
          timings: { ...saved.debugDetails?.timings, totalAttemptMs: finishedAt - saved.startedAt }
        }
      };
    }
    const record = redactDebug({
      id, sessionId, captchaType: details.captchaType,
      source: details.captchaType === 'click' ? '选课系统' : '统一身份认证',
      imageData: details.imageData, result: details.result ?? null,
      status: details.status || (details.error ? 'error' : 'success'),
      error: details.error || '', startedAt: previous?.startedAt ?? details.startedAt ?? finishedAt,
      finishedAt, context: details.context || {}, debugDetails: details.debugDetails || null
    });
    record.durationMs = finishedAt - record.startedAt;
    const row = summary(record, key);
    row.sessionStartedAt = data.nju_debug_started_at ?? previous?.sessionStartedAt ?? record.startedAt;
    if (row.bytes > DEBUG_BYTES) throw new Error('单条调试记录超过容量限制');
    const rows = data.nju_debug_index.filter(item => item.key !== key);
    const position = previous ? data.nju_debug_index.indexOf(previous) : 0;
    rows.splice(position, 0, row);
    rows.sort((a, b) => b.startedAt - a.startedAt);
    let bytes = rows.reduce((sum, item) => sum + item.bytes, 0);
    const evicted = [];
    while (rows.length > DEBUG_LIMIT || bytes > DEBUG_BYTES) {
      const old = rows.pop();
      bytes -= old.bytes;
      evicted.push(old.key);
    }
    if (evicted.includes(key)) return { ok: false, skipped: true, error: '调试记录已超出保留范围' };
    await chrome.storage.local.set({ [key]: record, nju_debug_index: rows });
    if (evicted.length) await chrome.storage.local.remove(evicted);
    return { ok: true };
  }).catch(error => ({ ok: false, error: redactText(error.message) }));
}
