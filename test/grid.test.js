// @ts-check
// The terrain's grid (src/engine/grid.js): the order its triangles go in and the part
// left out must not lose, repeat or turn over a quad.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gridGeometry, regionGeometry, sortByCover } from '../src/engine/grid.js';

/** Every quad drawn, as "column,row", from the triangles' own vertices. */
function quads(g, cols) {
  const ix = g.index.array, nx = cols + 1, seen = [];
  assert.equal(ix.length % 6, 0);
  for (let q = 0; q < ix.length; q += 6) {
    const a = ix[q];
    assert.deepEqual(Array.from(ix.subarray(q, q + 6)), [a, a + nx, a + 1, a + 1, a + nx, a + nx + 1]);
    seen.push(`${a % nx},${Math.floor(a / nx)}`);
  }
  assert.equal(new Set(seen).size, seen.length, 'no quad twice');
  return new Set(seen);
}

test('every quad of the grid is drawn once', () => {
  assert.equal(quads(gridGeometry(37, 11), 37).size, 37 * 11);
});

test('the hidden part is left out by whole quads inside it, and nothing else', () => {
  const seen = quads(gridGeometry(20, 10, [0, 0, 1, 1], [0.26, 0.2, 0.71, 0.79]), 20);
  for (let j = 0; j < 10; j++) {
    for (let i = 0; i < 20; i++) assert.equal(seen.has(`${i},${j}`), !(i >= 6 && i < 14 && j >= 2 && j < 7), `${i},${j}`);
  }
});

test('each region has every quad its land touches, whole, and vertices of its own', () => {
  // Three regions on a 12 x 9 raster, a grid that does not line up with it, and some sea.
  const width = 12, height = 9, cols = 7, rows = 5;
  const data = Uint8Array.from({ length: width * height }, (_, k) => {
    const x = k % width, y = Math.floor(k / width);
    return x < 2 ? 0 : y < 4 ? (x < 6 ? 1 : 2) : x < 9 ? 3 : 0;
  });
  const { geometry: g } = regionGeometry(cols, rows, { width, height, data });
  const uv = g.getAttribute('uv').array, region = g.getAttribute('region').array, ix = g.index.array;
  const has = new Set();
  for (let q = 0; q < ix.length; q += 6) {
    const ids = new Set(Array.from(ix.subarray(q, q + 6), (v) => region[v]));
    assert.equal(ids.size, 1, 'a quad is one region');
    const a = ix[q], d = ix[q + 5];
    const i = Math.round(uv[a * 2] * cols), j = Math.round(uv[a * 2 + 1] * rows);
    assert.deepEqual([Math.round(uv[d * 2] * cols), Math.round(uv[d * 2 + 1] * rows)], [i + 1, j + 1]);
    const key = `${[...ids][0]}:${i},${j}`;
    assert.ok(!has.has(key), 'no quad twice');
    has.add(key);
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const id = data[y * width + x];
      const at = `${id}:${Math.floor(((x + 0.5) / width) * cols)},${Math.floor(((y + 0.5) / height) * rows)}`;
      assert.ok(!id || has.has(at), at);
    }
  }
  assert.ok(![...has].some((k) => k.startsWith('0:')), 'the sea is not a region');
});

test('the grid sorted by what hides it is the same grid, and hides only what one region covers', () => {
  // Region 1 fills the left half, region 2 the right, and the bottom third is sea.
  const width = 24, height = 24, cols = 12, rows = 12;
  const data = Uint8Array.from({ length: width * height }, (_, k) => (k >= width * 16 ? 0 : k % width < 12 ? 1 : 2));
  const { under } = regionGeometry(cols, rows, { width, height, data });
  const g = gridGeometry(cols, rows);
  const ranges = sortByCover(g.index.array, under, cols);
  assert.equal(quads(g, cols).size, cols * rows);
  let n = 0;
  for (const [id, { start, count }] of ranges) {
    assert.equal(start, n);
    n += count;
    for (let k = start; k < start + count; k += 6) {
      const a = g.index.array[k], i = a % (cols + 1), j = Math.floor(a / (cols + 1));
      // Two texels a quad, and a texel's reach: clear of the border at 6 and the shore at 8.
      const covered = j < 7 && (i < 5 || i > 6);
      assert.equal(id, covered ? (i < 6 ? 1 : 2) : 0, `${i},${j}`);
    }
  }
  assert.equal(n, g.index.array.length);
});
