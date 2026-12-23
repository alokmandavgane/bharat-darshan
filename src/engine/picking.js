// @ts-check
// Region picking on the CPU: the pointer ray meets the displaced heightfield, then the
// ID raster says which state is there (PLAN.md section 6). Pure maths, no three.js.
import { basis, groundPoint, projector } from './camera-math.js';
import { metresTable } from './pack.js';

/**
 * Wrap a tier's decoded packs for sampling in scene km.
 *
 * Heights are taken from the same surface the GPU draws: the heightmap sampled at the
 * mesh's vertices (bilinear, like the vertex shader) and interpolated between them.
 * Picking against the finer raster would hit peaks the coarse mesh never renders and
 * land the selection somewhere the user did not touch.
 * @param {{ heights: any, ids: any }} tier
 * @param {{ w: number, h: number }} sizeKm
 * @param {{ cols: number, rows: number }} mesh  quad counts of the terrain grid
 */
export function createHeightfield(tier, sizeKm, mesh) {
  const { width: hw, height: hh, data: hd } = tier.heights;
  const { width: iw, height: ih, data: idd } = tier.ids;
  const nx = mesh.cols + 1, nz = mesh.rows + 1;
  const texelKm = Math.min(sizeKm.w / mesh.cols, sizeKm.h / mesh.rows);
  const metres = metresTable(tier.heights.header);
  const m = (i) => metres[hd[i] & 0xffff];     // decoded before blending, as the GPU's texels are

  /** Bilinear read of the raw heightmap at texture coordinates (u, v in 0..1), as the GPU does. */
  function rasterM(u, v) {
    const x = Math.min(Math.max(u * hw - 0.5, 0), hw - 1), y = Math.min(Math.max(v * hh - 0.5, 0), hh - 1);
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, hw - 1), y1 = Math.min(y0 + 1, hh - 1);
    const fx = x - x0, fy = y - y0;
    return (m(y0 * hw + x0) * (1 - fx) + m(y0 * hw + x1) * fx) * (1 - fy)
      + (m(y1 * hw + x0) * (1 - fx) + m(y1 * hw + x1) * fx) * fy;
  }

  const verts = new Float32Array(nx * nz);
  let maxM = -Infinity;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const h = rasterM(i / mesh.cols, j / mesh.rows);
      verts[j * nx + i] = h;
      if (h > maxM) maxM = h;
    }
  }

  /** Height in metres of the rendered surface at a scene position; 0 outside the grid. */
  function heightM(x, z) {
    const u = (x / sizeKm.w + 0.5) * mesh.cols;
    const v = (z / sizeKm.h + 0.5) * mesh.rows;
    if (!(u >= 0 && v >= 0 && u <= mesh.cols && v <= mesh.rows)) return 0;
    const x0 = Math.min(Math.floor(u), mesh.cols - 1), y0 = Math.min(Math.floor(v), mesh.rows - 1);
    const fx = u - x0, fy = v - y0;
    const a = verts[y0 * nx + x0], b = verts[y0 * nx + x0 + 1], c = verts[(y0 + 1) * nx + x0], d = verts[(y0 + 1) * nx + x0 + 1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }

  /** Region id under a scene position, sampled exactly like the shader (nearest texel). */
  function idAt(x, z) {
    const col = Math.floor((x / sizeKm.w + 0.5) * iw);
    const row = Math.floor((z / sizeKm.h + 0.5) * ih);
    if (col < 0 || row < 0 || col >= iw || row >= ih) return 0;
    return idd[row * iw + col];
  }

  return { heightM, idAt, texelKm, maxM: Math.max(maxM, 0) };
}

/**
 * Where does the ray through a screen point (px from the viewport centre, y up) hit
 * the terrain? Marches down the ray from above the highest peak, then bisects.
 * @param {(hM: number) => number} liftKm  the vertical curve currently rendered
 * @param {{ id: number, km: number } | null} [raised]  a state drawn as a block lifted by km
 * @param {((id: number) => number) | null} [prismKm]  a `prisms` layer's per-region lift, in km
 * @returns {{ x: number, y: number, z: number, id: number }}
 */
export function pickTerrain(cam, viewport, sx, sy, field, liftKm, raised = null, prismKm = null) {
  const { toCam } = basis(cam.yaw, cam.pitch);
  const [gx, gz] = groundPoint(cam, sx, sy, viewport);
  const sinP = Math.max(toCam[1], 1e-3);
  const cosP = Math.max(Math.hypot(toCam[0], toCam[2]), 1e-3);
  // The ray has to start above everything the vertex shader draws, prisms included, or
  // it would begin inside a raised region and march out of the bottom of it.
  const top = liftKm(field.maxM) + 1 + (raised ? raised.km : 0) + (prismKm ? prismKm(-1) : 0);
  const sMax = top / sinP;
  // half a texel sideways, or 2 km vertically, whichever is the smaller step
  const ds = Math.max(0.05, Math.min((0.5 * field.texelKm) / cosP, 2 / sinP));
  const at = (s) => [gx + toCam[0] * s, toCam[1] * s, gz + toCam[2] * s];
  const surface = (x, z) => {
    const id = field.idAt(x, z);
    return liftKm(field.heightM(x, z))
      + (raised && id === raised.id ? raised.km : 0)
      + (prismKm ? prismKm(id) : 0);
  };
  const below = (p) => p[1] <= surface(p[0], p[2]);
  let sAbove = sMax;
  for (let s = sMax - ds; s >= 0; s -= ds) {
    if (below(at(s))) {
      let lo = s, hi = sAbove;
      for (let i = 0; i < 10; i++) {
        const m = (lo + hi) / 2;
        if (below(at(m))) lo = m; else hi = m;
      }
      // The point is a hair above the surface and the id is a hair inside it. They differ
      // only on an upright side, a column's or the block's, which belongs to what it is the
      // side of and not to the ground in front of it.
      const p = at(hi), inside = at(lo);
      return { x: p[0], y: p[1], z: p[2], id: field.idAt(inside[0], inside[2]) };
    }
    sAbove = s;
  }
  return { x: gx, y: 0, z: gz, id: field.idAt(gx, gz) };
}

