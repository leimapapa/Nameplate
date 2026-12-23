const FONT_API_KEY = 'AIzaSyAOES8EmKhuJEnsn9kS1XKBpxxp-TgN8Jc';
const FONT_API_URL = `https://www.googleapis.com/webfonts/v1/webfonts?key=${FONT_API_KEY}&sort=popularity&fields=items(family,category,files)`;
const MANIFOLD_CDN = 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/';
const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const SHAPES = [['circle', 'Circle'], ['oval', 'Oval'], ['rounded', 'Rounded'], ['rectangle', 'Rectangle'], ['capsule', 'Capsule'], ['hexagon', 'Hexagon'], ['heart', 'Heart']];
const SWATCHES = [['#ffffff', 'White'], ['#f3ead8', 'Cream'], ['#1d1b24', 'Black'], ['#8b8f9c', 'Grey'], ['#aa9af3', 'Lavender'], ['#242034', 'Ink'], ['#f3a8c4', 'Blush'], ['#d6455d', 'Red'], ['#ef8b45', 'Orange'], ['#f6cc52', 'Yellow'], ['#8de0c7', 'Mint'], ['#3e8e5a', 'Green'], ['#8cc4f0', 'Sky'], ['#2c4d8f', 'Navy'], ['#c9a24b', 'Gold']];
const PAIRS = [['Lavender', '#aa9af3', '#242034'], ['Classic', '#ffffff', '#1d1b24'], ['Blush', '#f3a8c4', '#ffffff'], ['Mint', '#8de0c7', '#242034'], ['Navy', '#2c4d8f', '#f3ead8'], ['Gold', '#1d1b24', '#c9a24b'], ['Sunny', '#f6cc52', '#2c4d8f'], ['Sage', '#f3ead8', '#3e8e5a']];
const PICKS = ['Pacifico', 'Parisienne', 'Lobster', 'Dancing Script', 'Great Vibes', 'Satisfy', 'Cookie', 'Courgette', 'Kaushan Script', 'Grand Hotel', 'Sacramento', 'Damion', 'Lobster Two', 'Berkshire Swash', 'Fredoka', 'Baloo 2', 'Chewy', 'Bubblegum Sans', 'Luckiest Guy', 'Titan One', 'Poppins', 'ABeeZee', 'Playfair Display', 'Abril Fatface', 'Bebas Neue', 'Righteous'];

const DEFAULTS = () => ({
  shape: 'circle', width: 120, height: 120, thickness: 3, relief: 3, margin: 4, auto: true,
  plateColor: '#aa9af3', textColor: '#242034', active: 'n1',
  items: [newItem('n1', 'Opal', 'Parisienne'), newItem('n2', 'Ann', 'ABeeZee')]
});
function newItem(id, text, fontFamily) {
  return { id, text, fontFamily, fontWeight: 400, kerning: true, tracking: 0, height: 24, want: 24, scaleX: 1, x: 0, y: 0 };
}

let nextId = 3;
let state = DEFAULTS();
const fontMap = new Map();
const fontCache = new Map();
const loaded = new Map();
let metricsById = new Map();
let fontList = [];
const FAVORITES_KEY = 'little-plate-studio-favorite-fonts';
const DESIGN_KEY = 'little-plate-studio-design';
const favoriteFonts = readFavoriteFonts();
let renderVersion = 0;
let view = 'edit';
let pxPerMm = 4;
let manifoldPromise = null;
let stlGenerating = false;
let toastTimer = 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = (value, places = 1) => Number(value.toFixed(places));
const getItem = (id) => state.items.find((item) => item.id === id);
const itemName = (item) => item.text.trim() || `Name ${state.items.indexOf(item) + 1}`;
function readFavoriteFonts() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter((family) => typeof family === 'string') : []);
  } catch { return new Set(); }
}
function toast(message, isError = false) {
  const element = $('#toast');
  window.clearTimeout(toastTimer);
  element.hidden = !message;
  element.textContent = message || '';
  element.classList.toggle('is-error', isError);
  if (message) toastTimer = window.setTimeout(() => { element.hidden = true; }, isError ? 8000 : 5000);
}
function el(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => {
    if (key === 'class') element.className = value;
    else if (value !== undefined && value !== false) element.setAttribute(key, value === true ? '' : String(value));
  });
  element.append(...children);
  return element;
}
function svgElement(tag, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([key, value]) => { if (value !== undefined && value !== null) element.setAttribute(key, String(value)); });
  return element;
}

/* ---------- Saving and sharing (share links stay compatible with earlier ones) ---------- */
const SHARE_HASH_KEY = 'plate';
const SHARE_MAX_ITEMS = 40;
function sharePayload() {
  return [1,
    [state.shape, state.width, state.height, state.thickness, state.relief, state.plateColor, state.textColor, Math.max(0, state.items.findIndex((item) => item.id === state.active)), state.auto ? 1 : 0, state.margin],
    state.items.map((item) => [item.text, item.fontFamily, item.fontWeight, item.kerning ? 1 : 0, round(item.tracking, 2), round(item.height, 3), round(item.scaleX, 3), round(item.x, 3), round(item.y, 3)])
  ];
}
function bytesToBase64Url(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function base64UrlToBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
async function readLimitedStream(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('This design link contains too much data.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  chunks.forEach((chunk) => { result.set(chunk, offset); offset += chunk.byteLength; });
  return result;
}
async function encodeSharePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if ('CompressionStream' in window) {
    try {
      const compressed = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      return `g1.${bytesToBase64Url(new Uint8Array(compressed))}`;
    } catch { /* Older browsers can still use the compact uncompressed form. */ }
  }
  return `j1.${bytesToBase64Url(bytes)}`;
}
async function decodeSharePayload(token) {
  if (!token || token.length > 32000) throw new Error('This design link is missing or too large.');
  const separator = token.indexOf('.');
  if (separator < 0) throw new Error('This design link is not recognized.');
  const format = token.slice(0, separator);
  const bytes = base64UrlToBytes(token.slice(separator + 1));
  let jsonBytes = bytes;
  if (format === 'g1') {
    if (!('DecompressionStream' in window)) throw new Error('This browser cannot open compressed design links. Try a current version of Chrome, Edge, Firefox, or Safari.');
    jsonBytes = await readLimitedStream(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), 100000);
  } else if (format !== 'j1') throw new Error('This design link uses an unsupported format.');
  if (jsonBytes.length > 100000) throw new Error('This design link contains too much data.');
  return JSON.parse(new TextDecoder().decode(jsonBytes));
}
function applySharePayload(payload) {
  if (!Array.isArray(payload) || payload[0] !== 1 || !Array.isArray(payload[1]) || !Array.isArray(payload[2]) || !payload[2].length || payload[2].length > SHARE_MAX_ITEMS) {
    throw new Error('This design link contains an invalid nameplate.');
  }
  const plate = payload[1];
  const number = (value, fallback, min, max) => clamp(value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback, min, max);
  const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  const next = DEFAULTS();
  next.shape = SHAPES.some(([id]) => id === plate[0]) ? plate[0] : 'circle';
  next.width = number(plate[1], 120, 20, 300);
  next.height = next.shape === 'circle' ? next.width : number(plate[2], next.width, 20, 300);
  next.thickness = number(plate[3], 3, 0.8, 20);
  next.relief = number(plate[4], 3, 0.2, 10);
  next.plateColor = color(plate[5], '#aa9af3');
  next.textColor = color(plate[6], '#242034');
  next.auto = plate[8] === 1;
  next.margin = number(plate[9], 1, 0, 30);
  next.items = payload[2].map((row, index) => {
    if (!Array.isArray(row)) throw new Error('A name in this design link could not be read.');
    const item = newItem(`n${index + 1}`, typeof row[0] === 'string' ? row[0].slice(0, 40) : '', typeof row[1] === 'string' && row[1].trim() ? row[1].slice(0, 120) : 'ABeeZee');
    item.fontWeight = number(row[2], 400, 100, 1000);
    item.kerning = row[3] !== 0 && row[3] !== false;
    item.tracking = number(row[4], 0, -1, 2);
    item.height = item.want = number(row[5], 24, 1, 300);
    item.scaleX = number(row[6], 1, 0.2, 3);
    item.x = number(row[7], 0, -300, 300);
    item.y = number(row[8], 0, -300, 300);
    return item;
  });
  next.active = next.items[Math.round(number(plate[7], 0, 0, next.items.length - 1))].id;
  nextId = next.items.length + 1;
  state = next;
}
async function restoreDesign() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get(SHARE_HASH_KEY);
  if (token) {
    try {
      applySharePayload(await decodeSharePayload(token));
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return ['Shared nameplate loaded.', false];
    } catch (error) { return [error.message || 'Could not open the shared nameplate.', true]; }
  }
  try {
    const saved = localStorage.getItem(DESIGN_KEY);
    if (saved) applySharePayload(JSON.parse(saved));
  } catch { /* A missing or damaged autosave just means starting fresh. */ }
  return ['', false];
}
let saveTimer = 0;
function saveSoon() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 400);
}
function save() {
  try { localStorage.setItem(DESIGN_KEY, JSON.stringify(sharePayload())); } catch { /* Private browsing. */ }
}
async function copyShareLink() {
  const button = $('#share-design');
  button.disabled = true;
  try {
    const url = new URL(window.location.href);
    url.hash = `${SHARE_HASH_KEY}=${await encodeSharePayload(sharePayload())}`;
    if (url.href.length > 32000) throw new Error('This design is too detailed for a single share link. Try removing a few names.');
    try {
      await navigator.clipboard.writeText(url.href);
      toast('Link copied. Anyone with it can open this plate.');
    } catch { window.prompt('Copy your nameplate link:', url.href); }
  } catch (error) {
    toast(error.message || 'Could not create a share link.', true);
  } finally { button.disabled = false; }
}

