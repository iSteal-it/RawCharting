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
const { ReplayAccountSimulator, calculateRiskOrderPlan, parseRrRatio } = await vite.ssrLoadModule('/src/replaySimulator.ts');
const jr = await vite.ssrLoadModule('/src/journalReview.ts');
const { api } = await vite.ssrLoadModule('/src/api.ts');
const { replayTimestamp, loadReplaySeries } = await vite.ssrLoadModule('/src/replayDate.ts');
const { foldReplayPrefix, findReplayBar, candleWindow, createReplayFeed } =
  await vite.ssrLoadModule('/src/replayTickSource.ts');
const { coalesceReplayTicks, maxUpdatesForInterval, createReplayClock } =
  await vite.ssrLoadModule('/src/replayClock.ts');

test('a quiet hour cannot replace the paused price or erase the last wick', async () => {
  const start = Date.UTC(2026, 0, 2, 8);
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = async url => {
      const from = Number(new URL(url, 'http://localhost').searchParams.get('from_ms'));
      return Response.json(from === start ? [[start, 103], [start+1000, 101]] : [[from, 110]]);
    };
    const feed = createReplayFeed(() => [{time:start,high:130,low:70,close:80}]);
    const page = await feed.page('TEST','4h',{time:start, open:100},
      {time:start+1000,price:NaN,ordinal:Infinity}, new AbortController().signal);
    assert.equal(page.prefix.price, 101);
    assert.equal(page.prefix.high, 103);
    assert.equal(page.prefix.low, 100);
    assert.equal(page.future[0].price, 110);
  } finally { globalThis.fetch = saved; }
});

test('100x playback keeps intrabar quotes for open positions on a 4h chart', async () => {
  const saved = { fetch:globalThis.fetch, window:globalThis.window, document:globalThis.document };
  const start = Date.UTC(2026,0,2,8);
  const bar = {time:start,open:100,high:105,low:90,close:101};
  let run;
  const stepped = Promise.withResolvers();
  try {
    globalThis.window = { setTimeout: cb => { run = cb; return 1; }, clearTimeout() {} };
    globalThis.document = {hidden:true};
    const prices = [100,91,100,103,104,101];
    globalThis.fetch = async () => Response.json(prices.map((p,i) => [start+i*1000,p]));
    const seen = [];
    const replay = {
      state: {active:true, nextTime:start},
      setTicks() {},
      stepUpdate() {
        seen.push(...(clock.stepQuotes ?? [clock.point]).map(q => q.price));
        clock.pause();
        stepped.resolve();
      },
    };
    const clock = createReplayClock({chart:{replay},market:()=>({symbol:'TEST',tf:'4h'}),
      series:()=>undefined, lookup:()=>bar, interval:()=>10, hasActiveTrades:()=>true,
      changed() {}, warn:stepped.reject });
    clock.play();
    run();
    await stepped.promise;
    assert.deepEqual(seen,[100,91]);
  } finally { Object.assign(globalThis,saved); }
});

test('risk controls enforce the displayed minimum and reject rounded breakeven targets', () => {
  const base = { balance:1e6, riskPct:1, sl:1.0991, rr:1, includeCommission:false,
    commissionPerLot:8, spec:rbs.resolveHeuristicSpec('EURUSD',5), bid:1.1, ask:1.1001, lookupRate:()=>null };
  assert.equal(calculateRiskOrderPlan({...base,riskPct:0.001}).ok,false);
  assert.equal(calculateRiskOrderPlan({...base,riskPct:0.01}).ok,true);
  assert.equal(calculateRiskOrderPlan({...base,rr:0.001}).ok,false);
  assert.equal(calculateRiskOrderPlan({...base,sl:1.101,rr:0.001}).ok,false);
});

test('a paused clock survives repeated timeframe changes across a date boundary', () => {
  const time = Date.UTC(2026, 0, 2, 9, 1, 12);
  const origin = Date.UTC(2026, 0, 1, 0, 30);
  for (const [tf, minutes, expected] of [['5m',5,'09:00'], ['15m',15,'09:00'],
      ['30m',30,'09:00'], ['1h',60,'08:30'], ['5m',5,'09:00']]) {
    const bars = Array.from({length: 500}, (_, i) => ({time: origin + i*minutes*60000}));
    const bar = findReplayBar(bars, tf, time);
    assert.equal(new Date(bar.time).toISOString().slice(0,16), '2026-01-02T'+expected);
    assert.ok(candleWindow(bar.time, tf).end > time);
  }
});

