// ============================================
// NJU Auto Auth Login - Popup Script
// ============================================

document.addEventListener('DOMContentLoaded', async () => {
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const authAutoLoginToggle = document.getElementById('authAutoLoginToggle');
  const periodicCheckToggle = document.getElementById('periodicCheckToggle');
  const periodicCheckRow = document.getElementById('periodicCheckRow');
  const courseAutoLoginToggle = document.getElementById('courseAutoLoginToggle');
  const selearningAutoLoginToggle = document.getElementById('selearningAutoLoginToggle');
  const saveBtn = document.getElementById('saveBtn');
  const togglePasswordBtn = document.getElementById('togglePassword');
  const clearLogBtn = document.getElementById('clearLogBtn');
  const logArea = document.getElementById('logArea');
  const statusCard = document.getElementById('statusCard');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const nextCheckTime = document.getElementById('nextCheckTime');

  // ----- Load saved settings -----
  const data = await chrome.storage.local.get([
    'nju_username', 'nju_password', 'nju_enabled',
    'nju_auth_auto_login', 'nju_course_auto_login', 'nju_selearning_auto_login', 'nju_page_auto_login',
    'nju_last_check', 'nju_next_check', 'nju_login_count',
    'nju_status', 'nju_logs'
  ]);

  if (data.nju_username) usernameInput.value = data.nju_username;
  if (data.nju_password) passwordInput.value = data.nju_password;

  // Keep existing installations working until each new toggle is changed once.
  const legacyPageAutomation = data.nju_page_auto_login === true;
  authAutoLoginToggle.checked = data.nju_auth_auto_login ?? legacyPageAutomation;
  periodicCheckToggle.checked = authAutoLoginToggle.checked && data.nju_enabled === true;
  courseAutoLoginToggle.checked = data.nju_course_auto_login ?? legacyPageAutomation;
  selearningAutoLoginToggle.checked = data.nju_selearning_auto_login === true;
  updatePeriodicCheckAvailability();
  updateStatus(data.nju_status || 'idle');
  updateNextCheckDisplay(data.nju_next_check);
  renderLogs(data.nju_logs || []);

  // ----- Toggle password visibility -----
  togglePasswordBtn.addEventListener('click', () => {
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    togglePasswordBtn.setAttribute('aria-label', isPassword ? '隐藏密码' : '显示密码');
    togglePasswordBtn.querySelector('.eye-open').style.display = isPassword ? 'none' : 'block';
    togglePasswordBtn.querySelector('.eye-closed').style.display = isPassword ? 'block' : 'none';
  });

  // ----- Save credentials -----
  saveBtn.addEventListener('click', async () => {
    const enteredUsername = usernameInput.value.trim();
    const password = passwordInput.value;
    const debugPrefix = '--debug-';
    const recordPrefix = '--record-';
    const recordMode = enteredUsername.startsWith(recordPrefix);
    const debugMode = enteredUsername.startsWith(debugPrefix);
    const username = recordMode
      ? enteredUsername.slice(recordPrefix.length).trim()
      : (debugMode ? enteredUsername.slice(debugPrefix.length).trim() : enteredUsername);

    if (recordMode) {
      if (!username) {
        showToast('请在 --record- 后填写学号', 'error');
        return;
      }
      let response;
      try {
        response = await chrome.runtime.sendMessage({ action: 'enableRecordMode', studentId: username });
      } catch (err) {
        response = { ok: false, error: err.message };
      }
      if (!response || response.ok !== true) {
        showToast('Record 模式开启失败: ' + (response?.error || '未知错误'), 'error');
        return;
      }
      usernameInput.value = username;
      showToast('Record 模式已开启', 'success');
      addLog('Record 模式已开启，轨迹仅保存在本地模拟页面（' + username + '）');
      return;
    }

    if (!username || !password) {
      showToast(debugMode ? '请在 --debug- 后填写真实学号' : '请填写学号和密码', 'error');
      return;
    }

    await chrome.storage.local.set({
      nju_username: username,
      nju_password: password,
      nju_debug_mode: debugMode,
    });

    // Never leave the debug marker in the visible or stored username. Both
    // supported login pages must receive the user's real student number.
    usernameInput.value = username;

    if (debugMode) {
      let response;
      try {
        response = await chrome.runtime.sendMessage({ action: 'enableDebugMode' });
      } catch (err) {
        response = { ok: false, error: err.message };
      }
      if (!response || response.ok !== true) {
        showToast(`Debug 模式开启失败: ${response?.error || '未知错误'}`, 'error');
        return;
      }
      showToast('Debug 模式已开启', 'success');
      addLog(`Debug 模式已开启，登录账号为 ${username}`);
    } else {
      showToast('学号和密码已保存', 'success');
      addLog('学号和密码已保存，Debug 模式未开启');
    }
  });

  // ----- Toggle settings save immediately -----
  authAutoLoginToggle.addEventListener('change', async () => {
    const enabled = authAutoLoginToggle.checked;
    await chrome.storage.local.set({ nju_auth_auto_login: enabled });

    if (!enabled) {
      periodicCheckToggle.checked = false;
      await chrome.storage.local.set({ nju_enabled: false });
      chrome.runtime.sendMessage({ action: 'updateSettings', enabled: false });
    }
    updatePeriodicCheckAvailability();
    showToast(enabled ? '统一身份认证自动登录已开启' : '统一身份认证自动登录已关闭', 'success');
  });

  periodicCheckToggle.addEventListener('change', async () => {
    if (!authAutoLoginToggle.checked) {
      periodicCheckToggle.checked = false;
      return;
    }

    const enabled = periodicCheckToggle.checked;
    await chrome.storage.local.set({ nju_enabled: enabled });
    chrome.runtime.sendMessage({ action: 'updateSettings', enabled });
    showToast(enabled ? '定时检查已开启' : '定时检查已关闭', 'success');
  });

  courseAutoLoginToggle.addEventListener('change', async () => {
    const enabled = courseAutoLoginToggle.checked;
    await chrome.storage.local.set({ nju_course_auto_login: enabled });
    showToast(enabled ? '选课页面自动登录已开启' : '选课页面自动登录已关闭', 'success');
  });

  selearningAutoLoginToggle.addEventListener('change', async () => {
    const enabled = selearningAutoLoginToggle.checked;
    await chrome.storage.local.set({ nju_selearning_auto_login: enabled });
    showToast(enabled ? 'selearning 自动跳转已开启' : 'selearning 自动跳转已关闭', 'success');
  });

  function updatePeriodicCheckAvailability() {
    const enabled = authAutoLoginToggle.checked;
    periodicCheckToggle.disabled = !enabled;
    periodicCheckRow.classList.toggle('is-disabled', !enabled);
  }

  // ----- Clear logs -----
  clearLogBtn.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    await chrome.storage.local.set({ nju_logs: [] });
    renderLogs([]);
  });

  // ----- Listen for status updates from background -----
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes.nju_status) {
      updateStatus(changes.nju_status.newValue);
    }
    if (changes.nju_next_check) {
      updateNextCheckDisplay(changes.nju_next_check.newValue);
    }
    if (changes.nju_logs) {
      renderLogs(changes.nju_logs.newValue || []);
    }
  });

  // ----- Helper Functions -----

  function updateStatus(status) {
    statusCard.className = 'status-card';
    switch (status) {
      case 'active':
        statusCard.classList.add('active');
        statusText.textContent = '登录有效';
        break;
      case 'checking':
        statusCard.classList.add('checking');
        statusText.textContent = '正在检查...';
        break;
      case 'logging_in':
        statusCard.classList.add('checking');
        statusText.textContent = '正在登录...';
        break;
      case 'error':
        statusCard.classList.add('error');
        statusText.textContent = '登录失败';
        break;
      case 'disabled':
        statusText.textContent = '已禁用';
        break;
      default:
        statusText.textContent = '未配置';
    }
  }

  function updateNextCheckDisplay(timestamp) {
    if (!timestamp) {
      nextCheckTime.textContent = '-';
      return;
    }
    const d = new Date(timestamp);
    const now = Date.now();
    if (timestamp > now) {
      const diffMs = timestamp - now;
      const diffMin = Math.floor(diffMs / 60000);
      const diffSec = Math.floor((diffMs % 60000) / 1000);
      nextCheckTime.textContent = `${diffMin}分${diffSec}秒后`;
    } else {
      nextCheckTime.textContent = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
  }

  function renderLogs(logs) {
    if (!logs || logs.length === 0) {
      logArea.innerHTML = '<div class="log-empty">暂无日志</div>';
      return;
    }
    logArea.innerHTML = logs.slice(-50).map(log => {
      const levelClass = log.level === 'error' ? 'log-error' :
                         log.level === 'success' ? 'log-success' :
                         log.level === 'warn' ? 'log-warn' : '';
      const time = new Date(log.time).toLocaleTimeString('zh-CN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
      return `<div class="log-entry ${levelClass}"><span class="log-time">[${time}]</span>${escapeHtml(log.msg)}</div>`;
    }).join('');
    logArea.scrollTop = logArea.scrollHeight;
  }

  async function addLog(msg, level = 'info') {
    const data = await chrome.storage.local.get('nju_logs');
    const logs = data.nju_logs || [];
    logs.push({ time: Date.now(), msg, level });
    // Keep last 100 entries
    if (logs.length > 100) logs.splice(0, logs.length - 100);
    await chrome.storage.local.set({ nju_logs: logs });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function showToast(msg, type = 'info') {
    let toast = document.querySelector('.toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'toast';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.className = 'toast' + (type === 'success' ? ' toast-success' : type === 'error' ? ' toast-error' : '');

    // Trigger reflow for animation
    void toast.offsetWidth;
    toast.classList.add('show');

    setTimeout(() => {
      toast.classList.remove('show');
    }, 2000);
  }

  // Update next check time periodically
  setInterval(async () => {
    const d = await chrome.storage.local.get('nju_next_check');
    updateNextCheckDisplay(d.nju_next_check);
  }, 1000);
});
