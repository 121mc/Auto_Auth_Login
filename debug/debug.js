const elements = {
  modeBadge: document.getElementById('modeBadge'),
  totalCount: document.getElementById('totalCount'),
  successCount: document.getElementById('successCount'),
  errorCount: document.getElementById('errorCount'),
  averageTime: document.getElementById('averageTime'),
  sessionSelect: document.getElementById('sessionSelect'),
  sessionSize: document.getElementById('sessionSize'),
  notice: document.getElementById('notice'),
  emptyState: document.getElementById('emptyState'),
  recordList: document.getElementById('recordList'),
  template: document.getElementById('recordTemplate'),
  deleteBtn: document.getElementById('deleteBtn'),
  exportBtn: document.getElementById('exportBtn')
};

let currentSessionId = null;
let state;
let records = [];
const cards = new Map();

document.addEventListener('DOMContentLoaded', initialize);

function showError(error) {
  elements.notice.textContent = '操作失败，' + redactText(error.message);
  elements.notice.hidden = false;
}

async function initialize() {
  elements.sessionSelect.addEventListener('change', () => {
    currentSessionId = elements.sessionSelect.value;
    elements.notice.hidden = true;
    displaySession();
  });
  elements.deleteBtn.addEventListener('click', () => deleteSession().catch(showError));
  elements.exportBtn.addEventListener('click', () => exportRecords().catch(showError));
  const updates = {};
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const keys = ['nju_debug_mode', 'nju_debug_session_id', 'nju_debug_started_at', 'nju_debug_index'];
    if (!keys.some(key => key in changes)) return;
    const next = state || updates;
    const follow = !state || currentSessionId === state.nju_debug_session_id;
    for (const key of keys) {
      if (changes[key]) next[key] = changes[key].newValue;
    }
    if (state) updateSessions(follow);
  });
  try {
    const snapshot = await chrome.runtime.sendMessage({ action: 'debugSnapshot' });
    if (snapshot.error) throw new Error(snapshot.error);
    state = { ...snapshot, ...updates };
    updateSessions(true);
  } catch (error) {
    showError(error);
  }
}

function updateSessions(follow) {
  const active = state.nju_debug_session_id;
  const recording = Boolean(state.nju_debug_mode && active);
  const sessions = new Map();
  if (active) sessions.set(active, { start: state.nju_debug_started_at, count: 0 });
  for (const row of state.nju_debug_index || []) {
    const item = sessions.get(row.sessionId) || { count: 0 };
    item.start ??= row.sessionStartedAt || row.startedAt;
    item.count++;
    sessions.set(row.sessionId, item);
  }
  const sorted = Array.from(sessions).sort((a, b) => b[1].start - a[1].start);
  if (follow || !sessions.has(currentSessionId)) {
    currentSessionId = active || sorted[0]?.[0] || null;
  }
  const options = sorted.map(([id, item]) => {
    const label = (id === active && recording ? '正在记录 · ' : '历史会话 · ') +
      formatTime(item.start, true) + ' · ' + item.count + ' 条';
    return new Option(label, id, false, id === currentSessionId);
  });
  elements.sessionSelect.replaceChildren(...(options.length ? options : [new Option('暂无会话', '')]));
  elements.sessionSelect.disabled = !options.length;
  elements.modeBadge.classList.toggle('active', recording);
  elements.modeBadge.querySelector('span').textContent = recording ? 'Debug 记录中' : 'Debug 已关闭';
  displaySession();
}

function displaySession() {
  const rows = (state.nju_debug_index || []).filter(row => row.sessionId === currentSessionId);
  const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
  elements.sessionSize.textContent = bytes >= 1048576
    ? (bytes / 1048576).toFixed(2) + ' MiB' : Math.ceil(bytes / 1024) + ' KiB';
  elements.exportBtn.disabled = !rows.length;
  elements.deleteBtn.disabled = !rows.length;
  const waiting = state.nju_debug_mode && state.nju_debug_session_id === currentSessionId;
  elements.emptyState.querySelector('h2').textContent = waiting ? '等待验证码识别' : '暂无调试记录';
  elements.emptyState.querySelector('p').hidden = !waiting;
  render(rows);
}

