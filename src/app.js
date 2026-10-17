// UI. The only DOM user. All compute is in the worker (src/worker.js ->
// src/pipeline.js); this file loads images, gathers settings, draws views and
// writes the downloads.

import { DEFAULTS, OPTIMAL_WARN, planFit, withDefaults } from './pipeline.js';
import { pieceMapSVGs, mappingCSV, freeformSVGs, freeformCSV, twoSidedCSV, cutSheetSVG } from './core/svg.js';
import { buildCutSheet, buildBackSheet } from './core/cutsheet.js';
import { cutSheetDXF } from './core/dxf.js';
import { freeformSizes } from './freeform.js';
import * as FV from './app/freeview.js';
import { placementCost, fineTune, Occupancy, renderPiece, errorOf, pieceAtSource, pieceAtTarget } from './manual.js';
import { generateSample } from './app/samples.js';
import { schedule as animSchedule, drawFrame, twoSidedSchedule, backSprites, drawTwoSidedFrame } from './app/animate.js';
import { allowedTurns } from './core/turn.js';
import { maskSet, frameSides, tabbedCuts } from './core/tabs.js';

const $ = (id) => document.getElementById(id);
const MAX_IN = 1600;          // longest side an input is reduced to on load
const ANIM_SECONDS = 5;

const SAMPLES = [
  ['monalisa', 'Mona Lisa', 'assets/monalisa.jpg'],
  ['starry', 'Starry Night', 'assets/starryNight.jpg'],
  ['rhino', 'Rhino', 'assets/rhino.jpg'],
  ['sphere', 'Sphere', null],
  ['rings', 'Rings', null],
  ['ramp', 'Hue ramp', null],
];

const state = {
  images: { source: null, target: null }, // {name, canvas, data: ImageData}
  settings: withDefaults({}),
  view: 'result',
  out: null,
  canvases: null,                          // {source, target, result, recolored}
  anim: { t: 0, playing: false, start: null, raf: 0, last: 0 },
  turned: null,                            // {key, canvas}: the source turned for the Source view
  sprites: null,                           // freeform: one canvas per piece, for the animation
  edit: { sel: -1, occ: null, img: null, drag: null, edited: false, tuning: false },   // freeform, by hand
  layout: null,                            // last drawn view geometry, for pointer mapping
};
window.cc = state; // for poking at from the console / a test driver

// ---------- images ----------

function canvasFrom(img, w, h) {
  const s = Math.min(1, MAX_IN / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

function setImage(slot, name, canvas) {
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  state.images[slot] = { name, canvas, data };
  if (slot === 'source') resetCrop(false);
  showSlot(slot);
  updateNotes();
  scheduleRun(0);
}

function loadURL(slot, name, url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { setImage(slot, name, canvasFrom(img, img.naturalWidth, img.naturalHeight)); resolve(true); };
    img.onerror = () => { setStatus(`could not load ${name}`, 'bad'); resolve(false); };
    img.src = url;
  });
}

function loadSample(slot, id) {
  const s = SAMPLES.find((x) => x[0] === id);
  if (!s) return Promise.resolve(false);
  if (s[2]) return loadURL(slot, s[1], s[2]);
  const g = generateSample(id).color;
  const c = document.createElement('canvas');
  c.width = g.width; c.height = g.height;
  c.getContext('2d').putImageData(new ImageData(g.data, g.width, g.height), 0, 0);
  setImage(slot, s[1], c);
  return Promise.resolve(true);
}

function loadFile(slot, file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  loadURL(slot, file.name, url).then(() => URL.revokeObjectURL(url));
}

function showSlot(slot) {
  const im = state.images[slot];
  const drop = document.querySelector(`.drop[data-slot=${slot}]`);
  const name = document.querySelector(`[data-name=${slot}]`);
  if (!im) { drop.textContent = 'Drop or click'; name.textContent = ''; return; }
  const t = document.createElement('canvas');
  const s = Math.min(1, 160 / Math.max(im.canvas.width, im.canvas.height));
  t.width = Math.round(im.canvas.width * s); t.height = Math.round(im.canvas.height * s);
  t.getContext('2d').drawImage(im.canvas, 0, 0, t.width, t.height);
  const img = document.createElement('img');
  img.src = t.toDataURL();
  drop.replaceChildren(img);
  name.textContent = `${im.name} · ${im.canvas.width}×${im.canvas.height}`;
  name.title = im.name;
}

let pickSlot = 'source';
for (const drop of document.querySelectorAll('.drop')) {
  const slot = drop.dataset.slot;
  drop.addEventListener('click', () => { pickSlot = slot; $('file').click(); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    loadFile(slot, e.dataTransfer.files[0]);
  });
}
$('file').addEventListener('change', (e) => { loadFile(pickSlot, e.target.files[0]); e.target.value = ''; });

for (const sel of document.querySelectorAll('select[data-sample]')) {
  sel.innerHTML = '<option value="">Sample…</option>' + SAMPLES.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
  sel.addEventListener('change', () => { if (sel.value) loadSample(sel.dataset.sample, sel.value); sel.value = ''; });
}

$('swap').addEventListener('click', () => {
  const { source, target } = state.images;
  if (!source || !target) return;
  state.images = { source: target, target: source };
  resetCrop(false);
  showSlot('source'); showSlot('target');
  updateNotes();
  scheduleRun(0);
});

// ---------- settings ----------

function bindRange(id, fmt, apply) {
  const el = $(id), val = $(`${id}Val`);
  const upd = () => { if (val) val.textContent = fmt(+el.value); apply(+el.value); updateNotes(); scheduleRun(); };
  el.addEventListener('input', upd);
  if (val) val.textContent = fmt(+el.value);
}
const S = state.settings;
bindRange('cols', (v) => v, (v) => { S.cols = v; });
bindRange('rows', (v) => v, (v) => { S.rows = v; });
bindRange('k', (v) => v, (v) => { S.k = v; });
bindRange('zoom', (v) => v.toFixed(2), (v) => { S.crop.zoom = v; render(); });