/* ---------- Fonts and outlines ---------- */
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

const fontKey = (item) => `${item.fontFamily}::${closestWeight(getFontWeights(fontMap.get(item.fontFamily)), item.fontWeight)}`;
async function ensureFont(item) {
  const key = fontKey(item);
  if (!loaded.has(key)) loaded.set(key, await loadFont(item.fontFamily, item.fontWeight));
}
function proportions(font, item) {
  const box = createTextPath(font, item.text, 1000, { ...item, tracking: 0 }, false).getBoundingBox();
  const sample = box.y2 - box.y1;
  const capBox = font.charToGlyph('H').getPath(0, 0, 1000).getBoundingBox();
  return { sample, cap: capBox.y2 - capBox.y1 || sample };
}
/* Geometry of one name at a given visible height (mm). Synchronous once the font is loaded. */
function measure(item, height = item.height) {
  const font = loaded.get(fontKey(item));
  if (!font || !item.text.trim()) return null;
  const { sample } = proportions(font, item);
  if (!sample) return null;
  const path = createTextPath(font, item.text, (height * 1000) / sample, item, true);
  const bounds = path.getBoundingBox();
  const naturalWidth = bounds.x2 - bounds.x1;
  return {
    path, commands: path.commands, bounds,
    centerX: (bounds.x1 + bounds.x2) / 2, centerY: (bounds.y1 + bounds.y2) / 2,
    naturalWidth, width: naturalWidth * item.scaleX, height: bounds.y2 - bounds.y1
  };
}

/* ---------- Plate outline and keeping names inside it ---------- */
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

let polygonCache = { key: '', points: [] };
function platePolygon() {
  const key = `${state.shape}|${state.width}|${state.height}`;
  if (polygonCache.key !== key) polygonCache = { key, points: buildPlateContour().map(([x, y]) => [x, -y]) };
  return polygonCache.points;
}
function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    list.forEach((point) => {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], point) <= 0) out.pop();
      out.push(point);
    });
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}
/* The real letter outline relative to the name's centre — not just its bounding box. */
function outlinePoints(item, metrics) {
  if (metrics.outline) return metrics.outline;
  const points = [];
  commandsToContours(metrics.commands, (p) => [(p.x - metrics.centerX) * item.scaleX, p.y - metrics.centerY]).forEach((contour) => {
    contour.forEach(([x, y], index) => {
      const [nx, ny] = contour[(index + 1) % contour.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(nx - x, ny - y) / 3));
      for (let s = 0; s < steps; s += 1) points.push([x + (nx - x) * s / steps, y + (ny - y) * s / steps]);
    });
  });
  metrics.outline = state.shape === 'heart' ? points : convexHull(points);
  return metrics.outline;
}
function fits(item, metrics, x, y) {
  const polygon = platePolygon();
  const margin = state.margin;
  return outlinePoints(item, metrics).every(([ox, oy]) => {
    const px = ox + x; const py = oy + y;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [ax, ay] = polygon[i]; const [bx, by] = polygon[j];
      if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
      if (margin > 0) {
        const dx = bx - ax; const dy = by - ay;
        const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        if (Math.hypot(px - ax - t * dx, py - ay - t * dy) < margin - 0.01) return false;
      }
    }
    return inside;
  });
}
function search(low, high, test, steps = 16) {
  for (let i = 0; i < steps; i += 1) {
    const middle = (low + high) / 2;
    if (test(middle)) low = middle; else high = middle;
  }
  return low;
}
function maxHeight(item) {
  return search(0.5, Math.max(state.width, state.height) * 1.5, (h) => {
    const metrics = measure(item, h);
    return metrics && fits(item, metrics, 0, 0);
  });
}
/* Shrink (only if needed) and nudge toward the middle so nothing hangs off the plate. */
function settle(item) {
  item.height = item.want;
  let metrics = measure(item);
  if (!metrics) return;
  if (fits(item, metrics, item.x, item.y)) return;
  if (!fits(item, metrics, 0, 0)) {
    item.height = maxHeight(item);
    metrics = measure(item);
  }
  const t = search(0, 1, (f) => fits(item, metrics, item.x * f, item.y * f));
  item.x *= t; item.y *= t;
}
/* Stack the names with matching capital height, as large as the plate allows. A long name
   stops growing once it spans most of the plate, so it does not shrink all the others. */
