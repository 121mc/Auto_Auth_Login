const clickCaptchas = (() => {
  const log = contentLog;
  const CAPTCHA_CLICK_Y_OFFSET = -11;

  function getCaptchaImageFingerprint(img) {
    if (!img || !img.complete || img.naturalWidth <= 0) return null;

    try {
      // Detect replacements even when the site reuses the same image URL.
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 2166136261;
      for (let i = 0; i < pixels.length; i++) {
        hash ^= pixels[i];
        hash = Math.imul(hash, 16777619);
      }
      return `${img.naturalWidth}x${img.naturalHeight}:${hash >>> 0}`;
    } catch (_) {
      return null;
    }
  }

  // ---- Simulate a click at source-image coordinates (relX, relY) ----
  function simulateClick(element, relX, relY) {
    const rect = element.getBoundingClientRect();
    const sourceWidth = element.naturalWidth;
    const sourceHeight = element.naturalHeight;

    if (!sourceWidth || !sourceHeight || !rect.width || !rect.height) {
      throw new Error('验证码图片尺寸无效，无法换算点击坐标');
    }
    if (!Number.isFinite(relX) || !Number.isFinite(relY) ||
        relX < 0 || relY < 0 || relX >= sourceWidth || relY >= sourceHeight) {
      throw new Error(`验证码坐标越界: (${relX}, ${relY})，原图尺寸: ${sourceWidth}x${sourceHeight}`);
    }

    // The detector works on the image's natural pixels, whereas the page stores
    // event.offsetX/Y in CSS pixels.  Convert before dispatching the click.
    const offsetX = Math.max(0, Math.min(rect.width - 1, relX * rect.width / sourceWidth));
    const offsetY = Math.max(0, Math.min(rect.height - 1, relY * rect.height / sourceHeight));
    const clientX = rect.left + offsetX;
    const clientY = rect.top + offsetY;

    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      screenX: clientX + window.screenX,
      screenY: clientY + window.screenY,
    };

    ['mousedown', 'mouseup', 'click'].forEach(type => {
      const evt = new MouseEvent(type, opts);
      // The page handler reads offsetX / offsetY, which MouseEventInit cannot set.
      Object.defineProperty(evt, 'offsetX', { value: offsetX, enumerable: true });
      Object.defineProperty(evt, 'offsetY', { value: offsetY, enumerable: true });
      element.dispatchEvent(evt);
    });

    return { x: Math.round(offsetX), y: Math.round(offsetY) };
  }

  // ---- Read/write the state that the page itself submits to the server ----
  function getRecordedCaptchaPoints() {
    try {
      const value = JSON.parse(sessionStorage.getItem('verifyResult') || '[]');
      return Array.isArray(value) ? value : [];
    } catch (_) {
      return [];
    }
  }

  function storeCaptchaPoints(points) {
    sessionStorage.setItem('verifyResult', JSON.stringify(points.map(point => ({
      left: point.x,
      top: point.y
    }))));
  }

  function showRecordedCaptchaPoints(image, points) {
    const container = image.parentElement;
    if (!container) return;

    container.querySelectorAll('.yidun_icon-point').forEach(marker => marker.remove());
    points.forEach((point, index) => {
      const marker = document.createElement('div');
      marker.className = `yidun_icon-point yidun_point-${index + 1}`;
      marker.style.marginLeft = `${point.x - 13}px`;
      marker.style.marginTop = `${point.y - 33}px`;
      container.appendChild(marker);
    });
  }

  function pointsMatch(recorded, expected) {
    return recorded.length === expected.length && recorded.every((point, index) =>
      Math.abs(Number(point.left) - expected[index].x) <= 1 &&
      Math.abs(Number(point.top) - expected[index].y) <= 1
    );
  }

  function refreshImage(image) {
    const button = document.querySelector('.verify-refresh');
    if (button) button.click();
    else if (/^https?:/.test(image.src)) {
      const url = new URL(image.src);
      url.searchParams.set('_t', Date.now());
      image.src = url.href;
    }
  }

  let warming = false;
  function ready(image) {
    if (!warming && image?.src && !image.complete && isCaptchaVisible(image)) {
      warming = true;
      chrome.runtime.sendMessage({ action: 'prewarmClickCaptcha' }).catch(() => { warming = false; });
    }
    return image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && isCaptchaVisible(image);
  }

  function readWords(panel) {
    const container = panel.parentElement;
    const prompt = container?.querySelector('.verify-msg, .verify-bar-area') ||
      panel.closest('.verify-img-out')?.parentElement?.querySelector('.verify-msg, .verify-bar-area');
    const text = prompt?.textContent.trim() || '';
    const match = text.match(/(?:点击|点选)\s*(?:图中的?)?(?:下列文字|下列汉字|文字|汉字)?\s*[:：]?\s*(.*)/su);
    if (!match) return null;
    const targets = match[1].match(/^[【「《\[（(](.*)[】」》\]）)]/su)?.[1] ?? match[1];
    return targets.match(/\p{Script=Han}/gu);
  }

  function detectWords() {
    for (const panel of document.querySelectorAll('.verify-img-panel')) {
      const image = panel.querySelector('img');
      if (!ready(image)) continue;
      const words = readWords(panel);
      if (words) return makeChallenge(image, words, panel);
    }
    return null;
  }

  function detectEmbedded() {
    const image = document.querySelector('img#vcodeImg');
    return ready(image) ? makeChallenge(image) : null;
  }

  function makeChallenge(image, words, panel) {
    const src = image.currentSrc || image.src;
    const prompt = words?.join('');
    const offset = words ? 0 : CAPTCHA_CLICK_Y_OFFSET;
    let fingerprint;
    const pixelsChanged = () => fingerprint && getCaptchaImageFingerprint(image) !== fingerprint;
    return {
      element: image,
      pixelsChanged,
      src, prompt,
      refresh: words ? undefined : () => refreshImage(image),
      async solve(timing, attempt) {
        fingerprint = getCaptchaImageFingerprint(image);
        function checkImage() {
          timing.check();
          if (!ready(image) || (image.currentSrc || image.src) !== src ||
              pixelsChanged() ||
              (words && readWords(panel)?.join('') !== prompt)) {
            throw new Error('验证码已更新，已丢弃旧识别结果');
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext('2d').drawImage(image, 0, 0);
        const response = await chrome.runtime.sendMessage({
          action: 'solveClickCaptcha', imageData: canvas.toDataURL('image/png'), words,
          debugContext: { attempt, clickYOffset: offset, words }
        });
        if (response?.error) throw new Error(response.error);
        const coords = response?.result;
        const count = response?.targetCount;
        if (!Number.isInteger(count) || count < 1 || (words && words.length !== count) ||
            !Array.isArray(coords) || coords.length !== count) {
          throw new Error('验证码识别结果无效');
        }
        const points = [];
        for (const { x, y } of coords) {
          await timing.sleep(10);
          checkImage();
          points.push(simulateClick(image, x, Math.max(0, y + offset)));
        }

        if (!words && !pointsMatch(getRecordedCaptchaPoints(), points)) {
          storeCaptchaPoints(points);
          showRecordedCaptchaPoints(image, points);
          if (!pointsMatch(getRecordedCaptchaPoints(), points)) throw new Error('页面未能保存验证码坐标');
        }
        log('已按提示顺序点击验证码');
      }
    };
  }

  return { detectWords, detectEmbedded };
})();
