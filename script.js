const FONT_API_KEY = 'AIzaSyAOES8EmKhuJEnsn9kS1XKBpxxp-TgN8Jc';
const FONT_API_URL = `https://www.googleapis.com/webfonts/v1/webfonts?key=${FONT_API_KEY}&sort=popularity&fields=items(family,category,files)`;
const MANIFOLD_CDN = 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/';
const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = (selector, root = document) => root.querySelector(selector);

const state = {
  shape: 'circle', width: 120, height: 120, thickness: 3, relief: 1,
  plateColor: '#aa9af3', textColor: '#242034', active: 'first', nextId: 3,
  items: [
    { id: 'first', label: 'First name', text: 'Opal', fontFamily: 'Parisienne', fontWeight: 400, kerning: true, tracking: 0, height: 5, scaleX: 1, x: 0, y: -3.5 },
    { id: 'middle', label: 'Middle name', text: 'Ann', fontFamily: 'ABeeZee', fontWeight: 400, kerning: true, tracking: 0, height: 5, scaleX: 1, x: 0, y: 3.5 }
  ]
};

const fontMap = new Map();
const fontCache = new Map();
const FAVORITES_KEY = 'little-plate-studio-favorite-fonts';
const favoriteFonts = readFavoriteFonts();
let fontList = [];
let fontMetrics = new Map();
let renderVersion = 0;
let renderTimer = 0;
let dragState = null;
let fontTargetId = 'first';
let fontCategory = 'all';
let fontPage = 0;
let fontFilterResults = [];
let fontCardObserver = null;
let geometryWorker = null;
let geometryRevision = 0;
let geometryTimer = 0;
let geometryReady = false;
let latestStlBuffer = null;
let webgl = null;
let modelBuffer = null;
let modelBounds = null;
let modelRotation = { x: -0.55, y: -0.65 };
let modelZoom = 3.25;
let modelPointer = null;

function setStatus(message, isError = false) {
  const status = $('#app-status');
  status.textContent = message || '';
  status.style.color = isError ? 'var(--danger)' : 'var(--mint)';
}

function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function getItem(id) { return state.items.find((item) => item.id === id); }
function readFavoriteFonts() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter((family) => typeof family === 'string') : []);
  } catch { return new Set(); }
}
function safeFilename(value) {
  return (value.trim() || 'nameplate').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'nameplate';
}
function svgElement(tag, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([key, value]) => {
    if (value !== undefined && value !== null) element.setAttribute(key, String(value));
  });
  return element;
}
function htmlElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function appendOption(select, value, label) {
  const option = document.createElement('option');
  option.value = String(value);
  option.textContent = label;
  select.appendChild(option);
}

function getFontWeights(metadata) {
  if (!metadata || !metadata.files) return [400];
  const weights = Object.keys(metadata.files)
    .map((key) => /^\d+$/.test(key) ? Number(key) : key === 'regular' ? 400 : null)
    .filter((weight) => Number.isFinite(weight));
  return [...new Set(weights)].sort((a, b) => a - b).length ? [...new Set(weights)].sort((a, b) => a - b) : [400];
}
function closestWeight(weights, requested) {
  return weights.reduce((closest, current) => Math.abs(current - requested) < Math.abs(closest - requested) ? current : closest, weights[0] || 400);
}
function resolveFontFile(metadata, requestedWeight) {
  const files = metadata && metadata.files;
  if (!files) return null;
  if (files[String(requestedWeight)]) return files[String(requestedWeight)];
  const weights = getFontWeights(metadata);
  const chosenWeight = closestWeight(weights, requestedWeight);
  if (files[String(chosenWeight)]) return files[String(chosenWeight)];
  if (files.regular) return files.regular;
  const key = Object.keys(files).find((candidate) => !candidate.toLowerCase().includes('italic')) || Object.keys(files)[0];
  return key ? files[key] : null;
}

function loadFont(family, requestedWeight = 400) {
  const metadata = fontMap.get(family);
  if (!metadata) return Promise.reject(new Error(`“${family}” was not found in Google Fonts.`));
  const weights = getFontWeights(metadata);
  const actualWeight = closestWeight(weights, requestedWeight);
  const cacheKey = `${family}::${actualWeight}`;
  if (fontCache.has(cacheKey)) return fontCache.get(cacheKey);
  const file = resolveFontFile(metadata, actualWeight);
  if (!file) return Promise.reject(new Error(`No font file is available for ${family}.`));
  const promise = new Promise((resolve, reject) => {
    window.opentype.load(file.replace(/^http:/, 'https:'), (error, font) => error ? reject(error) : resolve(font));
  });
  fontCache.set(cacheKey, promise);
  promise.catch(() => fontCache.delete(cacheKey));
  return promise;
}

function createTextPath(font, text, fontSize, item, includeTracking = true) {
  const path = new window.opentype.Path();
  const glyphs = font.stringToGlyphs(text);
  const unitsPerEm = font.unitsPerEm || 1000;
  const scale = fontSize / unitsPerEm;
  let cursor = 0;
  glyphs.forEach((glyph, index) => {
    if (index && item.kerning && typeof font.getKerningValue === 'function') {
      cursor += font.getKerningValue(glyphs[index - 1], glyph) * scale;
    }
    const glyphPath = glyph.getPath(cursor, 0, fontSize);
    path.commands.push(...glyphPath.commands);
    cursor += (glyph.advanceWidth || unitsPerEm * 0.5) * scale;
    if (includeTracking && index < glyphs.length - 1) cursor += item.tracking;
  });
  return path;
}

async function buildItemMetrics(item) {
  if (!item.text.trim()) return null;
  const font = await loadFont(item.fontFamily, item.fontWeight);
  const measurePath = createTextPath(font, item.text, 1000, { ...item, tracking: 0 }, false);
  const sampleBounds = measurePath.getBoundingBox();
  const sampleHeight = sampleBounds.y2 - sampleBounds.y1;
  if (!sampleHeight) throw new Error(`Could not measure “${item.text}”.`);
  const fontSize = (item.height * 1000) / sampleHeight;
  const path = createTextPath(font, item.text, fontSize, item, true);
  const bounds = path.getBoundingBox();
  const naturalWidth = bounds.x2 - bounds.x1;
  const height = bounds.y2 - bounds.y1;
  return {
    d: path.toPathData(3), commands: path.commands.map((command) => ({ ...command })), bounds,
    centerX: (bounds.x1 + bounds.x2) / 2, centerY: (bounds.y1 + bounds.y2) / 2,
    naturalWidth, width: naturalWidth * item.scaleX, height, fontFamily: item.fontFamily
  };
}