$('square').addEventListener('change', (e) => {
  S.square = e.target.checked;
  $('rowsRow').hidden = S.square;
  if (!S.square) {
    // start the free rows where the square grid had them
    const p = plan();
    if (p) { S.rows = p.g.rows; $('rows').value = S.rows; $('rowsVal').textContent = S.rows; }
  }
  updateNotes(); scheduleRun();
});
$('outWidth').addEventListener('change', (e) => { S.outWidth = +e.target.value; updateNotes(); scheduleRun(); });
$('autoRotate').addEventListener('change', (e) => { S.autoRotate = e.target.checked; resetCrop(false); updateNotes(); scheduleRun(); });
$('resetCrop').addEventListener('click', () => resetCrop(true));
$('compare').addEventListener('change', (e) => { S.compare = e.target.value; scheduleRun(); });
$('rotation').addEventListener('change', (e) => { S.rotation = e.target.value; updateNotes(); scheduleRun(0); });
const CM_NOTES = {
  meanstd: 'Mean & spread: each channel shifted and scaled to the target\'s average and contrast.',
  hist: 'Histogram: each channel remapped so its distribution of values matches the target\'s.',
  mkl: 'Covariance: matches the average and how the channels vary together, so color casts carry over whole instead of channel by channel.',
  palette: 'Palette: 8 main colors of each image are paired up, and every pixel is rebuilt from the target\'s palette.',
};
function updateColorMatch() {
  const cm = S.colorMatch;
  // palette needs color: with lightness only it is unavailable
  const palOpt = $('cmMode').querySelector('option[value=palette]');
  palOpt.disabled = cm.lightnessOnly;
  if (cm.lightnessOnly && cm.mode === 'palette') { cm.mode = 'hist'; $('cmMode').value = 'hist'; }
  $('cmOptions').hidden = cm.mode === 'off';
  $('cmSpaceRow').hidden = cm.lightnessOnly;
  $('cmNote').textContent = cm.mode === 'off' ? '' : (cm.lightnessOnly
    ? 'Lightness only: just the tones are matched (Lab L); each piece keeps its own colors.'
      + (cm.mode === 'mkl' ? ' In one channel, covariance is the same as mean & spread.' : '')
    : CM_NOTES[cm.mode]);
}
$('cmMode').addEventListener('change', (e) => { S.colorMatch.mode = e.target.value; updateColorMatch(); scheduleRun(); });
$('cmSpace').addEventListener('change', (e) => { S.colorMatch.space = e.target.value; scheduleRun(); });
$('cmLightness').addEventListener('change', (e) => { S.colorMatch.lightnessOnly = e.target.checked; updateColorMatch(); scheduleRun(); });
$('cmStrength').addEventListener('input', (e) => {
  S.colorMatch.strength = +e.target.value / 100;
  $('cmStrengthVal').textContent = `${e.target.value}%`;
  scheduleRun();
});
updateColorMatch();
$('sameImage').addEventListener('change', (e) => {
  S.sameImage = e.target.checked;
  $('slotTarget').classList.toggle('off', S.sameImage);
  $('swap').disabled = S.sameImage;
  resetCrop(false); updateNotes(); scheduleRun(0);
});
for (const b of $('methodSeg').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    S.method = b.dataset.method;
    for (const o of $('methodSeg').querySelectorAll('button')) o.setAttribute('aria-pressed', String(o === b));
    showGreedyStart();
    updateNotes(); scheduleRun(0);
  });
}

// ---------- greedy's starting point ----------

let pickingCenter = false;
// greedy in the grid modes, and always in freeform (it places pieces outward from the point too)
const greedyShown = () => (S.method === 'greedy' && (S.layout === 'grid' || S.layout === 'quadtree')) || S.layout === 'freeform';
function showGreedyStart() {
  $('greedyStart').hidden = !greedyShown();
  if (!greedyShown()) pickCenter(false);
}
function setCenter(x, y) {
  S.greedyCenter = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  $('gcX').value = Math.round(100 * S.greedyCenter.x); $('gcY').value = Math.round(100 * S.greedyCenter.y);
  render(); scheduleRun(0);
}
function pickCenter(on) {
  pickingCenter = on;
  $('gcPick').textContent = on ? 'Click the target or result…' : 'Pick on the target';
  $('view').style.cursor = on ? 'crosshair' : '';
  if (on && state.view !== 'target' && state.view !== 'result') setView('target');
}
for (const id of ['gcX', 'gcY']) {
  $(id).addEventListener('change', () => setCenter((+$('gcX').value || 0) / 100, (+$('gcY').value || 0) / 100));
}
$('gcPick').addEventListener('click', () => pickCenter(!pickingCenter));
$('gcMiddle').addEventListener('click', () => { pickCenter(false); setCenter(0.5, 0.5); });
$('view').addEventListener('pointerdown', (e) => {
  if (!pickingCenter || !state.out || !greedyShown() || (state.view !== 'target' && state.view !== 'result')) return;
  const r = $('view').getBoundingClientRect(), s = state.layout.scale, g = state.out.grid;
  const x = (e.clientX - r.left) / s, y = (e.clientY - r.top) / s;
  if (x < 0 || y < 0 || x > g.W || y > g.H) return;
  pickCenter(false);
  setCenter(x / g.W, y / g.H);
});

const isFree = () => S.layout === 'freeform';
const isQuad = () => S.layout === 'quadtree';
const isTwo = () => S.layout === 'twosided';
$('tabStyle').addEventListener('change', (e) => {
  S.tabs.style = e.target.value;
  $('tabSizeRow').hidden = $('tabNote').hidden = S.tabs.style === 'off';
  scheduleRun(0);
});
bindRange('tabSize', (v) => v.toFixed(2), (v) => { S.tabs.size = v; });
bindRange('tsBalance', (v) => (v === 50 ? 'even' : v < 50 ? `A′ ${100 - v}%` : `B′ ${v}%`), (v) => { S.twoSided.balance = v / 100; });
bindRange('qCols', (v) => v, (v) => { S.quad.cols = v; });
bindRange('qLevels', (v) => v, (v) => { S.quad.levels = v; });
bindRange('qPieces', (v) => v, (v) => { S.quad.pieces = v; });
const FF = S.freeform;
$('ffPieces').addEventListener('change', (e) => {
  // typed: kept to a whole number from 2 to 1000
  FF.pieces = Math.max(2, Math.min(1000, Math.round(+e.target.value) || FF.pieces));
  e.target.value = FF.pieces;
  updateNotes(); scheduleRun();
});
bindRange('ffFollow', (v) => `${v}%`, (v) => { FF.follow = v / 100; });
bindRange('ffSmooth', (v) => v.toFixed(2), (v) => { FF.smooth = v; });
bindRange('ffScale', (v) => `${v.toFixed(1)}×`, (v) => { FF.sourceScale = v; });   // × the result's area
$('ffAngle').addEventListener('change', (e) => {
  FF.angleStep = Math.max(0, Math.min(180, +e.target.value || 0)); e.target.value = FF.angleStep; updateNotes(); scheduleRun();
});
$('kerf').addEventListener('change', (e) => {
  S.kerf = Math.max(0, +e.target.value || 0); e.target.value = S.kerf; updateNotes();
  if (isFree()) scheduleRun();   // only freeform placement depends on it; the grid sheets use it at export
});
$('labels').addEventListener('change', (e) => { S.labels = e.target.checked; });
$('ffSearch').addEventListener('change', (e) => { FF.searchWidth = +e.target.value; updateNotes(); scheduleRun(); });
$('ffMinWidth').addEventListener('change', (e) => {
  FF.minWidth = Math.max(0, +e.target.value || 0); e.target.value = FF.minWidth; scheduleRun();
});
$('ffRefine').addEventListener('change', (e) => { FF.refine = +e.target.value; scheduleRun(); });
$('printMm').addEventListener('change', (e) => {
  S.printMm = Math.max(20, +e.target.value || 200);
  if (isFree()) { updateNotes(); if (S.kerf > 0) scheduleRun(); }
});

