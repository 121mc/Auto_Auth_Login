function waitForElement(target, timeout = 10000, root = document.body, options = {}) {
  const find = typeof target === 'function' ? target : () => root.querySelector(target);
  return new Promise((resolve, reject) => {
    const initial = find();
    if (initial) return resolve(initial);
    const observer = new MutationObserver(changes => {
      if (!options.relevant || changes.some(options.relevant)) check();
    });
    const timer = setTimeout(() => check(true), timeout);
    function check(expired = false) {
      const element = find();
      if (!element && !expired) return;
      observer.disconnect();
      clearTimeout(timer);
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