function makeShapePath(shape, width, height) {
  const previous = { shape: state.shape, width: state.width, height: state.height };
  state.shape = shape; state.width = width; state.height = height;
  const points = buildPlateContour();
  state.shape = previous.shape; state.width = previous.width; state.height = previous.height;
  return `M ${points.map(([x, y]) => `${x} ${-y}`).join(' L ')} Z`;
}

function sampleCurve(p0, p1, p2, p3, steps, quadratic = false) {
  const result = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    const x = quadratic
      ? u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x
      : u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x;
    const y = quadratic
      ? u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y
      : u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y;
    result.push([x, y]);
  }
  return result;
}

function commandsToContours(commands, transformPoint = (point) => point) {
  const contours = [];
  let points = [];
  let current = { x: 0, y: 0 };
  const finish = () => {
    if (points.length >= 3) {
      const cleaned = points.filter((point, index) => index === 0 || Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]) > 0.001);
      if (cleaned.length >= 3) contours.push(cleaned.map((point) => transformPoint({ x: point[0], y: point[1] })));
    }
    points = [];
  };
  commands.forEach((command) => {
    if (command.type === 'M') {
      finish();
      current = { x: command.x, y: command.y };
      points.push([current.x, current.y]);
    } else if (command.type === 'L') {
      current = { x: command.x, y: command.y };
      points.push([current.x, current.y]);
    } else if (command.type === 'C') {
      const end = { x: command.x, y: command.y };
      points.push(...sampleCurve(current, { x: command.x1, y: command.y1 }, { x: command.x2, y: command.y2 }, end, 10).map((point) => point));
      current = end;
    } else if (command.type === 'Q') {
      const end = { x: command.x, y: command.y };
      points.push(...sampleCurve(current, { x: command.x1, y: command.y1 }, end, null, 8, true).map((point) => point));
      current = end;
    } else if (command.type === 'Z') finish();
  });
  finish();
  return contours;
}

function buildPlateContour() {
  const width = state.width;
  const height = state.height;
  const w = width / 2;
  const h = height / 2;
  const count = 160;
  const points = [];
  if (state.shape === 'circle' || state.shape === 'oval') {
    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count;
      points.push([w * Math.cos(angle), h * Math.sin(angle)]);
    }
  } else if (state.shape === 'rectangle') {
    points.push([-w, -h], [w, -h], [w, h], [-w, h]);
  } else if (state.shape === 'hexagon') {
    points.push([0, -h], [w * 0.87, -h * 0.5], [w * 0.87, h * 0.5], [0, h], [-w * 0.87, h * 0.5], [-w * 0.87, -h * 0.5]);
  } else if (state.shape === 'heart') {
    for (let i = 0; i < count; i += 1) {
      const t = (Math.PI * 2 * i) / count;
      const x = 16 * Math.pow(Math.sin(t), 3);
      const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      points.push([x * (w / 16), (y + 2) * (h / 15)]);
    }
  } else {
    const radius = state.shape === 'capsule' ? Math.min(w, h) : Math.min(9, w, h);
    const corners = [
      { cx: w - radius, cy: -h + radius, start: -90 },
      { cx: w - radius, cy: h - radius, start: 0 },
      { cx: -w + radius, cy: h - radius, start: 90 },
      { cx: -w + radius, cy: -h + radius, start: 180 }
    ];
    corners.forEach((corner) => {
      for (let j = 0; j <= 12; j += 1) {
        const angle = (corner.start + j * 90 / 12) * Math.PI / 180;
        points.push([corner.cx + Math.cos(angle) * radius, -(corner.cy + Math.sin(angle) * radius)]);
      }
    });
  }
  return points;
}

function getItemTransform(item, metrics) {
  return `translate(${item.x} ${item.y}) scale(${item.scaleX} 1) translate(${-metrics.centerX} ${-metrics.centerY})`;
}
function addSelectionOverlay(svg, item, metrics) {
  const overlay = svgElement('g', { id: 'selection-overlay', 'aria-hidden': 'true' });
  const width = metrics.width;
  const height = metrics.height;
  const left = item.x - width / 2;
  const right = item.x + width / 2;
  const top = item.y - height / 2;
  const bottom = item.y + height / 2;
  const inset = 1.5;
  overlay.appendChild(svgElement('rect', { class: 'selection-box', x: left - inset, y: top - inset, width: width + inset * 2, height: height + inset * 2, rx: 0.6 }));
  const handles = [['nw', left, top], ['n', item.x, top], ['ne', right, top], ['e', right, item.y], ['se', right, bottom], ['s', item.x, bottom], ['sw', left, bottom], ['w', left, item.y]];
  handles.forEach(([name, x, y]) => {
    overlay.appendChild(svgElement('circle', { class: 'handle-hit', cx: x, cy: y, r: 5, 'data-handle': name, 'data-item-id': item.id }));
    overlay.appendChild(svgElement('circle', { class: `handle-dot${['n', 'e', 's', 'w'].includes(name) ? ' side' : ''}`, cx: x, cy: y, r: 1.7 }));
  });
  svg.appendChild(overlay);
}

function createDesignSvg(metricsById, interactive = true) {
  const svg = svgElement('svg', {
    id: 'design-canvas', xmlns: SVG_NS,
    viewBox: `${-state.width / 2 - 6} ${-state.height / 2 - 6} ${state.width + 12} ${state.height + 12}`,
    role: 'img', 'aria-label': 'Interactive nameplate preview'
  });
  svg.setAttribute('width', `${state.width}mm`);
  svg.setAttribute('height', `${state.height}mm`);
  svg.appendChild(svgElement('path', { id: 'plate-outline', d: makeShapePath(state.shape, state.width, state.height), fill: state.plateColor, stroke: '#514778', 'stroke-width': '0.55', 'stroke-linejoin': 'round' }));
  const orderedItems = interactive ? [...state.items.filter((item) => item.id !== state.active), ...state.items.filter((item) => item.id === state.active)] : state.items;
  let activeSelection = null;
  orderedItems.forEach((item) => {
    const metrics = metricsById.get(item.id);
    if (!metrics || !item.text.trim()) return;
    if (interactive) {
      svg.appendChild(svgElement('rect', { x: item.x - metrics.width / 2 - 2.5, y: item.y - metrics.height / 2 - 2.5, width: metrics.width + 5, height: metrics.height + 5, fill: 'transparent', 'data-item-id': item.id, 'data-drag-hit': item.id }));
    }
    svg.appendChild(svgElement('path', {
      id: `text-${item.id}`, 'data-item-id': interactive ? item.id : undefined, d: metrics.d,
      transform: getItemTransform(item, metrics), fill: state.textColor, 'fill-rule': 'nonzero', 'clip-rule': 'nonzero'
    }));
    if (interactive && state.active === item.id) activeSelection = { item, metrics };
  });
  if (activeSelection) addSelectionOverlay(svg, activeSelection.item, activeSelection.metrics);
  return svg;
}

