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

  const { waitForFrames, sleep, waitForVerification } =
    createCaptchaTiming(signal, check, leftLoginPage, getLoginErrorText);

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
    throw Object.assign(new Error('验证码已处理，但未能确认登录结果'), { unconfirmed: true });
  }

  return {
    signal, check, dispose, sleep, waitForFrames,
    get leaving() { return leaving; },
    getLoginErrorText, leftLoginPage, waitForVerification, waitForLoginOutcome
  };
}