function render(rows) {
  records = rows;
  const retained = new Set(records.map(row => row.key));
  for (const [id, item] of cards) {
    if (retained.has(id)) continue;
    item.card.remove();
    cards.delete(id);
  }

  for (const [position, row] of records.entries()) {
    const previous = cards.get(row.key);
    if (previous?.revision === row.revision) continue;
    const card = elements.template.content.firstElementChild.cloneNode(true);
    const disclosure = card.querySelector('.record-disclosure');
    const badge = card.querySelector('.status-badge');
    const success = row.status === 'success';
    const click = row.captchaType === 'click';
    card.classList.toggle('is-error', row.status === 'error');
    card.querySelector('.type-badge').textContent = click ? '点选验证码' : '滑动验证码';
    const labels = { pending: '等待结果', unconfirmed: '未确认', cancelled: '已取消' };
    badge.textContent = labels[row.status] || (success ? (click ? '已识别' : '成功') : '失败');
    badge.classList.add(labels[row.status] ? 'pending' : success ? 'success' : 'error');
    card.querySelector('.source').textContent = row.source;
    card.querySelector('.timestamp').textContent = formatTime(row.finishedAt, true) + ' · ' + row.durationMs + ' ms';
    disclosure.addEventListener('toggle', async () => {
      if (!disclosure.open || disclosure.dataset.loaded) return;
      disclosure.dataset.loaded = 'true';
      const key = row.key;
      const record = (await chrome.storage.local.get(key))[key];
      if (!card.isConnected || !record || record.sessionId !== currentSessionId) return;
      fillRecordCard(card, redactDebug(record));
    });
    if (previous) {
      disclosure.open = previous.card.querySelector('.record-disclosure').open;
      previous.card.remove();
    }
    cards.set(row.key, { card, revision: row.revision });
    elements.recordList.insertBefore(card, elements.recordList.children[position] || null);
  }
  const successCount = records.filter(record => record.status === 'success').length;
  const errorCount = records.filter(record => record.status === 'error').length;
  const totalDuration = records.reduce((sum, record) => sum + (Number(record.durationMs) || 0), 0);
  elements.totalCount.textContent = String(records.length);
  elements.successCount.textContent = String(successCount);
  elements.errorCount.textContent = String(errorCount);
  elements.averageTime.textContent = records.length
    ? `${Math.round(totalDuration / records.length)} ms`
    : '-';
  elements.emptyState.hidden = records.length > 0;
}

function fillRecordCard(card, record) {
  const isClick = record.captchaType === 'click';
  const isSlider = record.captchaType === 'slider';
  const success = record.status === 'success';
  const pending = record.status === 'pending';
  card.querySelector('.duration').textContent = `${record.durationMs} ms`;
  card.querySelector('.attempt').textContent = record.context?.attempt ?? '-';
  card.querySelector('.raw-timestamp').textContent = String(record.finishedAt);
  card.querySelector('.context').textContent = JSON.stringify({
    recordId: record.id,
    sessionId: record.sessionId,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    ...(record.context || {})
  }, null, 2);

  const resultText = pending
    ? '(滑动已记录，页面在最终状态写入前发生跳转或仍在等待结果)'
    : (success
      ? (typeof record.result === 'string' ? record.result : JSON.stringify(record.result, null, 2))
      : '(无结果)');
  card.querySelector('.result').textContent = resultText || '(空字符串)';

  const errorElement = card.querySelector('.error-message');
  if (record.error) {
    errorElement.textContent = record.error;
    errorElement.classList.add('visible');
  }

  const image = card.querySelector('.captcha-image');
  image.src = record.imageData;
  image.addEventListener('load', () => {
    card.querySelector('.dimensions').textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
    if (isClick && Array.isArray(record.result)) addPointMarkers(card, image, record.result);
    if (isClick && record.debugDetails?.detection?.mainAreaBoxes) {
      addDetectionBoxes(card, image, record.debugDetails.detection.mainAreaBoxes);
    }
    if (isSlider && Number.isFinite(record.debugDetails?.detection?.targetLeft)) {
      addSliderTargetMarker(card, image, record.debugDetails.detection.targetLeft);
    }
  });
  image.addEventListener('error', () => {
    card.querySelector('.dimensions').textContent = '图片读取失败';
  });
  if (isClick && record.debugDetails) {
    renderClickDebugDetails(
      card.querySelector('.click-debug-details'),
      record.debugDetails,
      record.context || {}
    );
  }
  if (isSlider && record.debugDetails) {
    renderSliderDebugDetails(
      card.querySelector('.click-debug-details'),
      record.debugDetails
    );
  }
  return card;
}

