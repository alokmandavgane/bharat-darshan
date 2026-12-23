// @ts-check
// The terrain's grid (src/engine/grid.js): the order its triangles go in and the part
// left out must not lose, repeat or turn over a quad.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gridGeometry } from '../src/engine/grid.js';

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
