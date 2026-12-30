// ============================================
// NJU_Auto - SeLearning CAS Auto-Click Content Script
// Injected into: https://selearning.nju.edu.cn/login/index.php*
// ============================================

(function () {
  'use strict';

  const log = (msg, level) => contentLog('[selearning] ' + msg, level);

  function findCasLoginButton() {
    return (
      document.querySelector('a[href="https://selearning.nju.edu.cn/login/index.php?authCAS=CAS"]') ||
      document.querySelector('a[href*="login/index.php?authCAS=CAS"]') ||
      document.querySelector('a[href*="authCAS=CAS"]') ||
      document.querySelector('a[title="南京大学统一身份认证"]') ||
      Array.from(document.querySelectorAll('a')).find(el =>
        el.textContent && el.textContent.trim().includes('南京大学统一身份认证')
      ) ||
      null
    );
  }

  let hasTriggered = false;

  async function run() {
    if (hasTriggered) return;

    if (window.location.pathname !== '/login/index.php' ||
        new URLSearchParams(window.location.search).get('authCAS') === 'CAS') return;

    hasTriggered = true;

    try {
      const btn = await waitForElement(findCasLoginButton, 10000, document.body, {
        relevant: change => change.target.closest?.('a') || Array.from(change.addedNodes).some(node =>
          node.nodeType === 1 && (node.matches('a') || node.querySelector('a'))
        ),
        attributes: ['href', 'title'],
        error: '等待统一身份认证按钮超时'
      });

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