function addPointMarkers(card, image, points) {
  const imageWrap = card.querySelector('.image-wrap');
  imageWrap.querySelectorAll('.point-marker').forEach(marker => marker.remove());
  const imageRect = image.getBoundingClientRect();
  const wrapRect = imageWrap.getBoundingClientRect();

  points.forEach((point, index) => {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
    const marker = document.createElement('span');
    marker.className = 'point-marker';
    marker.textContent = String(index + 1);
    marker.style.left = `${imageRect.left - wrapRect.left + point.x * imageRect.width / image.naturalWidth}px`;
    marker.style.top = `${imageRect.top - wrapRect.top + point.y * imageRect.height / image.naturalHeight}px`;
    imageWrap.appendChild(marker);
  });
}

function addDetectionBoxes(card, image, boxes) {
  const imageWrap = card.querySelector('.image-wrap');
  imageWrap.querySelectorAll('.detection-box').forEach(box => box.remove());
  const imageRect = image.getBoundingClientRect();
  const wrapRect = imageWrap.getBoundingClientRect();

  boxes.forEach((box, index) => {
    if (!Array.isArray(box) || box.length < 4) return;
    const [x1, y1, x2, y2] = box.map(Number);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return;
    const overlay = document.createElement('span');
    overlay.className = 'detection-box';
    overlay.style.left = `${imageRect.left - wrapRect.left + x1 * imageRect.width / image.naturalWidth}px`;
    overlay.style.top = `${imageRect.top - wrapRect.top + y1 * imageRect.height / image.naturalHeight}px`;
    overlay.style.width = `${(x2 - x1) * imageRect.width / image.naturalWidth}px`;
    overlay.style.height = `${(y2 - y1) * imageRect.height / image.naturalHeight}px`;
    const label = document.createElement('span');
    label.textContent = `#${index + 1}`;
    overlay.appendChild(label);
    imageWrap.appendChild(overlay);
  });
}

function addSliderTargetMarker(card, image, targetLeft) {
  const imageWrap = card.querySelector('.image-wrap');
  const imageRect = image.getBoundingClientRect();
  const wrapRect = imageWrap.getBoundingClientRect();
  const marker = document.createElement('span');
  marker.className = 'slider-target-marker';
  marker.style.left = `${imageRect.left - wrapRect.left + targetLeft * imageRect.width / image.naturalWidth}px`;
  marker.style.top = `${imageRect.top - wrapRect.top}px`;
  marker.style.height = `${imageRect.height}px`;
  const label = document.createElement('span');
  label.textContent = `缺口 X=${Math.round(targetLeft)}`;
  marker.appendChild(label);
  imageWrap.appendChild(marker);
}

