import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { fileURLToPath } from 'node:url';

const vite = await createServer({
  root: fileURLToPath(new URL('../frontend/', import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
test.after(() => vite.close());
globalThis.window = new EventTarget();
const data = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
  removeItem: key => data.delete(key),
} });
const { createJournalStore } = await vite.ssrLoadModule('/src/journalStore.ts');

function setup(t) {
  data.clear();
  const store = createJournalStore();
  t.after(() => store.destroy());
  return store;
}

test('a pending save cannot resurrect a deleted entry', async (t) => {
  const store = setup(t);
  const pending = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(init.method);
    if (init.method === 'POST') await pending.promise;
    return Response.json({ id: 'one' });
  });
  const save = store.saveEntry({ id: 'one', title: 'draft' });
  const remove = store.deleteEntry('one');
  pending.resolve();
  await save;
  const afterSave = store.getEntry('one');
  await remove;
  assert.deepEqual(calls, ['POST', 'DELETE']);
  assert.equal(afterSave, null);
  assert.equal(store.getEntry('one'), null);
});

test('MT5 sync protects offline edits, pending deletes and account boundaries', async (t) => {
  const store = setup(t);
  const status = { connected: true, account_login: 12, server: 'demo' };
  store.getSettings().accounts['12|demo'] = { start_date_ms: 1000 };
  let login = 13;
  let syncs = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.startsWith('/api/trade-history')) {
      return Response.json({ account_login: login, server: 'demo', open_positions: [], closed_trades: [] });
    }
    if (url.endsWith('/sync-mt5')) {
      syncs++;
      return Response.json({ entries: [{ id: 'one', title: 'old' }, { id: 'two' }, { id: 'three' }] });
    }
    return Response.json({}, { status: 503 });
  });
  await store.saveEntry({ id: 'one', title: 'offline' });
  await store.deleteEntry('two');
  assert.equal((await store.syncActiveAccountFromMt5(status)).status, 'error');
  assert.equal(syncs, 0);
  login = 12;
  assert.equal((await store.syncActiveAccountFromMt5(status)).status, 'synced');
  assert.equal(store.getEntry('one').title, 'offline');
  assert.equal(store.getEntry('two'), null);
  assert.ok(store.getEntry('three'));
});
