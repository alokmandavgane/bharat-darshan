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