function autoArrange() {
  const items = state.items.filter((item) => item.text.trim() && loaded.has(fontKey(item)));
  if (!items.length) return;
  const ratios = items.map((item) => {
    const { sample, cap } = proportions(loaded.get(fontKey(item)), item);
    return sample / cap;
  });
  const widest = Math.max(1, state.width - state.margin * 2) * 0.82;
  const limits = items.map((item, i) => search(0.2, state.height * 1.5, (s) => measure(item, s * ratios[i]).width <= widest));
  const heightFor = (capHeight, i) => Math.min(capHeight, limits[i]) * ratios[i];
  const layout = (capHeight, middle) => {
    const metrics = items.map((item, i) => measure(item, heightFor(capHeight, i)));
    const gap = Math.min(capHeight, Math.max(...limits)) * 0.18;
    const total = metrics.reduce((sum, m) => sum + m.height, gap * (items.length - 1));
    let top = middle - total / 2;
    const ys = metrics.map((m) => { const y = top + m.height / 2; top += m.height + gap; return y; });
    return { metrics, ys, ok: items.every((item, i) => fits(item, metrics[i], 0, ys[i])) };
  };
  let best = { size: 0, middle: 0 };
  [0, -0.05, 0.05, -0.1, 0.1].forEach((offset) => {
    const middle = offset * state.height;
    const size = search(0.2, state.height * 1.5, (s) => layout(s, middle).ok);
    if (size > best.size * 1.02) best = { size, middle };
  });
  const size = best.size * 0.96;
  const result = layout(size, best.middle);
  items.forEach((item, i) => {
    item.x = 0; item.y = result.ys[i];
    item.height = item.want = heightFor(size, i);
  });
}

