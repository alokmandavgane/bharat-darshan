// @ts-check
// Decoder for the pipeline's raster container (pipeline/lib/pack.py):
//   gzip( 'BDR1' + uint32le headerLength + headerJson + residuals )
// Residuals undo a 'left' or 'plane' predictor with wrapping arithmetic, which typed
// arrays give us for free on assignment.

/**
 * @typedef {{ header: any, data: Uint8Array | Int16Array, width: number, height: number, channels: number, half?: Uint16Array, mask?: Uint8Array }} Pack
 *   half: a heights pack's texels, decoded to metres as half-float bits (halfHeights)
 *   mask: a state edge pack's id raster (unitMask)
 */

/** @returns {Promise<Pack>} */
export async function loadPack(url, signal) {
  decoder();                                   // starts it while the bytes come
  const bytes = await fetchBytes(url, signal);
  const worker = decoder();                    // asked again: it may have failed meanwhile
  if (!worker) return unpack(bytes);
  try {
    return await worker.decode(bytes);
  } catch (err) {
    // The bytes went to the worker with the message, so a worker that could not start
    // costs a second fetch, which the HTTP cache answers. A bad pack fails here again.
    console.warn('pack worker:', err);
    return unpack(await fetchBytes(url, signal));
  }
}

async function fetchBytes(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * The fetched bytes of a pack to its samples, and to the texels made from them, a heights
 * texture's or a state's mask: all the work that is a loop over every texel. It runs in pack-worker.js, off the main
 * thread, where a country tier is a fifth of a second of a good phone's time.
 * @param {Uint8Array} bytes @returns {Promise<Pack>}
 */
export async function unpack(bytes) {
  // Some hosts serve .gz with Content-Encoding and hand us the raw bytes already.
  const pack = decodePack(bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes) : bytes);
  if (pack.data instanceof Int16Array) pack.half = halfHeights(pack);
  if (pack.header.kind === 'state-edge') pack.mask = unitMask(pack);
  return pack;
}

/** The one decoding worker, started with the first pack asked for; null where there is none. */
let shared;
function decoder() {
  if (shared !== undefined) return shared;
  if (typeof Worker === 'undefined') return (shared = null);
  const worker = new Worker(new URL('./pack-worker.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  let last = 0;
  worker.onmessage = ({ data: { id, pack, error } }) => {
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error)); else resolve(pack);
  };
  worker.onerror = (e) => {
    shared = null;
    waiting.forEach(({ reject }) => reject(new Error(e.message || 'did not start')));
    waiting.clear();
  };
  shared = {
    decode: (bytes) => new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      worker.postMessage({ id: last, bytes }, [bytes.buffer]);
    }),
  };
  return shared;
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** @param {Uint8Array} raw @returns {Pack} */
export function decodePack(raw) {
  if (String.fromCharCode(raw[0], raw[1], raw[2], raw[3]) !== 'BDR1') throw new Error('not a pack file');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + n)));
  const { width, height, channels, predictor } = header;
  const split = header.dtype === 'int16-split';
  const dtype = split ? 'int16' : header.dtype;
  const count = width * height * channels;
  const body = raw.subarray(8 + n);
  let data;
  if (split) {
    // Zigzagged residuals, every low byte and then every high one (pack.py).
    data = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      const z = body[i] | (body[count + i] << 8);
      data[i] = (z >>> 1) ^ -(z & 1);
    }
  } else if (dtype === 'uint8') {
    data = body.slice(0, count);
  } else if (dtype === 'int16') {
    const aligned = new Uint8Array(count * 2);
    aligned.set(body.subarray(0, count * 2));
    data = new Int16Array(aligned.buffer); // little-endian on every platform we target
  } else {
    throw new Error(`pack dtype ${dtype}`);
  }
  if (header.layout === 'planar' && channels > 1) {
    // One channel after another (pack.py, planar=True): undo each plane on its own, then
    // interleave, so every caller still gets the samples the usual way round.
    const planes = data, plane = width * height;
    data = dtype === 'int16' ? new Int16Array(count) : new Uint8Array(count);
    for (let c = 0; c < channels; c++) {
      const p = planes.subarray(c * plane, (c + 1) * plane);
      undoPredictor(p, width, height, 1, predictor);
      for (let i = 0; i < plane; i++) data[i * channels + c] = p[i];
    }
  } else {
    undoPredictor(data, width, height, channels, predictor);
  }
  return { header, data, width, height, channels };
}