/** Shows the controls that apply to the current layout. */
function applyLayout() {
  const free = isFree();
  for (const b of $('layoutSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.layout === S.layout));
  $('gridGroup').hidden = S.layout !== 'grid' && !isTwo(); $('quadGroup').hidden = !isQuad(); $('freeGroup').hidden = !free;
  $('twoGroup').hidden = !isTwo();
  $('methodRow').hidden = free || isTwo();            // a two-sided pairing is always solved exactly
  showGreedyStart();
  // views: A, B, A', B' in two-sided mode
  const lbl = isTwo() ? { source: 'A', target: 'B', result: 'A′' } : { source: 'Source', target: 'Target', result: 'Result' };
  for (const [v, t] of Object.entries(lbl)) document.querySelector(`#viewSeg [data-view=${v}]`).textContent = t;
  document.querySelector('#viewSeg [data-view=bprime]').hidden = !isTwo();
  if (!isTwo() && state.view === 'bprime') setView('result');
  $('exportBpPng').hidden = !isTwo(); $('exportBackSvg').hidden = !isTwo();
  $('cropSection').hidden = free;
  for (const id of ['methodRow', 'kRow', 'rotationRow', 'methodNote', 'rotationNote']) $(id).hidden = free;
  const noSame = free || isTwo();
  $('sameImageRow').hidden = noSame;
  $('slotTarget').classList.toggle('off', S.sameImage && !noSame);
  $('swap').disabled = S.sameImage && !noSame;
  $('showGridLabel').textContent = free ? 'Outlines' : 'Grid';
  $('statMovedLabel').textContent = free ? 'source used' : 'moved';
  $('view').classList.toggle('drag', state.view === 'source' && !free);
  $('hint').textContent = (free ? FREE_HINTS : isTwo() ? TWO_HINTS : HINTS)[state.view] || '';
}
for (const b of $('layoutSeg').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    S.layout = b.dataset.layout;
    state.out = null; state.canvases = null; state.sprites = null;
    applyLayout(); updateNotes(); render(); scheduleRun(0);
  });
}

function resetCrop(run = true) {
  S.crop = { ...DEFAULTS.crop };
  $('zoom').value = 1; $('zoomVal').textContent = '1.00';
  render();
  if (run) scheduleRun(0);
}

/** The grid and fit the next run will use, from the images loaded now. */
function plan() {
  const { source, target } = state.images;
  if (isFree() || !source || (!target && !S.sameImage)) return null;
  const t = S.sameImage ? source.canvas : target.canvas;
  return planFit(source.canvas.width, source.canvas.height, t.width, t.height, S);
}

function updateNotes() {
  if (isFree()) { freeNotes(); return; }
  const p = plan();
  if (!p) { $('gridNote').textContent = ''; $('methodNote').textContent = ''; $('rotationNote').textContent = ''; return; }
  const g = p.g;
  if (g.quad) {
    const max = g.n * 4 ** S.quad.levels, n = Math.min(max, Math.max(g.n, S.quad.pieces));
    $('gridNote').textContent = `Base ${g.cols} × ${g.rows} squares of ${g.tw} px, down to ${g.tw >> S.quad.levels} px: ` +
      `${g.n} to ${max} pieces, about ${n} asked; result ${g.W} × ${g.H} px.`;
    g.n = n;
  } else {
    $('gridNote').textContent = `${g.cols} × ${g.rows} = ${g.n} pieces, each ${g.tw} × ${g.th} px; result ${g.W} × ${g.H} px.`;
  }
  const rn = $('rotationNote');
  const { turns, limited } = allowedTurns(S.rotation, g.tw, g.th);
  rn.textContent = limited ? 'The pieces are not square, so a quarter turn would change their shape: they turn by half turns only.'
    : turns.length > 1 ? `Each piece may be turned (${turns.map((q) => `${90 * q}°`).join(', ')}) to fit its slot better. On the layout sheet, each number is drawn turned with its piece.`
      : '';
  rn.className = limited ? 'note warn' : 'note';
  const mn = $('methodNote');
  if (S.method === 'optimal' && g.n > OPTIMAL_WARN) {
    mn.textContent = `Optimal with ${g.n} pieces can take many seconds (the work grows as n³: about 9 s at 2,900). Greedy is far faster.`;
    mn.className = 'note warn';
  } else {
    mn.textContent = S.method === 'optimal'
      ? 'Optimal: the arrangement with the least total difference, over all pieces at once.'
      : 'Greedy: fills slots from the middle out, each with the best piece left. Fast; weaker toward the edges.';
    mn.className = 'note';
  }
}

function freeNotes() {
  const { source, target } = state.images;
  if (!source || !target) { $('gridNote').textContent = ''; return; }
  const z = freeformSizes(target.canvas.width, target.canvas.height, source.canvas.width, source.canvas.height, S);
  const each = Math.sqrt((z.W * z.H) / FF.pieces);
  const mm = S.printMm / z.W;
  const lowRes = Math.max(z.SW / source.canvas.width, z.SH / source.canvas.height);
  $('gridNote').textContent = `About ${FF.pieces} pieces of ~${Math.round(each)} px (${(each * mm).toFixed(1)} mm); ` +
    `result ${z.W} × ${z.H} px (${S.printMm} mm wide); source ${z.SW} × ${z.SH} px, printed ${Math.round(z.SW * mm)} mm wide.` +
    (S.kerf > 0 ? ` Kerf ${(S.kerf / mm).toFixed(1)} px.` : '') +
    (lowRes > 1.5 ? ` The source image is ${lowRes.toFixed(1)}× enlarged at this size: it will look soft.` : '');
}

// ---------- worker ----------

let worker = null, busy = false, jobId = 0, timer = 0;

function makeWorker() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (ev) => {
    const m = ev.data;
    if (m.jobId !== jobId) return;
    if (m.type === 'progress') setStatus(`working: ${m.stage}…`);
    else if (m.type === 'error') { busy = false; setStatus(`error: ${m.message}`, 'bad'); console.error(m.stack); }
    else if (m.type === 'done') { busy = false; onDone(m); }
  };
  w.onerror = (e) => { busy = false; setStatus(`worker error: ${e.message}`, 'bad'); };
  return w;
}

function scheduleRun(delay = 200) {
  clearTimeout(timer);
  timer = setTimeout(run, delay);
}

function run() {
  const { source, target } = state.images;
  const same = S.sameImage && !isFree() && !isTwo();
  if (!source || (!target && !same)) return;
  // a long optimal run cannot be interrupted from inside: replace the worker
  if (busy && worker) { worker.terminate(); worker = null; }
  if (!worker) worker = makeWorker();
  busy = true;
  setStatus('working…');
  worker.postMessage({
    type: 'run', jobId: ++jobId, source: source.data,
    target: same ? null : target.data, settings: JSON.parse(JSON.stringify(S)),
  });
}

function toCanvas(rgba) {
  const c = document.createElement('canvas');
  c.width = rgba.width; c.height = rgba.height;
  c.getContext('2d').putImageData(new ImageData(rgba.data, rgba.width, rgba.height), 0, 0);
  return c;
}