test('a forming hourly candle uses completed minutes and observed ticks only', () => {
  const time = Date.UTC(2026, 0, 2, 9, 0, 2);
  const minutes = [{time: time-62000, high:104, low:99, volume:2},
    {time: time-2000, high:150, low:50, volume:100}];
  const ticks = [{time:time-1000, price:105, ordinal:0}, {time, price:103, ordinal:0},
    {time, price:97, ordinal:1}, {time:time+1, price:90, ordinal:0}];
  const partial = foldReplayPrefix(100, minutes, ticks, ticks[1]);
  assert.deepEqual(partial, {open:100, high:105, low:99, price:103, time, ordinal:0, volume:4});
  const later = foldReplayPrefix(100, minutes, ticks, ticks[3]);
  assert.equal(later.price, 90);
  assert.equal(later.low, 90);
});

test('switching charts resumes on the very next quote even within one millisecond', async () => {
  const saved = globalThis.fetch;
  const start = Date.UTC(2026,0,2,9);
  const time = start+2000;
  try {
    globalThis.fetch = async () => Response.json([[start,100],[time,102],[time,101],[time+1,96]]);
    const feed = createReplayFeed(() => undefined);
    const bar = {time:start, open:100, high:150, low:50, close:80};
    const point = {time,price:102,ordinal:0};
    for (const tf of ['5m','15m','30m','1h','5m']) {
      const page = await feed.page('TEST',tf,bar,point,new AbortController().signal);
      assert.equal(page.prefix.price, 102);
      assert.equal(page.prefix.low, 100);
      assert.deepEqual(page.future.map(t=>t.price), [101,96]);
    }
  } finally { globalThis.fetch = saved; }
});

test('date replay uses chart time, including offset zones, and rejects skipped times', () => {
  assert.equal(replayTimestamp('2025-01-01', '00:00', '+05:30'), Date.UTC(2024, 11, 31, 18, 30));
  assert.equal(replayTimestamp('2025-01-01', '00:00', 'America/New_York'), Date.UTC(2025, 0, 1, 5));
  assert.throws(() => replayTimestamp('2025-03-09', '02:15', 'America/New_York'), /does not exist/);
  assert.throws(() => replayTimestamp('2099-01-01', '00:00', 'Etc/UTC'), /past/);
});

test('date replay keeps 3000 prior candles plus the target and playback queue across pages', async () => {
  const target = Date.UTC(2025, 0, 1);
  const bars = Array.from({length: 4100}, (_, i) => ({time: target + (i - 4000) * 60000}));
  const result = await loadReplaySeries(target, 60000, new AbortController().signal, async (count, to) => {
    assert.ok(count <= 50000);
    return { bars: bars.filter(b => b.time <= to).slice(-Math.min(count, 1200)) };
  });
  assert.equal(result.partial, false);
  assert.deepEqual(result.series, bars.slice(1000));
});

test('date replay reports limited history, market gaps, unavailable data and cancellation', async () => {
  const controller = new AbortController();
  const bars = [{ time: 1000 }, { time: 5000 }];
  const load = target => loadReplaySeries(target, 1000, controller.signal, async () => ({ bars }));
  const result = await load(3000);
  assert.equal(result.partial, true);
  assert.deepEqual(result.series, bars);
  await assert.rejects(load(500), /No history/);
  controller.abort();
  await assert.rejects(load(3000), {name: 'AbortError'});
});