function renderClickDebugDetails(container, details, context) {
  container.hidden = false;
  container.replaceChildren();

  const heading = document.createElement('div');
  heading.className = 'pipeline-heading';
  const title = document.createElement('h3');
  title.textContent = '点选验证码完整识别过程';
  const stage = document.createElement('span');
  stage.textContent = `最终阶段：${details.stage || '未知'}`;
  heading.append(title, stage);
  container.appendChild(heading);

  if (details.failure) {
    const failure = document.createElement('div');
    failure.className = 'pipeline-failure';
    failure.textContent = `失败阶段：${details.failure.stage}；原因：${details.failure.message}`;
    container.appendChild(failure);
  }

  if (details.promptRecognition) {
    container.appendChild(createPromptStage(details.promptRecognition));
  }
  if (details.detection) {
    container.appendChild(createDetectionStage(details.detection, details.original));
  }
  if (Array.isArray(details.candidates) && details.candidates.length > 0) {
    container.appendChild(createCandidatesStage(details));
  }
  if (details.finalAssignment) {
    container.appendChild(createAssignmentStage(details.finalAssignment, context));
  }

  const rawDetails = document.createElement('details');
  rawDetails.className = 'raw-debug-details';
  const summary = document.createElement('summary');
  summary.textContent = '完整原始元数据（图片字段已折叠）';
  const raw = document.createElement('pre');
  raw.className = 'context';
  raw.textContent = JSON.stringify(details, (key, value) => {
    if (typeof value === 'string' && /imageData$/i.test(key)) {
      return `[base64 image, ${value.length} chars]`;
    }
    return value;
  }, 2);
  rawDetails.append(summary, raw);
  container.appendChild(rawDetails);
}

function renderSliderDebugDetails(container, details) {
  container.hidden = false;
  container.replaceChildren();

  const heading = document.createElement('div');
  heading.className = 'pipeline-heading';
  const title = document.createElement('h3');
  title.textContent = '滑动验证码完整执行过程';
  const stage = document.createElement('span');
  stage.textContent = `最终阶段：${details.stage || '未知'}`;
  heading.append(title, stage);
  container.appendChild(heading);

  const outcome = details.outcome || {};
  if (['failure-class', 'exception', 'timeout'].includes(outcome.type)) {
    const failure = document.createElement('div');
    failure.className = 'pipeline-failure';
    failure.textContent = `结果：${outcome.type || '未知'}；${outcome.message || '无详细信息'}`;
    container.appendChild(failure);
  }

  const canvas = details.canvas || {};
  const background = canvas.background || {};
  const block = canvas.block || {};
  const canvasStage = createPipelineStage(1, '读取背景与拼图画布');
  const canvasGrid = document.createElement('div');
  canvasGrid.className = 'stage-grid';
  canvasGrid.appendChild(createDebugImage(block.imageData, '滑块拼图 Canvas 原图'));
  canvasGrid.appendChild(createFacts([
    ['背景像素尺寸', background.width == null ? '-' : `${background.width} × ${background.height}`],
    ['背景显示尺寸', background.cssWidth == null ? '-' : `${formatScore(background.cssWidth)} × ${formatScore(background.cssHeight)}`],
    ['拼图像素尺寸', block.width == null ? '-' : `${block.width} × ${block.height}`],
    ['拼图显示尺寸', block.cssWidth == null ? '-' : `${formatScore(block.cssWidth)} × ${formatScore(block.cssHeight)}`],
    ['滑轨容器宽度', formatPixel(canvas.sliderContainerWidth)],
    ['画布抓取耗时', formatDuration(details.timings?.canvasCaptureMs)]
  ]));
  canvasStage.appendChild(canvasGrid);
  container.appendChild(canvasStage);

  const detection = details.detection || {};
  const detectionStage = createPipelineStage(2, '定位缺口并换算拖动距离');
  detectionStage.appendChild(createFacts([
    ['缺口左边界', formatPixel(detection.targetLeft)],
    ['边界采样点', detection.boundaryPixelCount],
    ['内部采样点', detection.interiorPixelCount],
    ['横向候选位置', detection.candidateCount],
    ['最佳评分', formatScore(detection.bestScore)],
    ['拼图最右边界', formatPixel(detection.maxBlockX)],
    ['拖动修正量', formatPixel(detection.correction)],
    ['最终拖动距离', formatPixel(detection.dragDistance)],
    ['滑块最大行程', formatPixel(detection.sliderTravel)],
    ['定位耗时', formatDuration(details.timings?.targetDetectionMs)],
    ['顶部原图标记', Number.isFinite(detection.targetLeft) ? '青色竖线表示识别出的缺口 X 坐标' : '未定位']
  ]));
  container.appendChild(detectionStage);

  const trajectory = details.trajectory || {};
  const bounds = trajectory.rawBounds || {};
  const trajectoryStage = createPipelineStage(3, '随机轨迹缩放与完整播放');
  trajectoryStage.appendChild(createFacts([
    ['轨迹文件', trajectory.filename],
    ['原始点数', trajectory.rawPointCount],
    ['原始起点', formatPoint(trajectory.rawStart)],
    ['原始终点', formatPoint(trajectory.rawEnd)],
    ['原始范围', `X ${formatScore(bounds.minX)}…${formatScore(bounds.maxX)}；Y ${formatScore(bounds.minY)}…${formatScore(bounds.maxY)}`],
    ['横向缩放比例', formatScore(trajectory.horizontalScale, 5)],
    ['纵向缩放比例', formatScore(trajectory.verticalScale, 5)],
    ['最大原始纵向偏移', formatPixel(trajectory.maxVerticalOffset)],
    ['调度方式', trajectory.scheduler],
    ['每帧点数上限', trajectory.maxPointsPerFrame],
    ['请求点间隔', formatDuration(trajectory.pointIntervalMs)],
    ['实际平均点间隔', formatDuration(trajectory.actualAveragePointIntervalMs)],
    ['目标播放时间', formatDuration(trajectory.requestedDurationMs)],
    ['实际播放时间', formatDuration(trajectory.actualPlaybackDurationMs)],
    ['加载与缩放耗时', formatDuration(trajectory.trajectoryLoadAndScaleMs)],
    ['最终偏移', formatPoint(trajectory.finalOffset)]
  ]));
  const note = document.createElement('p');
  note.className = 'pipeline-note';
  note.textContent = `完整保留并记录了 ${trajectory.rawPointCount || 0} 个原始点及同数量的缩放点；导出 Debug JSON 可查看每一个坐标。`;
  trajectoryStage.appendChild(note);
  container.appendChild(trajectoryStage);

  const timingStage = createPipelineStage(4, '校验结果与阶段耗时');
  timingStage.appendChild(createFacts([
    ['校验结果类型', outcome.type],
    ['结果说明', outcome.message],
    ...(details.loginOutcome ? [['登录结果', details.loginOutcome.message]] : []),
    ['等待画布', formatDuration(details.timings?.elementsReadyMs)],
    ['重复验证码刷新等待', formatDuration(details.timings?.duplicateChallengeWaitMs)],
    ['等待校验结果', formatDuration(details.timings?.verificationWaitMs)],
    ['本次尝试总耗时', formatDuration(details.timings?.totalAttemptMs)]
  ]));
  container.appendChild(timingStage);

  const rawDetails = document.createElement('details');
  rawDetails.className = 'raw-debug-details';
  const summary = document.createElement('summary');
  summary.textContent = '完整滑块元数据（图片与点列已折叠，导出时保留）';
  const raw = document.createElement('pre');
  raw.className = 'context';
  raw.textContent = JSON.stringify(details, (key, value) => {
    if (typeof value === 'string' && /imageData$/i.test(key)) {
      return `[base64 image, ${value.length} chars]`;
    }
    if ((key === 'rawPoints' || key === 'scaledPoints') && Array.isArray(value)) {
      return `[${value.length} coordinate points]`;
    }
    return value;
  }, 2);
  rawDetails.append(summary, raw);
  container.appendChild(rawDetails);
}

