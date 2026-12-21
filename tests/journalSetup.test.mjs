import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignMissingSetupNumbers,
  buildSetupUnits,
  getNextSetupNumber,
  parseSetupInput,
  planSetupCascade,
  validateSetupAssignment,
} from '../frontend/src/journalSetup.ts';

function makeEntry(overrides) {
  return {
    id: overrides.id,
    title: overrides.title ?? '',
    symbol: overrides.symbol ?? 'EURUSD',
    timeframe: overrides.timeframe ?? '15m',
    side: overrides.side ?? 'BUY',
    status: overrides.status ?? 'win',
    session: overrides.session ?? 'London',
    lots: overrides.lots ?? 0.1,
    entry_price: 'entry_price' in overrides ? overrides.entry_price : 1.08,
    exit_price: 'exit_price' in overrides ? overrides.exit_price : 1.084,
    sl_price: 'sl_price' in overrides ? overrides.sl_price : 1.078,
    tp_price: 'tp_price' in overrides ? overrides.tp_price : 1.084,
    pnl: 'pnl' in overrides ? overrides.pnl : 40,
    rr: 'rr' in overrides ? overrides.rr : 2,
    gross_profit: 'gross_profit' in overrides ? overrides.gross_profit : (overrides.pnl ?? 40),
    commission: overrides.commission ?? 0,
    swap: overrides.swap ?? 0,
    fee: overrides.fee ?? 0,
    pips: overrides.pips ?? 40,
    pip_group: overrides.pip_group ?? 'Forex',
    reason: overrides.reason ?? 'TP',
    open_time: overrides.open_time ?? 1000,
    close_time: overrides.close_time ?? 2000,
    emotion: overrides.emotion ?? 'Calm',
    rating: overrides.rating ?? 4,
    tags: overrides.tags ?? ['A'],
    custom_fields: overrides.custom_fields ?? {},
    traded_at: overrides.traded_at ?? overrides.close_time ?? 2000,
    source: 'manual',
    source_trade_id: overrides.source_trade_id ?? '',
    content_html: overrides.content_html ?? '',
    todos_total: overrides.todos_total ?? 0,
    todos_done: overrides.todos_done ?? 0,
    setup: overrides.setup ?? null,
    created_at: overrides.created_at ?? overrides.open_time ?? 1000,
    updated_at: overrides.updated_at ?? overrides.close_time ?? 2000,
  };
}

const pipOf = (e) => ({ pips: e.pips ?? null, pip_group: e.pip_group ?? null });

test('parseSetupInput accepts blank and non-negative integers only', () => {
  assert.deepEqual(parseSetupInput(''), { value: null, valid: true });
  assert.deepEqual(parseSetupInput('  '), { value: null, valid: true });
  assert.deepEqual(parseSetupInput('0'), { value: 0, valid: true });
  assert.deepEqual(parseSetupInput('12'), { value: 12, valid: true });
  assert.equal(parseSetupInput('-1').valid, false);
  assert.equal(parseSetupInput('1.5').valid, false);
  assert.equal(parseSetupInput('abc').valid, false);
});

test('sequential auto-numbering starts at 0, increments prev+1, and skips occupied numbers', () => {
  assert.equal(getNextSetupNumber([]), 0);

  const initial = [
    makeEntry({ id: 't3', open_time: 3000 }),
    makeEntry({ id: 't1', open_time: 1000 }),
    makeEntry({ id: 't2', open_time: 2000 }),
  ];
  assert.deepEqual(assignMissingSetupNumbers(initial), [
    { id: 't1', setup: 0 },
    { id: 't2', setup: 1 },
    { id: 't3', setup: 2 },
  ]);

  // User changed t3 from 2 to 1 -> t4 defaults to 1 + 1 = 2
  const shared = [
    makeEntry({ id: 't1', open_time: 1000, setup: 0, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't2', open_time: 2000, setup: 1, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't3', open_time: 3000, setup: 1, symbol: 'EURUSD', side: 'BUY' }),
  ];
  assert.equal(getNextSetupNumber(shared), 2);

  // If t3 jumps back to 0 across occupied setup 1 (XAUUSD SELL), t4 skips 1 and gets 2
  const crossPair = [
    makeEntry({ id: 't1', open_time: 1000, setup: 0, symbol: 'EURUSD', side: 'SELL' }),
    makeEntry({ id: 't2', open_time: 2000, setup: 1, symbol: 'XAUUSD', side: 'BUY' }),
    makeEntry({ id: 't3', open_time: 3000, setup: 0, symbol: 'EURUSD', side: 'SELL' }),
  ];
  assert.equal(getNextSetupNumber(crossPair), 2);
});