function getExportSvg() {
  const exportSvg = createDesignSvg(fontMetrics, false);
  exportSvg.setAttribute('viewBox', `${-state.width / 2} ${-state.height / 2} ${state.width} ${state.height}`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(exportSvg)}`;
}

function updateSelectionReadout() {
  const item = getItem(state.active);
  const metrics = item && fontMetrics.get(item.id);
  $('#selection-name').textContent = item ? `${item.label}: ${item.text || 'Empty'}` : 'No name selected';
  $('#selection-size').textContent = metrics ? `${item.height.toFixed(1).replace(/\.0$/, '')} mm` : '—';
  document.querySelectorAll('[data-layer-card]').forEach((card) => card.classList.toggle('is-active', card.dataset.layerCard === state.active));
}

async function render(showLoading = true) {
  const version = ++renderVersion;
  if (showLoading) {
    $('#canvas-loading').hidden = false;
    $('#canvas-loading').textContent = 'Drawing your lettering…';
  }
  try {
    const nextMetrics = new Map();
    await Promise.all(state.items.map(async (item) => {
      if (!item.text.trim()) return;
      nextMetrics.set(item.id, await buildItemMetrics(item));
    }));
    if (version !== renderVersion) return;
    fontMetrics = nextMetrics;
    drawFromMetrics();
    $('#export-svg').disabled = false;
    scheduleGeometryUpdate();
    setStatus('');
  } catch (error) {
    if (version === renderVersion) {
      $('#canvas-loading').hidden = true;
      setStatus(error && error.message ? error.message : String(error), true);
    }
  }
}

function scheduleRender(delay = 110) {
  window.clearTimeout(renderTimer);
  renderTimer = window.setTimeout(() => render(false), delay);
}

function drawFromMetrics() {
  const svg = createDesignSvg(fontMetrics, true);
  $('#design-canvas').replaceWith(svg);
  $('#canvas-loading').hidden = true;
  updateSelectionReadout();
  updateFontButtons();
}

function createField(labelText, input, className = '') {
  const hasButtons = input.querySelector && input.querySelector('button');
  const label = htmlElement(hasButtons ? 'div' : 'label', `field ${className}`.trim());
  label.appendChild(htmlElement('span', '', labelText));
  label.appendChild(input);
  return label;
}
function createControl(type, value, prop, item, className = 'control') {
  const input = document.createElement('input');
  input.type = type;
  input.className = className;
  input.value = value;
  input.dataset.nameProp = prop;
  input.dataset.itemId = item.id;
  return input;
}

function makeNameCard(item) {
  const card = htmlElement('article', `layer-card${item.id === state.active ? ' is-active' : ''}`);
  card.dataset.layerCard = item.id;
  const head = htmlElement('div', 'layer-card-head');
  const select = htmlElement('button', 'layer-select');
  select.type = 'button'; select.dataset.selectName = item.id;
  select.append(htmlElement('span', 'layer-number', String(state.items.indexOf(item) + 1).padStart(2, '0')),
    htmlElement('span', 'layer-label', item.label), htmlElement('span', 'layer-active-mark', '●'));
  const remove = htmlElement('button', 'remove-name', '×');
  remove.type = 'button'; remove.dataset.removeName = item.id;
  remove.setAttribute('aria-label', `Remove ${item.label}`);
  remove.disabled = state.items.length === 1;
  head.append(select, remove);
  card.appendChild(head);

  const textInput = createControl('text', item.text, 'text', item);
  textInput.maxLength = 40; textInput.autocomplete = 'off'; textInput.placeholder = 'Type a name';
  card.appendChild(createField('Name', textInput));

  const fontRow = htmlElement('div', 'font-choice-row');
  const fontButton = htmlElement('button', 'font-choice');
  fontButton.type = 'button'; fontButton.dataset.pickFont = item.id;
  fontButton.append(htmlElement('span', 'font-choice-sample', 'Aa'), htmlElement('span', 'font-choice-text', item.fontFamily));
  const star = htmlElement('button', 'font-star', favoriteFonts.has(item.fontFamily) ? '★' : '☆');
  star.type = 'button'; star.dataset.starFont = item.id;
  star.classList.toggle('is-saved', favoriteFonts.has(item.fontFamily));
  star.setAttribute('aria-label', `${favoriteFonts.has(item.fontFamily) ? 'Remove' : 'Save'} ${item.fontFamily} ${favoriteFonts.has(item.fontFamily) ? 'from' : 'to'} favorites`);
  fontRow.append(fontButton, star);
  card.appendChild(createField('Font family', fontRow));

  const meta = fontMap.get(item.fontFamily);
  const fontOptions = htmlElement('div', 'font-options-row');
  const weight = document.createElement('select');
  weight.className = 'control'; weight.dataset.nameProp = 'fontWeight'; weight.dataset.itemId = item.id;
  getFontWeights(meta).forEach((fontWeight) => appendOption(weight, fontWeight, `${fontWeight} · ${fontWeight === 400 ? 'Regular' : fontWeight === 700 ? 'Bold' : fontWeight === 300 ? 'Light' : fontWeight === 900 ? 'Black' : 'Weight'}`));
  weight.value = String(closestWeight(getFontWeights(meta), item.fontWeight));
  const weightField = createField('Weight', weight);
  const height = createControl('number', item.height, 'height', item);
  height.min = '1'; height.max = '80'; height.step = '0.5';
  const heightBox = htmlElement('span', 'unit-input'); heightBox.append(height, htmlElement('i', '', 'mm'));
  const heightField = createField('Height', heightBox);
  fontOptions.append(weightField, heightField);
  card.appendChild(fontOptions);

  const styleRow = htmlElement('div', 'font-options-row');
  const kerning = htmlElement('label', 'inline-check');
  const kerningInput = createControl('checkbox', '', 'kerning', item, '');
  kerningInput.checked = item.kerning;
  kerning.append(kerningInput, document.createTextNode('Auto kerning'));
  const tracking = document.createElement('input');
  tracking.type = 'range'; tracking.min = '-1'; tracking.max = '2'; tracking.step = '0.1'; tracking.value = item.tracking;
  tracking.dataset.nameProp = 'tracking'; tracking.dataset.itemId = item.id;
  const trackingValue = htmlElement('span', 'range-value', `${item.tracking.toFixed(1)} mm`);
  const trackingRow = htmlElement('div', 'range-row'); trackingRow.append(tracking, trackingValue);
  styleRow.append(createField('Spacing', trackingRow), kerning);
  card.appendChild(styleRow);

  const widthInput = createControl('range', Math.round(item.scaleX * 100), 'scaleX', item, '');
  widthInput.min = '50'; widthInput.max = '180'; widthInput.step = '1';
  const widthValue = htmlElement('span', 'range-value', `${Math.round(item.scaleX * 100)}%`);
  const widthRow = htmlElement('div', 'range-row'); widthRow.append(widthInput, widthValue);
  card.appendChild(createField('Width', widthRow));
  return card;
}

function renderNameCards() {
  const list = $('#name-list');
  list.replaceChildren();
  state.items.forEach((item) => list.appendChild(makeNameCard(item)));
}
function refreshNameCard(item) {
  const old = $(`[data-layer-card="${item.id}"]`);
  if (!old) { renderNameCards(); return; }
  const replacement = makeNameCard(item);
  old.replaceWith(replacement);
  updateSelectionReadout();
}
function updateNameCardValues(item) {
  const card = $(`[data-layer-card="${item.id}"]`);
  if (!card) return;
  const height = $('[data-name-prop="height"]', card);
  const width = $('[data-name-prop="scaleX"]', card);
  const tracking = $('[data-name-prop="tracking"]', card);
  if (height) height.value = Number(item.height.toFixed(1));
  if (width) width.value = Math.round(item.scaleX * 100);
  if (tracking) tracking.value = item.tracking;
  const widthValue = width && width.parentElement.querySelector('.range-value');
  const trackingValue = tracking && tracking.parentElement.querySelector('.range-value');
  if (widthValue) widthValue.textContent = `${Math.round(item.scaleX * 100)}%`;
  if (trackingValue) trackingValue.textContent = `${item.tracking.toFixed(1)} mm`;
}
function addName() {
  const index = state.nextId++;
  const item = { id: `name-${index}`, label: `Name ${index}`, text: '', fontFamily: 'ABeeZee', fontWeight: 400, kerning: true, tracking: 0, height: 5, scaleX: 1, x: 0, y: 0 };
  state.items.push(item);
  state.active = item.id;
  renderNameCards();
  updateSelectionReadout();
  $('#names-panel').open = true;
  render();
}
function removeName(id) {
  if (state.items.length <= 1) return;
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return;
  state.items.splice(index, 1);
  if (state.active === id) state.active = state.items[Math.max(0, index - 1)].id;
  state.items.forEach((item, i) => { item.label = i === 0 ? 'First name' : i === 1 ? 'Middle name' : `Name ${i + 1}`; });
  renderNameCards();
  updateSelectionReadout();
  render();
}

function updateFontButtons() {
  state.items.forEach((item) => {
    const card = $(`[data-layer-card="${item.id}"]`);
    if (!card) return;
    const fontName = $('.font-choice-text', card);
    const star = $('[data-star-font]', card);
    if (fontName) fontName.textContent = item.fontFamily;
    if (star) {
      const saved = favoriteFonts.has(item.fontFamily);
      star.textContent = saved ? '★' : '☆';
      star.classList.toggle('is-saved', saved);
      star.setAttribute('aria-label', `${saved ? 'Remove' : 'Save'} ${item.fontFamily} ${saved ? 'from' : 'to'} favorites`);
    }
  });
}
function renderFavoriteFonts() {
  const container = $('#favorite-fonts');
  const chips = $('#favorite-font-chips');
  chips.replaceChildren();
  const saved = [...favoriteFonts].filter((family) => fontMap.has(family)).sort((a, b) => a.localeCompare(b));
  container.hidden = saved.length === 0;
  saved.forEach((family) => {
    const chip = htmlElement('button', 'favorite-font-chip', family);
    chip.type = 'button';
    chip.addEventListener('click', () => applyFontToItem(state.active, family));
    chips.appendChild(chip);
  });
  updateFontButtons();
}
function toggleFavoriteFont(id) {
  const item = getItem(id);
  if (!item || !fontMap.has(item.fontFamily)) return;
  if (favoriteFonts.has(item.fontFamily)) favoriteFonts.delete(item.fontFamily);
  else favoriteFonts.add(item.fontFamily);
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favoriteFonts]));
    renderFavoriteFonts();
    if (fontCategory === 'favorites' && $('#font-picker').open) renderFontGrid();
  } catch { setStatus('Your browser could not save favorites.', true); }
}

async function loadGoogleFonts() {
  const response = await fetch(FONT_API_URL);
  if (!response.ok) throw new Error(`Google Fonts returned ${response.status}.`);
  const data = await response.json();
  if (!Array.isArray(data.items)) throw new Error('The Google Fonts list was not available.');
  fontList = data.items;
  fontList.forEach((font) => fontMap.set(font.family, font));
  renderFavoriteFonts();
  updateNameCardsFontOptions();
  setStatus('');
}
function updateNameCardsFontOptions() {
  state.items.forEach((item) => {
    const metadata = fontMap.get(item.fontFamily);
    const weights = getFontWeights(metadata);
    item.fontWeight = closestWeight(weights, item.fontWeight);
    refreshNameCard(item);
  });
}

function openFontPicker(itemId) {
  const item = getItem(itemId);
  if (!item) return;
  fontTargetId = itemId;
  fontCategory = 'all';
  fontPage = 0;
  $('#font-search').value = '';
  $('#font-target-label').textContent = `Picking a font for ${item.text.trim() || item.label}`;
  document.querySelectorAll('[data-category]').forEach((button) => button.classList.toggle('is-active', button.dataset.category === 'all'));
  if (!$('#font-picker').open) $('#font-picker').showModal();
  renderFontGrid();
  $('#font-search').focus();
}
function filteredFonts() {
  const query = $('#font-search').value.trim().toLowerCase();
  return fontList.filter((font) => {
    if (query && !font.family.toLowerCase().includes(query)) return false;
    if (fontCategory === 'favorites' && !favoriteFonts.has(font.family)) return false;
    if (['sans-serif', 'serif', 'display', 'handwriting', 'monospace'].includes(fontCategory) && font.category !== fontCategory) return false;
    return true;
  });
}
function makeFontCard(font) {
  const card = htmlElement('button', `font-card${getItem(fontTargetId)?.fontFamily === font.family ? ' is-current' : ''}`);
  card.type = 'button'; card.dataset.fontFamily = font.family;
  const top = htmlElement('span', 'font-card-top');
  top.append(htmlElement('span', 'font-card-name', font.family), htmlElement('span', 'font-card-tag', font.category || 'font'));
  const sample = htmlElement('span', 'font-card-sample', getItem(fontTargetId)?.text.trim() || 'Aa Bb');
  sample.dataset.fontSample = 'true';
  const meta = htmlElement('span', 'font-card-meta');
  meta.append(htmlElement('span', '', getFontWeights(font).length > 1 ? `${getFontWeights(font).length} weights` : 'Single style'), htmlElement('span', '', favoriteFonts.has(font.family) ? '★ Saved' : 'Preview'));
  card.append(top, sample, meta);
  if (fontCardObserver) fontCardObserver.observe(card);
  else loadFontCardPreview(card);
  return card;
}
function setupFontCardObserver() {
  if (!('IntersectionObserver' in window)) return;
  fontCardObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        loadFontCardPreview(entry.target);
        fontCardObserver.unobserve(entry.target);
      }
    });
  }, { root: $('.font-grid-wrap'), rootMargin: '260px 0px' });
}
async function loadFontCardPreview(card) {
  if (card.dataset.previewLoaded === 'true') return;
  card.dataset.previewLoaded = 'true';
  const family = card.dataset.fontFamily;
  const sample = $('[data-font-sample]', card);
  const font = fontMap.get(family);
  try {
    const parsed = await loadFont(family, 400);
    if (!card.isConnected) return;
    const previewText = (getItem(fontTargetId)?.text.trim() || 'Aa Bb').slice(0, 14);
    const path = parsed.getPath(previewText, 0, 48, 42);
    const bounds = path.getBoundingBox();
    const width = Math.max(12, bounds.x2 - bounds.x1);
    const height = Math.max(12, bounds.y2 - bounds.y1);
    const svg = svgElement('svg', { viewBox: `${bounds.x1 - 1} ${bounds.y1 - 1} ${width + 2} ${height + 2}`, preserveAspectRatio: 'xMinYMid meet', 'aria-hidden': 'true' });
    svg.appendChild(svgElement('path', { d: path.toPathData(1), fill: '#e7e2ff' }));
    sample.replaceChildren(svg);
    sample.setAttribute('aria-label', `Preview in ${family}`);
    const tag = $('.font-card-meta span:last-child', card);
    if (tag) tag.textContent = favoriteFonts.has(family) ? '★ Saved' : 'Previewed';
  } catch (error) {
    sample.textContent = 'Aa Bb';
    sample.classList.add('font-card-preview-loading');
  }
}
function renderFontGrid() {
  fontFilterResults = filteredFonts();
  const grid = $('#font-grid');
  grid.replaceChildren();
  fontPage = 0;
  appendFontPage();
  $('#font-empty').hidden = fontFilterResults.length !== 0;
  $('#font-count').textContent = `${fontFilterResults.length.toLocaleString()} fonts · Google Fonts`;
}
function appendFontPage() {
  const grid = $('#font-grid');
  const pageSize = 36;
  const start = fontPage * pageSize;
  const page = fontFilterResults.slice(start, start + pageSize);
  const fragment = document.createDocumentFragment();
  page.forEach((font) => fragment.appendChild(makeFontCard(font)));
  grid.appendChild(fragment);
  fontPage += 1;
  $('#load-more-fonts').hidden = fontPage * pageSize >= fontFilterResults.length;
  $('#font-count').textContent = `Showing ${Math.min(fontPage * pageSize, fontFilterResults.length).toLocaleString()} of ${fontFilterResults.length.toLocaleString()} fonts`;
}
function applyFontToItem(itemId, family) {
  const item = getItem(itemId);
  const metadata = fontMap.get(family);
  if (!item || !metadata) return;
  item.fontFamily = family;
  item.fontWeight = closestWeight(getFontWeights(metadata), item.fontWeight);
  refreshNameCard(item);
  updateFontButtons();
  renderFavoriteFonts();
  if ($('#font-picker').open) $('#font-picker').close();
  render();
}

function updateShapeControls() {
  const circle = state.shape === 'circle';
  $('#plate-height').disabled = circle;
  $('#width-label').textContent = circle ? 'Diameter' : 'Width';
  if (circle) {
    state.height = state.width;
    $('#plate-height').value = state.width;
  }
}
function recenterNames() {
  const gap = 6;
  state.items.forEach((item, index) => {
    item.x = 0;
    item.y = (index - (state.items.length - 1) / 2) * gap;
    item.scaleX = 1;
  });
  renderNameCards();
  render();
}

function svgPointFromEvent(svg, event) {
  const point = svg.createSVGPoint();
  point.x = event.clientX; point.y = event.clientY;
  const matrix = svg.getScreenCTM();
  return matrix ? point.matrixTransform(matrix.inverse()) : { x: 0, y: 0 };
}
function constrainItemToPlate(item, metrics) {
  const svg = $('#design-canvas');
  const plate = svg.querySelector('#plate-outline');
  if (!plate || typeof plate.isPointInFill !== 'function') {
    const maxX = Math.max(0, state.width / 2 - metrics.width / 2 - 0.8);
    const maxY = Math.max(0, state.height / 2 - metrics.height / 2 - 0.8);
    item.x = clamp(item.x, -maxX, maxX); item.y = clamp(item.y, -maxY, maxY);
    return;
  }
  const halfW = metrics.width / 2;
  const halfH = metrics.height / 2;
  const cornersAreInside = (x, y) => [[x - halfW, y - halfH], [x + halfW, y - halfH], [x + halfW, y + halfH], [x - halfW, y + halfH]].every(([px, py]) => {
    const point = svg.createSVGPoint(); point.x = px; point.y = py;
    return plate.isPointInFill(point);
  });
  if (cornersAreInside(item.x, item.y)) return;
  const startX = item.x; const startY = item.y;
  for (let step = 19; step >= 0; step -= 1) {
    const factor = step / 20;
    const x = startX * factor; const y = startY * factor;
    if (cornersAreInside(x, y)) { item.x = x; item.y = y; return; }
  }
  item.x = 0; item.y = 0;
}
function beginDrag(event) {
  const svg = $('#design-canvas');
  const point = svgPointFromEvent(svg, event);
  const handleTarget = event.target.closest('[data-handle]');
  const itemTarget = event.target.closest('[data-item-id]');
  if (handleTarget) {
    const item = getItem(handleTarget.dataset.itemId);
    const metrics = item && fontMetrics.get(item.id);
    if (!metrics) return;
    state.active = item.id;
    const handle = handleTarget.dataset.handle;
    const left = item.x - metrics.width / 2; const right = item.x + metrics.width / 2;
    const top = item.y - metrics.height / 2; const bottom = item.y + metrics.height / 2;
    dragState = {
      mode: 'resize', item, handle, start: point,
      origin: { x: item.x, y: item.y, height: item.height, scaleX: item.scaleX, width: metrics.width, naturalWidth: metrics.naturalWidth },
      fixedX: handle.includes('e') ? left : right,
      fixedY: handle.includes('s') ? top : bottom,
      signX: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0,
      signY: handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
    };
  } else if (itemTarget) {
    const item = getItem(itemTarget.dataset.itemId);
    if (!item) return;
    state.active = item.id;
    dragState = { mode: 'move', item, start: point, origin: { x: item.x, y: item.y } };
  } else {
    return;
  }
  $('#canvas-wrap').setPointerCapture(event.pointerId);
  event.preventDefault();
  drawFromMetrics();
}
function moveDrag(event) {
  if (!dragState) return;
  const point = svgPointFromEvent($('#design-canvas'), event);
  const { item, origin } = dragState;
  if (dragState.mode === 'move') {
    item.x = origin.x + point.x - dragState.start.x;
    item.y = origin.y + point.y - dragState.start.y;
  } else {
    const { fixedX, fixedY, signX, signY } = dragState;
    if (signX && signY) {
      const dx = (point.x - fixedX) * signX;
      const dy = (point.y - fixedY) * signY;
      const factor = clamp((dx * origin.width + dy * origin.height) / (origin.width * origin.width + origin.height * origin.height), 1 / origin.height, 80 / origin.height);
      item.scaleX = origin.scaleX;
      item.height = clamp(origin.height * factor, 1, 80);
      item.x = fixedX + signX * origin.width * factor / 2;
      item.y = fixedY + signY * origin.height * factor / 2;
    } else if (signX) {
      const newWidth = clamp(Math.abs(point.x - fixedX), 2, 160);
      item.scaleX = clamp((newWidth / origin.naturalWidth) * (origin.height / item.height), 0.2, 3);
      item.x = fixedX + signX * newWidth / 2;
    } else if (signY) {
      const newHeight = clamp(Math.abs(point.y - fixedY), 1, 80);
      item.height = newHeight;
      item.scaleX = clamp(origin.scaleX * origin.height / newHeight, 0.2, 3);
      item.y = fixedY + signY * newHeight / 2;
    }
  }
  const currentMetrics = fontMetrics.get(item.id);
  if (currentMetrics) constrainItemToPlate(item, dragState.mode === 'move' ? currentMetrics : { width: origin.width * (item.height / origin.height) * (item.scaleX / origin.scaleX), height: origin.height * (item.height / origin.height) });
  updateNameCardValues(item);
  if (dragState.mode === 'move') {
    drawFromMetrics();
    scheduleGeometryUpdate();
  } else {
    scheduleRender(70);
  }
  event.preventDefault();
}
function endDrag(event) {
  if (!dragState) return;
  const wrap = $('#canvas-wrap');
  if (wrap.hasPointerCapture(event.pointerId)) wrap.releasePointerCapture(event.pointerId);
  dragState = null;
  scheduleGeometryUpdate();
}

function buildGeometryPayload() {
  const names = [];
  state.items.forEach((item) => {
    const metrics = fontMetrics.get(item.id);
    if (!metrics || !item.text.trim()) return;
    const contours = commandsToContours(metrics.commands, (point) => [
      item.x + (point.x - metrics.centerX) * item.scaleX,
      -(item.y + point.y - metrics.centerY)
    ]);
    if (contours.length) names.push({ id: item.id, contours });
  });
  return {
    plate: [buildPlateContour()], names,
    thickness: state.thickness, relief: state.relief
  };
}
function ensureGeometryWorker() {
  if (geometryWorker) return geometryWorker;
  try {
    geometryWorker = new Worker('./geometry-worker.js', { type: 'module' });
    geometryWorker.addEventListener('message', (event) => {
      const data = event.data;
      if (data.type === 'ready') {
        geometryReady = true;
        $('#mesh-status').textContent = 'WASM geometry ready';
        return;
      }
      if (data.type === 'error') {
        if (data.revision === -1 || data.revision === geometryRevision) {
          $('#model-loading').hidden = true;
          $('#model-error').hidden = false;
          $('#model-error').textContent = data.message;
          $('#mesh-status').textContent = 'Could not build model';
          $('#export-stl').disabled = true;
        }
        return;
      }
      if (data.type === 'mesh') {
        if (data.revision !== geometryRevision) return;
        latestStlBuffer = data.stl;
        $('#export-stl').disabled = false;
        $('#model-loading').hidden = true;
        $('#model-error').hidden = true;
        $('#mesh-status').textContent = 'Live solid · ready to print';
        $('#mesh-facets').textContent = `${data.triangles.toLocaleString()} facets`;
        updateModelBuffer(data.geometry);
      }
    });
    geometryWorker.addEventListener('error', (event) => {
      $('#model-loading').hidden = true;
      $('#model-error').hidden = false;
      $('#model-error').textContent = `WASM worker error: ${event.message || 'Unknown error'}`;
      setStatus('The 3D preview could not start. SVG export is still available.', true);
    });
    return geometryWorker;
  } catch (error) {
    setStatus(`Web Workers are unavailable: ${error.message || String(error)}`, true);
    return null;
  }
}
function scheduleGeometryUpdate() {
  window.clearTimeout(geometryTimer);
  const revision = ++geometryRevision;
  latestStlBuffer = null;
  $('#export-stl').disabled = true;
  $('#mesh-status').textContent = geometryReady ? 'Updating solid…' : 'Loading WASM geometry…';
  $('#mesh-facets').textContent = '…';
  $('#model-loading').hidden = false;
  $('#model-loading b').textContent = geometryReady ? 'Updating the 3D model…' : 'Warming up the WASM engine…';
  geometryTimer = window.setTimeout(() => {
    const worker = ensureGeometryWorker();
    if (worker) worker.postMessage({ type: 'build', revision, payload: buildGeometryPayload() });
  }, 190);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function exportSvg() {
  try {
    const svg = getExportSvg();
    const filename = safeFilename(state.items.map((item) => item.text).filter(Boolean).join('-'));
    downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${filename}.svg`);
  } catch (error) { setStatus(`Could not create SVG: ${error.message || String(error)}`, true); }
}
function exportStl() {
  if (!latestStlBuffer) { setStatus('The 3D model is still updating. Try again in a moment.', true); return; }
  const names = state.items.map((item) => item.text.trim()).filter(Boolean).join('-');
  downloadBlob(new Blob([latestStlBuffer], { type: 'model/stl' }), `${safeFilename(names)}-nameplate.stl`);
}

