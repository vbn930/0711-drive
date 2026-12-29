// Web Worker for shipping mode (b): builds near & far geometry from card JSON + LoD2 input off the main thread.
import { generateBuilding } from '../src/generator.js';

self.onmessage = (ev) => {
  const { reqId, card, lod2 } = ev.data;
  const t0 = performance.now();
  try {
    const result = generateBuilding(card, lod2);
    const workerMs = performance.now() - t0;
    const transfer = [];
    for (const set of [result.near, result.far]) {
      for (const p of set.parts) {
        transfer.push(p.position.buffer, p.normal.buffer, p.uv.buffer, p.color.buffer, p.index.buffer);
      }
    }
    self.postMessage(
      {
        reqId,
        ok: true,
        id: result.id,
        worldPosition: result.worldPosition,
        near: result.near,
        far: result.far,
        colliders: result.colliders,
        stats: result.stats,
        workerMs,
      },
      transfer,
    );
  } catch (err) {
    self.postMessage({ reqId, ok: false, error: err?.message || String(err) });
  }
};