test('same pair and same direction required to share a Setup number', () => {
  const existing = [
    makeEntry({ id: 't1', symbol: 'EURUSD', side: 'SELL', setup: 1 }),
  ];
  assert.equal(
    validateSetupAssignment(1, { id: 't2', symbol: 'eurusd', side: 'SELL' }, existing).ok,
    true,
  );
  const diffSide = validateSetupAssignment(1, { id: 't2', symbol: 'EURUSD', side: 'BUY' }, existing);
  assert.equal(diffSide.ok, false);
  const diffPair = validateSetupAssignment(1, { id: 't2', symbol: 'XAUUSD', side: 'SELL' }, existing);
  assert.equal(diffPair.ok, false);
  const missingSide = validateSetupAssignment(1, { id: 't2', symbol: 'EURUSD', side: '' }, existing);
  assert.equal(missingSide.ok, false);
});

test('worked 4-trade scenario collapses to 3 Setup units with lot-weighted pips and risk-weighted R', () => {
  const base = 1_700_000_000_000;
  const min = 60_000;
  const trades = [
    makeEntry({
      id: 't1', setup: 0, symbol: 'EURUSD', side: 'BUY', lots: 0.1,
      entry_price: 1.0800, sl_price: 1.0780, exit_price: 1.0840,
      pnl: 40, rr: 2.0, pips: 40, status: 'win',
      open_time: base, close_time: base + 60 * min, traded_at: base + 60 * min,
    }),
    makeEntry({
      id: 't2', setup: 1, symbol: 'EURUSD', side: 'BUY', lots: 0.1,
      entry_price: 1.0850, sl_price: 1.0830, exit_price: 1.0870,
      pnl: 20, rr: 1.0, pips: 20, status: 'win',
      open_time: base + 120 * min, close_time: base + 180 * min, traded_at: base + 180 * min,
      session: 'London', tags: ['Breakout'], emotion: 'Calm', rating: 4,
    }),
    makeEntry({
      id: 't3', setup: 1, symbol: 'EURUSD', side: 'BUY', lots: 0.1,
      entry_price: 1.0860, sl_price: 1.0840, exit_price: 1.0845,
      pnl: -15, rr: -0.75, pips: -15, status: 'loss',
      open_time: base + 150 * min, close_time: base + 210 * min, traded_at: base + 210 * min,
      session: 'New York', tags: ['Scale'], emotion: 'Confident', rating: 2,
    }),
    makeEntry({
      id: 't4', setup: 2, symbol: 'EURUSD', side: 'BUY', lots: 0.1,
      entry_price: 1.0820, sl_price: 1.0800, exit_price: 1.0800,
      pnl: -20, rr: -1.0, pips: -20, status: 'loss',
      open_time: base + 300 * min, close_time: base + 330 * min, traded_at: base + 330 * min,
    }),
  ];

  const units = buildSetupUnits(trades, pipOf);
  assert.equal(units.closed.length, 3);
  assert.equal(units.openCount, 0);
  assert.equal(units.totalEntries, 3);

  const s1 = units.closed.find((u) => u.setup === 1);
  assert.ok(s1);
  assert.equal(s1.status, 'win');
  assert.equal(s1.pnl, 5);
  assert.equal(s1.lots, 0.2);
  assert.equal(s1.pips, 2.5);
  assert.equal(s1.rr, 0.13);
  assert.equal(s1.open_time, base + 120 * min);
  assert.equal(s1.close_time, base + 210 * min);
  assert.equal(s1.session, 'London');
  assert.deepEqual(s1.tags.sort(), ['Breakout', 'Scale']);
  assert.equal(s1.rating, 3);
});

test('lot-weighted pips and risk-weighted R match net P&L direction under unequal sizing', () => {
  const legs = [
    makeEntry({
      id: 'a', setup: 5, symbol: 'EURUSD', side: 'SELL',
      lots: 0.1, entry_price: 1.1000, sl_price: 1.1020,
      pnl: 20, rr: 1.0, pips: 20, status: 'win',
      open_time: 1000, close_time: 2000, traded_at: 2000,
    }),
    makeEntry({
      id: 'b', setup: 5, symbol: 'EURUSD', side: 'SELL',
      lots: 0.3, entry_price: 1.1010, sl_price: 1.1030,
      pnl: -30, rr: -0.5, pips: -10, status: 'loss',
      open_time: 1500, close_time: 2500, traded_at: 2500,
    }),
  ];
  const { closed } = buildSetupUnits(legs, pipOf);
  assert.equal(closed.length, 1);
  const u = closed[0];
  assert.equal(u.pnl, -10);
  assert.equal(u.status, 'loss');
  assert.equal(u.lots, 0.4);
  // (20*0.1 + (-10)*0.3) / 0.4 = -1 / 0.4 = -2.5p
  assert.equal(u.pips, -2.5);
  // Risk leg a = 20/1 = 20, risk leg b = -30/-0.5 = 60, total = 80 -> -10/80 = -0.13R
  assert.equal(u.rr, -0.13);
});

