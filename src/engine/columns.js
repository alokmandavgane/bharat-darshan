// @ts-check
// A `prisms` layer's raised states (PLAN.md section 5). The plate is one mesh and cannot
// step up at a border, only ramp over a cell, which stood round every state as sawteeth.
// So each state is its own piece: a top on the plate's grid, trimmed on the state's
// outline, and sides down to the ground along the same outline. All of them are one mesh
// of tops and one of sides, made the first time such a layer is on.
import { BufferAttribute, Group, Mesh } from 'three';
import { wallGeometry, wallMaterial } from './block.js';
import { regionGeometry, sortByCover } from './grid.js';

/**
 * @param {{ terrain: any, ids: any, outlines: { id: number, loops: number[][][] }[] }} opts
 *   ids: a tier's id raster; outlines: each state's, as the lifted block's walls use them
 */
export function createColumns({ terrain, ids, outlines }) {
  const { cols, rows } = terrain.grid;
  // The plate's own uniforms, not copies: the light, the fill, the selection and a finer
  // tier reach the columns as they reach it.
  const { geometry, ranges: topOf, under } = regionGeometry(cols, rows, ids);
  const wallMat = wallMaterial(terrain.uniforms, 0);
  wallMat.defines = { COLUMNS: 1 };
  Object.assign(wallMat.uniforms, { uGrid: { value: [cols, rows] }, uDim: terrain.uniforms.uDim });

  const walls = wallGeometry(outlines.flatMap((o) => o.loops));
  const region = new Float32Array(walls.getAttribute('position').count);
  const sideOf = new Map();
  let segs = 0;
  for (const { id, loops } of outlines) {
    const n = loops.reduce((sum, loop) => sum + loop.length, 0);
    region.fill(id, segs * 4, (segs + n) * 4);                  // four vertices a segment, six indices
    sideOf.set(id, { start: segs * 6, count: n * 6 });
    segs += n;
  }
  walls.setAttribute('region', new BufferAttribute(region, 1));

  // Materials in lists, so each state is a group of its own: one can be left out, and the
  // order is ours.
  const top = new Mesh(geometry, [terrain.columnMaterial()]);
  const sides = new Mesh(walls, [wallMat]);
  const group = new Group();
  for (const mesh of [top, sides]) { mesh.frustumCulled = false; group.add(mesh); }

  // The plate goes on being drawn, for the sea and the neighbours, but not where a column
  // stands on it: a quarter of its triangles, under everything and shaded twice.
  const plate = terrain.mesh, index = plate.geometry.index;
  const floorOf = sortByCover(index.array, under, cols);
  index.needsUpdate = true;

  let order = [];             // the states, lowest first
  let gone = -1;              // the one whose block is on its way down; until it lands it is not a column
  /** Call when a state leaves its socket or is back in it. */
  function refresh() {
    const out = [terrain.uniforms.uHole.value, gone];
    group.visible = order.length > 0;
    plate.material = group.visible ? [terrain.material] : terrain.material;
    for (const mesh of [top, sides, plate]) mesh.geometry.clearGroups();
    if (!group.visible) return;
    const add = (mesh, range) => { if (range?.count) mesh.geometry.addGroup(range.start, range.count, 0); };
    for (const id of order) if (!out.includes(id)) add(top, topOf.get(id));
    // The sides are solid and may come in any order, so they go in one run, broken only
    // where a state is out.
    let run = { start: 0, count: 0 };
    for (const [id, { start, count }] of sideOf) {
      if (!out.includes(id)) { run.count += count; continue; }
      add(sides, run);
      run = { start: start + count, count: 0 };
    }
    add(sides, run);
    for (const id of new Set([0, ...out])) add(plate, floorOf.get(id));
  }

  return {
    group, refresh,
    /**
     * Raise the states, or with null put them away. Lowest first: a top's edge is blended
     * over what is behind it, and seen from above that is always something lower.
     * @param {((id: number) => number) | null} heightOf  km each stands up
     */
    show(heightOf) {
      order = heightOf ? [...topOf.keys()].sort((a, b) => heightOf(a) - heightOf(b)) : [];
      refresh();
    },
    setGone(id) { gone = id; refresh(); },
    dispose() {
      for (const mesh of [top, sides]) { mesh.geometry.dispose(); mesh.material.forEach((m) => m.dispose()); }
    },
  };
}