function onDone(out) {
  if (out.mode !== S.layout) return;   // finished just after the layout was switched
  state.out = out;
  state.canvases = {
    source: toCanvas(out.images.source),
    target: toCanvas(out.images.target),
    result: toCanvas(out.images.result),
    recolored: out.images.recolored ? toCanvas(out.images.recolored) : null,
    bprime: out.images.bprime ? toCanvas(out.images.bprime) : null,
  };
  if (out.mode === 'freeform') state.sprites = FV.buildSprites(out, state.canvases.result);
  else {
    if (out.mode === 'twosided') {
      state.anim.start = twoSidedSchedule(out);
      const g = out.grid;
      state.sprites = backSprites(out, state.canvases.result,
        tabsOn(out) ? maskSet(out.settings.tabs.style, g, out.settings.tabs.size) : null, (id) => frameSides(id, g));
    } else {
      state.anim.start = animSchedule(out);
      state.sprites = out.mode === 'grid' && tabsOn(out) ? tabSprites(out, state.canvases.source) : null;
    }
  }
  const recBtn = document.querySelector('#viewSeg [data-view=recolored]');
  recBtn.hidden = !out.images.recolored;
  if (recBtn.hidden && state.view === 'recolored') setView('result');
  const g = out.grid, st = out.stats;
  $('statErr').textContent = `${st.meanError.toFixed(1)} ${st.errorUnit}`;
  if (out.mode === 'freeform') {
    $('statPieces').textContent = `${st.placed} / ${g.n} pieces placed`;
    $('statPieces').className = st.placed < g.n ? 'warn' : '';
    $('statMoved').textContent = `${Math.round(100 * st.sourceUsed)}%`;
    $('statTurnedWrap').hidden = st.angles < 2;
  } else if (out.mode === 'twosided') {
    $('statPieces').textContent = `${g.n} two-sided pieces`;
    $('statPieces').className = '';
    $('statErr').textContent = `A′ ${st.errorA.toFixed(1)} · B′ ${st.errorB.toFixed(1)} ${st.errorUnit}`;
    $('statMoved').textContent = `${st.moved} / ${g.n}`;
    $('statTurnedWrap').hidden = st.turns.length < 2;
  } else if (out.mode === 'quadtree') {
    $('statPieces').textContent = `${g.n} pieces in ${out.classes.length} sizes`;
    $('statPieces').className = '';
    $('statMoved').textContent = `${st.moved} / ${g.n}`;
    $('statTurnedWrap').hidden = st.turns.length < 2;
  } else {
    $('statPieces').textContent = `${g.cols} × ${g.rows} = ${g.n} pieces`;
    $('statPieces').className = '';
    $('statMoved').textContent = `${st.moved} / ${g.n}`;
    $('statTurnedWrap').hidden = st.turns.length < 2;
  }
  $('statTurned').textContent = `${st.turned} / ${g.n}`;
  $('statTime').textContent = `${(out.timing.total / 1000).toFixed(2)} s`;
  $('fitNote').textContent = out.notes.join(' ');
  if (out.mode === 'freeform' && $('ffManual').checked) startEditing();
  render();
  setStatus('ready');
}

const tabsOn = (out) => out && out.settings && out.settings.tabs && out.settings.tabs.style !== 'off' &&
  (out.mode === 'grid' || out.mode === 'twosided');

/** Grid with tabs: each piece as its own shape, cut from the source, for the animation. */
function tabSprites(out, srcCanvas) {
  const g = out.grid, masks = maskSet(out.settings.tabs.style, g, out.settings.tabs.size);
  const src = srcCanvas.getContext('2d').getImageData(0, 0, g.W, g.H).data;
  return out.pieces.map((p) => {
    const m = masks.get(frameSides(p.id, g)), c = document.createElement('canvas');
    c.width = masks.W2; c.height = masks.H2;
    const img = new ImageData(masks.W2, masks.H2);
    for (let y = 0; y < masks.H2; y++) for (let x = 0; x < masks.W2; x++) {
      if (!m[y * masks.W2 + x]) continue;
      const sx = p.src.x + x - masks.M, sy = p.src.y + y - masks.M, s = 4 * (sy * g.W + sx), d = 4 * (y * masks.W2 + x);
      img.data[d] = src[s]; img.data[d + 1] = src[s + 1]; img.data[d + 2] = src[s + 2]; img.data[d + 3] = 255;
    }
    c.getContext('2d').putImageData(img, 0, 0);
    return { canvas: c, M: masks.M };
  });
}

function setStatus(msg, cls = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = cls;
}

// ---------- views ----------

const HINTS = {
  source: 'Drag to move the crop · scroll to zoom',
  target: 'The target, resampled onto the grid',
  result: 'The source\'s pieces, rearranged',
  compare: 'Source crop · target · result',
  animate: 'Every piece flies from where it was cut to where it goes',
  recolored: 'The recolored copy used for matching (not in the result)',
};

const TWO_HINTS = {
  source: 'A: the fronts, as printed (drag to move the crop)',
  target: 'B: the backs, once the pieces are rearranged',
  result: 'A′: the backs, as printed (turn the A puzzle over)',
  bprime: 'B′: the fronts, once the B puzzle is turned over',
  compare: 'A · A′ (top), B · B′ (bottom)',
  animate: 'A, turned over to A′, rearranged into B, turned over to B′',
  recolored: 'A recolored toward B, for matching',
};

const FREE_HINTS = {
  source: 'Where each piece is cut from the source',
  target: 'The target, split into pieces',
  result: 'The pieces cut from the source, in place',
  compare: 'Source · target · result',
  animate: 'Each piece lifts out of the source, turns, and flies into place',
  recolored: 'The recolored copy used for matching (not in the result)',
};