function setPreviewMode(mode) {
  const is3d = mode === '3d';
  $('#preview-2d').hidden = is3d;
  $('#preview-3d').hidden = !is3d;
  document.querySelectorAll('[data-preview]').forEach((button) => {
    const active = button.dataset.preview === mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', String(active));
  });
  if (is3d) requestAnimationFrame(drawModel);
}

function createShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source); gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'Shader compilation failed.');
  return shader;
}
function initWebGL() {
  if (webgl) return webgl;
  const canvas = $('#model-canvas');
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false, powerPreference: 'low-power' });
  if (!gl) throw new Error('WebGL is not available in this browser.');
  const vertexSource = `attribute vec3 aPosition; attribute vec3 aNormal; uniform mat4 uMVP; uniform mat4 uModel; varying vec3 vNormal; void main(){ gl_Position = uMVP * vec4(aPosition, 1.0); vNormal = normalize(mat3(uModel) * aNormal); }`;
  const fragmentSource = `precision mediump float; varying vec3 vNormal; void main(){ vec3 light = normalize(vec3(-0.45, 0.65, 1.0)); float diffuse = max(dot(normalize(vNormal), light), 0.0); float shade = 0.32 + diffuse * 0.68; vec3 material = vec3(0.69, 0.62, 0.98); gl_FragColor = vec4(material * shade, 1.0); }`;
  const program = gl.createProgram();
  gl.attachShader(program, createShader(gl, gl.VERTEX_SHADER, vertexSource));
  gl.attachShader(program, createShader(gl, gl.FRAGMENT_SHADER, fragmentSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'Shader linking failed.');
  const buffer = gl.createBuffer();
  webgl = {
    gl, canvas, program, buffer,
    position: gl.getAttribLocation(program, 'aPosition'), normal: gl.getAttribLocation(program, 'aNormal'),
    mvp: gl.getUniformLocation(program, 'uMVP'), model: gl.getUniformLocation(program, 'uModel'), count: 0
  };
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.clearColor(0.075, 0.09, 0.14, 1);
  new ResizeObserver(() => drawModel()).observe(canvas);
  return webgl;
}
function updateModelBuffer(vertices) {
  try {
    const renderer = initWebGL();
    const gl = renderer.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, renderer.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    modelBuffer = vertices;
    renderer.count = vertices.length / 6;
    const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vertices.length; i += 6) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], vertices[i + axis]);
        max[axis] = Math.max(max[axis], vertices[i + axis]);
      }
    }
    modelBounds = { center: min.map((value, index) => (value + max[index]) / 2), size: max.map((value, index) => value - min[index]) };
    $('#model-loading').hidden = true;
    drawModel();
  } catch (error) {
    $('#model-loading').hidden = true;
    $('#model-error').hidden = false;
    $('#model-error').textContent = error.message || String(error);
    setStatus(`3D display error: ${error.message || String(error)}`, true);
  }
}
function identityMatrix() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
function multiplyMatrix(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) for (let row = 0; row < 4; row += 1) {
    out[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
  }
  return out;
}
function translateMatrix(x, y, z) { const out = identityMatrix(); out[12] = x; out[13] = y; out[14] = z; return out; }
function scaleMatrix(s) { const out = identityMatrix(); out[0] = s; out[5] = s; out[10] = s; return out; }
function rotateXMatrix(angle) {
  const c = Math.cos(angle); const s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}