function formatPoint(point) {
  if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return '-';
  return `(${formatScore(point.x)}, ${formatScore(point.y)})`;
}

function formatPixel(value) {
  if (value == null || value === '') return '-';
  return Number.isFinite(Number(value)) ? `${formatScore(value)} px` : '-';
}

function createPipelineStage(number, title) {
  const section = document.createElement('section');
  section.className = 'pipeline-stage';
  const heading = document.createElement('h4');
  const numberElement = document.createElement('span');
  numberElement.className = 'stage-number';
  numberElement.textContent = String(number);
  const titleElement = document.createElement('span');
  titleElement.textContent = title;
  heading.append(numberElement, titleElement);
  section.appendChild(heading);
  return section;
}

function createDebugImage(imageData, caption) {
  const figure = document.createElement('figure');
  figure.className = 'debug-image-figure';
  const image = document.createElement('img');
  image.alt = caption;
  if (imageData) image.src = imageData;
  const figureCaption = document.createElement('figcaption');
  figureCaption.textContent = caption;
  figure.append(image, figureCaption);
  return figure;
}

function createFacts(items) {
  const list = document.createElement('dl');
  list.className = 'stage-facts';
  for (const [label, value] of items) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    if (value instanceof Node) description.appendChild(value);
    else description.textContent = value == null ? '-' : String(value);
    row.append(term, description);
    list.appendChild(row);
  }
  return list;
}