function setView(v) {
  state.view = v;
  for (const b of $('viewSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.view === v));
  $('animControls').hidden = v !== 'animate';
  $('hint').textContent = (isFree() ? FREE_HINTS : isTwo() ? TWO_HINTS : HINTS)[v] || '';
  $('view').classList.toggle('drag', v === 'source' && !isFree());
  // pieces moved by hand: the animation's pieces come from the result as it is now
  if (v === 'animate' && state.out && state.out.mode === 'freeform' && state.edit.edited) {
    state.sprites = FV.buildSprites(state.out, state.canvases.result);
  }
  if (v === 'animate') { state.anim.t = 0; play(true); } else play(false);
  render();
}
for (const b of $('viewSeg').querySelectorAll('button')) b.addEventListener('click', () => setView(b.dataset.view));
$('showGrid').addEventListener('change', render);
$('showNumbers').addEventListener('change', render);

/** Sizes the canvas for a logical w x h drawing and returns a context in logical units. */
function prepare(w, h) {
  const stage = $('stage');
  const aw = Math.max(50, stage.clientWidth - 28), ah = Math.max(50, stage.clientHeight - 28);
  const scale = Math.min(aw / w, ah / h, 4);
  const dpr = window.devicePixelRatio || 1;
  const c = $('view');
  const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
  c.style.width = `${cw}px`; c.style.height = `${ch}px`;
  c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  state.layout = { scale, w, h };
  return ctx;
}

/** Tab curves (and the frame) over a g.W x g.H region; `mirror` for a view from behind. */
function drawTabCuts(ctx, g, tabs, mirror, ox = 0, oy = 0, sx = 1, sy = 1) {
  const s = state.layout.scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, g.W * sx, g.H * sy);
  for (const l of tabbedCuts(tabs.style, g, tabs.size, mirror)) {
    l.xs.forEach((x, i) => { const X = ox + x * sx, Y = oy + l.ys[i] * sy; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000c'; ctx.lineWidth = 2 / s; ctx.stroke();
  ctx.strokeStyle = '#fffc'; ctx.lineWidth = 1 / s; ctx.stroke();
  ctx.restore();
}

/** Grid lines over a g.W x g.H region at (ox, oy), scaled by sx, sy. */
function drawGrid(ctx, g, ox = 0, oy = 0, sx = 1, sy = 1) {
  const s = state.layout.scale;
  ctx.save();
  ctx.beginPath();
  for (let c = 0; c <= g.cols; c++) { ctx.moveTo(ox + c * g.tw * sx, oy); ctx.lineTo(ox + c * g.tw * sx, oy + g.H * sy); }
  for (let r = 0; r <= g.rows; r++) { ctx.moveTo(ox, oy + r * g.th * sy); ctx.lineTo(ox + g.W * sx, oy + r * g.th * sy); }
  ctx.strokeStyle = '#000c'; ctx.lineWidth = 2 / s; ctx.stroke();
  ctx.strokeStyle = '#fffc'; ctx.lineWidth = 1 / s; ctx.stroke();
  ctx.restore();
}

/**
 * Piece numbers at each piece's `where` ('src' or 'dst'), underlined so their
 * bottom shows. At 'dst' a turned piece's number turns with it, as on the
 * layout sheet. Skipped when tiles are too small to read.
 */
function drawNumbers(ctx, g, pieces, where, ox = 0, oy = 0, sx = 1, sy = 1) {
  const s = state.layout.scale;
  const tile = Math.min(g.tw * sx, g.th * sy) * s;
  if (tile < 12) return;
  ctx.save();
  ctx.font = `600 ${(0.32 * tile) / s}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = (0.08 * tile) / s; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#000';
  ctx.lineJoin = 'round';
  const f = (0.32 * tile) / s;
  for (const p of pieces) {
    const o = p[where];
    ctx.save();
    ctx.translate(ox + (o.x + g.tw / 2) * sx, oy + (o.y + g.th / 2) * sy);
    if (where === 'dst' && p.rot && state.out.mode !== 'twosided') ctx.rotate((-Math.PI / 2) * p.rot);
    const half = 0.3 * f * String(p.label).length;
    ctx.strokeText(p.label, 0, 0);
    ctx.strokeRect(-half, 0.6 * f, 2 * half, 0.1 * f);
    ctx.fillText(p.label, 0, 0);
    ctx.fillRect(-half, 0.6 * f, 2 * half, 0.1 * f);
    ctx.restore();
  }
  ctx.restore();
}

/** Quadtree: each piece's square at `where` ('src' or 'dst'), mapped by (ox, oy, sx, sy). */
function drawSquares(ctx, pieces, where, ox = 0, oy = 0, sx = 1, sy = 1) {
  const s = state.layout.scale;
  ctx.save();
  ctx.beginPath();
  for (const p of pieces) ctx.rect(ox + p[where].x * sx, oy + p[where].y * sy, p.w * sx, p.h * sy);
  ctx.strokeStyle = '#000c'; ctx.lineWidth = 2 / s; ctx.stroke();
  ctx.strokeStyle = '#fffc'; ctx.lineWidth = 1 / s; ctx.stroke();
  ctx.restore();
}

/** Quadtree: numbers sized to each piece (skipped where too small to read), turned with it at 'dst'. */
function drawSquareNumbers(ctx, pieces, where, ox = 0, oy = 0, sx = 1, sy = 1) {
  const s = state.layout.scale;
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.strokeStyle = '#fff'; ctx.fillStyle = '#000';
  for (const p of pieces) {
    const tile = p.w * sx * s;
    if (tile < 12) continue;
    const f = (0.32 * tile) / s;
    ctx.font = `600 ${f}px system-ui, sans-serif`;
    ctx.lineWidth = 0.25 * f;
    ctx.save();
    ctx.translate(ox + (p[where].x + p.w / 2) * sx, oy + (p[where].y + p.h / 2) * sy);
    if (where === 'dst' && p.rot && state.out.mode !== 'twosided') ctx.rotate((-Math.PI / 2) * p.rot);
    const half = 0.3 * f * String(p.label).length;
    ctx.strokeText(p.label, 0, 0); ctx.strokeRect(-half, 0.6 * f, 2 * half, 0.1 * f);
    ctx.fillText(p.label, 0, 0); ctx.fillRect(-half, 0.6 * f, 2 * half, 0.1 * f);
    ctx.restore();
  }
  ctx.restore();
}

/** Grid lines or quadtree squares, and numbers, as the result in hand needs. */
function overlays(ctx, g, where, ox = 0, oy = 0, sx = 1, sy = 1, numbers = true) {
  const out = state.out;
  if (out && out.mode === 'quadtree') {
    if ($('showGrid').checked) drawSquares(ctx, out.pieces, where, ox, oy, sx, sy);
    if (numbers && $('showNumbers').checked) drawSquareNumbers(ctx, out.pieces, where, ox, oy, sx, sy);
    return;
  }
  if ($('showGrid').checked) {
    if (tabsOn(out)) drawTabCuts(ctx, g, out.settings.tabs, out.mode === 'twosided' && (where === 'aBack' || where === 'dst'), ox, oy, sx, sy);
    else drawGrid(ctx, g, ox, oy, sx, sy);
  }
  if (numbers && out && $('showNumbers').checked) drawNumbers(ctx, g, out.pieces, where, ox, oy, sx, sy);
}

/** The source turned as the fit says, cached. */
function turnedSource(fit) {
  const im = state.images.source;
  const key = `${im.name}|${im.canvas.width}|${im.canvas.height}|${fit.rotate}`;
  if (state.turned && state.turned.key === key && state.turned.img === im) return state.turned.canvas;
  let c = im.canvas;
  if (fit.rotate) {
    c = document.createElement('canvas');
    c.width = im.canvas.height; c.height = im.canvas.width;
    const ctx = c.getContext('2d');
    ctx.translate(0, c.height); ctx.rotate(-Math.PI / 2); // counter-clockwise, as the pipeline
    ctx.drawImage(im.canvas, 0, 0);
  }
  state.turned = { key, img: im, canvas: c };
  return c;
}

function drawSourceView() {
  const p = plan();
  if (!p) return;
  const { fit, g } = p;
  const ctx = prepare(fit.w, fit.h);
  ctx.drawImage(turnedSource(fit), 0, 0);
  const r = fit.rect;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, fit.w, fit.h);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = '#000a';
  ctx.fill('evenodd');
  ctx.strokeStyle = '#ababff'; ctx.lineWidth = 2 / state.layout.scale;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.restore();
  const sx = r.w / g.W, sy = r.h / g.H;
  if (state.out && sameGrid(g)) overlays(ctx, state.out.grid, 'src', r.x, r.y, sx, sy);
  else if ($('showGrid').checked && !g.quad) drawGrid(ctx, g, r.x, r.y, sx, sy);
}

const sameGrid = (g) => {
  const o = state.out && state.out.grid;
  if (!o || !!o.quad !== !!g.quad) return false;
  return o.cols === g.cols && o.rows === g.rows && (o.quad ? o.base === g.tw : o.tw === g.tw && o.th === g.th);
};

function drawCompare() {
  const { grid: g } = state.out, C = state.canvases;
  if (state.out.mode === 'twosided') {
    const gap = Math.round(Math.max(g.W, g.H) * 0.03);
    const ctx = prepare(2 * g.W + gap, 2 * g.H + gap);
    ctx.fillStyle = '#303030'; ctx.fillRect(0, 0, state.layout.w, state.layout.h);
    [[C.source, 'src'], [C.result, 'aBack'], [C.target, 'dst'], [C.bprime, 'bBack']].forEach(([c, where], i) => {
      const x = (i % 2) * (g.W + gap), y = Math.floor(i / 2) * (g.H + gap);
      ctx.drawImage(c, x, y);
      overlays(ctx, g, where, x, y);
    });
    return;
  }
  const gap = Math.round(Math.max(g.W, g.H) * 0.02);
  const stage = $('stage');
  const aw = stage.clientWidth - 28, ah = stage.clientHeight - 28;
  const horiz = Math.min(aw / (3 * g.W + 2 * gap), ah / g.H) >= Math.min(aw / g.W, ah / (3 * g.H + 2 * gap));
  const ctx = horiz ? prepare(3 * g.W + 2 * gap, g.H) : prepare(g.W, 3 * g.H + 2 * gap);
  ctx.fillStyle = '#303030';
  ctx.fillRect(0, 0, state.layout.w, state.layout.h);
  [C.source, C.target, C.result].forEach((c, i) => {
    const x = horiz ? i * (g.W + gap) : 0, y = horiz ? 0 : i * (g.H + gap);
    ctx.drawImage(c, x, y);
    overlays(ctx, g, i === 0 ? 'src' : 'dst', x, y, 1, 1, false);
  });
}

function renderFree() {
  const v = state.view, out = state.out, C = state.canvases;
  const showOut = $('showGrid').checked, showNum = $('showNumbers').checked;
  if (!out) {   // before a result: just the source
    if (v === 'source' && state.images.source) {
      const c = state.images.source.canvas;
      prepare(c.width, c.height).drawImage(c, 0, 0);
    }
    return;
  }
  const { W, H } = out.grid, { W: SW, H: SH } = out.source;
  if (v === 'source' || v === 'recolored') {
    const ctx = prepare(SW, SH);
    ctx.drawImage(v === 'recolored' && C.recolored ? C.recolored : C.source, 0, 0, SW, SH);
    FV.drawOutlines(ctx, out.pieces, 'cut', state.layout.scale, FV.toSource, '#ababff');
    editOverlay(ctx, out, 'src');
    if (showNum) FV.drawNumbers(ctx, out, 'src', state.layout.scale);
    return;
  }
  if (v === 'compare') {
    const stage = $('stage');
    const aw = stage.clientWidth - 28, ah = stage.clientHeight - 28;
    const gap = Math.round(0.03 * Math.max(W, H));
    // the arrangement that shows everything largest: all in a row, all in a column, the source
    // beside the target over the result, or the source above the target beside the result
    const layouts = [
      { w: SW + 2 * (W + gap), h: Math.max(SH, H), at: (k) => [SW + gap + k * (W + gap), 0] },
      { w: Math.max(SW, W), h: SH + 2 * (H + gap), at: (k) => [0, SH + gap + k * (H + gap)] },
      { w: SW + gap + W, h: Math.max(SH, 2 * H + gap), at: (k) => [SW + gap, k * (H + gap)] },
      { w: Math.max(SW, 2 * W + gap), h: SH + gap + H, at: (k) => [k * (W + gap), SH + gap] },
    ];
    const L = layouts.reduce((b, l) => (Math.min(aw / l.w, ah / l.h) > Math.min(aw / b.w, ah / b.h) ? l : b));
    const tw = L.w, th = L.h;
    const ctx = prepare(tw, th);
    ctx.fillStyle = '#303030'; ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(C.source, 0, 0);
    FV.drawOutlines(ctx, out.pieces, 'cut', state.layout.scale, FV.toSource, '#ababff');
    editOverlay(ctx, out, 'src');
    const at = L.at;
    // where each panel sits, for clicks and drags when editing by hand
    state.layout.panels = { source: [0, 0, SW, SH], target: [...at(0), W, H], result: [...at(1), W, H] };
    [C.target, C.result].forEach((c, k) => {
      const [x, y] = at(k);
      ctx.drawImage(c, x, y);
      ctx.save(); ctx.translate(x, y);
      if (showOut) FV.drawOutlines(ctx, out.pieces, 'outline', state.layout.scale);
      editOverlay(ctx, out, 'dst');
      ctx.restore();
    });
    return;
  }
  if (v === 'animate') {
    const stage = $('stage');
    const sc = FV.sceneLayout(out, stage.clientWidth - 28, stage.clientHeight - 28);
    const ctx = prepare(sc.w, sc.h);
    FV.drawFrame(ctx, out, sc, C, state.sprites, state.anim.t);
    $('animT').value = Math.round(state.anim.t * 1000);
    return;
  }
  const ctx = prepare(W, H);
  ctx.drawImage(v === 'target' ? C.target : C.result, 0, 0);
  if (showOut) FV.drawOutlines(ctx, out.pieces, 'outline', state.layout.scale);
  editOverlay(ctx, out, 'dst');
  if (showNum) FV.drawNumbers(ctx, out, 'dst', state.layout.scale);
}

// ---------- freeform, by hand ----------

const editing = () => isFree() && $('ffManual').checked && state.out && state.out.mode === 'freeform';

/** Clashing pieces in red, the selected one in yellow (on the source, or in place). */
function editOverlay(ctx, out, where) {
  if (!editing()) return;
  const E = state.edit, sc = state.layout.scale;
  const pick = (ids) => out.pieces.filter((p) => ids.includes(p.id) && (where === 'dst' || p.placed));
  const map = where === 'src' ? FV.toSource : null;
  const key = where === 'src' ? 'cut' : 'outline';
  if (E.occ) {
    const bad = E.occ.clashes();
    if (bad.length) FV.drawOutlines(ctx, pick(bad), key, sc / 1.6, map, '#ff4040');
  }
  if (E.sel >= 0) FV.drawOutlines(ctx, pick([E.sel]), key, sc / 2.2, map, '#ffd84a');
}

/** Ready to edit the result in hand: the used-source map and the result's pixels. */
function startEditing() {
  const out = state.out, E = state.edit;
  E.occ = new Occupancy(out);
  E.img = state.canvases.result.getContext('2d').getImageData(0, 0, out.grid.W, out.grid.H);
  E.sel = -1; E.edited = false;
  editStats();
}

/** A piece moved (or was placed or removed): redraw it, re-score it, recount. */
function pieceChanged(id) {
  const out = state.out, E = state.edit, p = out.pieces[id];
  renderPiece(out, E.img.data, out.images.source.data, p);
  const [x0, y0, x1, y1] = p.bbox;
  state.canvases.result.getContext('2d').putImageData(E.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  // one full turn at most, [0, 2 pi), as the automatic layout gives (the animation turns back the short way from it)
  p.theta = ((p.theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  E.occ.set(id);
  if (p.placed) {
    p.cost = placementCost(out.manual, p, p.u[0], p.u[1], p.theta);
    p.error = Number.isFinite(p.cost) ? errorOf(out.manual, p.cost) : NaN;   // off the source: no score (and it clashes)
    p.turnDeg = Math.round((((p.theta * 180) / Math.PI) % 360 + 360) % 360 * 1000) / 1000;
  }
  E.edited = true;
  editStats();
}

function editStats() {
  const out = state.out, E = state.edit, n = out.grid.n;
  const placed = out.pieces.filter((p) => p.placed);
  const clashes = E.occ ? E.occ.clashes().length : 0;
  $('statPieces').textContent = `${placed.length} / ${n} pieces placed` + (clashes ? ` · ${clashes} clashing` : '');
  $('statPieces').className = placed.length < n || clashes ? 'warn' : '';
  const scored = placed.filter((p) => Number.isFinite(p.error));
  $('statErr').textContent = `${(scored.reduce((a, p) => a + p.error, 0) / Math.max(1, scored.length)).toFixed(1)} ${out.stats.errorUnit}`;
  $('statTurned').textContent = `${placed.filter((p) => Math.abs(p.turnDeg) > 1e-6 && Math.abs(p.turnDeg - 360) > 1e-6).length} / ${n}`;
  $('ffTuneOne').disabled = !(E.sel >= 0 && out.pieces[E.sel].placed);
  out.stats.placed = placed.length;
}

function select(id) {
  state.edit.sel = id;
  editStats();
  render();
}

/** Client coordinates -> drawing coordinates of the view canvas (source or output pixels). */
function toView(e) {
  const r = $('view').getBoundingClientRect(), s = state.layout.scale;
  return [(e.clientX - r.left) / s, (e.clientY - r.top) / s];
}

/**
 * Where a pointer is, for editing: {panel: 'source' | 'target' | 'result', x, y}
 * in that panel's own pixels (source pixels, or output pixels), or null. In the
 * side-by-side view the panel comes from where it was drawn; the single views
 * (Source, Target, Result) do not edit.
 */
function editPoint(e) {
  const [x, y] = toView(e), v = state.view;
  if (v === 'compare') {
    for (const [panel, [px, py, w, h]] of Object.entries(state.layout.panels || {})) {
      if (x >= px && y >= py && x < px + w && y < py + h) return { panel, x: x - px, y: y - py };
    }
    return null;
  }
  // the single views are for looking only: pieces are edited in Side by side, with everything in view
  return null;
}

$('ffManual').addEventListener('change', (e) => {
  $('ffManualGroup').hidden = !e.target.checked;
  // editing needs the source and the target side by side
  if (e.target.checked && state.out && state.out.mode === 'freeform') { startEditing(); if (state.view !== 'compare') setView('compare'); }
  render();
});

$('view').addEventListener('pointerdown', (e) => {
  if (!editing()) return;
  const out = state.out, E = state.edit, at = editPoint(e);
  if (!at) return;
  const { x, y } = at;
  if (at.panel === 'source') {
    const id = pieceAtSource(out, x, y);
    if (id >= 0) {
      select(id);
      // drags are measured in the view's own pixels, which are source pixels in every view that shows the source
      const [vx, vy] = toView(e);
      E.drag = { id, x: vx, y: vy, u: [...out.pieces[id].u] };
      try { $('view').setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    } else if (E.sel >= 0 && !out.pieces[E.sel].placed) {
      const p = out.pieces[E.sel];
      p.placed = true; p.u = [x, y]; p.theta = 0;
      pieceChanged(p.id);
      render();
    }
  } else {
    const id = pieceAtTarget(out, x, y);
    if (id >= 0) select(id);
  }
});
let dragFrame = 0;
$('view').addEventListener('pointermove', (e) => {
  const E = state.edit;
  if (!editing() || !E.drag) return;
  const [x, y] = toView(e), p = state.out.pieces[E.drag.id];
  p.u = [E.drag.u[0] + x - E.drag.x, E.drag.u[1] + y - E.drag.y];
  if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = 0; pieceChanged(p.id); render(); });
});
const endEditDrag = () => { state.edit.drag = null; };
$('view').addEventListener('pointerup', endEditDrag);
$('view').addEventListener('pointercancel', endEditDrag);
$('view').addEventListener('wheel', (e) => {
  if (!editing()) return;
  const at = editPoint(e);
  if (!at || at.panel !== 'source') return;
  const out = state.out, { x, y } = at;
  const id = pieceAtSource(out, x, y);
  const target = id >= 0 ? id : state.edit.sel;
  if (target < 0 || !out.pieces[target].placed) return;
  e.preventDefault();
  if (id >= 0) state.edit.sel = id;
  const p = out.pieces[target];
  p.theta += (Math.sign(e.deltaY) * (e.shiftKey ? 0.4 : 2) * Math.PI) / 180;   // 2 degrees a notch, 0.4 with Shift
  pieceChanged(p.id);
  render();
}, { passive: false });
window.addEventListener('keydown', (e) => {
  // edits only where they can be seen: Side by side
  if (!editing() || state.view !== 'compare' || state.edit.sel < 0 || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const p = state.out.pieces[state.edit.sel], step = e.shiftKey ? 5 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  // the bracket keys by position (e.code): with Shift held, e.key is '{' or '}'
  const turn = { BracketLeft: -1, BracketRight: 1 }[e.code];
  if (p.placed && moves[e.key]) { p.u = [p.u[0] + moves[e.key][0], p.u[1] + moves[e.key][1]]; }
  else if (p.placed && turn) p.theta += (turn * (e.shiftKey ? 0.2 : 1) * Math.PI) / 180;
  else if (e.key === 'Delete' || e.key === 'Backspace') p.placed = false;
  else return;
  e.preventDefault();
  pieceChanged(p.id);
  render();
});

function tune(id) {
  const out = state.out, p = out.pieces[id], E = state.edit;
  if (!p.placed) return null;
  const free = (x, y, t) => E.occ.isFree(id, x, y, t);
  let r = fineTune(out.manual, p, free);
  // a piece that clashes where it is must move: look further out for a free spot, whatever it costs
  if (!r.moved && E.occ.clashes().includes(id)) {
    const before = r.before;
    for (const radius of [6, 12, 24]) {
      r = fineTune(out.manual, p, free, { radius, anyCost: true });
      if (r.moved) break;
    }
    r.cleared = r.moved;
    if (r.cleared) {
      // clear now: polish the new spot as any other
      p.u = [r.ux, r.uy]; p.theta = r.theta; pieceChanged(id);
      const polish = fineTune(out.manual, p, free);
      if (polish.moved) { p.u = [polish.ux, polish.uy]; p.theta = polish.theta; pieceChanged(id); }
      return { ...polish, before, cleared: true, moved: true };
    }
  }
  if (r.moved) { p.u = [r.ux, r.uy]; p.theta = r.theta; pieceChanged(id); }
  return r;
}
$('ffTuneOne').addEventListener('click', () => {
  if (!editing() || state.edit.sel < 0) return;
  const r = tune(state.edit.sel);
  render();
  const e = (c) => (Number.isFinite(c) ? errorOf(state.out.manual, c).toFixed(1) : '—');
  if (r) {
    setStatus(r.cleared ? `moved clear of the other pieces: difference ${e(r.before)} → ${e(r.cost)}`
      : r.moved ? `fine-tuned: difference ${e(r.before)} → ${e(r.cost)}`
        : state.edit.occ.clashes().includes(state.edit.sel) ? 'no free spot nearby: drag it somewhere clear' : 'already at its best nearby spot');
  }
});
$('ffTuneAll').addEventListener('click', () => {
  if (!editing() || state.edit.tuning) return;
  // one pass at a time, on the layout it started on: a new layout (a setting changed) stops it
  const out = state.out, ids = out.pieces.filter((p) => p.placed).map((p) => p.id);
  let k = 0, better = 0;
  state.edit.tuning = true;
  $('ffTuneAll').disabled = true;
  const done = (msg) => { state.edit.tuning = false; $('ffTuneAll').disabled = false; if (msg) setStatus(msg); };
  const step = () => {
    if (state.out !== out || !editing()) { done(); return; }
    for (let t = 0; t < 3 && k < ids.length; t++, k++) {
      const r = tune(ids[k]);
      if (r && r.moved) better++;
    }
    setStatus(`fine-tuning ${k}/${ids.length}…`);
    render();
    if (k < ids.length) setTimeout(step, 0); else done(`fine-tuned: ${better} of ${ids.length} pieces moved to a better spot`);
  };
  step();
});
$('ffClear').addEventListener('click', () => {
  if (!editing()) return;
  for (const p of state.out.pieces) { if (p.placed) { p.placed = false; pieceChanged(p.id); } }
  state.edit.sel = -1;
  editStats();
  render();
});

function render() {
  const v = state.view;
  if (isFree()) { renderFree(); return; }
  if (state.out && state.out.mode !== S.layout) return;
  if (v === 'source') { if (state.images.source) drawSourceView(); return; }
  if (!state.out) return;
  const { grid: g } = state.out, C = state.canvases;
  if (v === 'compare') { drawCompare(); return; }
  const ctx = prepare(g.W, g.H);
  if (v === 'animate') {
    if (state.out.mode === 'twosided') drawTwoSidedFrame(ctx, state.out, C, state.sprites, state.anim.start, state.anim.t);
    else drawFrame(ctx, state.out, state.anim.start, C.source, C.target, state.anim.t, state.sprites);
    $('animT').value = Math.round(state.anim.t * 1000);
    return;
  }
  const c = v === 'target' ? C.target : v === 'recolored' && C.recolored ? C.recolored : v === 'bprime' && C.bprime ? C.bprime : C.result;
  ctx.drawImage(c, 0, 0);
  const two = state.out.mode === 'twosided';
  overlays(ctx, g, v === 'recolored' ? 'src' : two ? { result: 'aBack', target: 'dst', bprime: 'bBack' }[v] || 'dst' : 'dst');
}

new ResizeObserver(() => render()).observe($('stage'));

// ---------- crop by pointer (Source view) ----------

let drag = null;
$('view').addEventListener('pointerdown', (e) => {
  if (state.view !== 'source' || !plan()) return;
  drag = { x: e.clientX, y: e.clientY, fit: plan().fit };
  try { $('view').setPointerCapture(e.pointerId); } catch { /* synthetic events have no live pointer */ }
});
$('view').addEventListener('pointermove', (e) => {
  if (!drag) return;
  const s = state.layout.scale, f = drag.fit;
  const x = Math.min(f.w - f.rect.w, Math.max(0, f.rect.x + (e.clientX - drag.x) / s));
  const y = Math.min(f.h - f.rect.h, Math.max(0, f.rect.y + (e.clientY - drag.y) / s));
  S.crop.cx = (x + f.rect.w / 2) / f.w;
  S.crop.cy = (y + f.rect.h / 2) / f.h;
  render();
});
const endDrag = () => { if (drag) { drag = null; scheduleRun(100); } };
$('view').addEventListener('pointerup', endDrag);
$('view').addEventListener('pointercancel', endDrag);
$('view').addEventListener('wheel', (e) => {
  if (state.view !== 'source' || !plan()) return;
  e.preventDefault();
  const f = plan().fit;
  // keep the crop's center where it is now (it may have been slid inside the edges)
  S.crop.cx = (f.rect.x + f.rect.w / 2) / f.w;
  S.crop.cy = (f.rect.y + f.rect.h / 2) / f.h;
  S.crop.zoom = Math.min(4, Math.max(1, S.crop.zoom * Math.exp(-e.deltaY * 0.0015)));
  $('zoom').value = S.crop.zoom; $('zoomVal').textContent = S.crop.zoom.toFixed(2);
  render();
  scheduleRun(250);
}, { passive: false });

// ---------- animation ----------

function play(on) {
  const a = state.anim;
  a.playing = on;
  $('animPlay').innerHTML = on ? '&#10074;&#10074; Pause' : '&#9654; Play';
  cancelAnimationFrame(a.raf);
  if (!on) return;
  if (a.t >= 1) a.t = 0;
  a.last = performance.now();
  const step = (now) => {
    // the two-sided story has five acts: give it longer
    const secs = state.out && state.out.mode === 'twosided' ? 9 : ANIM_SECONDS;
    a.t = Math.min(1, a.t + (now - a.last) / 1000 / secs);
    a.last = now;
    render();
    if (a.t < 1 && a.playing) a.raf = requestAnimationFrame(step);
    else play(false);
  };
  a.raf = requestAnimationFrame(step);
}
$('animPlay').addEventListener('click', () => play(!state.anim.playing));
$('animT').addEventListener('input', (e) => { play(false); state.anim.t = +e.target.value / 1000; render(); });

// ---------- downloads ----------

function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const baseName = () => {
  const n = (s) => (s ? s.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_') : 'image');
  return S.sameImage && !isFree() ? `${n(state.images.source)}_shuffled` : `${n(state.images.source)}_to_${n(state.images.target)}`;
};

$('exportPng').addEventListener('click', () => {
  if (!state.out) return;
  state.canvases.result.toBlob((b) => download(`${baseName()}.png`, b), 'image/png');
});
$('exportBpPng').addEventListener('click', () => {
  if (!state.out || !state.canvases.bprime) return;
  state.canvases.bprime.toBlob((b) => download(`${baseName()}_B_prime.png`, b), 'image/png');
});
$('exportBackSvg').addEventListener('click', () => {
  if (!state.out || state.out.mode !== 'twosided') return;
  const sheet = buildBackSheet(state.out, { widthMm: S.printMm, kerfMm: S.kerf });
  const svg = cutSheetSVG(sheet, state.canvases.result.toDataURL('image/png'), state.out.grid.W, state.out.grid.H)
    .replace('Source: cut along the red lines, engrave the numbers', 'Back print: print on the reverse, turning the page over left to right');
  download(`${baseName()}_back_print.svg`, new Blob([svg], { type: 'image/svg+xml' }));
});
$('exportCsv').addEventListener('click', () => {
  if (!state.out) return;
  const csv = state.out.mode === 'freeform' ? freeformCSV(state.out, S.printMm)
    : state.out.mode === 'twosided' ? twoSidedCSV(state.out) : mappingCSV(state.out.pieces);
  download(`${baseName()}_mapping.csv`, new Blob([csv], { type: 'text/csv' }));
});
function svgs() {
  if (state.out.mode === 'freeform') {
    return freeformSVGs(state.out, {
      widthMm: S.printMm, labels: S.labels,
      sourceHref: state.canvases.source.toDataURL('image/png'),
      layoutHref: state.canvases.result.toDataURL('image/png'),
    });
  }
  if (state.out.mode === 'twosided') {
    // the layout is the solution for B: each number where its piece goes, back up, over a faint B
    const pieces = state.out.pieces.map((p) => ({ ...p, rot: 0 }));
    return pieceMapSVGs(state.out.grid, pieces, {
      widthMm: S.printMm, kerfMm: S.kerf, labels: S.labels, tabs: state.out.settings.tabs, mirrorLayout: true,
      sourceHref: state.canvases.source.toDataURL('image/png'),
      layoutHref: state.canvases.target.toDataURL('image/png'),
    });
  }
  return pieceMapSVGs(state.out.grid, state.out.pieces, {
    widthMm: S.printMm, kerfMm: S.kerf, labels: S.labels,
    tabs: state.out.mode === 'grid' ? state.out.settings.tabs : null,
    sourceHref: state.canvases.source.toDataURL('image/png'),
    layoutHref: state.canvases.result.toDataURL('image/png'),
  });
}
$('exportSrcSvg').addEventListener('click', () => {
  if (!state.out) return;
  download(`${baseName()}_cut_sheet.svg`, new Blob([svgs().source], { type: 'image/svg+xml' }));
});
$('exportSrcDxf').addEventListener('click', () => {
  if (!state.out) return;
  const sheet = buildCutSheet(state.out, { widthMm: S.printMm, kerfMm: S.kerf, labels: S.labels });
  download(`${baseName()}_cut_sheet.dxf`, new Blob([cutSheetDXF(sheet)], { type: 'application/dxf' }));
});
$('exportLayoutSvg').addEventListener('click', () => {
  if (!state.out) return;
  download(`${baseName()}_layout.svg`, new Blob([svgs().layout], { type: 'image/svg+xml' }));
});

// ---------- start ----------

applyLayout();
setView('result');
Promise.all([loadSample('source', 'monalisa'), loadSample('target', 'starry')]);
