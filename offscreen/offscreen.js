// ============================================
// NJU Auto Auth Login - Offscreen ONNX Inference
// Ported from Flutter OcrSolverService (ddddocr common_old.onnx & common_det.onnx)
// ============================================

(function () {
  'use strict';

  let sessionOcr = null;
  let sessionDet = null;
  let charset = null;
  let charsetPromise = null;
  let ocrSessionPromise = null;
  let detSessionPromise = null;
  let sourceCanvas = null;
  let sourceCtx = null;
  let destCanvas = null;
  let destCtx = null;
  let detCanvas = null;
  let detCtx = null;
  const detInputTensorData = new Float32Array(3 * 416 * 416);

  function getCanvas(kind, width, height) {
    if (kind === 'source') {
      if (!sourceCanvas) {
        sourceCanvas = document.createElement('canvas');
        sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (sourceCanvas.width !== width || sourceCanvas.height !== height) {
        sourceCanvas.width = width;
        sourceCanvas.height = height;
      }
      return { canvas: sourceCanvas, ctx: sourceCtx };
    }
    if (!destCanvas) {
      destCanvas = document.createElement('canvas');
      destCtx = destCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (destCanvas.width !== width || destCanvas.height !== height) {
      destCanvas.width = width;
      destCanvas.height = height;
    }
    return { canvas: destCanvas, ctx: destCtx };
  }

  // Configure ONNX Runtime
  ort.env.wasm.wasmPaths = chrome.runtime.getURL('lib/');
  ort.env.wasm.numThreads = 1; // Avoid SharedArrayBuffer issues in extension

  // --- Load only the resources required by the current captcha type ---
  async function loadCharset() {
    if (charset) return;
    if (!charsetPromise) {
      charsetPromise = (async () => {
        const charsetUrl = chrome.runtime.getURL('models/charset_old.json');
        const response = await fetch(charsetUrl);
        if (!response.ok) throw new Error(`字符集加载失败: ${response.status}`);
        charset = await response.json();
        console.log(`[ONNX] Charset loaded: ${charset.length} characters`);
      })();
    }
    try {
      await charsetPromise;
    } catch (err) {
      charsetPromise = null;
      throw err;
    }
  }

  async function loadOcrSession() {
    if (sessionOcr) return;
    if (!ocrSessionPromise) {
      ocrSessionPromise = (async () => {
        const modelUrl = chrome.runtime.getURL('models/common_old.onnx');
        const response = await fetch(modelUrl);
        if (!response.ok) throw new Error(`OCR 模型加载失败: ${response.status}`);
        sessionOcr = await ort.InferenceSession.create(await response.arrayBuffer(), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all'
        });
        console.log('[ONNX] OCR model loaded successfully');
      })();
    }
    try {
      await ocrSessionPromise;
    } catch (err) {
      ocrSessionPromise = null;
      throw err;
    }
  }

  async function loadDetSession() {
    if (sessionDet) return;
    if (!detSessionPromise) {
      detSessionPromise = (async () => {
        const modelUrl = chrome.runtime.getURL('models/common_det.onnx');
        const response = await fetch(modelUrl);
        if (!response.ok) throw new Error(`检测模型加载失败: ${response.status}`);
        sessionDet = await ort.InferenceSession.create(await response.arrayBuffer(), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all'
        });
        console.log('[ONNX] Detection model loaded successfully');
      })();
    }
    try {
      await detSessionPromise;
    } catch (err) {
      detSessionPromise = null;
      throw err;
    }
  }

  // --- Run the OCR model and expose its sequence logits ---
  async function runOcrInference(imageData) {
    await Promise.all([loadCharset(), loadOcrSession()]);

    const { width: origWidth, height: origHeight, data: pixels } = imageData;

    const targetHeight = 64;
    const targetWidth = Math.max(1, Math.round(origWidth * (targetHeight / origHeight)));

    const inputTensorData = new Float32Array(targetWidth * targetHeight);
    const channels = [0.299, 0.587, 0.114];
    for (let y = 0; y < targetHeight; y++) {
      for (let x = 0; x < targetWidth; x++) {
        const srcX = x * origWidth / targetWidth;
        const srcY = y * origHeight / targetHeight;
        const x0 = Math.floor(srcX);
        const y0 = Math.floor(srcY);
        const x1 = Math.min(x0 + 1, origWidth - 1);
        const y1 = Math.min(y0 + 1, origHeight - 1);
        const fx = srcX - x0;
        const fy = srcY - y0;
        const i00 = (y0 * origWidth + x0) * 4;
        const i01 = (y0 * origWidth + x1) * 4;
        const i10 = (y1 * origWidth + x0) * 4;
        const i11 = (y1 * origWidth + x1) * 4;
        let gray = 0;
        for (let c = 0; c < 3; c++) {
          const top = pixels[i00 + c] + (pixels[i01 + c] - pixels[i00 + c]) * fx;
          const bottom = pixels[i10 + c] + (pixels[i11 + c] - pixels[i10 + c]) * fx;
          gray += Math.round(top + (bottom - top) * fy) * channels[c];
        }
        inputTensorData[y * targetWidth + x] = gray / 255;
      }
    }

    const inputTensor = new ort.Tensor('float32', inputTensorData, [1, 1, targetHeight, targetWidth]);
    const inputName = sessionOcr.inputNames[0];
    const feeds = {};
    feeds[inputName] = inputTensor;
    let results;
    try {
      results = await sessionOcr.run(feeds);
    } finally {
      inputTensor.dispose();
    }
    const outputName = sessionOcr.outputNames.includes('387') ? '387' : sessionOcr.outputNames[0];
    const outputTensor = results[outputName];
    const outputData = outputTensor.data;
    const numClasses = charset.length;
    const seqLen = Math.floor(outputData.length / numClasses);

    return { outputTensor, outputData, numClasses, seqLen };
  }

  // --- Recognize the Chinese prompt in a course-selection click captcha ---
  async function recognizeClickCaptchaPrompt(imageData, includeDebugDetails = false) {
    console.log(`[ONNX OCR] Click captcha prompt: ${imageData.width}x${imageData.height}`);

    const { outputTensor, outputData, numClasses, seqLen } = await runOcrInference(imageData);
    try {
    if (seqLen === 0) {
      return includeDebugDetails ? {
        modelDecodedResult: '',
        cleanedResult: '',
        sequenceLength: 0,
        predictedIndices: [],
        decodedIndices: []
      } : '';
    }

    const predictedIndices = [];
    for (let i = 0; i < seqLen; i++) {
      let argMax = 0;
      let maxVal = outputData[i * numClasses];
      for (let c = 1; c < numClasses; c++) {
        const val = outputData[i * numClasses + c];
        if (val > maxVal) {
          maxVal = val;
          argMax = c;
        }
      }
      predictedIndices.push(argMax);
    }

    const decodedIndices = [];
    let prevIdx = null;
    for (const idx of predictedIndices) {
      if (idx !== prevIdx) {
        if (idx !== 0) {
          decodedIndices.push(idx);
        }
        prevIdx = idx;
      }
    }

    let result = '';
    for (const idx of decodedIndices) {
      if (idx >= 0 && idx < charset.length) {
        result += charset[idx];
      }
    }

    const cleaned = result.trim().replace(/[^\u4e00-\u9fa5]/g, '');

    console.log(`[ONNX OCR] Raw: "${result}", Cleaned: "${cleaned}"`);
    if (includeDebugDetails) {
      return {
        modelDecodedResult: result.trim(),
        cleanedResult: cleaned,
        sequenceLength: seqLen,
        predictedIndices,
        decodedIndices
      };
    }
    return cleaned;
    } finally {
      outputTensor.dispose();
    }
  }

  // --- YOLO detection post-processing grids ---
  let detectionGrids = null;
  let detectionExpandedStrides = null;

  function getDetectionGridsAndStrides() {
    if (detectionGrids && detectionExpandedStrides) {
      return { grids: detectionGrids, strides: detectionExpandedStrides };
    }

    const strides = [8, 16, 32];
    const grids = [];
    const expandedStrides = [];

    for (const stride of strides) {
      const hsize = Math.floor(416 / stride);
      const wsize = Math.floor(416 / stride);
      for (let y = 0; y < hsize; y++) {
        for (let x = 0; x < wsize; x++) {
          grids.push([x, y]);
          expandedStrides.push(stride);
        }
      }
    }

    detectionGrids = grids;
    detectionExpandedStrides = expandedStrides;
    return { grids, strides: expandedStrides };
  }

  // --- IoU ---
  function iou(boxA, boxB) {
    const xA = Math.max(boxA[0], boxB[0]);
    const yA = Math.max(boxA[1], boxB[1]);
    const xB = Math.min(boxA[2], boxB[2]);
    const yB = Math.min(boxA[3], boxB[3]);

    const interArea = Math.max(0, xB - xA + 1) * Math.max(0, yB - yA + 1);
    const boxAArea = (boxA[2] - boxA[0] + 1) * (boxA[3] - boxA[1] + 1);
    const boxBArea = (boxB[2] - boxB[0] + 1) * (boxB[3] - boxB[1] + 1);

    return interArea / (boxAArea + boxBArea - interArea);
  }

  // --- NMS ---
  function nms(boxes, nms_thr) {
    const sorted = boxes.slice().sort((a, b) => b[4] - a[4]);
    const keep = [];
    while (sorted.length > 0) {
      const curr = sorted.shift();
      keep.push(curr);
      for (let i = sorted.length - 1; i >= 0; i--) {
        const item = sorted[i];
        if (iou(curr, item) > nms_thr) {
          sorted.splice(i, 1);
        }
      }
    }
    return keep;
  }

  // --- Run Target Detection ---
  async function runTargetDetection(imageData) {
    await loadDetSession();
    const { width: origWidth, height: origHeight } = imageData;

    console.log(`[ONNX Det] Running target detection on image: ${origWidth}x${origHeight}`);

    const ratio = Math.min(416 / origHeight, 416 / origWidth);
    const targetW = Math.round(origWidth * ratio);
    const targetH = Math.round(origHeight * ratio);

    if (!detCanvas) {
      detCanvas = document.createElement('canvas');
      detCanvas.width = 416;
      detCanvas.height = 416;
      detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
    }
    detCtx.fillStyle = 'rgb(114, 114, 114)';
    detCtx.fillRect(0, 0, 416, 416);
    const { canvas: tempCanvas, ctx: tempCtx } = getCanvas('source', origWidth, origHeight);
    tempCtx.putImageData(imageData, 0, 0);
    detCtx.drawImage(tempCanvas, 0, 0, origWidth, origHeight, 0, 0, targetW, targetH);
    const detImgData = detCtx.getImageData(0, 0, 416, 416).data;
    const plane = 416 * 416;
    for (let i = 0, src = 0; i < plane; i++, src += 4) {
      detInputTensorData[i] = detImgData[src + 2];
      detInputTensorData[i + plane] = detImgData[src + 1];
      detInputTensorData[i + 2 * plane] = detImgData[src];
    }

    const inputTensor = new ort.Tensor('float32', detInputTensorData, [1, 3, 416, 416]);

    const inputName = sessionDet.inputNames[0];
    const feeds = {};
    feeds[inputName] = inputTensor;

    let results;
    try {
      results = await sessionDet.run(feeds);
    } finally {
      inputTensor.dispose();
    }
    const outputName = sessionDet.outputNames[0];
    const outputTensor = results[outputName];
    const outputData = outputTensor.data;

    const colLen = outputTensor.dims[2];
    const numPredictions = outputTensor.dims[1]; // 3549

    try {
    const { grids, strides } = getDetectionGridsAndStrides();

    const candidateBoxes = [];
    const scoreThr = 0.1;
    const nmsThr = 0.45;

    for (let i = 0; i < numPredictions; i++) {
      const base = i * colLen;
      const objScore = outputData[base + 4];

      let maxClassProb = -Infinity;
      let classId = -1;
      for (let c = 0; c < colLen - 5; c++) {
        const prob = outputData[base + 5 + c];
        if (prob > maxClassProb) {
          maxClassProb = prob;
          classId = c;
        }
      }

      const score = objScore * maxClassProb;
      if (score > scoreThr) {
        const x_center = (outputData[base] + grids[i][0]) * strides[i];
        const y_center = (outputData[base + 1] + grids[i][1]) * strides[i];
        const w = Math.exp(outputData[base + 2]) * strides[i];
        const h = Math.exp(outputData[base + 3]) * strides[i];

        const x1 = (x_center - w / 2) / ratio;
        const y1 = (y_center - h / 2) / ratio;
        const x2 = (x_center + w / 2) / ratio;
        const y2 = (y_center + h / 2) / ratio;

        const x_min = Math.max(0, Math.min(origWidth, Math.round(x1)));
        const y_min = Math.max(0, Math.min(origHeight, Math.round(y1)));
        const x_max = Math.max(0, Math.min(origWidth, Math.round(x2)));
        const y_max = Math.max(0, Math.min(origHeight, Math.round(y2)));

        candidateBoxes.push([x_min, y_min, x_max, y_max, score, classId]);
      }
    }

    const finalBoxes = nms(candidateBoxes, nmsThr);
    console.log(`[ONNX Det] Found ${finalBoxes.length} objects after NMS`);
    // Preserve score and class id for Debug mode. Callers that only need the
    // rectangle continue to destructure the first four values.
    return finalBoxes.map(box => box.slice());
    } finally {
      outputTensor.dispose();
    }
  }

  function cropImageData(imageData, x1, y1, x2, y2) {
    const left = Math.max(0, Math.floor(x1));
    const top = Math.max(0, Math.floor(y1));
    const right = Math.min(imageData.width, Math.ceil(x2));
    const bottom = Math.min(imageData.height, Math.ceil(y2));
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);

    const { canvas: source, ctx: sourceContext } = getCanvas('source', imageData.width, imageData.height);
    sourceContext.putImageData(imageData, 0, 0);
    const { ctx } = getCanvas('dest', width, height);
    ctx.drawImage(source, left, top, width, height, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  }

  function imageDataToBase64(imageData) {
    const { canvas, ctx } = getCanvas('dest', imageData.width, imageData.height);
    ctx.putImageData(imageData, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function getImageBackgroundColor(imageData) {
    const { width, height, data } = imageData;
    const points = [
      [0, 0],
      [Math.max(0, width - 1), 0],
      [0, Math.max(0, height - 1)],
      [Math.max(0, width - 1), Math.max(0, height - 1)]
    ];
    const sum = [0, 0, 0];
    for (const [x, y] of points) {
      const index = (y * width + x) * 4;
      sum[0] += data[index];
      sum[1] += data[index + 1];
      sum[2] += data[index + 2];
    }
    return sum.map(value => Math.round(value / points.length));
  }

  function rotateImageData(imageData, angleDegrees) {
    if (angleDegrees % 360 === 0) return imageData;

    const { canvas: source, ctx: sourceContext } = getCanvas('source', imageData.width, imageData.height);
    sourceContext.putImageData(imageData, 0, 0);

    const diagonal = Math.ceil(Math.sqrt(imageData.width ** 2 + imageData.height ** 2));
    const { ctx } = getCanvas('dest', diagonal, diagonal);
    const [r, g, b] = getImageBackgroundColor(imageData);
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fillRect(0, 0, diagonal, diagonal);
    ctx.save();
    ctx.translate(diagonal / 2, diagonal / 2);
    ctx.rotate(angleDegrees * Math.PI / 180);
    ctx.drawImage(source, -imageData.width / 2, -imageData.height / 2);
    ctx.restore();
    return ctx.getImageData(0, 0, diagonal, diagonal);
  }

  const LEFT_BRACKET = [
    [1, 1, 1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1, 0],
    [1, 1, 1, 1, 1, 0, 0],
    [1, 1, 1, 1, 1, 0, 0],
    [1, 1, 1, 1, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0],
    [1, 1, 1, 1, 1, 0, 0],
    [1, 1, 1, 1, 1, 0, 0],
    [1, 1, 1, 1, 1, 1, 0],
    [1, 1, 1, 1, 1, 1, 1]
  ];
  const TPL_L = [Array(9).fill(0), ...LEFT_BRACKET.map(row => [0, ...row.map(v => v * 255), 0]), Array(9).fill(0)];
  const TPL_R = TPL_L.map(row => row.slice().reverse());

  // Equivalent to OpenCV TM_CCOEFF_NORMED; constant image windows score zero.
  function matchPromptTemplate(gray, width, height, template) {
    const templateHeight = template.length;
    const templateWidth = template[0].length;
    const values = template.flat();
    const count = values.length;
    const mean = values.reduce((sum, value) => sum + value, 0) / count;
    const centered = values.map(value => value - mean);
    const templateVariance = centered.reduce((sum, value) => sum + value * value, 0);
    let best = { score: -Infinity, x: 0, y: 0 };

    for (let y = 0; y <= height - templateHeight; y++) {
      for (let x = 0; x <= width - templateWidth; x++) {
        let sum = 0;
        let sumSquares = 0;
        let numerator = 0;
        for (let ty = 0; ty < templateHeight; ty++) {
          for (let tx = 0; tx < templateWidth; tx++) {
            const value = gray[(y + ty) * width + x + tx];
            sum += value;
            sumSquares += value * value;
            numerator += value * centered[ty * templateWidth + tx];
          }
        }
        const variance = Math.max(0, sumSquares - sum * sum / count);
        const score = variance > 0
          ? Math.max(-1, Math.min(1, numerator / Math.sqrt(variance * templateVariance)))
          : 0;
        if (score > best.score) best = { score, x, y };
      }
    }
    return best;
  }

  function extractClickPrompt(imageData) {
    const barY = 100;
    const { width, height, data } = imageData;
    const barHeight = height - barY;
    if (width < TPL_L[0].length || barHeight < TPL_L.length) {
      throw new Error('未定位到括号: 底部提示条尺寸不足');
    }
    const gray = new Uint8Array(width * barHeight);
    for (let i = 0; i < gray.length; i++) {
      const offset = (barY * width + i) * 4;
      gray[i] = Math.round(data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114);
    }
    const left = matchPromptTemplate(gray, width, barHeight, TPL_L);
    const right = matchPromptTemplate(gray, width, barHeight, TPL_R);
    const xStart = left.x + TPL_L[0].length;
    const xEnd = right.x;
    if (left.score < 0.85 || right.score < 0.85 || xStart >= xEnd) {
      throw new Error(`未定位到括号: L=${left.score.toFixed(2)}, R=${right.score.toFixed(2)}`);
    }

    const padding = 6;
    const innerWidth = xEnd - xStart;
    const input = new ImageData(innerWidth + padding * 2, barHeight + padding * 2);
    input.data.fill(255);
    for (let y = 0; y < barHeight; y++) {
      for (let x = 0; x < innerWidth; x++) {
        const value = 255 - gray[y * width + xStart + x];
        const offset = ((y + padding) * input.width + x + padding) * 4;
        input.data[offset] = value;
        input.data[offset + 1] = value;
        input.data[offset + 2] = value;
      }
    }
    return {
      imageData: input,
      crop: { x: xStart, y: barY, width: innerWidth, height: barHeight },
      bracketMatches: { left, right },
      padding
    };
  }

  function cleanClickTargetText(ocrText) {
    const isHanCharacter = char => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(char);
    const chineseCharacters = Array.from(ocrText || '').filter(isHanCharacter);
    const targets = chineseCharacters.join('');
    return {
      chineseOnlyText: targets,
      targets,
      targetCount: chineseCharacters.length,
      isValid: chineseCharacters.length === 4
    };
  }

  function scoreTargetsFromOutput(outputData, numClasses, seqLen, targetIndices) {
    const bestScores = targetIndices.map(() => -Infinity);
    for (let step = 0; step < seqLen; step++) {
      const base = step * numClasses;
      const blank = outputData[base];
      if (targetIndices.every((index, i) => outputData[base + index] - blank <= bestScores[i])) continue;
      let max = blank;
      for (let c = 1; c < numClasses; c++) {
        if (outputData[base + c] > max) max = outputData[base + c];
      }
      if (targetIndices.every((index, i) => outputData[base + index] - max <= bestScores[i])) continue;
      let sum = 0;
      const cutoff = max - 16;
      for (let c = 0; c < numClasses; c++) {
        if (outputData[base + c] > cutoff) sum += Math.exp(outputData[base + c] - max);
      }
      const denominator = max + Math.log(sum);
      for (let i = 0; i < targetIndices.length; i++) {
        bestScores[i] = Math.max(bestScores[i], outputData[base + targetIndices[i]] - denominator);
      }
    }
    return bestScores;
  }

  async function scoreRotatedCandidateSerial(candidateImage, targetIndices, angles) {
    const bestScores = targetIndices.map(() => -Infinity);
    const bestAngles = targetIndices.map(() => 0);

    for (const angle of angles) {
      const rotated = rotateImageData(candidateImage, angle);
      const inference = await runOcrInference(rotated);
      let scores;
      try {
        scores = scoreTargetsFromOutput(
          inference.outputData,
          inference.numClasses,
          inference.seqLen,
          targetIndices
        );
      } finally {
        inference.outputTensor.dispose();
      }
      for (let targetIndex = 0; targetIndex < scores.length; targetIndex++) {
        if (scores[targetIndex] > bestScores[targetIndex]) {
          bestScores[targetIndex] = scores[targetIndex];
          bestAngles[targetIndex] = angle;
        }
      }
    }

    return { scores: bestScores, angles: bestAngles };
  }

  async function scoreRotatedCandidate(candidateImage, targetIndices, angles) {
    return scoreRotatedCandidateSerial(candidateImage, targetIndices, angles);
  }

  function findBestTargetAssignment(candidates, targetCount) {
    let best = null;
    let secondBestScore = -Infinity;

    function search(targetIndex, usedBoxes, assignments, score) {
      if (targetIndex === targetCount) {
        if (!best || score > best.score) {
          if (best) secondBestScore = best.score;
          best = { score, assignments: assignments.slice() };
        } else if (score > secondBestScore) {
          secondBestScore = score;
        }
        return;
      }

      for (let boxIndex = 0; boxIndex < candidates.length; boxIndex++) {
        if (usedBoxes.has(boxIndex)) continue;
        usedBoxes.add(boxIndex);
        assignments.push(boxIndex);
        search(
          targetIndex + 1,
          usedBoxes,
          assignments,
          score + candidates[boxIndex].scores[targetIndex]
        );
        assignments.pop();
        usedBoxes.delete(boxIndex);
      }
    }

    search(0, new Set(), [], 0);
    if (best) best.margin = best.score - secondBestScore;
    return best;
  }

  function makeGrayContrastImageData(imageData) {
    const src = imageData.data;
    const dst = new Uint8ClampedArray(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const lum = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
      const val = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.5 + 128)));
      dst[i] = val;
      dst[i + 1] = val;
      dst[i + 2] = val;
      dst[i + 3] = src[i + 3];
    }
    return new ImageData(dst, imageData.width, imageData.height);
  }

  function isValidCharBox(box, imageWidth, imageHeight) {
    const w = box[2] - box[0];
    const h = box[3] - box[1];
    if (w < 8 || h < 8 || Math.max(w, h) < 20 || w > 85 || h > 85) return false;
    if (box[0] >= imageWidth * (230 / 310) && box[1] >= imageHeight * (124 / 155)) return false;
    return true;
  }

  function extractDominantColorMask(crop) {
    const { width: w, height: h, data: d } = crop;
    const br = [], bg = [], bb = [];
    for (let x = 0; x < w; x++) {
      const i1 = x * 4;
      const i2 = ((h - 1) * w + x) * 4;
      br.push(d[i1], d[i2]);
      bg.push(d[i1 + 1], d[i2 + 1]);
      bb.push(d[i1 + 2], d[i2 + 2]);
    }
    for (let y = 1; y < h - 1; y++) {
      const i1 = (y * w) * 4;
      const i2 = (y * w + w - 1) * 4;
      br.push(d[i1], d[i2]);
      bg.push(d[i1 + 1], d[i2 + 1]);
      bb.push(d[i1 + 2], d[i2 + 2]);
    }
    br.sort((a, b) => a - b);
    bg.sort((a, b) => a - b);
    bb.sort((a, b) => a - b);
    const mid = br.length >> 1;
    const rBg = br[mid], gBg = bg[mid], bBg = bb[mid];

    const counts = new Map();
    let bestKey = 0, bestCount = 0;
    const x0 = Math.floor(w * 0.12), x1 = Math.ceil(w * 0.88);
    const y0 = Math.floor(h * 0.12), y1 = Math.ceil(h * 0.88);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const distBg = Math.abs(d[i] - rBg) + Math.abs(d[i + 1] - gBg) + Math.abs(d[i + 2] - bBg);
        if (distBg < 36) continue;
        const key = ((d[i] >> 2) << 12) | ((d[i + 1] >> 2) << 6) | (d[i + 2] >> 2);
        const c = (counts.get(key) || 0) + 1;
        counts.set(key, c);
        if (c > bestCount) {
          bestCount = c;
          bestKey = key;
        }
      }
    }

    let sr = 0, sg = 0, sb = 0, sc = 0;
    const cr0 = ((bestKey >> 12) & 63) * 4 + 2;
    const cg0 = ((bestKey >> 6) & 63) * 4 + 2;
    const cb0 = (bestKey & 63) * 4 + 2;
    for (let i = 0; i < d.length; i += 4) {
      if (Math.abs(d[i] - cr0) + Math.abs(d[i + 1] - cg0) + Math.abs(d[i + 2] - cb0) <= 24) {
        sr += d[i];
        sg += d[i + 1];
        sb += d[i + 2];
        sc++;
      }
    }
    const rCh = sc ? sr / sc : cr0;
    const gCh = sc ? sg / sc : cg0;
    const bCh = sc ? sb / sc : cb0;

    const out = new Uint8ClampedArray(d.length);
    for (let i = 0; i < d.length; i += 4) {
      const dist = Math.abs(d[i] - rCh) + Math.abs(d[i + 1] - gCh) + Math.abs(d[i + 2] - bCh);
      const v = Math.max(0, Math.min(255, Math.round((dist - 12) * 4.5)));
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
      out[i + 3] = 255;
    }
    return new ImageData(out, w, h);
  }

  async function evaluateCandidateBox(image, box, indices, angles) {
    const [x1, y1, x2, y2] = box;
    const padding = Math.max(2, Math.round(Math.max(x2 - x1, y2 - y1) * 0.15));
    const crop = cropImageData(
      image,
      Math.max(0, x1 - padding),
      Math.max(0, y1 - padding),
      Math.min(image.width, x2 + padding),
      Math.min(image.height, y2 + padding)
    );
    const scored = await scoreRotatedCandidate(crop, indices, angles);
    return {
      box,
      crop,
      scores: scored.scores,
      center: { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) }
    };
  }

  async function solveWordCaptcha(imageBase64, words) {
    if (!Array.isArray(words) || words.length !== 3 ||
        words.some(word => typeof word !== 'string' || Array.from(word).length !== 1)) {
      throw new Error('验证码目标文字无效。');
    }
    await Promise.all([loadCharset(), loadOcrSession(), loadDetSession()]);
    const image = await decodeImage(imageBase64);
    const indices = words.map(word => charset.indexOf(word));
    if (indices.some(index => index < 0)) throw new Error('无法识别本次目标文字。');

    const angles = [-45, -30, -15, 0, 15, 30, 45].map(a => (a + 360) % 360);
    const rawOrigBoxes = (await runTargetDetection(image))
      .filter(box => box[2] > box[0] && box[3] > box[1])
      .sort((a, b) => b[4] - a[4]);
    const origBoxes = rawOrigBoxes.filter(box => isValidCharBox(box, image.width, image.height));

    const candidates = [];
    for (const box of origBoxes.slice(0, 4)) {
      candidates.push(await evaluateCandidateBox(image, box, indices, angles));
    }

    let match = candidates.length >= words.length ? findBestTargetAssignment(candidates, words.length) : null;
    const isConfident = m => (
      m &&
      candidates.length >= 4 &&
      ((m.margin >= 4.0 && m.assignments.every((boxIdx, targetIdx) => candidates[boxIdx].scores[targetIdx] >= -4.8)) ||
       (m.margin >= 2.0 && m.assignments.every((boxIdx, targetIdx) => candidates[boxIdx].scores[targetIdx] >= -3.0)))
    );

    if (!isConfident(match)) {
      const grayImage = makeGrayContrastImageData(image);
      const rawGrayBoxes = (await runTargetDetection(grayImage))
        .filter(box => box[2] > box[0] && box[3] > box[1]);
      const grayBoxes = rawGrayBoxes.filter(box => isValidCharBox(box, image.width, image.height));
      const extraBoxes = [...origBoxes.slice(4), ...grayBoxes].sort((a, b) => b[4] - a[4]);

      for (const box of extraBoxes) {
        if (candidates.length >= 6) break;
        if (candidates.some(c => iou(c.box, box) > 0.45)) continue;
        candidates.push(await evaluateCandidateBox(image, box, indices, angles));
      }

      if (candidates.length < words.length) {
        const fallbackBoxes = [...rawOrigBoxes, ...rawGrayBoxes].sort((a, b) => b[4] - a[4]);
        for (const box of fallbackBoxes) {
          if (candidates.length >= 6) break;
          if (candidates.some(c => iou(c.box, box) > 0.45)) continue;
          candidates.push(await evaluateCandidateBox(image, box, indices, angles));
        }
      }

      if (candidates.length < words.length) throw new Error('未能识别出足够的候选文字。');
      match = findBestTargetAssignment(candidates, words.length);

      if (
        !match ||
        match.assignments.some((boxIdx, targetIdx) => candidates[boxIdx].scores[targetIdx] < -3.0) ||
        match.margin < 2.0
      ) {
        for (const candidate of candidates) {
          if (Math.max(...candidate.scores) > -0.3) continue;
          const maskCrop = extractDominantColorMask(candidate.crop);
          const maskScored = await scoreRotatedCandidate(maskCrop, indices, angles);
          for (let t = 0; t < indices.length; t++) {
            if (maskScored.scores[t] > candidate.scores[t]) {
              candidate.scores[t] = maskScored.scores[t];
            }
          }
        }
        match = findBestTargetAssignment(candidates, words.length);
      }
    }

    if (!match || match.assignments.some((index, target) => !Number.isFinite(candidates[index].scores[target]))) {
      throw new Error('未能完成目标文字匹配。');
    }
    return match.assignments.map(index => candidates[index].center);
  }

  // --- Solve Click Captcha ---
  async function solveClickCaptcha(imageDataBase64, captureDebug = false) {
    const totalStartedAt = performance.now();
    let currentStage = '模型加载';
    const debugDetails = captureDebug ? {
      schemaVersion: 1,
      stage: currentStage,
      original: null,
      promptRecognition: null,
      detection: null,
      candidates: [],
      finalAssignment: null,
      timings: {},
      configuration: {
        promptOcr: {
          model: 'models/common_old.onnx',
          charset: 'models/charset_old.json',
          input: '从 y=100 开始的提示条中匹配括号，裁出括号内文字',
          preprocessing: '灰度括号模板匹配阈值为 0.85，裁剪后反色并补 6px 白边，等比缩放到高度 64，像素归一化到 [0,1]',
          decoding: 'CTC 去重与去 blank，仅保留中文字符',
          targetCleaning: '仅保留汉字，必须恰好为四字'
        },
        targetDetection: {
          model: 'models/common_det.onnx',
          inputSize: '416×416',
          preprocessing: '保持宽高比缩放，BGR CHW，填充色 RGB(114,114,114)',
          scoreThreshold: 0.1,
          nmsThreshold: 0.45
        },
        candidateRecognition: {
          cropPaddingRatio: 0.15,
          minimumPaddingPx: 2,
          coarseAngles: '0°–330°，步长 30°',
          scoreDefinition: '目标字符在全部类别上的 Log-Softmax 分数',
          assignment: '所有目标字与候选框的最高总分一对一匹配，并记录次优分差',
          refinement: '先扫描 0°–330°、步长 30°；歧义时补扫 15°–345°、步长 30°'
        }
      }
    } : null;

    try {
      const modelStartedAt = performance.now();
      await Promise.all([loadCharset(), loadOcrSession(), loadDetSession()]);
      if (debugDetails) {
        debugDetails.timings.modelReadyMs = Math.round((performance.now() - modelStartedAt) * 10) / 10;
      }

      // 1. Decode main image
      currentStage = '验证码原图解码';
      if (debugDetails) debugDetails.stage = currentStage;
      const imageData = await decodeImage(imageDataBase64);
      const { width: origWidth, height: origHeight } = imageData;
      if (debugDetails) debugDetails.original = { width: origWidth, height: origHeight };

      console.log(`[ONNX Click] Captcha image decoded: ${origWidth}x${origHeight}`);

      // 2. Locate the brackets and prepare only the enclosed prompt text.
      currentStage = '目标文字识别';
      if (debugDetails) debugDetails.stage = currentStage;
      const promptStartedAt = performance.now();
      const prompt = extractClickPrompt(imageData);
      const barY = prompt.crop.y;
      const promptBase64 = captureDebug ? imageDataToBase64(prompt.imageData) : null;
      if (debugDetails) {
        debugDetails.promptRecognition = {
          inputImageData: promptBase64,
          crop: prompt.crop,
          bracketMatches: prompt.bracketMatches,
          padding: prompt.padding,
          modelDecodedResult: null,
          cleanedOcrResult: null,
          sequenceLength: null,
          predictedIndices: null,
          decodedIndices: null,
          targetCleaning: null,
          extractedTargets: null,
          durationMs: null
        };
      }

      // 3. Recognize the inverted and padded text inside the brackets.
      const promptOcrOutput = await recognizeClickCaptchaPrompt(prompt.imageData, captureDebug);
      const cleanedOcrText = captureDebug
        ? promptOcrOutput.cleanedResult
        : promptOcrOutput;
      console.log(`[ONNX Click] Bottom bar cleaned OCR: "${cleanedOcrText}"`);

      const targetCleaning = cleanClickTargetText(cleanedOcrText);
      const targets = targetCleaning.targets;
      console.log(`[ONNX Click] Target characters to click in order: "${targets}"`);
      if (debugDetails) {
        debugDetails.promptRecognition.modelDecodedResult = promptOcrOutput.modelDecodedResult;
        debugDetails.promptRecognition.cleanedOcrResult = promptOcrOutput.cleanedResult;
        debugDetails.promptRecognition.sequenceLength = promptOcrOutput.sequenceLength;
        debugDetails.promptRecognition.predictedIndices = promptOcrOutput.predictedIndices;
        debugDetails.promptRecognition.decodedIndices = promptOcrOutput.decodedIndices;
        debugDetails.promptRecognition.targetCleaning = targetCleaning;
        debugDetails.promptRecognition.extractedTargets = Array.from(targets);
        debugDetails.promptRecognition.durationMs = Math.round((performance.now() - promptStartedAt) * 10) / 10;
      }

      if (!targetCleaning.isValid) {
        throw new Error(
          `目标文字清洗后必须正好为4个汉字，当前为 ${targetCleaning.targetCount} 个: "${targets}"`
        );
      }

      // 4. Run target detection on the full image.
      currentStage = '候选文字检测';
      if (debugDetails) debugDetails.stage = currentStage;
      const detectionStartedAt = performance.now();
      const boxes = await runTargetDetection(imageData);

      // Filter boxes in the main area (above the bottom bar).
      const mainBoxes = boxes.filter(box => {
        const y2 = box[3];
        return y2 < barY;
      });
      if (debugDetails) {
        debugDetails.detection = {
          input: '验证码完整原图',
          boxFormat: '[x1, y1, x2, y2, score, classId]',
          promptBoundaryY: barY,
          allBoxes: boxes.map(box => box.slice()),
          mainAreaBoxes: mainBoxes.map(box => box.slice()),
          totalBoxCount: boxes.length,
          mainAreaBoxCount: mainBoxes.length,
          durationMs: Math.round((performance.now() - detectionStartedAt) * 10) / 10
        };
      }

      console.log(`[ONNX Click] Filtered boxes: ${mainBoxes.length} boxes in main area`);

      if (mainBoxes.length < 4) {
        throw new Error(`目标检测只找到 ${mainBoxes.length} 个候选字，至少需要4个`);
      }

      const targetIndices = Array.from(targets).map(char => charset.indexOf(char));
      if (targetIndices.some(index => index < 0)) {
        throw new Error(`目标字符不在OCR字符集中: ${targets}`);
      }

      // 5. Score every detected crop against the four target characters while
      // rotating each crop to compensate for random glyph orientation.
      currentStage = '候选字旋转识别';
      if (debugDetails) debugDetails.stage = currentStage;
      const scoringStartedAt = performance.now();
      const coarseAngles = [];
      for (let angle = 0; angle < 360; angle += 30) coarseAngles.push(angle);
      const rotationCandidates = [];

      for (let candidateIndex = 0; candidateIndex < mainBoxes.length; candidateIndex++) {
        const box = mainBoxes[candidateIndex];
        const [x1, y1, x2, y2] = box;
        const w = x2 - x1;
        const h = y2 - y1;
        const padding = Math.max(2, Math.round(Math.max(w, h) * 0.15));
        const cropBox = {
          x1: Math.max(0, Math.floor(x1 - padding)),
          y1: Math.max(0, Math.floor(y1 - padding)),
          x2: Math.min(origWidth, Math.ceil(x2 + padding)),
          y2: Math.min(barY, Math.ceil(y2 + padding))
        };
        const candidateImage = cropImageData(
          imageData,
          cropBox.x1,
          cropBox.y1,
          cropBox.x2,
          cropBox.y2
        );
        const candidateStartedAt = performance.now();
        const debugCandidate = captureDebug ? {
          candidateIndex,
          detectionBox: box.slice(),
          cropBox,
          center: {
            x: Math.round(x1 + w / 2),
            y: Math.round(y1 + h / 2)
          },
          cropImageData: imageDataToBase64(candidateImage),
          cropWidth: candidateImage.width,
          cropHeight: candidateImage.height,
          coarseAngleStep: 30,
          coarseResults: null,
          durationMs: null,
          status: '粗筛识别中'
        } : null;
        if (debugCandidate) debugDetails.candidates.push(debugCandidate);

        let rotationScores;
        try {
          rotationScores = await scoreRotatedCandidate(
            candidateImage,
            targetIndices,
            coarseAngles
          );
        } catch (err) {
          if (debugCandidate) {
            debugCandidate.durationMs = Math.round((performance.now() - candidateStartedAt) * 10) / 10;
            debugCandidate.status = `粗筛失败：${err.message || err}`;
          }
          throw err;
        }
        if (debugCandidate) {
          debugCandidate.coarseResults = Array.from(targets).map((target, targetIndex) => ({
            targetIndex,
            order: targetIndex + 1,
            target,
            score: rotationScores.scores[targetIndex],
            bestAngle: rotationScores.angles[targetIndex],
            bestInputImageData: imageDataToBase64(
              rotateImageData(candidateImage, rotationScores.angles[targetIndex])
            )
          }));
          debugCandidate.durationMs = Math.round((performance.now() - candidateStartedAt) * 10) / 10;
          debugCandidate.status = '常规角度扫描完成';
        }
        rotationCandidates.push({
          image: candidateImage,
          scores: rotationScores.scores,
          angles: rotationScores.angles,
          center: {
            x: Math.round(x1 + w / 2),
            y: Math.round(y1 + h / 2)
          }
        });
      }

      if (debugDetails) {
        debugDetails.timings.candidateScoringMs = Math.round((performance.now() - scoringStartedAt) * 10) / 10;
      }

      currentStage = '全局一对一匹配';
      if (debugDetails) debugDetails.stage = currentStage;
      const rotationAssignment = findBestTargetAssignment(rotationCandidates, targets.length);
      if (!rotationAssignment) {
        throw new Error(`无法为目标字符建立一一匹配: ${targets}`);
      }
      let finalMatch = rotationAssignment;
      if (debugDetails) {
        debugDetails.timings.regularStageMs = Math.round((performance.now() - scoringStartedAt) * 10) / 10;
      }
      const needsRefinement = finalMatch.margin < 2 || finalMatch.assignments.some(
        (boxIndex, targetIndex) => rotationCandidates[boxIndex].scores[targetIndex] < -3
      );
      if (needsRefinement) {
        currentStage = '歧义角度补扫';
        if (debugDetails) debugDetails.stage = currentStage;
        const refinementStartedAt = performance.now();
        const extraAngles = [];
        for (let angle = 15; angle < 360; angle += 30) extraAngles.push(angle);
        for (let candidateIndex = 0; candidateIndex < rotationCandidates.length; candidateIndex++) {
          const candidate = rotationCandidates[candidateIndex];
          const extra = await scoreRotatedCandidate(candidate.image, targetIndices, extraAngles);
          for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
            if (extra.scores[targetIndex] > candidate.scores[targetIndex]) {
              candidate.scores[targetIndex] = extra.scores[targetIndex];
              candidate.angles[targetIndex] = extra.angles[targetIndex];
              if (debugDetails) {
                const result = debugDetails.candidates[candidateIndex].coarseResults[targetIndex];
                result.score = extra.scores[targetIndex];
                result.bestAngle = extra.angles[targetIndex];
                result.bestInputImageData = imageDataToBase64(rotateImageData(candidate.image, extra.angles[targetIndex]));
              }
            }
          }
          if (debugDetails) debugDetails.candidates[candidateIndex].status = '歧义角度补扫完成';
        }
        finalMatch = findBestTargetAssignment(rotationCandidates, targets.length);
        if (debugDetails) debugDetails.timings.refinementStageMs = Math.round((performance.now() - refinementStartedAt) * 10) / 10;
      } else if (debugDetails) {
        debugDetails.timings.refinementStageMs = 0;
      }
      if (debugDetails) debugDetails.timings.refinementTriggered = needsRefinement;
      currentStage = '全局一对一匹配';
      if (debugDetails) debugDetails.stage = currentStage;

      const assignedScores = finalMatch.assignments.map(
        (boxIndex, targetIndex) => rotationCandidates[boxIndex].scores[targetIndex]
      );
      const scoreSummary = finalMatch.assignments.map((boxIndex, targetIndex) => {
        const candidate = rotationCandidates[boxIndex];
        return `${targets[targetIndex]}@(${candidate.center.x},${candidate.center.y})`
          + `=${candidate.scores[targetIndex].toFixed(2)}/${candidate.angles[targetIndex]}°`;
      }).join(`, `);
      console.log(`[ONNX Click] Rotation-aware assignment: ${scoreSummary}`);

      const assignments = finalMatch.assignments.map((boxIndex, targetIndex) => {
        const candidate = rotationCandidates[boxIndex];
        const angle = candidate.angles[targetIndex];
        return {
          order: targetIndex + 1,
          target: targets[targetIndex],
          candidateIndex: boxIndex,
          center: candidate.center,
          score: candidate.scores[targetIndex],
          bestAngle: angle,
          recognitionInputImageData: captureDebug
            ? debugDetails.candidates[boxIndex].coarseResults[targetIndex].bestInputImageData
            : null
        };
      });
      if (debugDetails) {
        debugDetails.finalAssignment = {
          totalScore: finalMatch.score,
          secondBestScore: finalMatch.score - finalMatch.margin,
          margin: finalMatch.margin,
          refinementTriggered: needsRefinement,
          scoreSummary,
          assignments,
          clickCoordinates: assignments.map(assignment => assignment.center)
        };
      }

      if (assignedScores.some(score => !Number.isFinite(score))) {
        throw new Error(`旋转识别分数异常. 目标: ${targets}, 匹配: ${scoreSummary}`);
      }

      const rotationClickCoords = assignments.map(assignment => assignment.center);
      currentStage = '完成';
      if (debugDetails) {
        debugDetails.stage = currentStage;
        debugDetails.timings.totalMs = Math.round((performance.now() - totalStartedAt) * 10) / 10;
      }
      console.log(`[ONNX Click] Successfully matched coordinates:`, rotationClickCoords);
      return { coordinates: rotationClickCoords, debugDetails };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (debugDetails) {
        debugDetails.stage = currentStage;
        debugDetails.failure = { stage: currentStage, message: error.message };
        debugDetails.timings.totalMs = Math.round((performance.now() - totalStartedAt) * 10) / 10;
        error.debugDetails = debugDetails;
      }
      throw error;
    }
  }

  // --- Decode base64 image using canvas ---
  function decodeImage(base64Data) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.getElementById('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, img.width, img.height);
        resolve(imageData);
      };
      img.onerror = () => reject(new Error('验证码图片解码失败'));
      img.src = base64Data;
    });
  }

  let inferenceQueue = Promise.resolve();

  // --- Message listener ---
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'offscreen_prewarmClickCaptcha') {
      Promise.all([loadCharset(), loadOcrSession(), loadDetSession()])
        .then(() => sendResponse({ ok: true }))
        .catch(err => {
          console.error('[ONNX] Click captcha prewarm failed:', err);
          sendResponse({ error: err.message });
        });
      return true;
    }

    if (message.action === 'offscreen_solveClickCaptcha') {
      const solve = () => message.words === undefined
        ? solveClickCaptcha(message.imageData, message.captureDebug === true)
        : solveWordCaptcha(message.imageData, message.words).then(coordinates => ({ coordinates }));
      // Both strategies reuse the same detection tensor and scratch canvases.
      const result = inferenceQueue.then(solve);
      inferenceQueue = result.catch(() => {});
      result
        .then(output => {
          sendResponse({ result: output.coordinates, debugDetails: output.debugDetails });
        })
        .catch(err => {
          console.error('[ONNX Click] Solve failed:', err);
          sendResponse({ error: err.message, debugDetails: err.debugDetails || null });
        });
      return true; // Keep message channel open
    }
  });

  console.log('[ONNX] Offscreen document ready');
})();