test('breakeven leg still contributes dollar risk via stop distance scaling', () => {
  const legs = [
    makeEntry({
      id: 'a', setup: 0, symbol: 'EURUSD', side: 'BUY',
      lots: 0.1, entry_price: 1.0850, sl_price: 1.0830,
      pnl: 20, rr: 1.0, pips: 20, status: 'win',
    }),
    makeEntry({
      id: 'b', setup: 0, symbol: 'EURUSD', side: 'BUY',
      lots: 0.2, entry_price: 1.0860, sl_price: 1.0840,
      pnl: 0, rr: 0, pips: 0, status: 'breakeven',
    }),
  ];
  const { closed } = buildSetupUnits(legs, pipOf);
  assert.equal(closed[0].pnl, 20);
  // Leg a risk = $20, leg b risk = $40 (2x lots, same 20p stop), total = $60 -> 20/60 = 0.33R
  assert.equal(closed[0].rr, 0.33);
});

test('mixed open and closed legs keep the whole Setup open until all legs close', () => {
  const legs = [
    makeEntry({ id: 'a', setup: 0, symbol: 'EURUSD', side: 'SELL', status: 'loss', pnl: -20 }),
    makeEntry({ id: 'b', setup: 0, symbol: 'EURUSD', side: 'SELL', status: 'open', pnl: 15 }),
  ];
  const res = buildSetupUnits(legs, pipOf);
  assert.equal(res.closed.length, 0);
  assert.equal(res.openCount, 1);
  assert.equal(res.totalEntries, 1);
});

test('safety key prevents merging unrelated pairs or directions even with same setup number', () => {
  const legs = [
    makeEntry({ id: 'a', setup: 1, symbol: 'EURUSD', side: 'BUY', pnl: 10 }),
    makeEntry({ id: 'b', setup: 1, symbol: 'EURUSD', side: 'SELL', pnl: -10 }),
    makeEntry({ id: 'c', setup: 1, symbol: 'XAUUSD', side: 'BUY', pnl: 25 }),
  ];
  const res = buildSetupUnits(legs, pipOf);
  assert.equal(res.closed.length, 3);
});

test('planSetupCascade shifts later trades down on 4->3 and back up on 3->4 undo', () => {
  const rows = [
    makeEntry({ id: 't0', open_time: 1000, close_time: 1050, setup: 0, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't1', open_time: 1100, close_time: 1150, setup: 1, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't2', open_time: 1200, close_time: 1250, setup: 2, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't3', open_time: 1300, close_time: 1350, setup: 3, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't4', open_time: 1400, close_time: 1450, setup: 4, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't5', open_time: 1500, close_time: 1550, setup: 5, symbol: 'XAUUSD', side: 'SELL' }),
    makeEntry({ id: 't6', open_time: 1600, close_time: 1650, setup: 6, symbol: 'GBPUSD', side: 'BUY' }),
    makeEntry({ id: 't7', open_time: 1700, close_time: 1750, setup: 7, symbol: 'USDJPY', side: 'SELL' }),
    makeEntry({ id: 't8', open_time: 1800, close_time: 1850, setup: 8, symbol: 'AUDUSD', side: 'BUY' }),
  ];

  // Change t4 from 4 -> 3: entries above shift 5,6,7,8 -> 4,5,6,7.
  const down = planSetupCascade(rows, rows[4], 3);
  assert.equal(down.ok, true);
  assert.deepEqual(down.updates, [
    { id: 't5', setup: 4 },
    { id: 't6', setup: 5 },
    { id: 't7', setup: 6 },
    { id: 't8', setup: 7 },
  ]);

  // Undo: change t4 back from 3 -> 4 (even though t5 is XAUUSD SELL at 4) -> shifts 4,5,6,7 -> 5,6,7,8.
  const mapDown = new Map(down.updates.map((u) => [u.id, u.setup]));
  const afterDown = rows.map((r) => (r.id === 't4' ? { ...r, setup: 3 } : mapDown.has(r.id) ? { ...r, setup: mapDown.get(r.id) } : r));
  const up = planSetupCascade(afterDown, afterDown[4], 4);
  assert.equal(up.ok, true);
  assert.deepEqual(up.updates, [
    { id: 't5', setup: 5 },
    { id: 't6', setup: 6 },
    { id: 't7', setup: 7 },
    { id: 't8', setup: 8 },
  ]);
});

