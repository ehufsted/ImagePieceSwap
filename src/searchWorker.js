// One helper in the search pool (src/searchPool.js): holds the FFT search raster
// and answers searches over the kernels it is sent. Messages carry an id, which
// the reply echoes.
//
//   {id, type: 'init', S, C, w, h}   build the search (the source's FFTs)
//   {id, type: 'used', used}         the used map changed
//   {id, type: 'search', kernels, keep} -> {id, cands}

import { SlabSearch } from './core/slab.js';

let search = null;

self.onmessage = (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'init') search = new SlabSearch(m.S, m.C, m.w, m.h);
    else if (m.type === 'used') search.setUsed(m.used);
    else if (m.type === 'search') { self.postMessage({ id: m.id, cands: search.search(m.kernels, m.keep) }); return; }
    self.postMessage({ id: m.id });
  } catch (err) {
    self.postMessage({ id: m.id, error: String((err && err.message) || err) });
  }
};
