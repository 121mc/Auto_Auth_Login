// ============================================
// NJU Auto Auth Login - Content Script
// Injected into authserver.nju.edu.cn/authserver/login
// ============================================

(async function () {
  'use strict';

  const log = contentLog;

  async function submitLogin(loginViewDiv) {
    const loginBtn = loginViewDiv.querySelector('#login_submit');
    if (!loginBtn) throw new Error('Login button not found');

    log('Credentials filled; submitting login...');
    const before = captchas.current();
    if (before) await before.done;
    lifetime.check();
    loginBtn.click();

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (leftLoginPage()) return;
      const challenge = captchas.current() || captchas.latest;
      if (challenge && challenge !== before) {
        await challenge.done;
        await waitForLoginOutcome();
        return;
      }
      const errorText = getLoginErrorText();
      if (errorText) throw new Error(`Login failed: ${errorText}`);
      await sleep(100);
    }
    throw Object.assign(new Error('未能确认登录结果'), { unconfirmed: true });
  }

  const context = await chrome.runtime.sendMessage({ action: 'loginContext' }).catch(() => null);
  const lifetime = context?.allowed ? createLoginObserver(context) : null;
  const captchas = await watchCaptchas('nju_auth_auto_login', true, lifetime, context?.taskId);
  if (!lifetime) return;
  const { sleep, leftLoginPage, getLoginErrorText, waitForLoginOutcome } = lifetime;
  try {
    const data = await chrome.storage.local.get(['nju_username', 'nju_password']);
    lifetime.check();
    if (!data.nju_username || !data.nju_password) throw new Error('用户名或密码未配置');
    await performAutoLogin(data.nju_username, data.nju_password);
  } catch (error) {
    if (lifetime.leaving) return;
    log('自动登录未完成，' + error.message, 'error');
    await chrome.runtime.sendMessage({
      action: 'loginComplete', success: false, taskId: context.taskId,
      message: redactText(error.message), unconfirmed: !!error.unconfirmed || lifetime.signal.aborted
    }).catch(() => {});
  } finally {
    captchas.releaseLogin();
    lifetime.dispose();
  }

  // =============================================
  // Main auto-login logic
  // =============================================
  async function performAutoLogin(username, password) {
    // Step 1: Wait for the login container to exist
    log('等待登录容器加载...');
    const options = { signal: lifetime.signal };
    const loginViewDiv = await waitForElement('#loginViewDiv', 10000, document.body, options);
    lifetime.check();

    // Check if password login is already active
    let usernameField = loginViewDiv.querySelector('.m-account #username');
    if (!usernameField) {
      // Need to switch to password login tab
      log('切换到账号登录标签...');
      const pwdLoginLink = await waitForElement('#userNameLogin_a', 5000, document.body, options).catch(() => null);
      lifetime.check();
      if (pwdLoginLink) {
        pwdLoginLink.click();
        // Wait for the form to appear inside loginViewDiv
        try {
          usernameField = await waitForElement('#username', 3000, loginViewDiv, options);
        } catch {
          lifetime.check();
        }
      }

      if (!usernameField) {
        usernameField = loginViewDiv.querySelector('.m-account #username') || loginViewDiv.querySelector('#username');
      }
      if (!usernameField) {
        throw new Error('找不到用户名输入框');
      }
    }

    // Step 3: Fill username and password in the same turn.
    log('并行填写用户名和密码...');
    const passwordField = loginViewDiv.querySelector('.m-account #password') ||
                          loginViewDiv.querySelector('#password');
    if (!passwordField) {
      throw new Error('找不到密码输入框');
    }

    usernameField.removeAttribute('readonly');
    passwordField.removeAttribute('readonly');
    setNativeValue(usernameField, username);
    setNativeValue(passwordField, password);
    usernameField.dispatchEvent(new Event('input', { bubbles: true }));
    usernameField.dispatchEvent(new Event('change', { bubbles: true }));
    passwordField.dispatchEvent(new Event('input', { bubbles: true }));
    passwordField.dispatchEvent(new Event('change', { bubbles: true }));
    usernameField.dispatchEvent(new Event('focusout', { bubbles: true }));
    usernameField.dispatchEvent(new Event('blur', { bubbles: true }));

    await submitLogin(loginViewDiv);
  }

  // =============================================
  // Utility functions
  // =============================================

  function setNativeValue(element, value) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value'
    ).set;
    nativeInputValueSetter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }
})();
