// All compute, off the main thread. A thin wrapper: the pipeline itself is
// src/pipeline.js, which the harness also calls directly.
//
// Message in:   {type:'run', jobId, source, target, settings}  (RGBA ImageData-likes;
//               target may be null in same-image mode)
// Freeform's FFT searches go to a pool of helper workers (src/searchPool.js).
// Messages out: 'progress', 'done', 'error' -- all carry jobId, and the app drops
// any whose jobId is stale. (A long optimal run is not interruptible from inside,
// so the app terminates the worker instead when a newer job arrives.)

import { runPipelineAsync } from './pipeline.js';
import { SearchPool } from './searchPool.js';

// helpers for freeform's searches, made on first use; they go when this worker is
// terminated (a newer job replaces it)
let pool = null;
const poolSize = () => Math.max(1, Math.min(4, (self.navigator.hardwareConcurrency || 2) - 1));

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type !== 'run') return;
  try {
    const onProgress = (stage) => self.postMessage({ type: 'progress', jobId: msg.jobId, stage });
    const t0 = performance.now();
    if (msg.settings.layout === 'freeform' && !pool && typeof Worker !== 'undefined') pool = new SearchPool(poolSize());
    const out = await runPipelineAsync(msg.source, msg.target, msg.settings, { onProgress, pool });
    out.timing.helpers = pool ? pool.size : 0;
    out.timing.total = performance.now() - t0;
    const im = out.images;
    const transfer = [im.source.data.buffer, im.target.data.buffer, im.result.data.buffer,
      ...(im.recolored ? [im.recolored.data.buffer] : []),
      ...(im.bprime ? [im.bprime.data.buffer] : []),
      ...(out.labels ? [out.labels.buffer, out.owner.buffer] : [])];
    self.postMessage({ type: 'done', jobId: msg.jobId, ...out }, transfer);
  } catch (err) {
    self.postMessage({
      type: 'error', jobId: msg.jobId,
      message: String((err && err.message) || err), stack: err && err.stack,
    });
  }
};
