// @ts-check
// The grid every sheet of the model is displaced from: the plate, the lifted block and the
// backdrop.
import { BufferAttribute, BufferGeometry } from 'three';

const TILE = 8;

/**
 * A (cols x rows)-quad grid with only a uv attribute; positions come from the heightmap.
 * `rect` = [u0, v0, u1, v1] covers part of the texture (the lifted block); default all of it.
 *
 * The triangles go in columns `TILE` quads wide rather than whole rows: a GPU keeps the
 * last few vertices it shaded, and a row 500 wide has forgotten the one above it by the
 * time it comes back, so every vertex was displaced twice. On a Pixel 7 Pro, whose frame
 * is all vertices, it takes about a tenth off the plate.
 *
 * `hidden`, in the same terms as `rect`, is a part never seen, whose quads are left out.
 */
export function gridGeometry(cols, rows, rect = [0, 0, 1, 1], hidden = null) {
  const nx = cols + 1, nz = rows + 1;
  const uv = new Float32Array(nx * nz * 2);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = (j * nx + i) * 2;
      uv[k] = rect[0] + (i / cols) * (rect[2] - rect[0]);
      uv[k + 1] = rect[1] + (j / rows) * (rect[3] - rect[1]);
    }
  }
  // Whole quads only: the first line past the hidden part's near side, the last before its far one.
  const line = (k, axis, n) => ((hidden[k] - rect[axis]) / (rect[axis + 2] - rect[axis])) * n;
  const [i0, j0, i1, j1] = !hidden ? [0, 0, 0, 0]
    : [Math.ceil(line(0, 0, cols)), Math.ceil(line(1, 1, rows)), Math.floor(line(2, 0, cols)), Math.floor(line(3, 1, rows))];
  const index = new Uint32Array((cols * rows - Math.max(0, i1 - i0) * Math.max(0, j1 - j0)) * 6);
  let q = 0;
  for (let left = 0; left < cols; left += TILE) {
    const right = Math.min(cols, left + TILE);
    for (let j = 0; j < rows; j++) {
      for (let i = left; i < right; i++) {
        if (i >= i0 && i < i1 && j >= j0 && j < j1) continue;
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        index[q++] = a; index[q++] = c; index[q++] = b;
        index[q++] = b; index[q++] = c; index[q++] = d;
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  g.setIndex(new BufferAttribute(index, 1));
  return g;
}

/**
 * The grid again, cut up by region: for each one, every quad its land touches, with its
 * own vertices and its id in `region`. Two regions that share a quad each get it whole, so
 * each can be raised without pulling the other's edge up with it; the shader trims both on
 * the outline between them. A quad counts from a texel away, which is as far as the smoothed
 * outlines leave the raster.
 *
 * `under` is, for each quad of the grid, the one region that hides it: nothing but that
 * region's land within the same reach. 0 where the grid still shows.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} ids
 * @returns {{ geometry: BufferGeometry, under: Uint8Array, ranges: Map<number, { start: number, count: number }> }}
 *   ranges: where each region's triangles are in the index
 */
export function regionGeometry(cols, rows, ids) {
  const { width: w, height: h, data } = ids;
  // One id for nearly every quad, and a set for the few that hold more.
  const first = new Uint8Array(cols * rows);
  const more = new Map();
  const open = new Uint8Array(cols * rows);      // 1: some of it is no region's
  for (let y = 0; y < h; y++) {
    const j0 = Math.max(0, Math.floor(((y - 1) / h) * rows)), j1 = Math.min(rows, Math.ceil(((y + 2) / h) * rows));
    for (let x = 0; x < w; x++) {
      const id = data[y * w + x];
      const i0 = Math.max(0, Math.floor(((x - 1) / w) * cols)), i1 = Math.min(cols, Math.ceil(((x + 2) / w) * cols));
      for (let j = j0; j < j1; j++) {
        for (let i = i0; i < i1; i++) {
          const q = j * cols + i;
          if (!id) open[q] = 1;
          else if (!first[q]) first[q] = id;
          else if (first[q] !== id) {
            if (!more.has(q)) more.set(q, new Set());
            more.get(q).add(id);
          }
        }
      }
    }
  }
  /** @type {Map<number, number[]>} */
  const quads = new Map();
  let count = 0;
  const give = (id, q) => {
    if (!quads.has(id)) quads.set(id, []);
    quads.get(id).push(q);
    count++;
  };
  // The same narrow columns as the plate, for the same reason.
  for (let left = 0; left < cols; left += TILE) {
    for (let j = 0; j < rows; j++) {
      for (let q = j * cols + left; q < j * cols + Math.min(cols, left + TILE); q++) {
        if (!first[q]) continue;
        give(first[q], q);
        more.get(q)?.forEach((id) => give(id, q));
      }
    }
  }
  const nx = cols + 1;
  const vertexOf = new Int32Array(nx * (rows + 1)).fill(-1);
  const uv = [], region = [], index = new Uint32Array(count * 6);
  const ranges = new Map();
  let k = 0;
  for (const [id, list] of quads) {
    ranges.set(id, { start: k, count: list.length * 6 });
    const from = region.length;                    // a vertex below this is another region's
    const vertex = (i, j) => {
      const n = j * nx + i;
      if (vertexOf[n] < from) {
        vertexOf[n] = region.length;
        region.push(id);
        uv.push(i / cols, j / rows);
      }
      return vertexOf[n];
    };
    for (const q of list) {
      const i = q % cols, j = (q - i) / cols;
      const a = vertex(i, j), b = vertex(i + 1, j), c = vertex(i, j + 1), d = vertex(i + 1, j + 1);
      index[k++] = a; index[k++] = c; index[k++] = b;
      index[k++] = b; index[k++] = c; index[k++] = d;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('uv', new BufferAttribute(Float32Array.from(uv), 2));
  g.setAttribute('region', new BufferAttribute(Float32Array.from(region), 1));
  g.setIndex(new BufferAttribute(index, 1));
  return { geometry: g, ranges, under: first.map((id, q) => (open[q] || more.has(q) ? 0 : id)) };
}

/**
 * Put a grid's quads in order of what hides them, in place: those that show first, then
 * each region's together, so any of them can be left out of a draw.
 * @param {ArrayLike<number> & { set: Function, subarray: Function }} index  gridGeometry's
 * @param {Uint8Array} under  regionGeometry's
 * @returns {Map<number, { start: number, count: number }>}  indices, by region; 0 is what shows
 */
export function sortByCover(index, under, cols) {
  /** @type {Map<number, number[]>} */
  const at = new Map([[0, []]]);
  for (let k = 0; k < index.length; k += 6) {
    const i = index[k] % (cols + 1), j = (index[k] - i) / (cols + 1);
    const id = under[j * cols + i];
    if (!at.has(id)) at.set(id, []);
    at.get(id).push(k);
  }
  const sorted = new Uint32Array(index.length), ranges = new Map();
  let n = 0;
  for (const [id, list] of at) {
    ranges.set(id, { start: n, count: list.length * 6 });
    for (const k of list) { sorted.set(index.subarray(k, k + 6), n); n += 6; }
  }
  index.set(sorted);
  return ranges;
}
