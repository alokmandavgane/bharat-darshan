// @ts-check
// Decodes packs off the main thread (pack.js, loadPack). One message in, the fetched bytes
// with an id; one out, the pack or what went wrong, its arrays handed over, not copied.
import { unpack } from './pack.js';

self.onmessage = async ({ data: { id, bytes } }) => {
  try {
    const pack = await unpack(bytes);
    const buffers = [pack.data.buffer];
    if (pack.half) buffers.push(pack.half.buffer);
    if (pack.mask) buffers.push(pack.mask.buffer);
    /** @type {any} */ (self).postMessage({ id, pack }, buffers);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