/* ---------- Editor canvas ---------- */
function plateSvgPath(points = platePolygon()) { return `M ${points.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`; }
const textTransform = (item, m) => `translate(${item.x} ${item.y}) scale(${item.scaleX} 1) translate(${-m.centerX} ${-m.centerY})`;
function drawCanvas() {
  const svg = $('#design-canvas');
  const box = $('.canvas-wrap').getBoundingClientRect();
  if (!box.width || !box.height) return;
  pxPerMm = Math.max(0.1, Math.min((box.width - 36) / state.width, (box.height - 28) / state.height));
  const px = (value) => value / pxPerMm;
  svg.setAttribute('viewBox', `${-px(box.width) / 2} ${-px(box.height) / 2} ${px(box.width)} ${px(box.height)}`);
  svg.replaceChildren();
  const d = plateSvgPath();
  svg.append(svgElement('path', { d, transform: `translate(0 ${px(5)})`, fill: '#2a2550', opacity: 0.18 }));
  svg.append(svgElement('path', { d, fill: state.plateColor, stroke: '#00000055', 'stroke-width': px(1.2), 'stroke-linejoin': 'round' }));
  state.items.forEach((item) => {
    const m = metricsById.get(item.id);
    if (!m) return;
    const data = m.path.toPathData(3);
    const transform = textTransform(item, m);
    svg.append(svgElement('path', { d: data, transform: `translate(${px(1.5)} ${px(2.5)}) ${transform}`, fill: '#000', opacity: 0.28 }));
    svg.append(svgElement('path', { d: data, transform, fill: state.textColor, 'data-item-id': item.id }));
  });
  const item = getItem(state.active);
  const m = item && metricsById.get(item.id);
  if (!m) return;
  const pad = px(6);
  const left = item.x - m.width / 2 - pad; const top = item.y - m.height / 2 - pad;
  const right = item.x + m.width / 2 + pad; const bottom = item.y + m.height / 2 + pad;
  const outline = { x: left, y: top, width: right - left, height: bottom - top, rx: px(8), fill: 'none', 'pointer-events': 'none' };
  svg.append(svgElement('rect', { ...outline, stroke: '#fff', 'stroke-width': px(3.5) }));
  svg.append(svgElement('rect', { ...outline, stroke: '#5b46cf', 'stroke-width': px(1.6), 'stroke-dasharray': `${px(6)} ${px(4)}` }));
  // One big resize grip, kept on screen even when the name fills the plate.
  const hx = Math.min(right, px(box.width) / 2 - px(17));
  const hy = Math.min(bottom, px(box.height) / 2 - px(17));
  const grip = svgElement('g', { class: 'handle', 'data-handle': item.id });
  grip.append(svgElement('circle', { cx: hx, cy: hy, r: px(23), fill: 'transparent' }));
  grip.append(svgElement('circle', { cx: hx, cy: hy, r: px(14), fill: '#5b46cf', stroke: '#fff', 'stroke-width': px(2.5) }));
  grip.append(svgElement('path', { d: `M ${hx - px(5)} ${hy - px(5)} L ${hx + px(5)} ${hy + px(5)} M ${hx - px(5)} ${hy} V ${hy - px(5)} H ${hx} M ${hx + px(5)} ${hy} V ${hy + px(5)} H ${hx}`, fill: 'none', stroke: '#fff', 'stroke-width': px(1.8), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  svg.append(grip);
}
function refreshMetrics() {
  metricsById = new Map();
  state.items.forEach((item) => {
    const metrics = measure(item);
    if (metrics) metricsById.set(item.id, metrics);
  });
}
/* Redraw everything that depends on geometry, without rebuilding form fields. */
function redraw() {
  refreshMetrics();
  drawCanvas();
  syncValues();
  if (view === '3d') schedule3d();
  saveSoon();
}
/* Full update: load fonts, re-fit, redraw. */
async function update() {
  const version = ++renderVersion;
  try {
    const results = await Promise.allSettled(state.items.map(ensureFont));
    if (version !== renderVersion) return;
    if (state.auto) autoArrange(); else state.items.forEach(settle);
    $('#canvas-loading').hidden = true;
    redraw();
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) toast(`A font could not be loaded. ${failed.reason?.message || ''} Check your connection or pick another font.`, true);
  } catch (error) {
    $('#canvas-loading').hidden = true;
    toast(error.message || String(error), true);
  }
}
let updateTimer = 0;
const updateSoon = () => { window.clearTimeout(updateTimer); updateTimer = window.setTimeout(update, 120); };

/* ---------- Moving and resizing ---------- */
const pointers = new Map();
let drag = null;
function svgPoint(event) {
  const svg = $('#design-canvas');
  const matrix = svg.getScreenCTM();
  const point = svg.createSVGPoint();
  point.x = event.clientX; point.y = event.clientY;
  return matrix ? point.matrixTransform(matrix.inverse()) : point;
}
function manual() { state.auto = false; }
function setSize(item, height) {
  manual();
  item.want = clamp(height, 2, maxHeight(item));
  settle(item);
}
function moveTo(item, x, y) {
  const metrics = metricsById.get(item.id);
  if (!metrics) return;
  // Full move, then slide along whichever axis still has room.
  for (const [tx, ty] of [[x, y], [x, item.y], [item.x, y]]) {
    if (fits(item, metrics, tx, ty)) { manual(); item.x = tx; item.y = ty; return; }
  }
  const t = search(0, 1, (f) => fits(item, metrics, item.x + (x - item.x) * f, item.y + (y - item.y) * f), 10);
  item.x += (x - item.x) * t; item.y += (y - item.y) * t;
  if (t > 0.001) manual();
}
function hitItem(point) {
  const pad = 10 / pxPerMm;
  const hits = state.items.filter((item) => {
    const m = metricsById.get(item.id);
    return m && Math.abs(point.x - item.x) <= m.width / 2 + pad && Math.abs(point.y - item.y) <= m.height / 2 + pad;
  });
  return hits.find((item) => item.id === state.active) || hits.sort((a, b) => Math.hypot(point.x - a.x, point.y - a.y) - Math.hypot(point.x - b.x, point.y - b.y))[0];
}
const pinchDistance = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
function pointerDown(event) {
  if (event.button > 0) return;
  const point = svgPoint(event);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  try { $('#design-canvas').setPointerCapture(event.pointerId); } catch { /* The pointer already ended. */ }
  event.preventDefault();
  if (pointers.size === 2) {
    const item = getItem(state.active);
    if (item) drag = { mode: 'pinch', item, distance: Math.max(1, pinchDistance()), height: item.height };
    return;
  }
  if (pointers.size > 2) return;
  const handle = event.target.closest('[data-handle]');
  const item = handle ? getItem(handle.dataset.handle) : hitItem(point);
  if (!item) return;
  const changed = state.active !== item.id;
  state.active = item.id;
  drag = handle
    ? { mode: 'resize', item, height: item.height, distance: Math.max(1, Math.hypot(point.x - item.x, point.y - item.y)) }
    : { mode: 'move', item, dx: item.x - point.x, dy: item.y - point.y, startX: event.clientX, startY: event.clientY, started: false };
  if (changed) { drawCanvas(); syncValues(); renderAdvanced(); }
}
function pointerMove(event) {
  if (!pointers.has(event.pointerId)) return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (!drag) return;
  const { item } = drag;
  if (drag.mode === 'pinch') {
    if (pointers.size < 2) return;
    setSize(item, drag.height * pinchDistance() / drag.distance);
  } else {
    const point = svgPoint(event);
    if (drag.mode === 'resize') setSize(item, drag.height * Math.hypot(point.x - item.x, point.y - item.y) / drag.distance);
    else {
      // A tap with a little finger wobble should select, not move.
      if (!drag.started && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
      drag.started = true;
      moveTo(item, point.x + drag.dx, point.y + drag.dy);
    }
  }
  redraw();
}
function pointerUp(event) {
  pointers.delete(event.pointerId);
  if (!pointers.size || drag?.mode === 'pinch') drag = null;
}
function canvasKey(event) {
  const item = getItem(state.active);
  if (!item || !metricsById.get(item.id)) return;
  const step = event.shiftKey ? 5 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[event.key]) moveTo(item, item.x + moves[event.key][0], item.y + moves[event.key][1]);
  else if (event.key === '+' || event.key === '=') setSize(item, item.height + step);
  else if (event.key === '-') setSize(item, item.height - step);
  else return;
  event.preventDefault();
  redraw();
}

/* ---------- Names tab ---------- */
function sampleSvg(path) {
  const b = path.getBoundingBox();
  const pad = Math.max(b.x2 - b.x1, b.y2 - b.y1) * 0.03 + 0.5;
  const svg = svgElement('svg', { viewBox: `${b.x1 - pad} ${b.y1 - pad} ${b.x2 - b.x1 + pad * 2} ${b.y2 - b.y1 + pad * 2}`, preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true' });
  svg.append(svgElement('path', { d: path.toPathData(2) }));
  return svg;
}
function renderNames() {
  $('#name-list').replaceChildren(...state.items.map((item, index) => el('article', { class: 'name-card', 'data-card': item.id },
    el('div', { class: 'name-row' },
      el('input', { class: 'control', type: 'text', value: item.text, maxlength: 40, placeholder: 'Type a name', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done', 'aria-label': `Name ${index + 1}`, 'data-text': true }),
      el('button', { class: 'icon-button', type: 'button', 'data-remove': true, 'aria-label': `Remove ${itemName(item)}`, disabled: state.items.length === 1 }, '×')),
    el('div', { class: 'size-label' }, el('span', {}, 'Size'), el('output', { 'data-size': true }, '—')),
    el('div', { class: 'size-row' },
      el('button', { class: 'icon-button', type: 'button', 'data-nudge': -1, 'aria-label': 'Smaller' }, '−'),
      el('input', { type: 'range', min: 2, max: 100, step: 0.1, value: item.height, 'data-slider': true, 'aria-label': `Size of ${itemName(item)}` }),
      el('button', { class: 'icon-button', type: 'button', 'data-nudge': 1, 'aria-label': 'Bigger' }, '＋')),
    el('button', { class: 'font-button', type: 'button', 'data-pick': true }, el('span', {}, item.fontFamily), el('b', {}, 'Change ›')))));
  syncValues();
}
function renderAdvanced() {
  const item = getItem(state.active) || state.items[0];
  $('#advanced-picker').replaceChildren(...state.items.map((other) => el('button', { class: 'chip', type: 'button', 'data-choose': other.id, 'aria-pressed': String(other.id === item.id) }, itemName(other))));
  const weight = el('select', { class: 'control', 'data-adv': 'fontWeight' });
  const weights = getFontWeights(fontMap.get(item.fontFamily));
  const names = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' };
  weights.forEach((value) => weight.append(el('option', { value }, `${names[value] || 'Weight'} (${value})`)));
  weight.value = String(closestWeight(weights, item.fontWeight));
  const stepper = (prop, label, min, max, step, unit) => makeStepper(label, `adv-${prop}`, { min, max, step, unit, value: advancedValue(item, prop) }, (value) => setAdvanced(prop, value));
  const kerning = el('input', { type: 'checkbox', 'data-adv': 'kerning' });
  kerning.checked = item.kerning;
  $('#advanced-fields').replaceChildren(
    el('label', { class: 'field' }, 'Font weight', weight),
    stepper('height', 'Letter box height', 2, 300, 1, 'mm'),
    stepper('tracking', 'Letter spacing', -1, 2, 0.1, 'mm'),
    stepper('scaleX', 'Stretch width', 50, 180, 5, '%'),
    stepper('x', 'Move right', -150, 150, 1, 'mm'),
    stepper('y', 'Move down', -150, 150, 1, 'mm'),
    el('label', { class: 'check' }, kerning, 'Automatic kerning'));
}
const advancedValue = (item, prop) => prop === 'scaleX' ? Math.round(item.scaleX * 100) : round(item[prop]);
function setAdvanced(prop, value) {
  const item = getItem(state.active);
  if (!item) return;
  if (prop === 'height') setSize(item, value);
  else if (prop === 'x' || prop === 'y') { refreshMetrics(); moveTo(item, prop === 'x' ? value : item.x, prop === 'y' ? value : item.y); }
  else {
    if (prop === 'scaleX') item.scaleX = value / 100; else item.tracking = value;
    if (state.auto) autoArrange(); else settle(item);
  }
  redraw();
}
/* Push the current numbers into the controls (skipping whichever one is being edited). */
function syncValues() {
  state.items.forEach((item) => {
    const card = $(`[data-card="${item.id}"]`);
    if (!card) return;
    card.classList.toggle('is-active', item.id === state.active);
    const m = metricsById.get(item.id);
    const slider = $('[data-slider]', card);
    $$('[data-slider], [data-nudge]', card).forEach((control) => { control.disabled = !m; });
    $('[data-size]', card).textContent = m ? `${Math.round(m.width)} × ${Math.round(m.height)} mm` : '—';
    if (!m) return;
    slider.max = String(Math.max(2.1, maxHeight(item)));
    slider.value = String(item.height);
    const button = $('[data-pick]', card);
    const signature = `${fontKey(item)}|${item.text}`;
    if (loaded.has(fontKey(item)) && button.dataset.signature !== signature) {
      button.dataset.signature = signature;
      $('svg', button)?.remove();
      button.prepend(sampleSvg(loaded.get(fontKey(item)).getPath(item.text.trim(), 0, 0, 60)));
    }
  });
  const active = getItem(state.active);
  if (active) $$('#advanced-fields input[id^="adv-"]').forEach((input) => {
    if (input !== document.activeElement) input.value = advancedValue(active, input.id.slice(4));
  });
  const chips = $$('#advanced-picker [data-choose]');
  chips.forEach((chip) => { const item = getItem(chip.dataset.choose); if (item) chip.textContent = itemName(item); });
  const arrange = $('#auto-arrange');
  arrange.classList.toggle('is-on', state.auto);
  $('span', arrange).textContent = state.auto ? 'Auto-fit on' : 'Auto-fit';
  arrange.hidden = view === '3d';
  const total = round(state.thickness + state.relief, 2);
  $('#total-height').textContent = `Total height ${total} mm.`;
  $$('[data-swap-height]').forEach((node) => { node.textContent = `${round(state.thickness, 2)} mm`; });
  const size = state.shape === 'circle' ? `${round(state.width)} mm circle` : `${round(state.width)} × ${round(state.height)} mm`;
  $('#stl-summary').textContent = `${size} · ${total} mm tall`;
  $('#stage-hint').textContent = view === '3d' ? 'Drag to turn it. This is the exact shape in your STL.'
    : 'Drag to move · pinch or pull ⤡ to resize';
}
function selectItem(id) {
  if (state.active === id) return;
  state.active = id;
  drawCanvas(); syncValues(); renderAdvanced();
}
function addName() {
  const id = `n${nextId++}`;
  const item = newItem(id, '', state.items[state.items.length - 1].fontFamily);
  item.y = state.height / 4;
  state.items.push(item);
  state.active = id;
  renderNames(); renderAdvanced(); update();
  $(`[data-card="${id}"] [data-text]`).focus();
}
function removeName(id) {
  if (state.items.length <= 1) return;
  const index = state.items.findIndex((item) => item.id === id);
  state.items.splice(index, 1);
  if (state.active === id) state.active = state.items[Math.max(0, index - 1)].id;
  renderNames(); renderAdvanced(); update();
}

/* ---------- Plate and color tabs ---------- */
function makeStepper(label, id, { min, max, step, unit = 'mm', value }, commit) {
  const input = el('input', { id, type: 'number', inputmode: min < 0 ? 'text' : 'decimal', min, max, step: 'any', value });
  const set = (next) => {
    const number = clamp(round(Number.isFinite(next) ? next : Number(input.defaultValue), 2), min, max);
    input.value = number;
    commit(number);
  };
  // Commit when typing is finished, so "150" is not clamped after the first "1".
  input.addEventListener('change', () => set(input.value.trim() === '' ? NaN : Number(input.value)));
  const button = (sign, text) => {
    const node = el('button', { class: 'icon-button', type: 'button', 'aria-label': `${sign < 0 ? 'Decrease' : 'Increase'} ${label}` }, text);
    node.addEventListener('click', () => set((Number(input.value) || 0) + sign * step));
    return node;
  };
  return el('div', { class: 'stepper-field' }, el('label', { for: id }, label),
    el('div', { class: 'stepper' }, button(-1, '−'), el('span', { class: 'number' }, input, el('i', {}, unit)), button(1, '＋')));
}
function renderPlate() {
  const circle = state.shape === 'circle';
  $$('[data-field]').forEach((slot) => {
    const { field, min, max, step } = slot.dataset;
    const label = field === 'width' ? (circle ? 'Diameter' : 'Width') : slot.dataset.label;
    slot.hidden = field === 'height' && circle;
    const node = makeStepper(label, `set-${field}`, { min: Number(min), max: Number(max), step: Number(step), value: round(state[field], 2) }, (value) => setPlate(field, value));
    slot.replaceChildren(...node.childNodes);
  });
  $$('#shape-chips button').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.shape === state.shape)));
}
function setPlate(field, value) {
  const oldWidth = state.width; const oldHeight = state.height;
  state[field] = value;
  if (field === 'width' && state.shape === 'circle') state.height = value;
  // Hand-placed names keep their place in proportion when the plate is resized.
  if (!state.auto && (field === 'width' || field === 'height')) {
    const sx = state.width / oldWidth; const sy = state.height / oldHeight;
    state.items.forEach((item) => { item.x *= sx; item.y *= sy; item.want *= Math.min(sx, sy); });
  }
  if (field === 'width' || field === 'height' || field === 'margin') update();
  else redraw();
}
function setShape(shape) {
  state.shape = shape;
  if (shape === 'circle') state.height = state.width;
  renderPlate(); update();
}
function buildShapeChips() {
  const current = state.shape;
  const previous = [state.width, state.height];
  $('#shape-chips').replaceChildren(...SHAPES.map(([id, label]) => {
    state.shape = id; state.width = 36; state.height = ['oval', 'capsule', 'rectangle', 'rounded'].includes(id) ? 24 : 36;
    const svg = svgElement('svg', { viewBox: '-19 -19 38 38', 'aria-hidden': 'true' });
    svg.append(svgElement('path', { d: plateSvgPath(buildPlateContour().map(([x, y]) => [x, -y])) }));
    return el('button', { type: 'button', 'data-shape': id }, svg, label);
  }));
  state.shape = current; [state.width, state.height] = previous;
}
function buildColors() {
  $('#color-pairs').replaceChildren(...PAIRS.map(([label, plate, text]) => el('button', { class: 'pair', type: 'button', 'data-plate': plate, 'data-ink': text },
    el('i', { style: `background:${plate};color:${text}`, 'aria-hidden': 'true' }, 'Aa'), label)));
  $$('[data-swatches]').forEach((row) => {
    const prop = row.dataset.swatches;
    const custom = el('input', { type: 'color', 'aria-label': prop === 'plateColor' ? 'Custom plate color' : 'Custom name color' });
    custom.addEventListener('input', () => setColor(prop, custom.value));
    row.replaceChildren(...SWATCHES.map(([hex, label]) => {
      const button = el('button', { class: 'swatch', type: 'button', style: `background:${hex}`, 'data-color': hex, 'aria-label': label, title: label });
      button.addEventListener('click', () => setColor(prop, hex));
      return button;
    }), el('label', { class: 'swatch custom', title: 'Custom color' }, custom));
  });
  syncColors();
}
function syncColors() {
  $$('[data-swatches]').forEach((row) => {
    const value = state[row.dataset.swatches].toLowerCase();
    $$('[data-color]', row).forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.color === value)));
    $('input', row).value = value;
    $('.custom', row).classList.toggle('is-selected', !SWATCHES.some(([hex]) => hex === value));
  });
  $$('.pair').forEach((pair) => pair.setAttribute('aria-pressed', String(pair.dataset.plate === state.plateColor && pair.dataset.ink === state.textColor)));
}
function setColor(prop, value) {
  state[prop] = value;
  syncColors(); drawCanvas(); draw3d(); saveSoon();
}

