// ============================================
// NJU Auto Auth Login - Content Script
// Injected into authserver.nju.edu.cn/authserver/login
// ============================================

(async function () {
  'use strict';

  const log = contentLog;

  function isElementVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
           Number(style.opacity || 1) !== 0 && element.getClientRects().length > 0;
  }
  function getSliderElements() {
    const root = document.querySelector('#sliderCaptchaDiv');
    if (!root || !isElementVisible(root)) return null;

    const slider = root.querySelector('.slider');
    const sliderContainer = root.querySelector('.sliderContainer');
    const blockCanvas = root.querySelector('canvas.block');
    const backgroundCanvas = root.querySelector('#sliderDiv > canvas:not(.block)') ||
                             root.querySelector('canvas:not(.block)');
    if (!slider || !sliderContainer || !blockCanvas || !backgroundCanvas) return null;
    return { root, slider, sliderContainer, blockCanvas, backgroundCanvas };
  }

  async function waitForSliderElements(timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const elements = getSliderElements();
      if (elements && elements.blockCanvas.width > 0 && elements.blockCanvas.height > 0) {
        try {
          const pixels = elements.blockCanvas.getContext('2d').getImageData(
            0, 0, elements.blockCanvas.width, elements.blockCanvas.height
          ).data;
          for (let i = 3; i < pixels.length; i += 4) {
            if (pixels[i] > 32) return elements;
          }
        } catch (e) {
          // The canvas may still be initializing; retry until the timeout.
        }
      }
      await sleep(100);
    }
    return null;
  }

  function getCanvasFingerprint(canvas) {
    try {
      const width = canvas.width;
      const height = canvas.height;
      const pixels = canvas.getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, width, height).data;
      let hash = 2166136261;
      const columns = 24;
      const rows = 16;
      for (let row = 0; row < rows; row++) {
        const y = Math.min(height - 1, Math.floor((row + 0.5) * height / rows));
        for (let column = 0; column < columns; column++) {
          const x = Math.min(width - 1, Math.floor((column + 0.5) * width / columns));
          const index = (y * width + x) * 4;
          for (let channel = 0; channel < 4; channel++) {
            hash ^= pixels[index + channel];
            hash = Math.imul(hash, 16777619);
          }
        }
      }
      return `${width}x${height}:${hash >>> 0}`;
    } catch (error) {
      return null;
    }
  }

  function getSliderChallengeFingerprint(elements) {
    if (!elements) return null;
    const background = getCanvasFingerprint(elements.backgroundCanvas);
    const block = getCanvasFingerprint(elements.blockCanvas);
    return background && block ? `${background}|${block}` : null;
  }

  async function waitForSliderChallengeRefresh(previousFingerprint, previousElements, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = getSliderElements();
      if (current) {
        const fingerprint = getSliderChallengeFingerprint(current);
        if (current.root !== previousElements?.root ||
            current.blockCanvas !== previousElements?.blockCanvas ||
            (fingerprint && fingerprint !== previousFingerprint)) {
          return true;
        }
      }
      await sleep(50);
    }
    return false;
  }

  function findSliderTarget(elements, debugDetails = null) {
    const { blockCanvas, backgroundCanvas } = elements;
    const width = backgroundCanvas.width;
    const height = backgroundCanvas.height;
    const backgroundContext = backgroundCanvas.getContext('2d', { willReadFrequently: true });
    const background = backgroundContext.getImageData(0, 0, width, height).data;
    const blockContext = blockCanvas.getContext('2d', { willReadFrequently: true });
    const blockWidth = blockCanvas.width;
    const blockHeight = blockCanvas.height;
    const block = blockContext.getImageData(0, 0, blockWidth, blockHeight).data;
    const boundaryPixels = [];
    const interiorPixels = [];
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const alphaAt = (x, y) => {
      if (x < 0 || x >= blockWidth || y < 0 || y >= blockHeight) return 0;
      return block[(y * blockWidth + x) * 4 + 3];
    };
    const gradientAt = (x, y) => {
      const luminanceAt = (sampleX, sampleY) => {
        const index = (sampleY * width + sampleX) * 4;
        return background[index] * 0.299 +
               background[index + 1] * 0.587 +
               background[index + 2] * 0.114;
      };
      return Math.abs(luminanceAt(x + 1, y) - luminanceAt(x - 1, y)) +
             Math.abs(luminanceAt(x, y + 1) - luminanceAt(x, y - 1));
    };

    // A real gap has a strong puzzle-shaped edge but relatively little texture
    // inside it. Penalizing interior gradients prevents natural image edges
    // (buildings, text, etc.) from winning on edge strength alone.
    for (let y = 2; y < Math.min(height, blockHeight) - 2; y++) {
      for (let x = 2; x < blockWidth - 2; x++) {
        const alpha = alphaAt(x, y);
        const isInterior = alpha > 245 && directions.every(
          ([dx, dy]) => alphaAt(x + dx, y + dy) > 220
        );
        if (isInterior) {
          if ((x + y) % 3 === 0) interiorPixels.push({ x, y });
          continue;
        }
        if (alpha >= 128 && directions.some(
          ([dx, dy]) => alphaAt(x + dx, y + dy) < 32
        )) {
          boundaryPixels.push({ x, y });
        }
      }
    }

    if (boundaryPixels.length < 12 || interiorPixels.length < 12) {
      throw new Error('Unable to read slider puzzle outline');
    }

    const maxBlockX = boundaryPixels.reduce((max, pixel) => Math.max(max, pixel.x), 0);
    let bestLeft = -1;
    let bestScore = -Infinity;
    for (let left = 1; left + maxBlockX < width - 1; left++) {
      let edgeGradient = 0;
      let interiorGradient = 0;
      for (const pixel of boundaryPixels) {
        edgeGradient += gradientAt(left + pixel.x, pixel.y);
      }
      for (const pixel of interiorPixels) {
        interiorGradient += gradientAt(left + pixel.x, pixel.y);
      }
      const edgeMean = edgeGradient / boundaryPixels.length;
      const interiorMean = interiorGradient / interiorPixels.length;
      const score = edgeMean - interiorMean * 0.8;
      if (score > bestScore) {
        bestScore = score;
        bestLeft = left;
      }
    }

    if (bestLeft < 0) throw new Error('Unable to locate the slider target');
    if (debugDetails) {
      Object.assign(debugDetails, {
        backgroundWidth: width,
        backgroundHeight: height,
        blockWidth,
        blockHeight,
        boundaryPixelCount: boundaryPixels.length,
        interiorPixelCount: interiorPixels.length,
        maxBlockX,
        candidateCount: Math.max(0, width - maxBlockX - 2),
        bestScore,
        bestLeft
      });
    }
    return bestLeft;
  }

  const sliderTrajectoryFiles = ['3.json'];
  const sliderTrajectoryIntervalMs = 2;
  const sliderTrajectoryMaxPointsPerFrame = 24;

  function pickSliderTrajectoryFile() {
    return sliderTrajectoryFiles[Math.floor(Math.random() * sliderTrajectoryFiles.length)];
  }

  async function loadSliderTrajectory() {
    const filename = pickSliderTrajectoryFile();
    const response = await fetch(chrome.runtime.getURL(`recordings/${filename}`), { signal: lifetime.signal });
    if (!response.ok) throw new Error(`Unable to load slider trajectory ${filename}`);

    const points = (await response.json()).filter(point =>
      Number.isFinite(point?.x) && Number.isFinite(point?.y)
    );
    if (points.length < 2 || Math.abs(points.at(-1).x - points[0].x) < 1) {
      throw new Error(`Invalid slider trajectory ${filename}`);
    }
    return { filename, points };
  }

  function captureSliderCanvas(canvas) {
    if (!canvas) return null;
    try {
      return canvas.toDataURL('image/png');
    } catch (error) {
      return null;
    }
  }

  async function recordSliderDebugAttempt(payload) {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'recordSliderCaptchaDebug', taskId: context.taskId, ...payload
      });
      if (response?.ok === true || response?.skipped) return;
      throw new Error(response?.error || '后台未确认写入');
    } catch (error) {
      log('调试记录保存失败，' + error.message, 'warn');
    }
  }

  function scaleSliderTrajectory(points, dragDistance, sliderTravel) {
    const first = points[0];
    const last = points.at(-1);
    const horizontalScale = dragDistance / (last.x - first.x);
    const maxVerticalOffset = points.reduce(
      (maximum, point) => Math.max(maximum, Math.abs(point.y - first.y)),
      0
    );
    const verticalScale = maxVerticalOffset > 0 ? Math.min(1, 7 / maxVerticalOffset) : 1;
    const maxX = Math.max(0, sliderTravel - 1);

    const scaledPoints = points.map(point => ({
      x: Math.max(0, Math.min(maxX, (point.x - first.x) * horizontalScale)),
      y: (point.y - first.y) * verticalScale
    }));
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);

    return {
      points: scaledPoints,
      metadata: {
        horizontalScale,
        verticalScale,
        maxVerticalOffset,
        rawStart: first,
        rawEnd: last,
        rawBounds: {
          minX: Math.min(...xs),
          maxX: Math.max(...xs),
          minY: Math.min(...ys),
          maxY: Math.max(...ys)
        }
      }
    };
  }

  async function dragSlider(elements, targetLeft, attempt) {
    const { slider, sliderContainer, backgroundCanvas } = elements;
    const sliderRect = slider.getBoundingClientRect();
    const containerWidth = sliderContainer.getBoundingClientRect().width || backgroundCanvas.width + 2;
    const sliderWidth = sliderRect.width || 40;
    const sliderTravel = containerWidth - sliderWidth;
    // NJU's customized Longbow 2.0 moves the handle and puzzle block 1:1.
    const correction = 0;
    const dragDistance = Math.max(2, Math.min(
      sliderTravel - 1,
      targetLeft + correction
    ));
    const startX = sliderRect.left + sliderWidth / 2;
    const startY = sliderRect.top + (sliderRect.height || 40) / 2;
    const trajectoryLoadStartedAt = performance.now();
    const recorded = await loadSliderTrajectory();
    const scaled = scaleSliderTrajectory(recorded.points, dragDistance, sliderTravel);
    const trajectory = scaled.points;
    const trajectoryLoadAndScaleMs = performance.now() - trajectoryLoadStartedAt;

    lifetime.check();
    slider.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, clientX: startX, clientY: startY, buttons: 1
    }));


    const requestedDurationMs = (trajectory.length - 1) * sliderTrajectoryIntervalMs;
    log(`Using slider trajectory ${recorded.filename} (${trajectory.length} raw points, ${sliderTrajectoryIntervalMs}ms/point)`);

    // Preserve the configured trajectory timeline without flooding the task queue.
    // Each animation frame dispatches due points with a safety cap, leaving the
    // browser one rendering opportunity per frame and avoiding catch-up bursts.
    const playbackStartedAt = performance.now();
    let lastDispatchedIndex = 0;
    await lifetime.waitForFrames(now => {
      const elapsed = now - playbackStartedAt;
      const targetIndex = Math.min(
        trajectory.length - 1,
        lastDispatchedIndex + sliderTrajectoryMaxPointsPerFrame,
        Math.floor(elapsed / sliderTrajectoryIntervalMs)
      );
      while (lastDispatchedIndex < targetIndex) {
        lastDispatchedIndex += 1;
        const point = trajectory[lastDispatchedIndex];
        document.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true,
          cancelable: true,
          clientX: startX + point.x,
          clientY: startY + point.y,
          buttons: 1
        }));
      }
      return lastDispatchedIndex >= trajectory.length - 1;
    });

    lifetime.check();
    const finalPoint = trajectory.at(-1);
    document.dispatchEvent(new MouseEvent('mouseup', {
      bubbles: true,
      cancelable: true,
      clientX: startX + finalPoint.x,
      clientY: startY + finalPoint.y,
      buttons: 0
    }));
    const actualPlaybackDurationMs = performance.now() - playbackStartedAt;

    return {
      attempt,
      filename: recorded.filename,
      rawPointCount: recorded.points.length,
      rawPoints: recorded.points,
      scaledPoints: trajectory,
      pointIntervalMs: sliderTrajectoryIntervalMs,
      scheduler: 'requestAnimationFrame-batched',
      maxPointsPerFrame: sliderTrajectoryMaxPointsPerFrame,
      requestedDurationMs,
      actualPlaybackDurationMs,
      actualAveragePointIntervalMs: actualPlaybackDurationMs / (trajectory.length - 1),
      trajectoryLoadAndScaleMs,
      targetLeft,
      correction,
      dragDistance,
      sliderTravel,
      sliderWidth,
      containerWidth,
      startClientPoint: { x: startX, y: startY },
      finalOffset: finalPoint,
      ...scaled.metadata
    };
  }

  function createAttemptRecord(sessionId, attempt, maxAttempts) {
    const started = performance.now();
    const details = {
      schemaVersion: 2, stage: '等待滑块画布', timings: {},
      outcome: { type: 'unknown', message: '尚未得到校验结果' }
    };
    const record = {
      sessionId, recordId: sessionId ? crypto.randomUUID() : null, startedAt: Date.now(),
      context: { attempt, maxAttempts }, debugDetails: details
    };
    async function write(status, error = '') {
      if (!sessionId) return;
      details.timings.totalAttemptMs = performance.now() - started;
      const trajectory = details.trajectory;
      const result = trajectory ? {
        targetLeft: details.detection.targetLeft, dragDistance: trajectory.dragDistance,
        trajectoryFile: trajectory.filename, pointCount: trajectory.rawPointCount, outcome: details.outcome.type
      } : null;
      await recordSliderDebugAttempt({ ...record, status, result, error });
    }
    return { record, details, write };
  }

  function captureAttempt(record, elements) {
    const start = performance.now();
    const { backgroundCanvas, blockCanvas, sliderContainer } = elements;
    function dimensions(canvas) {
      const rect = canvas.getBoundingClientRect();
      return { width: canvas.width, height: canvas.height, cssWidth: rect.width, cssHeight: rect.height };
    }
    record.imageData = captureSliderCanvas(backgroundCanvas) || '';
    record.debugDetails.canvas = {
      background: dimensions(backgroundCanvas),
      block: { ...dimensions(blockCanvas), imageData: captureSliderCanvas(blockCanvas) },
      sliderContainerWidth: sliderContainer.getBoundingClientRect().width
    };
    record.debugDetails.timings.canvasCaptureMs = performance.now() - start;
  }

  async function solveSliderCaptcha(maxAttempts = 5) {
    const debugState = await chrome.storage.local.get(['nju_debug_mode', 'nju_debug_session_id']);
    const sessionId = debugState.nju_debug_mode && debugState.nju_debug_session_id;
    let previousChallengeFingerprint = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      lifetime.check();
      const { record, details, write } = createAttemptRecord(sessionId, attempt, maxAttempts);
      const { timings } = details;
      try {
        log(`Starting slider attempt ${attempt}...`);
        const elementsStartedAt = performance.now();
        let elements = await waitForSliderElements(5000);
        timings.elementsReadyMs = performance.now() - elementsStartedAt;
        if (!elements) throw new Error('Timed out while loading slider captcha');

        let challengeFingerprint = getSliderChallengeFingerprint(elements);
        if (previousChallengeFingerprint && challengeFingerprint === previousChallengeFingerprint) {
          details.stage = '等待新验证码';
          const duplicateWaitStartedAt = performance.now();
          const refreshed = await waitForSliderChallengeRefresh(
            previousChallengeFingerprint,
            elements,
            5000
          );
          timings.duplicateChallengeWaitMs = performance.now() - duplicateWaitStartedAt;
          if (!refreshed) throw new Error('Slider captcha did not refresh after the previous attempt');
          elements = await waitForSliderElements(5000);
          challengeFingerprint = getSliderChallengeFingerprint(elements);
          if (!elements || !challengeFingerprint || challengeFingerprint === previousChallengeFingerprint) {
            throw new Error('Refusing to retry the same slider captcha');
          }
        }
        previousChallengeFingerprint = challengeFingerprint;

        record.context.challengeFingerprint = challengeFingerprint;
        if (sessionId) captureAttempt(record, elements);

        details.stage = '定位拼图缺口';
        const detectionAlgorithmDetails = {};
        const detectionStartedAt = performance.now();
        const targetLeft = findSliderTarget(elements, sessionId ? detectionAlgorithmDetails : null);
        details.detection = { ...detectionAlgorithmDetails, targetLeft };
        timings.targetDetectionMs = performance.now() - detectionStartedAt;
        log(`Slider target located at ${targetLeft}px`);

        details.stage = '加载并播放轨迹';
        const trajectoryDetails = await dragSlider(elements, targetLeft, attempt);
        details.trajectory = trajectoryDetails;
        const { correction, dragDistance, sliderTravel } = trajectoryDetails;
        Object.assign(details.detection, { correction, dragDistance, sliderTravel });
        timings.trajectoryLoadAndScaleMs = trajectoryDetails.trajectoryLoadAndScaleMs;
        timings.trajectoryPlaybackMs = trajectoryDetails.actualPlaybackDurationMs;

        details.stage = '等待滑块校验结果';
        details.outcome = { type: 'dispatched', message: '已提交滑块，等待校验结果' };
        await write('pending');
        const verificationStartedAt = performance.now();
        details.outcome = await waitForVerification(elements.sliderContainer);
        timings.verificationWaitMs = performance.now() - verificationStartedAt;
        if (details.outcome.type === 'redirect') return;
        if (details.outcome.type === 'success-class') {
          details.stage = '等待登录结果';
          await write('pending');
          return 'verified';
        }
        if (details.outcome.type === 'timeout') {
          throw Object.assign(new Error(details.outcome.message), { unconfirmed: true });
        }
        details.stage = '校验失败';
        await write('error', details.outcome.message);
      } catch (error) {
        if (lifetime.leaving) return;
        details.stage = lifetime.signal.aborted ? '任务已取消' : '操作未完成';
        if (!error.unconfirmed) details.outcome = { type: 'exception', message: error.message };
        await write('pending');
        throw error;
      }

      if (attempt < maxAttempts) {
        log('Slider verification failed; retrying immediately...', 'warn');
      }
    }
    throw new Error('Slider verification failed after multiple attempts');
  }

  async function submitAndSolveSlider(loginViewDiv) {
    const loginBtn = loginViewDiv.querySelector('#login_submit');
    if (!loginBtn) throw new Error('Login button not found');

    log('Credentials filled; submitting login...');
    loginBtn.click();

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (leftLoginPage()) return;
      if (getSliderElements()) {
        log('Slider captcha appeared after submit; solving...');
        if (await solveSliderCaptcha() === 'verified') await waitForLoginOutcome();
        return;
      }
      const errorText = getLoginErrorText();
      if (errorText) throw new Error(`Login failed: ${errorText}`);
      await sleep(100);
    }
    throw Object.assign(new Error('未能确认登录结果'), { unconfirmed: true });
  }

  const context = await chrome.runtime.sendMessage({ action: 'loginContext' }).catch(() => null);
  if (!context?.allowed) return;
  const lifetime = createLoginObserver(context);
  const { sleep, leftLoginPage, getLoginErrorText, waitForVerification, waitForLoginOutcome } = lifetime;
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

    // Step 4: Submit once, then complete the slider challenge.
    await submitAndSolveSlider(loginViewDiv);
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
