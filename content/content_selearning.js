// ============================================
// NJU_Auto - SeLearning CAS Auto-Click Content Script
// Injected into: https://selearning.nju.edu.cn/login/index.php*
// ============================================

(function () {
  'use strict';

  function log(msg, level = 'info') {
    console.log(`[NJU_Auto][selearning][${level}] ${msg}`);
    chrome.runtime.sendMessage({ action: 'contentLog', msg: `[selearning] ${msg}`, level }).catch(() => {});
  }

  function findCasLoginButton() {
    return (
      document.querySelector('a[href="https://selearning.nju.edu.cn/login/index.php?authCAS=CAS"]') ||
      document.querySelector('a[href*="login/index.php?authCAS=CAS"]') ||
      document.querySelector('a[href*="authCAS=CAS"]') ||
      document.querySelector('a[title="南京大学统一身份认证"]') ||
      Array.from(document.querySelectorAll('a.btn, a')).find(el =>
        el.textContent && el.textContent.trim().includes('南京大学统一身份认证')
      ) ||
      null
    );
  }

  function waitForElement(findFn, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const existing = findFn();
      if (existing) {
        resolve(existing);
        return;
      }

      const observer = new MutationObserver(() => {
        const el = findFn();
        if (el) {
          observer.disconnect();
          resolve(el);
        }
      });

      const root = document.body || document.documentElement;
      if (root) {
        observer.observe(root, { childList: true, subtree: true });
      }

      setTimeout(() => {
        observer.disconnect();
        reject(new Error('等待统一身份认证按钮超时'));
      }, timeout);
    });
  }

  let hasTriggered = false;

  async function run() {
    if (hasTriggered) return;

    // Check if we are on the target login page
    const pathname = window.location.pathname;
    const isLoginPage = pathname === '/login/index.php' ||
                        pathname.endsWith('/login/index.php') ||
                        window.location.href.startsWith('https://selearning.nju.edu.cn/login/index.php');
    if (!isLoginPage) return;

    // Prevent repeated clicking / infinite redirection if URL already contains authCAS=CAS
    if (window.location.search.includes('authCAS=CAS')) {
      return;
    }

    hasTriggered = true;

    try {
      const btn = await waitForElement(findCasLoginButton, 10000);
      if (!btn) {
        log('未找到统一身份认证按钮', 'warn');
        return;
      }

      log('检测到 selearning 登录页面，正在自动点击“南京大学统一身份认证”按钮...');
      btn.click();
      log('已点击“南京大学统一身份认证”按钮', 'success');
    } catch (err) {
      log(`自动点击失败: ${err.message}`, 'warn');
    }
  }

  chrome.storage.local.get(['nju_selearning_auto_login']).then(data => {
    if (data.nju_selearning_auto_login !== true) return;

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run);
    } else {
      run();
    }
  });
})();
