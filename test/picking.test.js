// @ts-check
// The pointer ray against the model (src/engine/picking.js): a tap on something that stands
// up has to answer with the thing, on its top and on its side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickTerrain, projectGround } from '../src/engine/picking.js';

const cam = { x: 0, z: 0, yaw: 0, pitch: 50, zoom: 1000 };
const viewport = { w: 1000, h: 1000 };
// Flat ground: state 1 north of z = 0, state 2 south of it. Seen from the south.
const field = { heightM: () => 0, idAt: (_x, z) => (z < 0 ? 1 : 2), texelKm: 4, maxM: 0 };
const flat = () => 0;
const column = (id) => (id === 1 || id === -1 ? 200 : 0);

test('a tap on a raised state answers with it, on its top and on its side', () => {
  const [tx, ty] = projectGround(cam, viewport, 0, -40, field, flat, null, column);
  const top = pickTerrain(cam, viewport, tx, ty, field, flat, null, column);
  assert.equal(top.id, 1);
  assert.ok(Math.abs(top.y - 200) < 1 && Math.abs(top.z + 40) < 1);
  // Half way down the side that faces the camera: the screen midpoint of its two edges.
  const [, y1] = projectGround(cam, viewport, 0, -1e-6, field, flat, null, column);
  const [, y0] = projectGround(cam, viewport, 0, 0, field, flat, null, column);
  const side = pickTerrain(cam, viewport, 0, (y0 + y1) / 2, field, flat, null, column);
  assert.equal(side.id, 1);
  assert.ok(side.y > 50 && side.y < 150);
});

test('the ground in front of a raised state is still its own', () => {
  const [x, y] = projectGround(cam, viewport, 0, 60, field, flat, null, column);
  assert.equal(pickTerrain(cam, viewport, x, y, field, flat, null, column).id, 2);
});