function createTargetChips(targets) {
  const chips = document.createElement('span');
  chips.className = 'target-chips';
  for (const target of targets || []) {
    const chip = document.createElement('span');
    chip.className = 'target-chip';
    chip.textContent = target;
    chips.appendChild(chip);
  }
  if (!chips.childElementCount) chips.textContent = '未提取到目标字';
  return chips;
}

function createPromptStage(prompt) {
  const section = createPipelineStage(1, '识别需要依次点击的目标文字');
  const grid = document.createElement('div');
  grid.className = 'stage-grid';
  grid.appendChild(createDebugImage(
    prompt.inputImageData,
    '目标 OCR 实际输入图'
  ));
  const crop = prompt.crop || {};
  const cleaning = prompt.targetCleaning || {};
  const matches = prompt.bracketMatches;
  grid.appendChild(createFacts([
    ['模型解码文本', prompt.modelDecodedResult ?? '识别尚未完成'],
    ['中文清洗结果', prompt.cleanedOcrResult ?? '识别尚未完成'],
    ['仅保留汉字', cleaning.chineseOnlyText ?? '-'],
    ['括号匹配分数', matches ? `L=${matches.left.score.toFixed(2)}, R=${matches.right.score.toFixed(2)}` : '-'],
    ['最终提取目标', createTargetChips(prompt.extractedTargets)],
    ['数量严格校验', cleaning.targetCount == null
      ? '-'
      : `${cleaning.targetCount}/4（${cleaning.isValid ? '通过' : '失败，立即更换验证码'}）`],
    ['模型序列长度', prompt.sequenceLength],
    ['解码索引', Array.isArray(prompt.decodedIndices) ? prompt.decodedIndices.join(', ') : '-'],
    ['裁剪区域', `x=${crop.x}, y=${crop.y}, ${crop.width}×${crop.height}`],
    ['白边宽度', prompt.padding == null ? '-' : `${prompt.padding}px`],
    ['阶段耗时', formatDuration(prompt.durationMs)]
  ]));
  section.appendChild(grid);
  const note = document.createElement('p');
  note.className = 'pipeline-note';
  note.textContent = matches
    ? '从 y=100 开始匹配左右括号，匹配分数均须达到 0.85。括号内文字反色并补 6px 白边后送入 OCR，识别结果必须恰好为四个汉字。'
    : '本记录未包含括号模板匹配信息。';
  section.appendChild(note);
  return section;
}

function createDetectionStage(detection, original) {
  const section = createPipelineStage(2, '在完整验证码原图中检测候选文字');
  section.appendChild(createFacts([
    ['检测模型输入', detection.input || '验证码完整原图'],
    ['原图尺寸', original ? `${original.width} × ${original.height}` : '-'],
    ['全部检测框', detection.totalBoxCount],
    ['主区域候选框', detection.mainAreaBoxCount],
    ['提示区边界 Y', detection.promptBoundaryY],
    ['检测耗时', formatDuration(detection.durationMs)]
  ]));
  const note = document.createElement('p');
  note.className = 'pipeline-note';
  note.textContent = '本记录顶部的验证码完整原图已经叠加蓝色候选框；编号与下方候选图编号一致。提示条区域内的框会被过滤。';
  section.appendChild(note);
  return section;
}

