// @ts-check
// A layer whose items are a list it shares with others, plus one value of its own for each
// (pipeline/04_layers.py, census_districts).

/**
 * The layer as if it had carried its items itself. A null value is a region the layer has
 * no number for, which is no item of its.
 * @param {any} layer   the layer's file: `item_values` in the order of the shared list
 * @param {{ items: any[] }} shared  the file `items_from` names
 */
export function joinItems(layer, shared) {
  const { items_from: from, item_values: values, ...rest } = layer;
  if (values?.length !== shared.items.length) {
    throw new Error(`${layer.id}: ${values?.length} values for the ${shared.items.length} items of ${from}`);
  }
  return { ...rest, items: shared.items.map((it, i) => ({ ...it, value: values[i] })).filter((it) => it.value !== null) };
}