/** Screen position (px from the viewport centre, y up) of a ground location, on top of the terrain. */
export function projectGround(cam, viewport, x, z, field, liftKm, raised = null, prismKm = null) {
  return [...groundProjector(cam, viewport, field, liftKm, raised, prismKm)(x, z)];
}

/**
 * `projectGround` for a whole frame's markers: one camera basis, and one array that
 * every call writes into, so the caller must read the result before the next call.
 * @returns {(x: number, z: number) => number[]}
 */
export function groundProjector(cam, viewport, field, liftKm, raised = null, prismKm = null) {
  const toScreen = projector(cam, viewport);
  const out = [0, 0];
  return (x, z) => {
    const id = field.idAt(x, z);
    const y = liftKm(field.heightM(x, z))
      + (raised && id === raised.id ? raised.km : 0)
      + (prismKm ? prismKm(id) : 0);
    return toScreen(x, y, z, out);
  };
}

/**
 * A coarse "where the model actually is" mask from the ID raster: one cell per ~50 km,
 * set wherever any texel in it belongs to a region (PLAN.md F2).
 *
 * The camera clamp needs to know how far the view has strayed from the model, and every
 * cheaper shape for that is wrong somewhere. One box round India has corners in
 * Afghanistan and in the ocean south-east of Sri Lanka; its convex hull fixes the
 * corners and spans the 1,200 km of the Bay of Bengal between the mainland and the
 * Andamans; the 36 units' own boxes fix that and still have offshore corners of their
 * own, one level down. A mask has none of those problems and is about 4,700 bytes.
 *
 * @param {{ ids: { width: number, height: number, data: ArrayLike<number> } }} tier
 * @param {{ w: number, h: number }} sizeKm
 * @param {number} [onlyId]  keep just one unit's land, for the state view
 */
export function landMask(tier, sizeKm, onlyId = 0) {
  const { width: w, height: h, data } = tier.ids;
  const cols = Math.max(1, Math.round(sizeKm.w / LAND_CELL_KM));
  const rows = Math.max(1, Math.round(sizeKm.h / LAND_CELL_KM));
  const cells = new Uint8Array(cols * rows);
  for (let y = 0; y < h; y++) {
    const row = Math.min(rows - 1, Math.floor((y / h) * rows)) * cols;
    for (let x = 0; x < w; x++) {
      const id = data[y * w + x];
      if (!id || (onlyId && id !== onlyId)) continue;
      cells[row + Math.min(cols - 1, Math.floor((x / w) * cols))] = 1;
    }
  }
  return { cols, rows, cellW: sizeKm.w / cols, cellH: sizeKm.h / rows, x0: -sizeKm.w / 2, z0: -sizeKm.h / 2, cells };
}

export const LAND_CELL_KM = 50;

/** Units below this size are hard to hit on a phone and win ties within the bias radius. */
export const SMALL_UNIT_KM2 = 12000;
export const BIAS_RADIUS_PX = 24;
export const BIAS_STEP_PX = 6;

/**
 * Touch picking bias (PLAN.md section 3): if the finger landed on a big region or the
 * sea but a small unit lies within about 24 px, take the smallest such unit. Samples a
 * 6 px grid inside the radius (about 50 picks, well under a frame) so that a state a
 * few pixels wide cannot slip between samples.
 * @param {(sx: number, sy: number) => number} idAtScreen
 * @param {(id: number) => number} areaOf  km² of a unit, Infinity when unknown
 */
export function biasedPick(sx, sy, idAtScreen, areaOf) {
  const centre = idAtScreen(sx, sy);
  const small = (id) => id > 0 && areaOf(id) < SMALL_UNIT_KM2;
  if (small(centre)) return centre;
  let best = 0, bestKey = Infinity;
  for (let dy = -BIAS_RADIUS_PX; dy <= BIAS_RADIUS_PX; dy += BIAS_STEP_PX) {
    for (let dx = -BIAS_RADIUS_PX; dx <= BIAS_RADIUS_PX; dx += BIAS_STEP_PX) {
      const d2 = dx * dx + dy * dy;
      if (d2 > BIAS_RADIUS_PX * BIAS_RADIUS_PX) continue;
      const id = idAtScreen(sx + dx, sy + dy);
      if (!small(id)) continue;
      const key = areaOf(id) * 1e6 + d2;          // smallest unit first, then nearest
      if (key < bestKey) { best = id; bestKey = key; }
    }
  }
  return best || centre;
}