/* ---------- Font browser ---------- */
let fontTarget = null;
let category = 'picks';
let results = [];
let shown = 0;
const previewObserver = new IntersectionObserver((entries) => entries.forEach((entry) => {
  if (!entry.isIntersecting) return;
  previewObserver.unobserve(entry.target);
  loadPreview(entry.target);
}), { root: $('.font-scroll'), rootMargin: '300px 0px' });
const moreObserver = new IntersectionObserver((entries) => {
  if (entries.some((entry) => entry.isIntersecting) && shown < results.length) appendFonts();
}, { root: $('.font-scroll'), rootMargin: '500px 0px' });
const previewText = () => getItem(fontTarget)?.text.trim() || 'Aa Bb';
async function loadPreview(card) {
  const sample = $('.font-sample', card);
  try {
    const font = await loadFont(card.dataset.family, 400);
    if (!card.isConnected) return;
    sample.replaceChildren(sampleSvg(font.getPath(previewText(), 0, 0, 60)));
  } catch { sample.textContent = 'Preview unavailable'; }
}
function starAttrs(family) {
  const saved = favoriteFonts.has(family);
  return { 'aria-pressed': String(saved), 'aria-label': `${saved ? 'Unsave' : 'Save'} ${family}`, text: saved ? '★' : '☆' };
}
function fontCard(font) {
  const { text, ...attrs } = starAttrs(font.family);
  const current = getItem(fontTarget)?.fontFamily === font.family;
  return el('div', { class: `font-card${current ? ' is-current' : ''}`, 'data-family': font.family },
    el('button', { class: 'font-pick', type: 'button', 'aria-label': `Use ${font.family}` }, el('span', { class: 'font-sample' }, '…'), el('span', { class: 'font-name' }, font.family)),
    el('button', { class: 'font-star', type: 'button', ...attrs }, text));
}
function appendFonts() {
  const cards = results.slice(shown, shown + 24).map(fontCard);
  shown += cards.length;
  $('#font-grid').append(...cards);
  cards.forEach((card) => previewObserver.observe(card));
  // Re-check the sentinel in case the new cards did not push it out of view.
  moreObserver.unobserve($('#font-sentinel'));
  if (shown < results.length) moreObserver.observe($('#font-sentinel'));
}
function renderFonts() {
  const query = $('#font-search').value.trim().toLowerCase();
  // Typing searches every font; the type buttons filter when the box is empty.
  if (query) results = fontList.filter((font) => font.family.toLowerCase().includes(query));
  else if (category === 'picks') results = PICKS.map((family) => fontMap.get(family)).filter(Boolean);
  else if (category === 'favorites') results = fontList.filter((font) => favoriteFonts.has(font.family));
  else results = fontList.filter((font) => category === 'all' || font.category === category);
  shown = 0;
  previewObserver.disconnect();
  $('#font-grid').replaceChildren();
  $('.font-scroll').scrollTop = 0;
  appendFonts();
  $$('#font-filters .chip').forEach((chip) => chip.setAttribute('aria-pressed', String(!query && chip.dataset.category === category)));
  $('#font-count').textContent = query ? `${results.length.toLocaleString()} matching “${query}” in all fonts` : `${results.length.toLocaleString()} fonts`;
  $('#font-empty').hidden = results.length > 0;
  $('#font-empty').textContent = category === 'favorites' && !query ? 'No saved fonts yet. Tap ☆ on any font to keep it here.' : 'No fonts found. Try another search.';
}
function openFonts(id) {
  if (!fontList.length) { toast('The font list is still loading.'); return; }
  fontTarget = id;
  selectItem(id);
  $('#font-search').value = '';
  $('#font-target-label').textContent = `for ${itemName(getItem(id))}`;
  $('#font-picker').showModal();
  renderFonts();
  // On touch screens, don't pop the keyboard over the fonts.
  if (window.matchMedia('(pointer: fine)').matches) $('#font-search').focus();
  else $('#close-font-picker').focus();
}
function pickFont(family) {
  const item = getItem(fontTarget);
  if (!item || !fontMap.has(family)) return;
  item.fontFamily = family;
  item.fontWeight = closestWeight(getFontWeights(fontMap.get(family)), item.fontWeight);
  $('#font-picker').close();
  renderNames(); renderAdvanced(); update();
}
function toggleFavorite(family, button) {
  if (favoriteFonts.has(family)) favoriteFonts.delete(family); else favoriteFonts.add(family);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favoriteFonts])); }
  catch { toast('Your browser could not save favorites.', true); }
  const { text, ...attrs } = starAttrs(family);
  Object.entries(attrs).forEach(([key, value]) => button.setAttribute(key, value));
  button.textContent = text;
}

