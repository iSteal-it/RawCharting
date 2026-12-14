import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrawing, deserializeDrawing, drawingTypes } from '../frontend/node_modules/@luxalgo/vela/dist/index.js';
import { installPositionPlacement, noteOrigin } from '../frontend/src/chartPlacement.ts';

installPositionPlacement();
const projector = {
  xOf: time => time / 1000,
  yOf: price => 500 - price,
  pxToPoint: (x, y) => ({ time: x * 1000, price: 500 - y }),
};
const entry = { time: 450000, price: 200 };

function finish(type, target) {
  const draft = createDrawing(type, { paneId: 'price', anchors: [{ ...entry }, { ...target }] });
  draft.onPlaced(projector);
  return deserializeDrawing(JSON.parse(JSON.stringify(draft.serialize())));
}

for (const time of [180000, 720000, 435000]) {
  for (const price of [120, 280]) {
    test(`position keeps preview at time ${time}, price ${price} through save and reload`, () => {
      const target = { time, price };
      const result = finish('position', target);
      assert.deepEqual(result.anchors, [
        entry, { time, price: entry.price - (price - entry.price) / 2 }, target,
      ]);
    });
  }
}

test('coincident clicks still create a usable default position', () => {
  const result = finish('position', entry);
  assert.ok(result.anchors[2].time > entry.time);
});

for (const { type } of drawingTypes()) {
  test(`${type} preserves horizontal placement and drag previews on commit`, () => {
    for (const direction of [-1, 1]) {
      const draft = createDrawing(type, { paneId: 'price' });
      const count = draft.anchorSchema().min;
      for (let i = 0; i < count; i++) {
        const point = { time: entry.time + direction * i * 55000, price: 200 + (i % 3) * 30 };
        const preview = draft.placeAnchor(i, { ...point }, projector, true);
        const actual = draft.placeAnchor(i, point, projector, false);
        assert.deepEqual(actual, preview);
        draft.anchors.push(actual);
      }
      const times = draft.anchors.map(a => a.time);
      // Arc geometry uses the midpoint even before the apex handle is centered.
      if (type === 'arc') times[2] = (times[0] + times[1]) / 2;
      if (type === 'position') times.push(times[1]);
      draft.onPlaced(projector);
      const reload = () => deserializeDrawing(JSON.parse(JSON.stringify(draft.serialize())));
      assert.deepEqual(reload().anchors.map(a => a.time), times);
      draft.anchors = draft.translateBody(direction * 90000, 15, structuredClone(draft.anchors));
      assert.deepEqual(reload().anchors, draft.anchors);
      draft.dragHandle(0, { time: 510000, price: 220 });
      draft.constrainHandleDrag(0);
      assert.deepEqual(reload().anchors, draft.anchors);
    }
  });
}

test('pinning near the right or bottom edge only reserves a draggable header', () => {
  assert.deepEqual(noteOrigin(900, 570, 1000, 20, 600), { x: 900, y: 570 });
  assert.deepEqual(noteOrigin(999, 619, 1000, 20, 600), { x: 948, y: 586 });
});
