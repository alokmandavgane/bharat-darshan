// @ts-check
// The backdrop ships no relief where no view can show it (pipeline/03_world.py, unseen).
// How much of it that is, the engine decides: this holds the shipped raster to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodePack } from '../src/engine/pack.js';
import { COVERED_KM } from '../src/engine/world.js';

const read = (rel) => readFileSync(new URL(`../public/data/${rel}`, import.meta.url));

test('the flat centre of the backdrop stays under what the plate always covers', () => {
  const { header } = decodePack(gunzipSync(read('terrain/world-heights.bin.gz')));
  const { width_km: w, height_km: h } = JSON.parse(String(read('manifest.json'))).grid;
  const [flatW, flatH] = header.flat_km;
  // A pixel at the hole's edge can read 82 km inward: 66 of occlusion and a texel.
  assert.ok(flatW > 0 && flatW <= w - 2 * (COVERED_KM + 82), `${flatW} km across`);
  assert.ok(flatH > 0 && flatH <= h - 2 * (COVERED_KM + 82), `${flatH} km down`);
});
