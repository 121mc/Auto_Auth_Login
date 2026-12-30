function createLoginObserver(context) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = message => controller.abort(new Error(message));
  let leaving = false;
  const onHide = () => {
    leaving = true;
    cancel('登录页面已离开');
  };
  const onSettings = (changes, area) => {
    if (area !== 'local') return;
    const keys = ['nju_auth_auto_login', 'nju_page_auto_login', 'nju_username', 'nju_password'];
    if (!context.manual) keys.push('nju_enabled');
    if (keys.some(key => key in changes)) cancel('登录设置已变更');
  };
  const timer = setTimeout(() => cancel('登录任务超时'), Math.max(0, context.expires - Date.now()));
  window.addEventListener('pagehide', onHide);
  chrome.storage.onChanged.addListener(onSettings);

  function check() {
    if (Date.now() >= context.expires) cancel('登录任务超时');
    signal.throwIfAborted();
  }

  function dispose() {
    clearTimeout(timer);
    window.removeEventListener('pagehide', onHide);
    chrome.storage.onChanged.removeListener(onSettings);
  }

  function waitForFrames(step) {
    check();
    return new Promise((resolve, reject) => {
      let frame;
      function cleanup() {
        cancelAnimationFrame(frame);
        signal.removeEventListener('abort', abort);
      }
      function abort() {
        cleanup();
        reject(signal.reason);
      }
      function tick(now) {
        if (signal.aborted) return;
        try {
          check();
          if (!step(now)) {
            frame = requestAnimationFrame(tick);
            return;
          }
          cleanup();
          resolve();
        } catch (error) {
          cleanup();
          reject(error);
        }
      }
      signal.addEventListener('abort', abort, { once: true });
      frame = requestAnimationFrame(tick);
    });
  }

  function sleep(ms) {
    check();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, ms);
      function abort() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  function getLoginErrorText() {
    const errorTip = document.querySelector('.login-main #showErrorTip');
    return errorTip ? errorTip.textContent.trim() : '';
  }

  function leftLoginPage() {
    check();
    return window.location.href.split(/[?#]/, 1)[0] !== context.loginUrl;
  }

  async function waitForLoginOutcome() {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (leftLoginPage()) return;
      const errorText = getLoginErrorText();
      if (errorText) throw new Error('登录失败，' + errorText);
      await sleep(100);
    }
    throw Object.assign(new Error('滑块已通过，但未能确认登录结果'), { unconfirmed: true });
  }

  async function waitForVerification(container) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (leftLoginPage()) return { type: 'redirect', message: '页面已跳转，等待后台确认' };
      if (container.classList.contains('sliderContainer_success')) {
        return { type: 'success-class', message: '滑块校验已通过' };
      }
      const errorText = getLoginErrorText();
      if (errorText) throw new Error('登录失败，' + errorText);
      if (container.classList.contains('sliderContainer_fail')) {
        return { type: 'failure-class', message: '滑块校验失败' };
      }
      await sleep(100);
    }
    return { type: 'timeout', message: '滑块校验结果未确认' };
  }

  return {
    signal, check, dispose, sleep, waitForFrames,
    get leaving() { return leaving; },
    getLoginErrorText, leftLoginPage, waitForVerification, waitForLoginOutcome
  };
}