test('candleWindow handles multi-month bars and replay feed skips empty hours & clips sub-minute fallback', async () => {
  rbs.setActiveBrokerOffsetMs(0);
  const w3m = candleWindow(Date.UTC(2026, 0, 1), '3M');
  assert.equal(w3m.start, Date.UTC(2026, 0, 1));
  assert.equal(w3m.end, Date.UTC(2026, 3, 1));

  const saved = globalThis.fetch;
  try {
    const start = Date.UTC(2026, 0, 2, 0);
    // 1D bar where 00:00..02:00 are empty and ticks resume at 02:15
    globalThis.fetch = async (url) => {
      const u = new URL(String(url), 'http://127.0.0.1');
      if (u.pathname === '/api/replay/ticks') {
        const from = Number(u.searchParams.get('from_ms'));
        const to = Number(u.searchParams.get('to_ms'));
        const quote = Date.UTC(2026, 0, 2, 2, 15);
        return Response.json(quote >= from && quote < to ? [[quote, 1.1025]] : []);
      }
      return Response.json({ bars: [] });
    };
    const feed = createReplayFeed(() => undefined);
    const bar4h = { time: start, open: 1.1, high: 1.105, low: 1.099, close: 1.1025 };
    const pg = await feed.page('TEST', '4h', bar4h, null, new AbortController().signal);
    assert.equal(pg.future.length, 1);
    assert.equal(pg.future[0].price, 1.1025);

    // Sub-minute 15s fallback must only emit ticks inside [00:00:15, 00:00:30)
    const minBar = { time: start, open: 1.1, high: 1.105, low: 1.095, close: 1.102 };
    const feed15 = createReplayFeed((_, tf) => tf === '1m' ? [minBar] : undefined);
    globalThis.fetch = async () => Response.json([]);
    const bar15s = { time: start + 15000, open: 1.1, high: 1.103, low: 1.098, close: 1.101 };
    const pg15 = await feed15.page('TEST', '15s', bar15s, null, new AbortController().signal);
    assert.ok(pg15.future.every(t => t.time >= start + 15000 && t.time < start + 30000));
  } finally {
    globalThis.fetch = saved;
  }
});

test('loadReplaySeries includes server-midnight bars ahead of UTC Date.now() and checks barStart', async () => {
  const futureLabel = Date.now() + 3_600_000;
  const bars = [
    { time: futureLabel - 86_400_000 },
    { time: futureLabel },
  ];
  const res = await loadReplaySeries(
    futureLabel - 2 * 3_600_000,
    86_400_000,
    new AbortController().signal,
    async (_c, to) => ({ bars: bars.filter(b => b.time <= to) }),
    t => t - 7_200_000,
  );
  assert.equal(res.series.length, 2);
  assert.equal(res.series[1].time, futureLabel);
});

test('coalesceReplayTicks preserves exact intrabar extremes, volume, and chronological rawTicks while 1h tick cache avoids per-candle fetches', async () => {
  assert.equal(maxUpdatesForInterval(10), 3);
  assert.equal(maxUpdatesForInterval(1000), 60);
  const ticks = Array.from({ length: 120 }, (_, i) => ({
    time: 1000 + i * 100,
    price: i === 45 ? 1.125 : i === 88 ? 1.085 : 1.10 + (i % 5) * 0.001,
    volume: 2,
    ordinal: 0,
  }));
  const coalesced = coalesceReplayTicks(ticks, 3);
  assert.equal(coalesced.length, 3);
  assert.equal(coalesced[1].high, 1.125);
  assert.equal(coalesced[2].low, 1.085);
  assert.equal(coalesced.reduce((s, c) => s + (c.volume ?? 0), 0), 240);
  assert.equal(coalesced[1].rawTicks?.length, 40);

  let tickFetchCount = 0;
  const saved = globalThis.fetch;
  try {
    const start = Date.UTC(2026, 0, 2, 9);
    globalThis.fetch = async (url) => {
      const u = new URL(String(url), 'http://127.0.0.1');
      if (u.pathname === '/api/replay/ticks') {
        tickFetchCount += 1;
        return Response.json([[start + 1000, 1.1001], [start + 301000, 1.1002], [start + 601000, 1.1003]]);
      }
      return Response.json({ bars: [] });
    };
    const feed = createReplayFeed(() => undefined);
    for (let i = 0; i < 3; i++) {
      await feed.page('EURUSD', '5m', { time: start + i * 300000, open: 1.1, high: 1.11, low: 1.09, close: 1.1 }, null, new AbortController().signal);
    }
    assert.equal(tickFetchCount, 1);
  } finally {
    globalThis.fetch = saved;
  }
});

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

