// @ts-check
// Decoder for the pipeline's raster container (pipeline/lib/pack.py):
//   gzip( 'BDR1' + uint32le headerLength + headerJson + residuals )
// Residuals undo a 'left' or 'plane' predictor with wrapping arithmetic, which typed
// arrays give us for free on assignment.

/**
 * @typedef {{ header: any, data: Uint8Array | Int16Array, width: number, height: number, channels: number }} Pack
 */

/** @returns {Promise<Pack>} */
export async function loadPack(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  let bytes = new Uint8Array(await res.arrayBuffer());
  // Some hosts serve .gz with Content-Encoding and hand us the raw bytes already.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzip(bytes);
  return decodePack(bytes);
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