function createCandidatesStage(details) {
  const section = createPipelineStage(3, '逐个裁剪并进行旋转识别');
  const assignments = details.finalAssignment?.assignments || [];
  const assignmentByCandidate = new Map(assignments.map(item => [item.candidateIndex, item]));
  const grid = document.createElement('div');
  grid.className = 'candidate-grid';

  for (const candidate of details.candidates) {
    const assignment = assignmentByCandidate.get(candidate.candidateIndex);
    const card = document.createElement('article');
    card.className = `candidate-card${assignment ? ' assigned' : ''}`;
    const head = document.createElement('div');
    head.className = 'candidate-head';
    const title = document.createElement('strong');
    title.textContent = `候选 #${candidate.candidateIndex + 1}`;
    head.appendChild(title);
    if (assignment) {
      const badge = document.createElement('span');
      badge.className = 'assigned-badge';
      badge.textContent = `最终匹配：${assignment.target}（第 ${assignment.order} 个）`;
      head.appendChild(badge);
    }
    card.appendChild(head);

    const images = document.createElement('div');
    images.className = `candidate-images${assignment ? '' : ' single'}`;
    images.appendChild(createDebugImage(candidate.cropImageData, '检测框加边距后的候选字裁剪原图'));
    if (assignment) {
      images.appendChild(createDebugImage(
        assignment.recognitionInputImageData,
        `${assignment.bestAngle}° 旋转后的 OCR 模型输入图`
      ));
    }
    card.appendChild(images);

    const meta = document.createElement('p');
    meta.className = 'candidate-meta';
    meta.textContent = `检测框 ${formatBox(candidate.detectionBox)} ｜ 裁剪框 ${formatBoxObject(candidate.cropBox)}`
      + ` ｜ 检测分数 ${formatScore(candidate.detectionBox?.[4])}`
      + ` ｜ 类别 ${candidate.detectionBox?.[5] ?? '-'}`
      + ` ｜ 中心 (${candidate.center?.x}, ${candidate.center?.y})`
      + ` ｜ ${formatDuration(candidate.durationMs)} ｜ 状态 ${candidate.status || '-'}`;
    card.appendChild(meta);
    card.appendChild(createScoreTable(candidate, assignment));
    card.appendChild(createRotationInputGallery(candidate.coarseResults || []));
    grid.appendChild(card);
  }

  section.appendChild(grid);
  const note = document.createElement('p');
  note.className = 'pipeline-note';
  const timings = details.timings || {};
  note.textContent = `常规阶段以 30° 步长遍历 0°–330°，耗时 ${formatDuration(timings.regularStageMs)}。匹配存在歧义时，再补扫 15°–345°，耗时 ${formatDuration(timings.refinementStageMs)}。分数采用 Log-Softmax，不直接代表正确概率。`;
  section.appendChild(note);
  return section;
}

function createScoreTable(candidate, assignment) {
  const table = document.createElement('table');
  table.className = 'score-table';
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['目标', '最佳分数', '最佳角度']) {
    const cell = document.createElement('th');
    cell.textContent = label;
    headRow.appendChild(cell);
  }
  head.appendChild(headRow);
  const body = document.createElement('tbody');
  for (let resultIndex = 0; resultIndex < (candidate.coarseResults || []).length; resultIndex++) {
    const coarse = candidate.coarseResults[resultIndex];
    const targetIndex = coarse.targetIndex ?? resultIndex;
    const row = document.createElement('tr');
    if (assignment?.order === targetIndex + 1) row.className = 'selected';
    const values = [
      coarse.target,
      formatScore(coarse.score),
      formatAngle(coarse.bestAngle)
    ];
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
  table.append(head, body);
  return table;
}

function createRotationInputGallery(results) {
  const wrapper = document.createElement('div');
  wrapper.className = 'rotation-inputs';
  const label = document.createElement('p');
  label.textContent = results.length
    ? '该候选字针对四个目标分别取得最高分时的实际 OCR 输入图：'
    : '该候选字尚未完成粗筛，因此没有旋转输入图。';
  wrapper.appendChild(label);
  const grid = document.createElement('div');
  grid.className = 'rotation-input-grid';
  for (const result of results) {
    grid.appendChild(createDebugImage(
      result.bestInputImageData,
      `${result.order}. ${result.target} ｜ ${formatAngle(result.bestAngle)} ｜ ${formatScore(result.score)}`
    ));
  }
  wrapper.appendChild(grid);
  return wrapper;
}