test('replaySimulator processReplayQuotes batches thousands of ticks with single trailing notify and exact fills', () => {
  rbs.setActiveBrokerOffsetMs(null);
  const symbol = 'EURUSD';
  const lookupRate = () => 1;
  const sim = new ReplayAccountSimulator('qa-sim-batch');
  sim.resetAccount();

  const startMs = Date.UTC(2026, 0, 6, 21, 0, 0); // Tuesday -> Wednesday rollover charges swap
  const openRes = sim.placeMarketOrder({
    symbol,
    side: 'BUY',
    lots: 0.1,
    sl: 1.095,
    tp: 1.115,
    bid: 1.1,
    askOverride: 1.1001,
    digits: 5,
    marketTime: startMs,
    lookupRate,
  });
  assert.equal(openRes.ok, true);

  let notifyCount = 0;
  sim.onChange(() => {
    notifyCount += 1;
  });

  // Build 5,000 ticks crossing NY 17:00 rollover (22:00 UTC in winter UTC+2) without touching SL/TP
  const quotes = [];
  for (let i = 0; i < 5000; i += 1) {
    quotes.push({
      time: startMs + (i + 1) * 1000,
      price: i === 4999 ? 1.1051 : 1.099 + ((i % 40) * 0.0002),
    });
  }

  const t0 = performance.now();
  const closedNone = sim.processReplayQuotes(quotes, { symbol, digits: 5, lookupRate });
  const elapsedMs = performance.now() - t0;

  assert.equal(closedNone.length, 0);
  assert.equal(notifyCount, 1);
  assert.ok(elapsedMs < 250, `Expected 5,000 quotes batch in < 250ms, took ${elapsedMs.toFixed(2)}ms`);

  const posAfter = sim.getSnapshot().openPositions[0];
  assert.equal(posAfter.currentPrice, 1.1051);
  assert.equal(posAfter.floatingGrossUsd, 50);
  assert.notEqual(posAfter.swapUsd, 0);

  // Chronological TP before later SL inside a single batch closes at TP and stops revaluing
  notifyCount = 0;
  const hitQuotes = Array.from({ length: 500 }, (_, i) => ({
    time: startMs + 6_000_000 + i * 100,
    price: i === 150 ? 1.116 : i === 350 ? 1.094 : 1.105,
  }));
  const closedHit = sim.processReplayQuotes(hitQuotes, { symbol, digits: 5, lookupRate });
  assert.equal(closedHit.length, 1);
  assert.equal(closedHit[0].reason, 'TP');
  assert.equal(closedHit[0].closePrice, 1.115);
  assert.equal(sim.getSnapshot().openPositions.length, 0);
  assert.equal(notifyCount, 1);

  // Stop-Out triggers mid-batch on deep equity drawdown
  const soSim = new ReplayAccountSimulator('qa-sim-batch-so');
  soSim.updateSettings({ liveBalance: 200, leverage: 100 });
  const soOpen = soSim.placeMarketOrder({
    symbol,
    side: 'BUY',
    lots: 0.1,
    bid: 1.1,
    askOverride: 1.1001,
    digits: 5,
    marketTime: startMs,
    lookupRate,
  });
  assert.equal(soOpen.ok, true);
  const soClosed = soSim.processReplayQuotes([
    { time: startMs + 1000, price: 1.084 },
    { time: startMs + 2000, price: 1.102 },
  ], { symbol, digits: 5, lookupRate });
  assert.equal(soClosed.length, 1);
  assert.equal(soClosed[0].reason, 'SO');
  assert.equal(soSim.getSnapshot().openPositions.length, 0);
});