/* ---------- Solid model: used by both the 3D preview and the STL ---------- */
function geometryPayload() {
  const names = [];
  state.items.forEach((item) => {
    const metrics = measure(item);
    if (!metrics) return;
    const contours = commandsToContours(metrics.commands, (p) => [item.x + (p.x - metrics.centerX) * item.scaleX, -(item.y + p.y - metrics.centerY)]);
    if (contours.length) names.push({ id: item.id, contours });
  });
  return { plate: [buildPlateContour()], names, thickness: state.thickness, relief: state.relief };
}
async function getManifold() {
  if (!manifoldPromise) {
    manifoldPromise = (async () => {
      const module = await import(`${MANIFOLD_CDN}manifold.js`);
      const wasm = await module.default({ locateFile: (path) => `${MANIFOLD_CDN}${path}` });
      if (typeof wasm.setup === 'function') await wasm.setup();
      return wasm;
    })();
  }
  return manifoldPromise;
}

function buildBinaryStl(mesh) {
  const positions = mesh.vertProperties;
  const indices = mesh.triVerts;
  const stride = mesh.numProp;
  const triangles = indices.length / 3;
  if (!triangles || indices.length % 3) throw new Error('The geometry engine returned an invalid mesh.');

  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode('Little Plate Studio | Manifold WASM solid mesh');
  new Uint8Array(buffer, 0, Math.min(80, header.length)).set(header.subarray(0, 80));
  view.setUint32(80, triangles, true);
  let offset = 84;

  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const points = [0, 1, 2].map((corner) => {
      const index = indices[triangle * 3 + corner] * stride;
      return [positions[index], positions[index + 1], positions[index + 2]];
    });
    const [a, b, c] = points;
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0]
    ];
    const length = Math.hypot(...normal) || 1;
    for (let axis = 0; axis < 3; axis += 1) view.setFloat32(offset + axis * 4, normal[axis] / length, true);
    offset += 12;
    points.forEach((point) => {
      for (let axis = 0; axis < 3; axis += 1) view.setFloat32(offset + axis * 4, point[axis], true);
      offset += 12;
    });
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