function createAssignmentStage(assignment, context) {
  const section = createPipelineStage(4, '全局一对一匹配与最终点击坐标');
  const grid = document.createElement('div');
  grid.className = 'assignment-grid';
  const clickYOffset = Number(context?.clickYOffset) || 0;
  for (const item of assignment.assignments || []) {
    const card = document.createElement('div');
    card.className = 'assignment-card';
    const target = document.createElement('strong');
    target.textContent = `${item.order}. ${item.target}`;
    card.appendChild(target);
    for (const value of [
      `候选 #${item.candidateIndex + 1}`,
      `识别中心 (${item.center?.x}, ${item.center?.y})`,
      `实际源图点击 (${item.center?.x}, ${Math.max(0, Number(item.center?.y) + clickYOffset)})`,
      `分数 ${formatScore(item.score)}`,
      `最佳角度 ${formatAngle(item.bestAngle)}`
    ]) {
      const line = document.createElement('p');
      line.textContent = value;
      card.appendChild(line);
    }
    grid.appendChild(card);
  }
  section.appendChild(grid);
  const note = document.createElement('p');
  note.className = 'pipeline-note';
  const margin = assignment.margin == null ? '' : `次优分数：${formatScore(assignment.secondBestScore)}；分差：${formatScore(assignment.margin)}。`;
  const refinement = assignment.refinementTriggered == null ? '' : `15° 角度补扫${assignment.refinementTriggered ? '已执行' : '未执行'}。`;
  note.textContent = `总匹配分数：${formatScore(assignment.totalScore)}。${margin}${refinement}当前页面点击 Y 偏移为 ${clickYOffset}px；上方同时列出模型识别中心与应用偏移后的实际源图点击坐标。`;
  section.appendChild(note);
  return section;
}

function formatScore(value) {
  if (value == null || value === '') return '-';
  return Number.isFinite(Number(value)) ? Number(value).toFixed(4) : String(value);
}

function formatAngle(value) {
  if (value == null || value === '') return '-';
  return Number.isFinite(Number(value)) ? `${Number(value)}°` : '-';
}

function formatDuration(value) {
  if (value == null || value === '') return '-';
  return Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)} ms` : '-';
}

function formatBox(box) {
  return Array.isArray(box) ? `[${box.slice(0, 4).join(', ')}]` : '-';
}

function formatBoxObject(box) {
  return box ? `[${box.x1}, ${box.y1}, ${box.x2}, ${box.y2}]` : '-';
}

async function deleteSession() {
  const sessionId = currentSessionId;
  if (!sessionId || !records.length) return;
  const active = state.nju_debug_mode && state.nju_debug_session_id === sessionId;
  const start = formatTime(records[0].sessionStartedAt, true);
  const question = '确定删除 ' + start + ' 开始的会话及其全部 ' + records.length + ' 条记录吗？' +
    (active ? '删除后将开启新会话继续记录。' : '') + '此操作无法撤销。';
  if (!window.confirm(question)) return;
  elements.notice.hidden = true;
  const response = await chrome.runtime.sendMessage({ action: 'deleteDebugSession', sessionId });
  if (response.error) throw new Error(response.error);
}

async function exportRecords() {
  const sessionId = currentSessionId;
  if (!sessionId || !records.length) return;
  elements.notice.hidden = true;
  const sessionStartedAt = records[0].sessionStartedAt;
  const keys = records.map(row => row.key);
  const data = await chrome.storage.local.get(keys);
  const selected = keys.map(key => data[key]);
  if (selected.some(row => row?.sessionId !== sessionId)) {
    throw new Error('会话记录已经变更，请重新导出。');
  }
  const payload = { exportedAt: Date.now(), sessionId, sessionStartedAt, records: selected.map(redactDebug) };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nju-captcha-debug-${sessionStartedAt}-${sessionId.slice(0, 8)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatTime(timestamp, includeMilliseconds = false) {
  const date = new Date(timestamp);
  const base = date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  return includeMilliseconds
    ? `${base}.${String(date.getMilliseconds()).padStart(3, '0')}`
    : base;
}
