import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../frontend/src/api.ts';

test('switching back waits for queued saves without delaying other symbols', async (t) => {
  const calls = [];
  const first = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url.split('/').pop(), init.body ? JSON.parse(init.body).drawings[0] : 'read']);
    if (calls.length === 1) await first.promise;
    return Response.json({});
  });
  const saves = [api.saveDrawings('A', [1]), api.saveDrawings('A', [2]), api.getDrawings('A')];
  await api.getDrawings('B');
  assert.deepEqual(calls, [['A', 1], ['B', 'read']]);
  first.resolve();
  await Promise.all(saves);
  assert.deepEqual(calls.slice(2), [['A', 2], ['A', 'read']]);
});

test('a rejected chart note save does not block a later retry', async (t) => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: ++count === 1 ? 500 : 200 }));
  const first = api.saveChartNotes('X', []);
  const retry = api.saveChartNotes('X', []);
  await assert.rejects(first);
  await retry;
  assert.equal(count, 2);
});
