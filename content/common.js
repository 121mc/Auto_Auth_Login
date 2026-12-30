function waitForElement(target, timeout = 10000, root = document.body, options = {}) {
  const find = typeof target === 'function' ? target : () => root.querySelector(target);
  return new Promise((resolve, reject) => {
    const { signal } = options;
    signal?.throwIfAborted();
    const initial = find();
    if (initial) return resolve(initial);
    const observer = new MutationObserver(changes => {
      if (!options.relevant || changes.some(options.relevant)) check();
    });
    const timer = setTimeout(() => check(true), timeout);
    function cleanup() {
      observer.disconnect();
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
    function check(expired = false) {
      const element = find();
      if (!element && !expired) return;
      cleanup();
      if (element) resolve(element);
      else reject(new Error(options.error || '等待页面元素超时'));
    }
    observer.observe(root, {
      childList: true, subtree: true,
      ...(options.attributes && { attributeFilter: options.attributes }),
      characterData: Boolean(options.text)
    });
  });
}

function contentLog(msg, level = 'info') {
  chrome.runtime.sendMessage({ action: 'contentLog', msg: redactText(msg), level }).catch(() => {});
}

function createCaptchaTiming(signal, check = () => signal.throwIfAborted(),
                             hasLeft = () => false, getError = () => '') {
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

  async function waitForVerification(container) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (hasLeft()) return { type: 'redirect', message: '页面已跳转，等待后台确认' };
      if (container.classList.contains('sliderContainer_success')) {
        return { type: 'success-class', message: '滑块校验已通过' };
      }
      const errorText = getError();
      if (errorText) throw new Error('登录失败，' + errorText);
      if (container.classList.contains('sliderContainer_fail')) {
        return { type: 'failure-class', message: '滑块校验失败' };
      }
      await sleep(100);
    }
    return { type: 'timeout', message: '滑块校验结果未确认' };
  }

  return { signal, check, waitForFrames, sleep, waitForVerification };
}

function isCaptchaVisible(element) {
  if (!element || !element.isConnected) return false;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' &&
         Number(style.opacity || 1) !== 0 && element.getClientRects().length > 0;
}