async function buildMesh(payload) {
  const { CrossSection } = await getManifold();
  const owned = [];
  const keep = (object) => { owned.push(object); return object; };
  try {
    const plate = keep(CrossSection.evenOdd(payload.plate));
    let solid = keep(plate.extrude(payload.thickness));
    for (const name of payload.names) {
      const section = keep(CrossSection.nonZero(name.contours));
      if (section.isEmpty()) continue;
      const flat = keep(section.extrude(payload.relief));
      solid = keep(solid.add(keep(flat.translate([0, 0, payload.thickness]))));
    }
    if (solid.isEmpty()) throw new Error('The model is empty. Check the names and plate shape.');
    return solid.getMesh();
  } finally {
    for (let i = owned.length - 1; i >= 0; i -= 1) {
      try { owned[i].delete(); } catch { /* Already released. */ }
    }
  }
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename });
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function fileStem() {
  return state.items.map((item) => item.text.trim()).filter(Boolean).join('-').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'nameplate';
}
async function exportStl() {
  if (stlGenerating) return;
  stlGenerating = true;
  const button = $('#export-stl');
  button.disabled = true;
  $('b', button).textContent = 'Building STL…';
  try {
    await Promise.all(state.items.map(ensureFont));
    const payload = geometryPayload();
    if (!payload.names.length) throw new Error('Add at least one name first.');
    const stl = buildBinaryStl(await buildMesh(payload));
    downloadBlob(new Blob([stl], { type: 'model/stl' }), `${fileStem()}-nameplate.stl`);
    toast(`STL downloaded, sized in millimeters. For two colors, swap filament at ${round(state.thickness, 2)} mm.`);
  } catch (error) {
    toast(`Could not create the STL: ${error.message || error}`, true);
  } finally {
    stlGenerating = false;
    button.disabled = false;
    $('b', button).textContent = 'Download STL';
  }
}
function exportSvg() {
  refreshMetrics();
  const w = state.width; const h = state.height;
  const svg = svgElement('svg', { viewBox: `${-w / 2} ${-h / 2} ${w} ${h}`, width: `${w}mm`, height: `${h}mm` });
  svg.append(svgElement('path', { d: plateSvgPath(), fill: state.plateColor }));
  state.items.forEach((item) => {
    const m = metricsById.get(item.id);
    if (m) svg.append(svgElement('path', { d: m.path.toPathData(3), transform: textTransform(item, m), fill: state.textColor }));
  });
  downloadBlob(new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}`], { type: 'image/svg+xml' }), `${fileStem()}.svg`);
}

/* ---------- 3D preview ---------- */
const camera = { yaw: -0.35, tilt: 0.75, zoom: 1 };
let gl = null;
let glInfo = null;
let meshTimer = 0;
let meshVersion = 0;
let meshSignature = '';
function initGl() {
  const context = $('#view-3d').getContext('webgl', { antialias: true, alpha: true });
  if (!context) throw new Error('This browser cannot show 3D. The STL download still works.');
  const compile = (type, source) => {
    const shader = context.createShader(type);
    context.shaderSource(shader, source); context.compileShader(shader);
    return shader;
  };
  const program = context.createProgram();
  context.attachShader(program, compile(context.VERTEX_SHADER, `
    attribute vec3 position; attribute vec3 normal; attribute float ink;
    uniform float yaw, tilt, lift; uniform vec2 scale; varying vec3 n; varying float v;
    vec3 turn(vec3 p) {
      float cy = cos(yaw), sy = sin(yaw), ct = cos(tilt), st = sin(tilt);
      p = vec3(cy * p.x - sy * p.y, sy * p.x + cy * p.y, p.z);
      return vec3(p.x, ct * p.y + st * p.z, -st * p.y + ct * p.z);
    }
    void main() {
      vec3 p = turn(position - vec3(0.0, 0.0, lift));
      n = turn(normal); v = ink;
      gl_Position = vec4(p.xy * scale, -p.z / 1000.0, 1.0);
    }`));
  context.attachShader(program, compile(context.FRAGMENT_SHADER, `
    precision mediump float; uniform vec3 plate, letters; varying vec3 n; varying float v;
    void main() {
      float light = 0.5 + 0.55 * max(dot(normalize(n), normalize(vec3(-0.45, 0.55, 0.7))), 0.0);
      gl_FragColor = vec4(mix(plate, letters, step(0.5, v)) * light, 1.0);
    }`));
  context.linkProgram(program);
  if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error('The 3D preview could not start on this device.');
  context.useProgram(program);
  const buffer = context.createBuffer();
  context.bindBuffer(context.ARRAY_BUFFER, buffer);
  [['position', 3, 0], ['normal', 3, 12], ['ink', 1, 24]].forEach(([name, size, offset]) => {
    const location = context.getAttribLocation(program, name);
    context.enableVertexAttribArray(location);
    context.vertexAttribPointer(location, size, context.FLOAT, false, 28, offset);
  });
  const uniform = (name) => context.getUniformLocation(program, name);
  glInfo = { count: 0, yaw: uniform('yaw'), tilt: uniform('tilt'), lift: uniform('lift'), scale: uniform('scale'), plate: uniform('plate'), letters: uniform('letters') };
  gl = context;
}
function uploadMesh(mesh) {
  const { vertProperties: positions, triVerts: indices, numProp: stride } = mesh;
  const data = new Float32Array(indices.length * 7);
  const top = state.thickness + 0.001;
  let offset = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => Array.from(positions.subarray(indices[t + k] * stride, indices[t + k] * stride + 3)));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n) || 1;
    const ink = Math.max(a[2], b[2], c[2]) > top ? 1 : 0;
    [a, b, c].forEach((point) => {
      data.set([...point, n[0] / length, n[1] / length, n[2] / length, ink], offset);
      offset += 7;
    });
  }
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  glInfo.count = indices.length;
}
function draw3d() {
  if (view !== '3d' || !gl) return;
  const canvas = $('#view-3d');
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(canvas.clientWidth * ratio); const height = Math.round(canvas.clientHeight * ratio);
  if (!width || !height) return;
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  gl.viewport(0, 0, width, height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  const fit = Math.min(width, height) * 0.9 * camera.zoom / Math.max(state.width, state.height);
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  gl.uniform1f(glInfo.yaw, camera.yaw);
  gl.uniform1f(glInfo.tilt, camera.tilt);
  gl.uniform1f(glInfo.lift, (state.thickness + state.relief) / 2);
  gl.uniform2f(glInfo.scale, (2 * fit) / width, (2 * fit) / height);
  gl.uniform3fv(glInfo.plate, rgb(state.plateColor));
  gl.uniform3fv(glInfo.letters, rgb(state.textColor));
  gl.drawArrays(gl.TRIANGLES, 0, glInfo.count);
}
function schedule3d() {
  const signature = JSON.stringify([state.shape, state.width, state.height, state.thickness, state.relief, state.items.map((i) => [i.text, fontKey(i), i.kerning, i.tracking, i.height, i.scaleX, i.x, i.y])]);
  if (signature === meshSignature) { draw3d(); return; }
  window.clearTimeout(meshTimer);
  const version = ++meshVersion;
  meshTimer = window.setTimeout(async () => {
    const loading = $('#canvas-loading');
    try {
      if (!gl) initGl();
      if (!glInfo.count) { loading.hidden = false; loading.textContent = 'Building 3D preview…'; }
      const mesh = await buildMesh(geometryPayload());
      if (version !== meshVersion) return;
      uploadMesh(mesh);
      meshSignature = signature;
      loading.hidden = true;
      draw3d();
    } catch (error) {
      if (version !== meshVersion) return;
      loading.hidden = true;
      toast(`3D preview unavailable: ${error.message || error}`, true);
    }
  }, 200);
}
function setView(next) {
  view = next;
  $$('[data-view]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
  $('#design-canvas').style.display = view === 'edit' ? '' : 'none';
  $('#view-3d').hidden = view !== '3d';
  syncValues();
  if (view === '3d') schedule3d();
  else { $('#canvas-loading').hidden = true; drawCanvas(); }
}
function bind3d() {
  const canvas = $('#view-3d');
  const touches = new Map();
  canvas.tabIndex = 0;
  canvas.addEventListener('pointerdown', (event) => { touches.set(event.pointerId, [event.clientX, event.clientY]); try { canvas.setPointerCapture(event.pointerId); } catch { /* Ended. */ } });
  canvas.addEventListener('pointermove', (event) => {
    const last = touches.get(event.pointerId);
    if (!last) return;
    const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };
    if (touches.size === 2) {
      const before = spread();
      touches.set(event.pointerId, [event.clientX, event.clientY]);
      camera.zoom = clamp(camera.zoom * spread() / before, 0.5, 3);
    } else {
      camera.yaw += (event.clientX - last[0]) * 0.01;
      camera.tilt = clamp(camera.tilt - (event.clientY - last[1]) * 0.01, 0, 1.45);
      touches.set(event.pointerId, [event.clientX, event.clientY]);
    }
    draw3d();
  });
  ['pointerup', 'pointercancel'].forEach((type) => canvas.addEventListener(type, (event) => touches.delete(event.pointerId)));
  canvas.addEventListener('wheel', (event) => { event.preventDefault(); camera.zoom = clamp(camera.zoom * Math.exp(-event.deltaY * 0.001), 0.5, 3); draw3d(); }, { passive: false });
  canvas.addEventListener('keydown', (event) => {
    const turns = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] };
    if (!turns[event.key]) return;
    event.preventDefault();
    camera.yaw += turns[event.key][0];
    camera.tilt = clamp(camera.tilt + turns[event.key][1], 0, 1.45);
    draw3d();
  });
}

/* ---------- Wiring ---------- */
function selectTab(name, focus = false) {
  $$('[role="tab"]').forEach((tab) => {
    const on = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`#panel-${tab.dataset.tab}`).hidden = !on;
    if (on && focus) tab.focus();
  });
  if (name === 'advanced') renderAdvanced();
  const panel = $(`#panel-${name}`);
  const covered = $('.tabs').getBoundingClientRect().bottom;
  if (panel.getBoundingClientRect().top < covered) window.scrollBy(0, panel.getBoundingClientRect().top - covered - 4);
}
function renderAll() { renderNames(); renderPlate(); syncColors(); renderAdvanced(); }
function bindEvents() {
  $('.tabs').addEventListener('click', (event) => { const tab = event.target.closest('[data-tab]'); if (tab) selectTab(tab.dataset.tab); });
  $('.tabs').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const tabs = $$('[role="tab"]');
    const next = (tabs.indexOf(document.activeElement) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    selectTab(tabs[next].dataset.tab, true);
  });
  $$('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  $('#auto-arrange').addEventListener('click', () => {
    state.auto = true;
    state.items.forEach((item) => { item.scaleX = 1; });
    update();
  });
  const list = $('#name-list');
  const cardItem = (node) => getItem(node.closest('[data-card]')?.dataset.card);
  list.addEventListener('focusin', (event) => { const item = cardItem(event.target); if (item) selectItem(item.id); });
  list.addEventListener('input', (event) => {
    const item = cardItem(event.target);
    if (!item) return;
    if (event.target.matches('[data-text]')) { item.text = event.target.value; syncValues(); updateSoon(); }
    else if (event.target.matches('[data-slider]')) { state.active = item.id; setSize(item, Number(event.target.value)); redraw(); }
  });
  list.addEventListener('click', (event) => {
    const item = cardItem(event.target);
    if (!item) return;
    const button = event.target.closest('button');
    if (button?.matches('[data-remove]')) { removeName(item.id); return; }
    selectItem(item.id);
    if (button?.matches('[data-pick]')) openFonts(item.id);
    else if (button?.matches('[data-nudge]')) { setSize(item, item.height * (button.dataset.nudge > 0 ? 1.06 : 0.94)); redraw(); }
  });
  list.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.matches('[data-text]')) event.target.blur(); });
  // Shrink the preview while the keyboard is up. Restore it only after the next tap has
  // landed, otherwise the layout shifts under the finger and the tap is lost.
  const isField = (node) => Boolean(node?.matches?.('input[type="text"], input[type="number"]'));
  let typingTimer = 0;
  document.addEventListener('focusin', (event) => {
    if (!isField(event.target) || !window.matchMedia('(pointer: coarse)').matches) return;
    window.clearTimeout(typingTimer);
    document.body.classList.add('typing');
  });
  document.addEventListener('focusout', () => {
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => { if (!isField(document.activeElement)) document.body.classList.remove('typing'); }, 350);
  });
  $('#add-name').addEventListener('click', () => { if (state.items.length < SHARE_MAX_ITEMS) addName(); });

  $('#color-pairs').addEventListener('click', (event) => {
    const pair = event.target.closest('.pair');
    if (!pair) return;
    state.plateColor = pair.dataset.plate;
    setColor('textColor', pair.dataset.ink);
  });
  $('#shape-chips').addEventListener('click', (event) => { const button = event.target.closest('[data-shape]'); if (button) setShape(button.dataset.shape); });
  $('#advanced-picker').addEventListener('click', (event) => { const chip = event.target.closest('[data-choose]'); if (chip) selectItem(chip.dataset.choose); });
  $('#advanced-fields').addEventListener('change', (event) => {
    const item = getItem(state.active);
    const prop = event.target.dataset.adv;
    if (!item || !prop) return;
    if (prop === 'kerning') item.kerning = event.target.checked;
    else item.fontWeight = Number(event.target.value);
    update();
  });

  const svg = $('#design-canvas');
  svg.addEventListener('pointerdown', pointerDown);
  svg.addEventListener('pointermove', pointerMove);
  svg.addEventListener('pointerup', pointerUp);
  svg.addEventListener('pointercancel', pointerUp);
  svg.addEventListener('keydown', canvasKey);
  bind3d();
  new ResizeObserver(() => { drawCanvas(); draw3d(); }).observe($('.canvas-wrap'));
  new ResizeObserver(() => document.documentElement.style.setProperty('--stage-h', `${$('.stage').offsetHeight}px`)).observe($('.stage'));

  $('#share-design').addEventListener('click', copyShareLink);
  $('#export-stl').addEventListener('click', exportStl);
  $('#export-svg').addEventListener('click', exportSvg);
  $('#start-over').addEventListener('click', () => {
    if (!window.confirm('Start over? Your current names and settings will be replaced.')) return;
    state = DEFAULTS(); nextId = 3;
    renderAll(); selectTab('names'); update();
  });
  window.addEventListener('pagehide', save);

  $('#font-search').addEventListener('input', renderFonts);
  $('#font-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-category]');
    if (!chip) return;
    category = chip.dataset.category;
    $('#font-search').value = '';
    renderFonts();
  });
  $('#font-grid').addEventListener('click', (event) => {
    const card = event.target.closest('[data-family]');
    if (!card) return;
    const star = event.target.closest('.font-star');
    if (star) toggleFavorite(card.dataset.family, star);
    else pickFont(card.dataset.family);
  });
  $('#close-font-picker').addEventListener('click', () => $('#font-picker').close());
  $('#font-picker').addEventListener('click', (event) => { if (event.target === $('#font-picker')) $('#font-picker').close(); });
}
async function loadGoogleFonts() {
  const response = await fetch(FONT_API_URL);
  if (!response.ok) throw new Error(`Google Fonts returned ${response.status}.`);
  const data = await response.json();
  if (!Array.isArray(data.items)) throw new Error('The Google Fonts list was not available.');
  fontList = data.items;
  fontList.forEach((font) => fontMap.set(font.family, font));
}
async function init() {
  const [message, isError] = await restoreDesign();
  buildShapeChips();
  buildColors();
  bindEvents();
  renderAll();
  try {
    await loadGoogleFonts();
    state.items.forEach((item) => { item.fontWeight = closestWeight(getFontWeights(fontMap.get(item.fontFamily)), item.fontWeight); });
    renderAdvanced();
    await update();
    if (message) toast(message, isError);
  } catch (error) {
    $('#canvas-loading').textContent = 'Fonts did not load. Check your connection and reload the page.';
    toast(error.message || String(error), true);
  }
}
init();
