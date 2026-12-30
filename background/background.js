function serialQueue() {
  let tail = Promise.resolve();
  return operation => {
    const result = tail.then(operation);
    tail = result.catch(error => console.error(redactText(error.message)));
    return result;
  };
}

importScripts('../privacy.js', 'login.js', 'debug-store.js');

const DEBUG_PAGE_URL = chrome.runtime.getURL('debug/debug.html');
const RECORD_PAGE_URL = chrome.runtime.getURL('record/record.html');
const OFFSCREEN_ALARM = 'nju_offscreen_idle';
const IDLE_MS = 5 * 60000;
const runLogEvent = serialQueue();
const runDocumentEvent = serialQueue();
let pendingLogs = [];
let flushTimer;
let activeRequests = 0;
let idleDeadline = 0;

function flushLogs() {
  clearTimeout(flushTimer);
  flushTimer = null;
  const batch = pendingLogs;
  pendingLogs = [];
  if (!batch.length) return;
  return runLogEvent(async () => {
    const { nju_logs = [] } = await chrome.storage.local.get('nju_logs');
    const logs = nju_logs.concat(batch).slice(-100).map(entry => ({
      ...entry, id: entry.id || crypto.randomUUID(), msg: redactText(entry.msg)
    }));
    await chrome.storage.local.set({ nju_logs: logs });
  });
}

function addLog(msg, level = 'info') {
  pendingLogs.push({ id: crypto.randomUUID(), time: Date.now(), msg: redactText(msg), level });
  if (!flushTimer) flushTimer = setTimeout(flushLogs, 40);
}

function clearLogs() {
  clearTimeout(flushTimer);
  flushTimer = null;
  pendingLogs = [];
  return runLogEvent(() => chrome.storage.local.set({ nju_logs: [] }));
}

async function documentExists() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL('offscreen/offscreen.html')]
  });
  return contexts.length > 0;
}

function ensureOffscreenDocument() {
  return runDocumentEvent(async () => {
    if (!await documentExists()) {
      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html', reasons: ['WORKERS'],
        justification: 'Run ONNX Runtime Web for captcha recognition'
      });
    }
  });
}

function scheduleIdleClose() {
  idleDeadline = Date.now() + IDLE_MS;
  return chrome.alarms.create(OFFSCREEN_ALARM, { when: idleDeadline });
}

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name !== OFFSCREEN_ALARM) return;
  return runDocumentEvent(async () => {
    if (activeRequests || Date.now() < idleDeadline) return scheduleIdleClose();
    if (await documentExists()) await chrome.offscreen.closeDocument();
  });
});

async function offscreenRequest(message, timeoutMs) {
  activeRequests++;
  let timer;
  try {
    await ensureOffscreenDocument();
    const response = await Promise.race([
      chrome.runtime.sendMessage(message),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('离屏文档响应超时')), timeoutMs);
      })
    ]);
    if (!response || response.error) {
      const error = new Error(response?.error || '离屏文档未返回结果');
      error.debugDetails = response?.debugDetails;
      throw error;
    }
    return response;
  } finally {
    clearTimeout(timer);
    if (--activeRequests === 0) scheduleIdleClose().catch(console.error);
  }
}

async function handleSolveClickCaptcha(imageData, context, words) {
  const startedAt = Date.now();
  const data = await chrome.storage.local.get(['nju_debug_mode', 'nju_debug_session_id']);
  const sessionId = data.nju_debug_mode && data.nju_debug_session_id;
  const details = { captchaType: 'click', sessionId, imageData, context, startedAt };
  try {
    const output = await offscreenRequest({
      action: 'offscreen_solveClickCaptcha', imageData, words, captureDebug: Boolean(sessionId)
    }, 60000);
    if (sessionId) saveDebug({ ...details, result: output.result, debugDetails: output.debugDetails });
    return { result: output.result, targetCount: output.targetCount };
  } catch (error) {
    if (sessionId) saveDebug({ ...details, error: error.message, debugDetails: error.debugDetails });
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let result;
  switch (message.action) {
    case 'enableDebugMode': result = enableDebugMode(); break;
    case 'enableRecordMode': result = enableRecordMode(message.studentId); break;
    case 'debugSnapshot': result = runDebugEvent(readDebugState); break;
    case 'deleteDebugSession': result = deleteDebugSession(message.sessionId); break;
    case 'prewarmClickCaptcha':
      result = offscreenRequest({ action: 'offscreen_prewarmClickCaptcha' }, 30000);
      break;
    case 'solveClickCaptcha':
      result = handleSolveClickCaptcha(message.imageData, message.debugContext, message.words);
      break;
    case 'recordSliderCaptchaDebug':
      result = recordSliderDebug(message, sender);
      break;
    case 'loginContext': result = loginContext(sender); break;
    case 'loginComplete': result = reportLogin(message, sender); break;
    case 'clearLogs': result = clearLogs(); break;
    case 'contentLog':
      addLog(message.msg, message.level);
      sendResponse({ ok: true });
      return false;
    default: return false;
  }
  result.then(value => sendResponse(value ?? { ok: true }),
    error => sendResponse({ ok: false, error: redactText(error.message) }));
  return true;
});

async function openToolPage(key, url, reload = false) {
  const state = await chrome.storage.local.get(key);
  if (Number.isInteger(state[key])) {
    try {
      const tab = await chrome.tabs.get(state[key]);
      if (tab.url === url) {
        if (reload) await chrome.tabs.reload(tab.id);
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
        return;
      }
    } catch {
      // The saved tab may have been closed.
    }
  }
  const tab = await chrome.tabs.create({ url, active: true });
  await chrome.storage.local.set({ [key]: tab.id });
}

async function enableDebugMode() {
  await startDebugSession();
  await openToolPage('nju_debug_tab_id', DEBUG_PAGE_URL);
  addLog('Debug 记录页已打开，开始记录验证码识别详情');
}

async function enableRecordMode(studentId) {
  const normalizedStudentId = String(studentId || '').trim();
  if (!normalizedStudentId) throw new Error('缺少学号');
  await chrome.storage.local.remove([
    'nju_record_student_id',
    'nju_record_session_id',
    'nju_record_started_at',
    'nju_slider_recordings'
  ]);
  await openToolPage('nju_record_tab_id', RECORD_PAGE_URL, true);
}
