import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { fileURLToPath } from 'node:url';

const vite = await createServer({
  root: fileURLToPath(new URL('../frontend/', import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
test.after(() => vite.close());

const store = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  },
});

const rbs = await vite.ssrLoadModule('/src/replayBrokerSpecs.ts');
const { ReplayAccountSimulator } = await vite.ssrLoadModule('/src/replaySimulator.ts');
const jr = await vite.ssrLoadModule('/src/journalReview.ts');
const { api } = await vite.ssrLoadModule('/src/api.ts');

test('replayBrokerSpecs handles NY17 rollover on DST transition Sundays and forex/stock calcModes', () => {
  // 2026-03-08 21:00 UTC is DST transition Sunday in US (EDT UTC-4 => +3h server offset, i.e. 10800000 ms)
  const springForwardUtc = Date.UTC(2026, 2, 8, 22, 0, 0);
  assert.equal(rbs.expectedNy17OffsetMs(springForwardUtc), 3 * 3600 * 1000);
  // 2026-11-01 22:00 UTC is fallback Sunday in US (EST UTC-5 => +2h server offset, i.e. 7200000 ms)
  const fallBackUtc = Date.UTC(2026, 10, 1, 22, 30, 0);
  assert.equal(rbs.expectedNy17OffsetMs(fallBackUtc), 2 * 3600 * 1000);

  const fxSpec = rbs.resolveInstrumentSpec('MYCUSTOM5', 5, {
    digits: 5, point: 0.00001, calc_mode: 5, contract_size: 100000,
  });
  assert.equal(fxSpec.assetClass, 'forex');

  const stockSpec32 = rbs.resolveInstrumentSpec('MYSTK32', 2, {
    digits: 2, point: 0.01, calc_mode: 32, contract_size: 1,
  });
  assert.equal(stockSpec32.assetClass, 'stock');

  const stockSpec38 = rbs.resolveInstrumentSpec('MYSTK38', 2, {
    digits: 2, point: 0.01, calc_mode: 38, contract_size: 1,
  });
  assert.equal(stockSpec38.assetClass, 'stock');
});

test('replaySimulator enforces rewind guard, immediate spread SL closure, modifyPosition trailing baseline, and completed empty plans', () => {
  const symbol = 'EURUSD';
  const lookupRate = () => 1;
  const sim = new ReplayAccountSimulator('qa-sim');

  // 1. Place market position at bar time 1000, set trail plan, then rewind to bar time 900 -> should be ignored
  const mkt = sim.placeMarketOrder({
    symbol, side: 'BUY', lots: 0.02, bid: 1.1000, askOverride: 1.1001, digits: 5, currentBarTime: 1000, lookupRate,
  });
  assert.equal(mkt.ok, true);
  sim.setPlan(mkt.position.id, { trail: 0.0010, targets: [] });
  sim.processMarketBar({ time: 900, open: 1.0900, high: 1.0900, low: 1.0800, close: 1.0800 }, {
    symbol, digits: 5, isBarStep: true, isLiveStream: false, skipGapCheck: true, askOverride: 1.0801, lookupRate,
  });
  assert.equal(sim.getSnapshot().openPositions.length, 1);

  // 2. modifyPosition resets lastEvaluatedBid so trailing does not misfire from stale bid
  const modRes = sim.modifyPosition({ id: mkt.position.id, sl: 1.0990, tp: null, currentBid: 1.1005 });
  assert.equal(modRes.ok, true);
  const posAfterMod = sim.getSnapshot().openPositions.find((p) => p.id === mkt.position.id);
  assert.equal(posAfterMod.sl, 1.0990);

  // 3. Complete non-trail targets clears empty plan
  const sim2 = new ReplayAccountSimulator('qa-sim-plan-clear');
  const mkt2 = sim2.placeMarketOrder({
    symbol, side: 'BUY', lots: 0.02, bid: 1.1000, askOverride: 1.1001, digits: 5, currentBarTime: 1000, lookupRate,
  });
  sim2.setPlan(mkt2.position.id, { targets: [[1.1020, 0.01]] });
  sim2.processMarketBar({ time: 1001, open: 1.1020, high: 1.1025, low: 1.1018, close: 1.1022 }, {
    symbol, digits: 5, isBarStep: false, isLiveStream: true, skipGapCheck: true, askOverride: 1.1023, lookupRate,
  });
  const posLeft = sim2.getSnapshot().openPositions[0];
  assert.equal(posLeft.lots, 0.01);
  assert.equal(posLeft.plan, undefined);

  // 4. Pending order filled during bar where SL is already breached inside spread closes cleanly instead of vanishing
  const sim3 = new ReplayAccountSimulator('qa-sim-spread-sl');
  sim3.savePending({
    id: 0, symbol, kind: 'BUY_LIMIT', price: 1.1000, lots: 0.01, sl: 1.0995, tp: 1.1050,
  }, 1.1010, 1.1011);
  assert.equal(sim3.pendingOrders().length, 1);
  // Bar moves down through 1.1000 AND breaches SL 1.0995 in live demo stream
  sim3.processMarketBar({ time: 2000, open: 1.0990, high: 1.0992, low: 1.0985, close: 1.0988 }, {
    symbol, digits: 5, isBarStep: false, isLiveStream: true, skipGapCheck: true, askOverride: 1.0991, lookupRate,
  });
  assert.equal(sim3.pendingOrders().length, 0);
  assert.equal(sim3.getSnapshot().openPositions.length, 0);
  assert.equal(sim3.getSnapshot().closedTrades.length, 1);
  assert.equal(sim3.getSnapshot().closedTrades[0].reason, 'SL');
});

test('journalReview performs case-insensitive custom_fields lookup in reviewValue and matchesTrade', () => {
  const entry = {
    id: 'e1',
    symbol: 'EURUSD',
    status: 'win',
    custom_fields: { Setup: 'Breakout', mistake: 'Late' },
  };
  assert.equal(jr.reviewValue(entry, 'setup'), 'Breakout');
  assert.equal(jr.reviewValue(entry, 'SETUP'), 'Breakout');
  assert.equal(jr.matchesTrade(entry, { 'field.setup': 'Breakout', 'field.MISTAKE': 'Late' }, 'UTC'), true);
  assert.equal(jr.matchesTrade(entry, { 'field.setup': 'Reversal' }, 'UTC'), false);
});

test('orderedFetch GET path recovers after a rejected prior request', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) throw new Error('network hiccup');
    return Response.json({ journals: [], active_journal_id: 'default' });
  });
  await assert.rejects(() => api.getJournals(), /network hiccup/);
  const second = await api.getJournals();
  assert.equal(second.active_journal_id, 'default');
});
