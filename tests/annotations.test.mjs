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

test('note saves and deletion stay in order without blocking a different note', async t => {
  const first = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(init.body ? JSON.parse(init.body).title : init.method);
    if (calls.length === 1) await first.promise;
    return Response.json({});
  });
  const save = (id, title) => api.saveNote({ id, title, content_html: '' });
  const pending = [save('a', 'first'), save('a', 'second'), api.deleteNote('a')];
  await save('b', 'independent');
  assert.deepEqual(calls, ['first', 'independent']);
  first.resolve();
  await Promise.all(pending);
  assert.deepEqual(calls, ['first', 'independent', 'second', 'DELETE']);
});

test('watchlist changes queue behind an earlier write and recover from failure', async t => {
  const first = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body).symbols);
    if (calls.length === 1) return first.promise;
    return Response.json({});
  });
  const failed = api.saveWatchlist({ symbols: ['EURUSD'] });
  const latest = api.saveWatchlist({ symbols: ['GBPUSD'] });
  assert.deepEqual(calls, [['EURUSD']]);
  first.resolve(Response.json({}, { status: 500 }));
  await assert.rejects(failed);
  await latest;
  assert.deepEqual(calls, [['EURUSD'], ['GBPUSD']]);
});
