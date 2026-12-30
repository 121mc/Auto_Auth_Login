async function watchCaptchas(setting, legacy = false, login = null, taskId = null) {
  const keys = legacy ? [setting, 'nju_page_auto_login'] : [setting];
  const settings = await chrome.storage.local.get(keys);
  let controller, timing, slider;
  let latest = null;
  let visible = null;
  let running = null;
  let scheduled = false;
  let attempt = 0;

  function current() {
    if (!controller || timing.signal.aborted) return null;
    if (running) return running;
    const challenge = slider.detect() || clickCaptchas.detectWords() || clickCaptchas.detectEmbedded();
    if (!challenge) {
      visible = null;
      return null;
    }
    if (visible?.element === challenge.element && visible.src === challenge.src &&
        visible.prompt === challenge.prompt) return visible;

    latest = visible = running = challenge;
    challenge.done = challenge.solve(timing, ++attempt);
    challenge.done.catch(error => {
      if (running === challenge && !timing.signal.aborted) contentLog(error.message, 'warn');
    }).finally(() => {
      if (running === challenge) {
        running = null;
        schedule();
      }
    });
    return challenge;
  }

  function schedule() {
    if (scheduled || !controller) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      current();
    });
  }

  async function waitForNext(previous, timeout) {
    const active = timing;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      active.check();
      const challenge = current();
      if (challenge && challenge !== previous) return challenge;
      await active.sleep(100);
    }
    throw new Error('等待验证码超时');
  }

  function onLoad(event) {
    if (!event.target.matches?.('img#vcodeImg, .verify-img-panel img')) return;
    if (visible?.element === event.target && visible.pixelsChanged?.()) visible = null;
    schedule();
  }

  const observer = new MutationObserver(schedule);
  function stop() {
    observer.disconnect();
    document.removeEventListener('load', onLoad, true);
    document.removeEventListener('transitionend', schedule, true);
    controller?.abort(new Error('验证码自动处理已关闭'));
    controller = visible = running = latest = null;
  }

  function update() {
    const enabled = settings[setting] ?? (legacy && settings.nju_page_auto_login === true);
    if (!enabled) return stop();
    if (controller) return;
    controller = new AbortController();
    timing = login || createCaptchaTiming(controller.signal);
    slider = createSliderStrategy(timing, taskId);
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true,
      attributeFilter: ['class', 'style', 'src', 'hidden']
    });
    document.addEventListener('load', onLoad, true);
    document.addEventListener('transitionend', schedule, true);
    schedule();
  }

  function onSettings(changes, area) {
    if (area !== 'local' || !keys.some(key => key in changes)) return;
    for (const key of keys) if (key in changes) settings[key] = changes[key].newValue;
    update();
  }

  chrome.storage.onChanged.addListener(onSettings);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', update);
  update();
  return {
    current, waitForNext,
    get latest() { return latest; },
    get enabled() { return Boolean(controller); },
    check() { timing.check(); },
    releaseLogin() {
      login = taskId = null;
      if (controller) {
        timing = createCaptchaTiming(controller.signal);
        slider = createSliderStrategy(timing);
      }
    }
  };
}
