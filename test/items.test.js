// @ts-check
// The census maps share one list of districts and ship a number each (src/engine/items.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { joinItems } from '../src/engine/items.js';

test('each value goes to its own item, and a null is no item at all', () => {
  const shared = { items: [{ id: 'a', population: 1 }, { id: 'b', population: 2 }, { id: 'c', population: 3 }] };
  const layer = joinItems({ id: 'x', note: 'n', items_from: 'f.json', item_values: [5, null, 0] }, shared);
  assert.deepEqual(layer, { id: 'x', note: 'n', items: [{ id: 'a', population: 1, value: 5 }, { id: 'c', population: 3, value: 0 }] });
  assert.deepEqual(shared.items[0], { id: 'a', population: 1 }, 'the shared list is left as it was');
});

test('a list of another length is refused, not drawn on the wrong districts', () => {
  assert.throws(() => joinItems({ id: 'x', items_from: 'f.json', item_values: [1] }, { items: [] }), /1 values for the 0 items/);
});

test('every layer shipped as values has one for each item of its list', () => {
  const data = new URL('../public/data/', import.meta.url);
  const json = (rel) => JSON.parse(String(readFileSync(new URL(rel, data))));
  const layers = readdirSync(new URL('layers/', data)).filter((n) => n.endsWith('.json')).map((n) => json(`layers/${n}`))
    .filter((l) => l.items_from);
  assert.ok(layers.length > 0);
  for (const l of layers) assert.equal(joinItems(l, json(l.items_from)).items.length, l.count, l.id);
});
