// Editing a freeform layout by hand: the app's side (selecting, dragging,
// turning, the keys and buttons, the overlay). src/manual.js does the
// computing. app.js hands over what it shares through installEditing.

import * as FV from './freeview.js';
import { placementCost, fineTune, Occupancy, renderPiece, errorOf, pieceAtSource, pieceAtTarget } from '../manual.js';

const $ = (id) => document.getElementById(id);
let state, isFree, render, setStatus, setView;   // from app.js

export const editing = () => isFree() && $('ffManual').checked && state.out && state.out.mode === 'freeform';

/** Clashing pieces in red, the selected one in yellow (on the source, or in place). */
export function editOverlay(ctx, out, where) {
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
export function startEditing() {
  const out = state.out, E = state.edit;
  E.occ = new Occupancy(out);
  E.img = state.canvases.result.getContext('2d').getImageData(0, 0, out.grid.W, out.grid.H);
  E.sel = -1;   // `edited` stays: re-ticking Edit by hand keeps what was done (a new layout clears it)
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
  E.edited = true; E.rev++;   // edits since the user agreed to a new layout are new ones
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

/** Wires the editing controls up; app.js calls it once, passing what it shares. */
export function installEditing(deps) {
  ({ state, isFree, render, setStatus, setView } = deps);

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
}