const metresOf = new Map();

/**
 * Metres for every value an int16 heights pack can hold, indexed by its 16 bits
 * (`table[data[i] & 0xffff]`). A pack with a `curve` header (pipeline/02_dem.py,
 * HEIGHT_CURVE) stores land as even steps along the rendered curve, h_ref * (q * step)
 * ^ (1 / gamma), and the sea in metres; one without stores metres throughout. Built once
 * per curve, so decoding a tier is a lookup per texel.
 * @returns {Float32Array}
 */
export function metresTable(header) {
  const c = header?.curve;
  const key = c ? `${c.gamma}/${c.h_ref}/${c.step}` : 'm';
  let t = metresOf.get(key);
  if (!t) {
    t = new Float32Array(65536);
    for (let q = -32768; q < 32768; q++) {
      // Codes past about 1,900 are higher than anything on Earth and never stored; capped
      // at int16's own reach so they stay inside what a half float can hold.
      t[q & 0xffff] = c && q > 0 ? Math.min(c.h_ref * Math.pow(q * c.step, 1 / c.gamma), 32767) : q;
    }
    metresOf.set(key, t);
  }
  return t;
}

const float = new Float32Array(1), floatBits = new Uint32Array(float.buffer);

/** The half-float bits nearest `v`, which is within +-65504: what a R16F texel stores. */
export function toHalf(v) {
  float[0] = v;
  const x = floatBits[0], sign = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112;
  const m = (x & 0x7fffff) | 0x800000;
  if (e < -10) return sign;
  // Truncated, as three.js's DataUtils.toHalfFloat does: a step is at most 4 m, at 8 km.
  return e <= 0 ? sign | (m >> (14 - e)) : sign | (e << 10) | ((m >> 13) & 0x3ff);
}

/**
 * A heights pack's texels as half-float metres. Every stored int16's bits are looked up by
 * the int16's own, built once per kind of pack (metresTable: a curve-stepped pack or plain
 * metres), so a whole tier is a table lookup per texel.
 * @param {Pack} pack
 */
export function halfHeights(pack) {
  const n = pack.width * pack.height, metres = metresTable(pack.header);
  let table = halfOf.get(metres);
  if (!table) halfOf.set(metres, (table = Uint16Array.from(metres, toHalf)));
  const src = new Uint16Array(pack.data.buffer, pack.data.byteOffset, n), half = new Uint16Array(n);
  for (let i = 0; i < n; i++) half[i] = table[src[i]];
  return half;
}
const halfOf = new WeakMap();

/**
 * A state package's id raster, from its edge field: the unit's id wherever the signed
 * distance says inside (pipeline/06_states.py, unit_edge), and 0 elsewhere.
 * @param {Pack} pack
 */
export function unitMask({ header, data }) {
  const { unit, zero } = header, mask = new Uint8Array(data.length);
  for (let i = 0; i < mask.length; i++) if (data[i] >= zero) mask[i] = unit;
  return mask;
}

function undoPredictor(d, w, h, c, predictor) {
  const stride = w * c;
  if (predictor === 'none') return;
  if (predictor === 'left') {
    for (let y = 0; y < h; y++) {
      const row = y * stride;
      for (let x = c; x < stride; x++) d[row + x] += d[row + x - c];
    }
    return;
  }
  if (predictor === 'plane') {
    for (let x = c; x < stride; x++) d[x] += d[x - c];                 // row 0: left only
    for (let y = 1; y < h; y++) {
      const row = y * stride, prev = row - stride;
      for (let x = 0; x < c; x++) d[row + x] += d[prev + x];           // column 0: up only
      for (let x = c; x < stride; x++) d[row + x] += d[row + x - c] + d[prev + x] - d[prev + x - c];
    }
    return;
  }
  throw new Error(`pack predictor ${predictor}`);
}
