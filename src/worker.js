// All compute, off the main thread. A thin wrapper: the pipeline itself is
// src/pipeline.js, which the harness also calls directly.
//
// Message in:   {type:'run', jobId, source, target, settings}  (RGBA ImageData-likes;
//               target may be null in same-image mode)
// Messages out: 'progress', 'done', 'error' -- all carry jobId, and the app drops
// any whose jobId is stale. (A long optimal run is not interruptible from inside,
// so the app terminates the worker instead when a newer job arrives.)

import { runPipeline } from './pipeline.js';

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type !== 'run') return;
  try {
    const onProgress = (stage) => self.postMessage({ type: 'progress', jobId: msg.jobId, stage });
    const t0 = performance.now();
    const out = runPipeline(msg.source, msg.target, msg.settings, { onProgress });
    out.timing.total = performance.now() - t0;
    const im = out.images;
    const transfer = [im.source.data.buffer, im.target.data.buffer, im.result.data.buffer,
      ...(im.recolored ? [im.recolored.data.buffer] : []),
      ...(out.labels ? [out.labels.buffer, out.owner.buffer] : [])];
    self.postMessage({ type: 'done', jobId: msg.jobId, ...out }, transfer);
  } catch (err) {
    self.postMessage({
      type: 'error', jobId: msg.jobId,
      message: String((err && err.message) || err), stack: err && err.stack,
    });
  }
};