function rotateYMatrix(angle) {
  const c = Math.cos(angle); const s = Math.sin(angle);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}
function perspectiveMatrix(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2); const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function drawModel() {
  if (!modelBuffer && (!webgl || !webgl.count)) return;
  let renderer;
  try { renderer = initWebGL(); } catch { return; }
  const { gl, canvas } = renderer;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.7);
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  gl.viewport(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (!renderer.count || !modelBounds) return;
  gl.useProgram(renderer.program);
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.buffer);
  gl.enableVertexAttribArray(renderer.position);
  gl.enableVertexAttribArray(renderer.normal);
  gl.vertexAttribPointer(renderer.position, 3, gl.FLOAT, false, 24, 0);
  gl.vertexAttribPointer(renderer.normal, 3, gl.FLOAT, false, 24, 12);
  const maxSize = Math.max(...modelBounds.size, 1);
  const scale = 2.35 / maxSize;
  let model = multiplyMatrix(rotateYMatrix(modelRotation.y), rotateXMatrix(modelRotation.x));
  model = multiplyMatrix(model, scaleMatrix(scale));
  model = multiplyMatrix(model, translateMatrix(-modelBounds.center[0], -modelBounds.center[1], -modelBounds.center[2]));
  const view = translateMatrix(0, 0, -modelZoom);
  const projection = perspectiveMatrix(Math.PI / 4, width / height, 0.1, 1000);
  const mvp = multiplyMatrix(projection, multiplyMatrix(view, model));
  gl.uniformMatrix4fv(renderer.mvp, false, mvp);
  gl.uniformMatrix4fv(renderer.model, false, model);
  gl.drawArrays(gl.TRIANGLES, 0, renderer.count);
}