test('planSetupCascade preserves grouped setups above, keeps earlier links, and rejects earlier conflicts', () => {
  const rows = [
    makeEntry({ id: 't1', open_time: 100, setup: 1, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't3', open_time: 300, setup: 3, symbol: 'XAUUSD', side: 'SELL' }),
    makeEntry({ id: 't4', open_time: 400, setup: 4, symbol: 'XAUUSD', side: 'SELL' }),
    makeEntry({ id: 't5', open_time: 500, setup: 5, symbol: 'GBPUSD', side: 'BUY' }),
    makeEntry({ id: 't6', open_time: 600, setup: 5, symbol: 'GBPUSD', side: 'BUY' }),
    makeEntry({ id: 't7', open_time: 700, setup: 1, symbol: 'EURUSD', side: 'BUY' }),
    makeEntry({ id: 't8', open_time: 800, setup: 6, symbol: 'USDJPY', side: 'SELL' }),
  ];

  const plan = planSetupCascade(rows, rows[2], 3);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.updates, [
    { id: 't5', setup: 4 },
    { id: 't6', setup: 4 },
    { id: 't8', setup: 5 },
  ]);

  // Cannot change t4 (XAUUSD SELL) to setup 1 (EURUSD BUY earlier).
  const bad = planSetupCascade(rows, rows[2], 1);
  assert.equal(bad.ok, false);

  // Changing t5's symbol to EURUSD while sharing setup 5 with t6 (GBPUSD) is blocked.
  const badSym = planSetupCascade(rows, { ...rows[3], symbol: 'EURUSD' }, 5);
  assert.equal(badSym.ok, false);
});

test('risk-weighted R returns null when a leg has no SL/risk and uses gross_profit for commission-flipped legs', () => {
  // Real Saturn Setup 3 shape: one leg has SL/RR, second leg has no SL or RR.
  const setup3 = [
    makeEntry({
      id: 'g1', setup: 3, symbol: 'GBPNZD', side: 'BUY', lots: 0.02,
      entry_price: 2.38442, exit_price: 2.38255, sl_price: 2.38225,
      pnl: -2.15, gross_profit: -2.01, rr: -0.86, pips: -18.7, pip_group: 'Forex', status: 'loss',
    }),
    makeEntry({
      id: 'g2', setup: 3, symbol: 'GBPNZD', side: 'BUY', lots: 0.02,
      entry_price: 2.38426, exit_price: 2.38257, sl_price: null,
      pnl: -1.95, gross_profit: -1.81, rr: null, pips: -16.9, pip_group: 'Forex', status: 'loss',
    }),
  ];
  const u3 = buildSetupUnits(setup3, pipOf).closed[0];
  assert.equal(u3.pnl, -4.1);
  assert.equal(u3.pips, -17.8);
  assert.equal(u3.rr, null);

  // Real Saturn Setup 4 shape: Leg 1 is gross +$0.04 / comm -$0.14 = net -$0.10 (+0.02R);
  // Leg 2 is gross +$7.90 / comm -$0.14 = net +$7.76 (+1.10R). True risk = $2.52 + $7.16 = $9.68 -> +0.79R.
  const setup4 = [
    makeEntry({
      id: 'x1', setup: 4, symbol: 'XAUUSD', side: 'SELL', lots: 0.02,
      entry_price: 3651.91, exit_price: 3651.89, sl_price: 3653.17,
      pnl: -0.1, gross_profit: 0.04, rr: 0.02, pips: 0.2, pip_group: 'Gold', status: 'loss',
    }),
    makeEntry({
      id: 'x2', setup: 4, symbol: 'XAUUSD', side: 'SELL', lots: 0.02,
      entry_price: 3651.96, exit_price: 3648.01, sl_price: 3655.54,
      pnl: 7.76, gross_profit: 7.9, rr: 1.1, pips: 39.5, pip_group: 'Gold', status: 'win',
    }),
  ];
  const u4 = buildSetupUnits(setup4, pipOf).closed[0];
  assert.equal(u4.pnl, 7.66);
  assert.equal(u4.status, 'win');
  assert.equal(u4.pips, 19.85);
  assert.equal(u4.rr, 0.79);

  // If all legs in a Setup are manually marked breakeven, preserve breakeven despite residual cents.
  const allBe = [
    makeEntry({ id: 'b1', setup: 9, symbol: 'EURUSD', side: 'BUY', pnl: -0.1, status: 'breakeven' }),
    makeEntry({ id: 'b2', setup: 9, symbol: 'EURUSD', side: 'BUY', pnl: 0.05, status: 'breakeven' }),
  ];
  const uBe = buildSetupUnits(allBe, pipOf).closed[0];
  assert.equal(uBe.pnl, -0.05);
  assert.equal(uBe.status, 'breakeven');
});
