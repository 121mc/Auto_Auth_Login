const CHECK_ALARM = 'nju_auth_check';
const LOGIN_TIMEOUT = 'nju_login_timeout';
const LOGIN_URL = 'https://authserver.nju.edu.cn/authserver/login';
const SUCCESS_URL = 'https://authserver.nju.edu.cn/personalInfo/personCenter/index.html';
const SETTINGS = ['nju_enabled', 'nju_auth_auto_login', 'nju_page_auto_login', 'nju_username', 'nju_password'];

let currentLogin;
let request;
let generation = 0;
const runLoginEvent = serialQueue();

function isPage(url, expected) {
  return typeof url === 'string' && url.split(/[?#]/, 1)[0] === expected;
}

async function getLogin() {
  if (currentLogin === undefined) {
    const { loginTask } = await chrome.storage.session.get('loginTask');
    currentLogin = loginTask || null;
  }
  return currentLogin;
}

async function clearLogin() {
  currentLogin = null;
  await chrome.storage.session.remove('loginTask');
  await chrome.alarms.clear(LOGIN_TIMEOUT);
}

async function closeOwnedTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active || tab.pendingUrl) return;
    if (isPage(tab.url, LOGIN_URL) || isPage(tab.url, SUCCESS_URL) || tab.url === 'about:blank') {
      await chrome.tabs.remove(tabId);
    }
  } catch {
    // The user may already have closed this tab.
  }
}

async function openLogin() {
  if (await getLogin()) return;
  let tab;
  try {
    // Bind the task before navigation can start a content script.
    tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    currentLogin = { tabId: tab.id, id: crypto.randomUUID(), expires: Date.now() + 120000 };
    await chrome.storage.session.set({ loginTask: currentLogin });
    await chrome.alarms.create(LOGIN_TIMEOUT, { when: currentLogin.expires });
    await chrome.storage.local.set({ nju_status: 'logging_in' });
    await chrome.tabs.update(tab.id, { url: LOGIN_URL });
    addLog('已打开后台登录页面');
  } catch (error) {
    await clearLogin();
    if (tab) await closeOwnedTab(tab.id);
    throw error;
  }
}

async function recordResult(success, message, manual = false) {
  if (!success) {
    await chrome.storage.local.set({ nju_status: 'error' });
    addLog('自动登录失败，' + (message || '原因未知'), 'error');
    return;
  }
  const { nju_login_count = 0 } = await chrome.storage.local.get('nju_login_count');
  await chrome.storage.local.set({ nju_status: 'active', nju_login_count: nju_login_count + 1 });
  addLog((manual ? '页面' : '后台') + '自动登录成功', 'success');
}

async function finishLogin(task, success, message, close = true) {
  if (!task || currentLogin?.id !== task.id) return;
  await clearLogin();
  await recordResult(success, message);
  if (close) await closeOwnedTab(task.tabId);
}

function loginContext(sender) {
  return runLoginEvent(async () => {
    if (!sender.tab || !isPage(sender.url, LOGIN_URL)) return { allowed: false };
    const task = await getLogin();
    const owned = task?.tabId === sender.tab.id;
    const data = await chrome.storage.local.get(['nju_auth_auto_login', 'nju_page_auto_login']);
    const enabled = data.nju_auth_auto_login ?? (data.nju_page_auto_login === true);
    return { allowed: enabled && (!task || owned), taskId: owned ? task.id : null };
  });
}

function reportLogin(message, sender) {
  return runLoginEvent(async () => {
    if (!sender.tab || !isPage(sender.url, LOGIN_URL)) return;
    if (message.success && sender.tab.url &&
        !isPage(sender.tab.url, LOGIN_URL) && !isPage(sender.tab.url, SUCCESS_URL)) return;
    const task = await getLogin();
    if (task) {
      if (task.tabId !== sender.tab.id || task.id !== message.taskId) return;
      await finishLogin(task, message.success === true, message.message);
    } else if (message.taskId === null) {
      await recordResult(message.success === true, message.message, true);
    }
  });
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!change.url || isPage(change.url, LOGIN_URL) || change.url === 'about:blank') return;
  if (currentLogin !== undefined && currentLogin?.tabId !== tabId) return;
  return runLoginEvent(async () => {
    const task = await getLogin();
    if (task?.tabId !== tabId) return;
    if (isPage(change.url, SUCCESS_URL)) {
      await finishLogin(task, true);
    } else {
      await finishLogin(task, false, '登录页跳转到未确认的地址', false);
    }
  });
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (currentLogin !== undefined && currentLogin?.tabId !== tabId) return;
  return runLoginEvent(async () => {
    const task = await getLogin();
    if (task?.tabId === tabId) await finishLogin(task, false, '登录页已关闭', false);
  });
});

