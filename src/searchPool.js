// A pool of search helpers (src/searchWorker.js), for the freeform placement:
// each holds the same source, and a search's angles are dealt out among them
// round-robin. Each returns its own best list; merged (core/slab.js
// mergeCandidates) that is exactly the list one search over every angle gives,
// so the results do not depend on the number of helpers.

import { mergeCandidates } from './core/slab.js';

export class SearchPool {
  constructor(size) {
    this.size = Math.max(1, size);
    this.workers = Array.from({ length: this.size }, () =>
      new Worker(new URL('./searchWorker.js', import.meta.url), { type: 'module' }));
    this.pending = new Map();
    this.nextId = 1;
    for (const w of this.workers) {
      w.onmessage = (ev) => {
        const { id, error } = ev.data, p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (error) p.reject(new Error(error)); else p.resolve(ev.data);
      };
    }
  }

  ask(w, msg) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...msg, id });
    });
  }

  init(S, C, w, h) { return Promise.all(this.workers.map((wk) => this.ask(wk, { type: 'init', S, C, w, h }))); }

  setUsed(used) { return Promise.all(this.workers.map((wk) => this.ask(wk, { type: 'used', used }))); }

  async search(kernels, keep) {
    const parts = this.workers.map((wk, j) => {
      const idx = kernels.map((_, i) => i).filter((i) => i % this.size === j);
      if (!idx.length) return Promise.resolve([]);
      return this.ask(wk, { type: 'search', kernels: idx.map((i) => kernels[i]), keep })
        .then((r) => r.cands.map((c) => ({ ...c, k: idx[c.k] })));
    });
    return mergeCandidates(await Promise.all(parts), keep);
  }

  terminate() { for (const w of this.workers) w.terminate(); }
}