function bindEvents() {
  setupFontCardObserver();
  $('#name-list').addEventListener('click', (event) => {
    const select = event.target.closest('[data-select-name]');
    const pick = event.target.closest('[data-pick-font]');
    const star = event.target.closest('[data-star-font]');
    const remove = event.target.closest('[data-remove-name]');
    if (select) {
      state.active = select.dataset.selectName;
      document.querySelectorAll('[data-layer-card]').forEach((card) => card.classList.toggle('is-active', card.dataset.layerCard === state.active));
      drawFromMetrics();
    } else if (pick) openFontPicker(pick.dataset.pickFont);
    else if (star) toggleFavoriteFont(star.dataset.starFont);
    else if (remove) removeName(remove.dataset.removeName);
  });
  $('#name-list').addEventListener('input', (event) => {
    const control = event.target.closest('[data-name-prop]');
    if (!control) return;
    const item = getItem(control.dataset.itemId);
    if (!item) return;
    const prop = control.dataset.nameProp;
    if (prop === 'text') item.text = control.value;
    else if (prop === 'height') item.height = clamp(Number(control.value) || 1, 1, 80);
    else if (prop === 'scaleX') item.scaleX = clamp(Number(control.value) / 100 || 1, 0.5, 1.8);
    else if (prop === 'tracking') item.tracking = clamp(Number(control.value), -1, 2);
    state.active = item.id;
    if (prop === 'scaleX' || prop === 'tracking') updateNameCardValues(item);
    scheduleRender(prop === 'text' ? 150 : 100);
  });
  $('#name-list').addEventListener('change', (event) => {
    const control = event.target.closest('[data-name-prop]');
    if (!control) return;
    const item = getItem(control.dataset.itemId);
    if (!item) return;
    if (control.dataset.nameProp === 'fontWeight') item.fontWeight = Number(control.value);
    else if (control.dataset.nameProp === 'kerning') item.kerning = control.checked;
    state.active = item.id;
    scheduleRender(80);
  });

  $('#add-name').addEventListener('click', addName);
  $('#center-names').addEventListener('click', recenterNames);
  $('#shape-type').addEventListener('change', (event) => {
    state.shape = event.currentTarget.value;
    if (state.shape === 'circle') state.height = state.width;
    updateShapeControls();
    render();
  });
  $('#plate-width').addEventListener('input', (event) => {
    state.width = clamp(Number(event.currentTarget.value) || 20, 20, 300);
    if (state.shape === 'circle') state.height = state.width;
    updateShapeControls(); render();
  });
  $('#plate-height').addEventListener('input', (event) => {
    if (state.shape !== 'circle') state.height = clamp(Number(event.currentTarget.value) || 20, 20, 300);
    render();
  });
  $('#plate-thickness').addEventListener('input', (event) => { state.thickness = clamp(Number(event.currentTarget.value) || 0.8, 0.8, 20); scheduleGeometryUpdate(); });
  $('#text-relief').addEventListener('input', (event) => { state.relief = clamp(Number(event.currentTarget.value) || 0.2, 0.2, 10); scheduleGeometryUpdate(); });
  $('#plate-color').addEventListener('input', (event) => { state.plateColor = event.currentTarget.value; drawFromMetrics(); });
  $('#text-color').addEventListener('input', (event) => { state.textColor = event.currentTarget.value; drawFromMetrics(); });
  $('#canvas-wrap').addEventListener('pointerdown', beginDrag);
  $('#canvas-wrap').addEventListener('pointermove', moveDrag);
  $('#canvas-wrap').addEventListener('pointerup', endDrag);
  $('#canvas-wrap').addEventListener('pointercancel', endDrag);
  $('#export-svg').addEventListener('click', exportSvg);
  $('#export-stl').addEventListener('click', exportStl);
  $('#font-search').addEventListener('input', renderFontGrid);
  $('#font-filters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    fontCategory = button.dataset.category;
    document.querySelectorAll('[data-category]').forEach((chip) => chip.classList.toggle('is-active', chip === button));
    renderFontGrid();
  });
  $('#font-grid').addEventListener('click', (event) => {
    const card = event.target.closest('[data-font-family]');
    if (card) applyFontToItem(fontTargetId, card.dataset.fontFamily);
  });
  $('#load-more-fonts').addEventListener('click', appendFontPage);
  $('#close-font-picker').addEventListener('click', () => $('#font-picker').close());
  $('#font-picker').addEventListener('click', (event) => {
    if (event.target === $('#font-picker')) $('#font-picker').close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('#font-picker').open) $('#font-picker').close();
  });
  document.querySelectorAll('[data-preview]').forEach((button) => button.addEventListener('click', () => setPreviewMode(button.dataset.preview)));

  const canvas = $('#model-canvas');
  canvas.addEventListener('pointerdown', (event) => {
    modelPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!modelPointer || modelPointer.id !== event.pointerId) return;
    modelRotation.y += (event.clientX - modelPointer.x) * 0.009;
    modelRotation.x = clamp(modelRotation.x + (event.clientY - modelPointer.y) * 0.009, -1.45, 1.45);
    modelPointer.x = event.clientX; modelPointer.y = event.clientY;
    drawModel();
  });
  const endOrbit = (event) => { if (modelPointer && modelPointer.id === event.pointerId) modelPointer = null; };
  canvas.addEventListener('pointerup', endOrbit);
  canvas.addEventListener('pointercancel', endOrbit);
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    modelZoom = clamp(modelZoom + event.deltaY * 0.004, 1.7, 8);
    drawModel();
  }, { passive: false });
}

async function init() {
  bindEvents();
  renderNameCards();
  updateShapeControls();
  ensureGeometryWorker();
  try {
    await loadGoogleFonts();
    await render();
    setStatus('');
  } catch (error) {
    $('#canvas-loading').hidden = true;
    setStatus(error.message || String(error), true);
  }
}

init();
