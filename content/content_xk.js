// ============================================
// NJU Auto Auth Login - Elective System Login
// Injected into: https://xk.nju.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do
// ============================================

(function () {
  'use strict';

  const MAX_RETRIES = 10;

  const log = (msg, level) => contentLog('[选课] ' + msg, level);

  function setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    ).set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function fillLoginCredentials() {
    const [data, loginNameInput, loginPwdInput] = await Promise.all([
      chrome.storage.local.get(['nju_username', 'nju_password']),
      waitForElement('#loginName', 15000),
      waitForElement('#loginPwd', 15000)
    ]);

    if (!data.nju_username || !data.nju_password) {
      throw new Error('插件中尚未保存学号或密码');
    }

    setInputValue(loginNameInput, data.nju_username);
    setInputValue(loginPwdInput, data.nju_password);
    log('已从插件存储填充学号和密码');

    return {
      username: data.nju_username,
      password: data.nju_password
    };
  }

  // ---- Detect whether a wrong-captcha error is visible ----
  function isCaptchaError() {
    // Common error container selectors for this page
    const selectors = [
      '.cv-error-msg',
      '.cv-tips',
      '[class*="error"]',
      '[class*="tip"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.offsetParent !== null) {
        const txt = el.textContent.trim();
        if (txt.includes('验证码') || txt.includes('错误') || txt.includes('失败')) {
          return true;
        }
      }
    }
    return false;
  }

  function isInferenceEngineError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return /ERROR_CODE|output tensor|non-tensor|ONNX|WASM|worker/i.test(message);
  }

  // ---- Detect whether the "select round" confirmation dialog appeared ----
  function findConfirmButton() {
    // Try exact selector first
    const byIndex = document.querySelector('button[data-index="0"].bh-btn-primary');
    if (byIndex && byIndex.offsetParent !== null) return byIndex;

    // Fallback: find visible button containing text "确认"
    const all = document.querySelectorAll('button.bh-btn-primary');
    for (const btn of all) {
      if (btn.offsetParent !== null && btn.textContent.trim().includes('确认')) {
        return btn;
      }
    }
    return null;
  }

  function findCourseButton() {
    const courseButton = document.getElementById('courseBtn');
    if (courseButton && !courseButton.disabled && courseButton.offsetParent !== null) {
      return courseButton;
    }
    return null;
  }

  const actionSelector = 'button.bh-btn-primary, #courseBtn, .cv-error-msg, .cv-tips, [class*="error"], [class*="tip"]';

  function affectsAction(change) {
    const node = change.target;
    if (change.type === 'characterData') return !!node.parentElement?.closest(actionSelector);
    if (node.closest(actionSelector)) return true;
    if (change.type === 'attributes') return !!node.querySelector(actionSelector);
    return Array.from(change.addedNodes).some(child =>
      child.nodeType === 1 && (child.matches(actionSelector) || child.querySelector(actionSelector))
    );
  }

  async function waitForPostLoginAction(timeout = 20000) {
    try {
      return await waitForElement(() => {
        const confirm = findConfirmButton();
        if (confirm) return { type: 'confirm', button: confirm };
        const course = findCourseButton();
        if (course) return { type: 'course', button: course };
        return isCaptchaError() ? { type: 'captcha-error' } : null;
      }, timeout, document.body, {
        attributes: ['class', 'style', 'disabled'], text: true, relevant: affectsAction
      });
    } catch {
      return { type: 'timeout' };
    }
  }

  async function clickCourseButton(timeout = 20000) {
    const button = await waitForElement(findCourseButton, timeout, document.body, {
      attributes: ['class', 'style', 'disabled'], relevant: affectsAction,
      error: '确认轮次后未找到可点击的“开始选课”按钮'
    });
    button.click();
    log('✅ 已点击“开始选课”按钮');
  }

  async function confirmRoundAndStartCourse(confirmButton) {
    confirmButton.click();
    log('✅ 已点击确认按钮，等待“开始选课”按钮...');
    await clickCourseButton();
  }

  // ---- Main automation loop ----
  async function run(captchas) {
    log('选课页面自动化启动');

    try {
      const credentials = await fillLoginCredentials();
      let previous = null;
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        const challenge = await captchas.waitForNext(previous, 15000);
        previous = challenge;
        try {
          await challenge.done;
          captchas.check();
          const next = captchas.current();
          if (next && next !== challenge) continue;
          const loginBtn = document.getElementById('studentLoginBtn');
          if (!loginBtn) throw new Error('找不到登录按钮 #studentLoginBtn');
          const loginNameInput = document.getElementById('loginName');
          const loginPwdInput = document.getElementById('loginPwd');
          if (loginNameInput.value !== credentials.username) {
            setInputValue(loginNameInput, credentials.username);
          }
          if (loginPwdInput.value !== credentials.password) {
            setInputValue(loginPwdInput, credentials.password);
          }
          loginBtn.click();
          log('已点击登录按钮，等待响应...');

          const postLoginAction = await waitForPostLoginAction();
          captchas.check();
          if (postLoginAction.type === 'confirm') {
            log('✅ 登录成功！检测到选轮次弹窗，点击确认...');
            await confirmRoundAndStartCourse(postLoginAction.button);
            return;
          }

          if (postLoginAction.type === 'course') {
            log('✅ 登录成功！检测到“开始选课”按钮，准备点击...');
            await clickCourseButton();
            return;
          }

          log(postLoginAction.type === 'captcha-error' ? '验证码错误，等待重试' : '登录响应超时，等待重试', 'warn');
        } catch (err) {
          if (isInferenceEngineError(err)) {
            log(`验证码识别引擎错误，停止自动化: ${err.message}`, 'error');
            return;
          }
          log(`本次尝试失败: ${err.message}，刷新验证码重试...`, 'warn');
        }
        captchas.check();
        if (captchas.current() === challenge) challenge.refresh?.();
      }

      log(`已达最大重试次数 (${MAX_RETRIES})，停止自动化`, 'error');
    } catch (err) {
      log(`自动化流程出错: ${err.message}`, 'error');
    }
  }

  watchCaptchas('nju_course_auto_login', true).then(captchas => {
    if (captchas.enabled) run(captchas);
  });
})();
