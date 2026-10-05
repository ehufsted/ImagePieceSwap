// The ordered section list. Order is part of the contract: the transcript is
// diffed between runs, so a reordering reads as a change.

import { reset, say, getTally } from './runner.js';
import * as color from './core.color.js';
import * as raster from './core.raster.js';
import * as grid from './core.grid.js';
import * as turn from './core.turn.js';
import * as paletteSwap from './core.paletteSwap.js';
import * as assign from './core.assign.js';
import * as assemble from './core.assemble.js';
import * as svg from './core.svg.js';
import * as pipeline from './pipeline.js';
import * as fft from './core.fft.js';
import * as seg from './core.segment.js';
import * as slab from './core.slab.js';
import * as freeform from './freeform.js';
import * as quadtree from './quadtree.js';
import * as cutsheet from './cutsheet.js';
import * as twosided from './twosided.js';
import * as tabs from './tabs.js';
import * as metric from './metric.js';

export const SECTIONS = [
  ['core.color', color],
  ['core.raster', raster],
  ['core.grid', grid],
  ['core.turn', turn],
  ['core.paletteSwap', paletteSwap],
  ['core.assign', assign],
  ['core.assemble', assemble],
  ['core.svg', svg],
  ['pipeline', pipeline],
  ['core.fft', fft],
  ['core.segment', seg],
  ['core.slab', slab],
  ['freeform', freeform],
  ['quadtree', quadtree],
  ['cutsheet', cutsheet],
  ['twosided', twosided],
  ['tabs', tabs],
  ['metric', metric],
];

/** Headless: run every section (or those named) synchronously. */
export function runAll(only = null) {
  reset();
  for (const [name, mod] of SECTIONS) {
    if (only && !only.includes(name)) continue;
    mod.run();
  }
  summary();
}

export function summary() {
  const t = getTally();
  say(`<h2>Summary</h2><p class="${t.fail ? 'fail' : 'pass'}">${t.pass} passed, ${t.fail} failed</p>`);
}