async function scheduleCheck(enabled) {
  if (!enabled) {
    await chrome.alarms.clear(CHECK_ALARM);
    await chrome.storage.local.set({ nju_next_check: null, nju_status: 'disabled' });
    return;
  }
  const when = Date.now() + Math.round((3 + Math.random() * 2) * 60000);
  await chrome.alarms.create(CHECK_ALARM, { when });
  await chrome.storage.local.set({ nju_next_check: when });
}

async function sessionActive(signal) {
  const response = await fetch(LOGIN_URL, {
    redirect: 'follow', credentials: 'include', cache: 'no-store', signal
  });
  if (!response.ok) throw new Error('认证服务返回 HTTP ' + response.status);
  if (isPage(response.url, SUCCESS_URL)) return true;
  if (isPage(response.url, LOGIN_URL)) {
    const html = await response.text();
    if (/pwdFromId|loginViewDiv|login_submit/.test(html)) return false;
  }
  throw new Error('无法确认认证服务返回的页面');
}

function reconcileChecks(checkNow, changed = false) {
  if (changed) {
    generation++;
    request?.abort();
  }
  const version = generation;
  return runLoginEvent(async () => {
    if (version !== generation) return;
    const data = await chrome.storage.local.get(SETTINGS);
    const enabled = data.nju_enabled && (data.nju_auth_auto_login ?? data.nju_page_auto_login);
    // Arm the next independent alarm before any early return or network I/O.
    await scheduleCheck(enabled);
    const task = await getLogin();
    if (task && (!enabled || changed || task.expires <= Date.now())) {
      await clearLogin();
      await closeOwnedTab(task.tabId);
    }
    if (!enabled || currentLogin || version !== generation) return;
    if (!checkNow) {
      await chrome.alarms.clear(LOGIN_TIMEOUT);
      const { nju_status } = await chrome.storage.local.get('nju_status');
      if (nju_status === 'checking' || nju_status === 'logging_in') {
        await chrome.storage.local.set({ nju_status: 'idle' });
      }
      return;
    }
    if (!data.nju_username || !data.nju_password) {
      await chrome.storage.local.set({ nju_status: 'idle' });
      addLog('未配置用户名或密码，跳过本次检查', 'warn');
      return;
    }

    request = new AbortController();
    const timer = setTimeout(() => request.abort(), 15000);
    try {
      await chrome.storage.local.set({ nju_status: 'checking', nju_last_check: Date.now() });
      const active = await sessionActive(request.signal);
      if (version !== generation) return;
      if (active) {
        await chrome.storage.local.set({ nju_status: 'active' });
        addLog('登录有效，无需重新登录', 'success');
      } else {
        await openLogin();
      }
    } catch (error) {
      if (version !== generation) return;
      await chrome.storage.local.set({ nju_status: 'error' });
      addLog(request.signal.aborted ? '检查登录状态超时' : '检查登录状态失败，' + error.message, 'error');
    } finally {
      clearTimeout(timer);
      request = null;
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !SETTINGS.some(key => key in changes)) return;
  return reconcileChecks(true, true);
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === CHECK_ALARM) return reconcileChecks(true);
  if (name === LOGIN_TIMEOUT) return runLoginEvent(async () => {
    const task = await getLogin();
    if (task && task.expires <= Date.now()) await finishLogin(task, false, '后台登录超时');
  });
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.remove(['nju_auto_login_pending', 'nju_auto_login_tab_id']);
  await reconcileChecks(false);
});
chrome.runtime.onStartup.addListener(() => reconcileChecks(false));