test('parseRrRatio and calculateRiskOrderPlan compute exact lot sizes, commission handling, RR TP, and edge cases', () => {
  // parseRrRatio accepts plain decimals, 1:X, and a:b ratios; blank => null; invalid => NaN
  assert.equal(parseRrRatio(''), null);
  assert.equal(parseRrRatio('   '), null);
  assert.equal(parseRrRatio('1.5'), 1.5);
  assert.equal(parseRrRatio('1:1.5'), 1.5);
  assert.equal(parseRrRatio('1 : 2'), 2);
  assert.equal(parseRrRatio('2:3'), 1.5);
  assert.ok(Number.isNaN(parseRrRatio('0')));
  assert.ok(Number.isNaN(parseRrRatio('-1.5')));
  assert.ok(Number.isNaN(parseRrRatio('1:0')));
  assert.ok(Number.isNaN(parseRrRatio('abc')));

  const noRate = () => null;
  const eurusd = rbs.resolveHeuristicSpec('EURUSD', 5);
  const us30 = rbs.resolveHeuristicSpec('US30', 2);
  const usdjpy = rbs.resolveHeuristicSpec('USDJPY', 3);

  // EURUSD BUY with spread: bid 1.10000, ask 1.10010, SL 1.09910 (10 pips from ask), 1% of $1000 = $10, RR 1:1.5
  const fxBuy = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 1.0991,
    rr: 1.5,
    includeCommission: false,
    commissionPerLot: 8,
    spec: eurusd,
    bid: 1.1,
    ask: 1.1001,
    lookupRate: noRate,
  });
  assert.equal(fxBuy.ok, true);
  assert.equal(fxBuy.plan.side, 'BUY');
  assert.equal(fxBuy.plan.lots, 0.1);
  assert.equal(fxBuy.plan.tp, 1.1016);
  assert.equal(fxBuy.plan.slPips, -10);
  assert.equal(fxBuy.plan.tpPips, 15);
  assert.equal(fxBuy.plan.slGrossUsd, -10);
  assert.equal(fxBuy.plan.tpGrossUsd, 15);
  assert.equal(fxBuy.plan.commissionUsd, 0.8);
  assert.equal(fxBuy.plan.actualRiskUsd, 10);

  // Including commission caps total SL + comm <= risk budget
  const fxBuyComm = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 1.0991,
    rr: 1.5,
    includeCommission: true,
    commissionPerLot: 8,
    spec: eurusd,
    bid: 1.1,
    ask: 1.1001,
    lookupRate: noRate,
  });
  assert.equal(fxBuyComm.ok, true);
  assert.equal(fxBuyComm.plan.lots, 0.09);
  assert.equal(fxBuyComm.plan.actualRiskUsd, 9.72);
  assert.ok(fxBuyComm.plan.actualRiskUsd <= fxBuyComm.plan.riskTargetUsd);

  // EURUSD SELL: sl > ask => SELL at bid, TP below bid at 1:1.5
  const fxSell = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 1.101,
    rr: 1.5,
    includeCommission: false,
    commissionPerLot: 0,
    spec: eurusd,
    bid: 1.1,
    ask: 1.1001,
    lookupRate: noRate,
  });
  assert.equal(fxSell.ok, true);
  assert.equal(fxSell.plan.side, 'SELL');
  assert.equal(fxSell.plan.lots, 0.1);
  assert.equal(fxSell.plan.tp, 1.0985);
  assert.equal(fxSell.plan.tpGrossUsd, 15);

  // US30 index (contractSize = 1, quote = USD): floors 0.2019 -> 0.20 lots, TP at 1:1.5
  const idxBuy = calculateRiskOrderPlan({
    balance: 1043.3,
    riskPct: 1,
    sl: 44920,
    rr: 1.5,
    includeCommission: false,
    commissionPerLot: 8,
    spec: us30,
    bid: 44963.66,
    ask: 44971.66,
    lookupRate: noRate,
  });
  assert.equal(idxBuy.ok, true);
  assert.equal(idxBuy.plan.side, 'BUY');
  assert.equal(idxBuy.plan.lots, 0.2);
  assert.equal(idxBuy.plan.tp, 45049.15);
  assert.equal(idxBuy.plan.slGrossUsd, -10.33);
  assert.equal(idxBuy.plan.tpGrossUsd, 15.5);

  // USDJPY non-USD quote currency conversion uses live price
  const jpyBuy = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 149.81,
    rr: 2,
    includeCommission: false,
    commissionPerLot: 0,
    spec: usdjpy,
    bid: 150,
    ask: 150.01,
    lookupRate: noRate,
  });
  assert.equal(jpyBuy.ok, true);
  assert.equal(jpyBuy.plan.lots, 0.07);
  assert.equal(jpyBuy.plan.tp, 150.41);
  assert.ok(jpyBuy.plan.actualRiskUsd <= 10);

  // Cross-pair pip-to-dollar scaling: 10 pips on GBPAUD (AUDUSD = 0.625) = $6.25/pip/lot vs EURUSD $10/pip/lot
  const gbpaud = rbs.resolveHeuristicSpec('GBPAUD', 5);
  const audRate = (pair) => (pair === 'AUDUSD' ? 0.625 : null);
  const gbpaudBuy = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 1.9491,
    rr: 1.5,
    includeCommission: false,
    commissionPerLot: 0,
    spec: gbpaud,
    bid: 1.95,
    ask: 1.9501,
    lookupRate: audRate,
  });
  assert.equal(gbpaudBuy.ok, true);
  assert.equal(gbpaudBuy.plan.pipValue1LotUsd, 6.25);
  assert.equal(fxBuy.plan.pipValue1LotUsd, 10);
  assert.equal(gbpaudBuy.plan.lots, 0.16);
  assert.ok(gbpaudBuy.plan.lots > fxBuy.plan.lots);
  assert.equal(gbpaudBuy.plan.slGrossUsd, -10);
  assert.equal(gbpaudBuy.plan.tp, 1.9516);
  assert.equal(gbpaudBuy.plan.tpGrossUsd, 15);

  // When live AUDUSD is absent, MT5 broker tick_value_usd takes precedence over hardcoded fallback table
  const gbpaudBroker = rbs.resolveInstrumentSpec('GBPAUD', 5, {
    digits: 5,
    point: 0.00001,
    tick_size: 0.00001,
    tick_value_usd: 0.5, // AUDUSD = 0.50 -> $5.00/pip/lot, NOT fallback 0.65 ($6.50/pip/lot)
    contract_size: 100000,
    currency_base: 'GBP',
    currency_profit: 'AUD',
    currency_margin: 'GBP',
    calc_mode: 0,
  });
  const gbpaudBrokerBuy = calculateRiskOrderPlan({
    balance: 1000,
    riskPct: 1,
    sl: 1.9491,
    rr: 1.5,
    includeCommission: false,
    commissionPerLot: 0,
    spec: gbpaudBroker,
    bid: 1.95,
    ask: 1.9501,
    lookupRate: noRate,
  });
  assert.equal(gbpaudBrokerBuy.ok, true);
  assert.equal(gbpaudBrokerBuy.plan.pipValue1LotUsd, 5);
  assert.equal(gbpaudBrokerBuy.plan.lots, 0.2);

  // Edge cases: SL inside spread, risk too small for 0.01 min lot, max lot cap, negative SELL TP
  const inSpread = calculateRiskOrderPlan({
    balance: 1000, riskPct: 1, sl: 1.10005, rr: null, includeCommission: false,
    commissionPerLot: 0, spec: eurusd, bid: 1.1, ask: 1.1001, lookupRate: noRate,
  });
  assert.equal(inSpread.ok, false);
  assert.match(inSpread.error, /below Bid.*above Ask/);

  const tooSmall = calculateRiskOrderPlan({
    balance: 100, riskPct: 0.5, sl: 1.0901, rr: null, includeCommission: false,
    commissionPerLot: 0, spec: eurusd, bid: 1.1, ask: 1.1001, lookupRate: noRate,
  });
  assert.equal(tooSmall.ok, false);
  assert.match(tooSmall.error, /too small/);

  const capped = calculateRiskOrderPlan({
    balance: 1_000_000, riskPct: 50, sl: 1.0991, rr: null, includeCommission: false,
    commissionPerLot: 0, spec: eurusd, bid: 1.1, ask: 1.1001, lookupRate: noRate,
  });
  assert.equal(capped.ok, true);
  assert.equal(capped.plan.lots, 100);
  assert.equal(capped.plan.cappedAtMaxLots, true);

  const negTp = calculateRiskOrderPlan({
    balance: 1000, riskPct: 1, sl: 1.8, rr: 3, includeCommission: false,
    commissionPerLot: 0, spec: eurusd, bid: 1.1, ask: 1.1001, lookupRate: noRate,
  });
  assert.equal(negTp.ok, false);
  assert.match(negTp.error, /positive price/);
});
