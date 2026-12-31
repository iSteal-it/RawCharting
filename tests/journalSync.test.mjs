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
const {
  createJournalStore, fetchMt5ImportCandidates, loadDayStartEntryOptions,
  normalizeJournalEntry, computeTradePips, computeJournalAnalytics, mapMt5HistoryToCandidates, candidateToJournalPayload,
  filterEntriesForAccountAndRange, filterBalanceOpsForAccountAndRange, computeAccountStartingBalance,
} = await vite.ssrLoadModule('/src/journalStore.ts');

function setup(t) {
  data.clear();
  const store = createJournalStore();
  t.after(() => store.destroy());
  return store;
}

test('paging retains all matches, follows selection and clamps after deletions', async ()=>{
  const {journalPageSlice}=await vite.ssrLoadModule('/src/journalReport.ts');
  const rows=Array.from({length:110},(_,i)=>({id:String(i),symbol:i%2?'BTCUSD':'EURUSD'}));
  const first=journalPageSlice(rows,0,100,null);
  const last=journalPageSlice(rows,1,100,null);
  assert.equal(first.pages,2);
  assert.equal(first.items.length,100);
  assert.equal(last.items.length,10);
  assert.deepEqual([...first.items,...last.items],rows);
  assert.equal(journalPageSlice(rows,0,100,'109').page,1);
  const matches=rows.filter(r=>r.symbol==='BTCUSD');
  assert.deepEqual(journalPageSlice(matches,1,100,'4'),{page:0,pages:1,items:matches});
  assert.equal(journalPageSlice(rows.slice(0,100),1,100,null).page,0);
  assert.deepEqual(journalPageSlice([],1,100,null),{page:0,pages:1,items:[]});
});

test('background journal refresh leaves an edited journal selected',async t=>{
  data.clear();
  let editing=true;
  const store=createJournalStore(()=>editing);
  t.after(()=>store.destroy());
  const id=store.getActiveJournalId();
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  t.mock.method(api,'getJournals',async()=>({active_journal_id:'second',journals:[{id,name:'One'},{id:'second',name:'Two'}]}));
  t.mock.method(api,'getJournalEntries',async()=>({entries:[]}));
  t.mock.method(api,'getJournalSettings',async()=>store.getSettings());
  await store.loadJournalsFromServer();
  assert.equal(store.getActiveJournalId(),id);
  editing=false;
  await store.loadJournalsFromServer();
  assert.equal(store.getActiveJournalId(),'second');
});

test('report reuse respects trades, filters, timezone, balance and deletion', async t => {
  const store=setup(t);
  const {createJournalReport}=await vite.ssrLoadModule('/src/journalReport.ts');
  let zone='UTC', balance=100, selected='';
  const report=createJournalReport(store,{
    active:()=>!!selected, filter:()=>({selected}), scope:rows=>rows.filter(e=>e.symbol===selected)
  },()=>({accountKey:'',config:null,currency:'USD',balance}),()=>zone,()=>undefined);
  t.mock.method(globalThis,'fetch',async (_,init)=>Response.json(JSON.parse(init.body||'{}')));
  const empty=report();
  assert.equal(empty,report());
  await store.saveEntry({id:'a',symbol:'EURUSD',status:'win',pnl:4});
  const one=report();
  assert.equal(one.analytics.netPnl,4);
  assert.equal(one,report());
  zone='America/New_York';
  const moved=report();
  assert.notEqual(moved,one);
  balance=105;
  assert.notEqual(report(),moved);
  selected='BTCUSD';
  assert.equal(report().scoped.length,0);
  selected='EURUSD';
  assert.equal(report().scoped.length,1);
  await store.deleteEntry('a');
  assert.equal(report().scoped.length,0);
});

test('delayed journal read cannot overwrite a later save', async t => {
  const store=setup(t), gate=Promise.withResolvers();
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  t.mock.method(api,'getJournalEntries',()=>gate.promise);
  t.mock.method(api,'saveJournalEntry',async payload=>payload);
  const read=store.syncFromServer();
  await store.saveEntry({id:'one',title:'newer'});
  gate.resolve({entries:[]});
  await read;
  assert.equal(store.getEntry('one').title,'newer');
});

test('a failed save with no browser storage reports the problem and retains the draft', async t=>{
  const store=setup(t);
  t.mock.method(globalThis,'fetch',async()=>{throw Error('offline')});
  t.mock.method(localStorage,'setItem',()=>{throw Error('quota')});
  await assert.rejects(store.saveEntry({id:'one',title:'draft'}), /browser storage/);
  assert.equal(store.getEntry('one').title,'draft');
});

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
  const status = { connected: true, account_login: 12, server: 'demo', journal_terminal: 'C:/Broker B/terminal64.exe' };
  store.getSettings().mt5_binding = { path: status.journal_terminal, account_key: '12|demo' };
  store.getSettings().accounts['12|demo'] = { start_date_ms: 1000 };
  let login = 13;
  let syncs = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.startsWith('/api/trade-history')) {
      assert.equal(new URL(url, 'http://localhost').searchParams.get('journal_terminal'), status.journal_terminal);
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

test('terminal choice applies to manual import and day picker', async (t) => {
  const status = { connected: true, account_login: 12, server: 'demo', journal_terminal: 'C:/A & B/terminal64.exe' };
  const paths = [];
  let login = 12;
  t.mock.method(globalThis, 'fetch', async url => {
    paths.push(new URL(url, 'http://localhost').searchParams.get('journal_terminal'));
    return Response.json({ account_login: login, server: 'demo', open_positions: [], closed_trades: [] });
  });
  await fetchMt5ImportCandidates(30, '*', status);
  await loadDayStartEntryOptions({ entries: [], accountKey: '12|demo', mt5Status: status, dateStr: '2026-01-01' });
  await assert.rejects(fetchMt5ImportCandidates(30, '*', { ...status, journal_terminal: undefined }), /locked/);
  assert.deepEqual(paths, [status.journal_terminal, status.journal_terminal]);
  login = 13;
  await assert.rejects(fetchMt5ImportCandidates(30, '*', status), /account changed/);
});

test('unbound and mismatched terminals cannot start sync or change account metadata', async t => {
  const store = setup(t);
  const status = { connected: true, account_login: 12, server: 'demo', journal_terminal: 'a' };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  assert.equal((await store.syncActiveAccountFromMt5(status)).status, 'error');
  store.getSettings().mt5_binding = { path: 'a', account_key: '12|demo' };
  for (const patch of [{ journal_terminal: 'b' }, { account_login: 13 }, { server: 'live' }]) {
    assert.equal((await store.syncActiveAccountFromMt5({ ...status, ...patch }, { force: true })).status, 'error');
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(store.getSettings().accounts, {});
});

test('locked picker follows journal switches and pauses on another login', async t => {
  const { initJournalTerminal } = await vite.ssrLoadModule('/src/journalTerminal.ts');
  const store = setup(t);
  const picker = new EventTarget();
  picker.replaceChildren = (...options) => { picker.options = options; };
  globalThis.document = { getElementById: () => picker };
  globalThis.Option = class { constructor(text, value) { Object.assign(this, { text, value }); } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  let login = 12;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/terminals') return Response.json({ terminals: [] });
    return Response.json({ connected: true, account_login: login, server: 'demo' });
  });
  const terminal = initJournalTerminal(store);
  store.getSettings().mt5_binding = { path: 'a', account_key: '12|demo' };
  terminal.sync();
  assert.equal(picker.disabled, true);
  assert.deepEqual(picker.options.map(o => o.value), ['a']);
  assert.equal((await terminal.poll()).journal_terminal, 'a');
  login = 13;
  assert.equal(await terminal.poll(), null);
  store.getSettings().mt5_binding = { path: 'b', account_key: '13|demo' };
  terminal.sync();
  assert.deepEqual(picker.options.map(o => o.value), ['b']);
  assert.equal((await terminal.poll()).journal_terminal, 'b');
  store.getSettings().mt5_binding = null;
  terminal.sync();
  await terminal.refresh();
  assert.equal(picker.disabled, false);
  assert.equal(await terminal.poll(), null);
});

test('journal keeps the locked account, exact starting trade and inclusive end date', () => {
  const accountKey = '12|demo';
  const accountConfig = {
    start_date_ms: 1000, start_entry_id: 'mt5:deal-10', start_entry_time_ms: 1500,
    end_mode: 'custom', end_date_ms: 2000,
  };
  const trade = (id, time, account = accountKey) => ({
    id, traded_at: time, account_key: account, source: 'mt5', source_trade_id: 'mt5:deal-' + id,
    status: 'win', pnl: 10,
  });
  const allEntries = [
    trade(9, 1500), trade(10, 1500), trade(11, 1600, '13|demo'), trade(12, 1700, ''),
    trade(13, 2000), trade(14, 2001), { id: 15, traded_at: 1800, source: 'manual' },
  ];
  const allBalanceOps = [
    { time_ms: 1200, amount: 500 }, { time_ms: 1800, amount: 20 }, { time_ms: 2100, amount: 50 },
  ];
  assert.deepEqual(filterEntriesForAccountAndRange(allEntries, accountKey, accountConfig).map(e => e.id),
    [10, 13]);
  assert.deepEqual(filterEntriesForAccountAndRange(allEntries, accountKey, accountConfig, true).map(e => e.id),
    [10, 13, 15]);
  assert.deepEqual(filterBalanceOpsForAccountAndRange(allBalanceOps, accountConfig), [allBalanceOps[1]]);
  // Reconstruct from today's balance, including activity after the selected end date.
  assert.equal(computeAccountStartingBalance({
    currentBalance: 1100, allEntries, allBalanceOps, accountKey, accountConfig,
  }), 1000);
});

test('journal pip conventions ignore chart specs, lot sizes and broker decimals', async () => {
  const chart = await vite.ssrLoadModule('/src/replayBrokerSpecs.ts');
  chart.setBrokerSymbolSpec({ symbol: 'XAUUSD', digits: 2, calc_mode: 0, point: 0.01 });
  const cases = [
    ['BTCUSD', 47599.35, 47999.56, 40.02],
    ['BTCUSD.pro', 47100, 47200, 10], ['BTCUSD.b', 47500, 48000, 50],
    ['XAUUSD.pro', 1700.8, 1701.8, 10], ['GOLD', 1700, 1701, 10],
    ['XAGUSD', 44, 44.1, 10], ['USDJPY.b', 108, 108.1, 10],
    ['NZDCADm', 1.3849, 1.3859, 10], ['USDTECH100', 20500, 20510, 10],
    ['ETHUSD', 2000, 2010, 10], ['XTIUSD', 65, 65.1, 10],
    ['MYSTERY', 10, 20, null], ['BTCEUR', 50000, 50100, null],
  ];
  for (const [symbol, entry_price, exit_price, expected] of cases) {
    for (const digits of [2, 3, 5]) {
      const fields = { symbol, entry_price, exit_price, digits };
      assert.equal(computeTradePips({ ...fields, side: 'BUY' }), expected, symbol);
      assert.equal(computeTradePips({ ...fields, side: 'SELL' }), expected == null ? null : -expected, symbol);
    }
  }
  chart.clearBrokerSymbolSpecs();
});

test('broker history uses only matching terminal specs and preserves the broker name and cash result', () => {
  const trades = [{ symbol: 'techCash.b', id: 'deal-1', lots: .01, open_price: 10, close_price: 20,
    side: 'BUY', profit: 4, net_pnl: 3.71, commission: -.29, fee: 0, swap: 0, open_time: 100, close_time: 120 }];
  const spec = { symbol: 'techCash.b', path: 'Indices', description: 'US Tech 100' };
  const [trade] = mapMt5HistoryToCandidates(trades, [], { 'techCash.b': spec });
  const payload = candidateToJournalPayload(trade);
  assert.equal(payload.symbol, 'techCash.b');
  assert.equal(payload.pnl, 3.71);
  assert.equal(payload.pips, 10);
  assert.equal(candidateToJournalPayload(trade, {pipOverrides: {'symbol:techCash.b': 2}}).pips, 5);
  spec.symbol = 'other';
  const [missing] = mapMt5HistoryToCandidates(trades, [], { 'techCash.b': spec });
  assert.equal(candidateToJournalPayload(missing).pips, null);
});

test('pip charts, date buckets and breakdowns never add different units', () => {
  const row = (id, symbol, move) => normalizeJournalEntry({ id: String(id), symbol, side: 'BUY', traded_at: 1700000000000 + id,
    entry_price: 1000, exit_price: 1000 + move, status: move < 0 ? 'loss' : 'win', pnl: move < 0 ? -2 : 4,
    pips: 14000, source: 'mt5', tags: [], custom_fields: {} });
  const entries = [row(1, 'BTCUSD', 400), row(2, 'XAUUSD', 1), row(3, 'BTCUSD', -100), row(4, 'UNKNOWN', 500)];
  const a = computeJournalAnalytics(entries, {pipGroup: 'Bitcoin'});
  const b = computeJournalAnalytics(entries, {pipGroup: 'Gold'});
  assert.equal(a.totalPips, 30);
  assert.equal(b.totalPips, 10);
  assert.equal(a.netPnl, b.netPnl);
  assert.equal(a.netPnl, 10);
  assert.deepEqual(a.pipGroups[0].curve, [0, 40, 30]);
  assert.equal(a.pipGroups[0].drawdown, 10);
  assert.equal(a.bySide[0].totalPips, null);
  assert.deepEqual([...a.dailyMap.values()][0].pipsByGroup, new Map([['Bitcoin', 30], ['Gold', 10]]));
});

test('recalculation handles old spikes, saves overrides and keeps manual pips', async t => {
  const store = setup(t);
  const entries = [{ id: 'a', symbol: 'BTCUSD', side: 'BUY', entry_price: 47100, exit_price: 47200,
    source: 'mt5', pips: 14000 }, { id: 'b', symbol: 'ABC', source: 'manual', pips: 7 }];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/pips')) {
      const body = JSON.parse(init.body);
      assert.equal(body.sizes.BTCUSD, 20);
      return Response.json({ updated: 1, settings: { pip_overrides: body.overrides, accounts: {} } });
    }
    return Response.json({ entries });
  });
  await store.syncFromServer();
  assert.equal(store.getEntry('a').pips, 10);
  await store.recalculatePips({ Bitcoin: 20 }, true);
  assert.equal(store.getEntry('a').pips, 5);
  assert.equal(store.getEntry('b').pips, 7);
  await store.syncFromServer();
  assert.equal(store.getEntry('a').pips, 5);
});

test('pip section has no inline toggle and adds new instrument groups', async t => {
  const { initPipUi } = await vite.ssrLoadModule('/src/journalPipUi.ts');
  data.clear();
  let jid = 'first';
  const store = { getActiveJournalId: () => jid };
  const element = () => ({
    children: [], style: {}, dataset: {}, setAttribute() {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    get options() { return this.children; },
  });
  let block = element();
  globalThis.document = {
    createElement: element, createElementNS: element,
    getElementById: id => id === 'journal-pip-performance' ? block : element(),
  };
  globalThis.Option = class { constructor(text, value) { this.value = value; } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  let ui = initPipUi(store, () => {});
  const rows = ['EURUSD', 'XAUUSD', 'XAGUSD', 'BTCUSD', 'NAS100.pro'].map(symbol =>
    normalizeJournalEntry({ id: symbol, symbol, status: 'win', side: 'BUY', entry_price: 100, exit_price: 101 }));
  ui.render(computeJournalAnalytics(rows.slice(0, 4)));
  const [header, curve, metrics] = block.children;
  assert.equal(header.children.length, 2);
  assert.equal(curve.className, 'pip-curve');
  assert.equal(metrics.children.length, 8);
  assert.equal(header.children[1].options.length, 4);
  ui.render(computeJournalAnalytics(rows));
  assert.equal(header.children[1].options.length, 5);
});

test('dashboard visibility preserves graph preference and isolates journals and views', async () => {
  const { dashboardPreferences } = await vite.ssrLoadModule('/src/journalDashboard.ts');
  data.clear();
  data.set('rawcharting.journal.pipGraph.v1.first', 'off');
  const prefs = dashboardPreferences(false, 'first');
  assert.equal(prefs.hidden.has('curve'), true);
  assert.equal(prefs.hidden.has('stat.median'), true);
  prefs.hidden.delete('stat.median');
  prefs.hidden.add('pips');
  prefs.hidden.add('stat.win');
  prefs.save();
  assert.deepEqual(dashboardPreferences(false, 'first').hidden, prefs.hidden);
  assert.equal(dashboardPreferences(true, 'first').hidden.has('curve'), true);
  assert.equal(dashboardPreferences(true, 'first').hidden.has('stat.median'), true);
  data.set('rawcharting.journal.dashboard.v1.page.second', JSON.stringify(['stat.win']));
  const legacy = dashboardPreferences(false, 'second');
  assert.equal(legacy.hidden.has('stat.win'), true);
  assert.equal(legacy.hidden.has('stat.median'), true);
  assert.equal(legacy.hidden.has('pips'), false);
  prefs.hidden.clear();
  prefs.save();
  assert.equal(dashboardPreferences(false, 'first').hidden.size, 0);
});

const { calculateInsights } = await vite.ssrLoadModule('/src/journalInsightCards.ts');
const closedRow = (day, pnl, offset = 0) => normalizeJournalEntry({
  id: day + '-' + offset, symbol: 'EURUSD', traded_at: Date.UTC(2026, 0, day, 12) + offset,
  status: pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'breakeven', pnl,
});

test('TWR starts after funding a zero balance and ignores later cash flows', () => {
  const ops = [
    { id: 'bal-1', time_ms: Date.UTC(2026, 0, 1), op_type: 'TRANSFER_IN', amount: 20 },
    { id: 'bal-2', time_ms: Date.UTC(2026, 0, 2), op_type: 'WITHDRAWAL', amount: -12 },
    { id: 'bal-3', time_ms: Date.UTC(2026, 0, 3), op_type: 'DEPOSIT', amount: 11 },
  ];
  const rows = [closedRow(1, 2), closedRow(2, -1), closedRow(3, 2)];
  const a = computeJournalAnalytics(rows, { currentBalance: 22, balanceOps: ops });
  assert.equal(a.startingBalance, 0);
  assert.equal(a.endingBalance, 22);
  assert.deepEqual(a.accountCurve.map(p => p.twrPct), [0, 10, 10, -1, -1, 8.9]);
  assert.equal(a.returnPct, 8.9);
  assert.equal(a.maxDrawdownPct, 10);
  assert.equal(computeJournalAnalytics(rows, { balanceOps: ops }).returnPct, null);
  assert.equal(computeJournalAnalytics(rows, { startingBalance: 0, balanceOps: ops.slice(2) }).returnPct, null);
  assert.equal(computeJournalAnalytics([], { startingBalance: 0, balanceOps: ops }).returnPct, null);
  assert.equal(computeJournalAnalytics(rows, { startingBalance: 20, balanceOps: ops.slice(1) }).returnPct, 8.9);
});

test('practice and manual entries stay editable without changing linked returns or start options', async () => {
  const accountKey = '12|demo';
  const real = {...closedRow(1,2), source:'mt5', account_key:accountKey};
  for (const source of ['manual','replay','live_demo']) for (const key of ['',accountKey]) {
    const allEntries = [real,{...closedRow(2,5), source, account_key:key}];
    const balance = computeAccountStartingBalance({currentBalance:22,allEntries,allBalanceOps:[],accountKey});
    const broker = filterEntriesForAccountAndRange(allEntries,accountKey,null);
    assert.equal(balance,20);
    assert.equal(computeJournalAnalytics(broker,{startingBalance:balance}).returnPct,10);
    assert.equal(filterEntriesForAccountAndRange(allEntries,accountKey,null,true).length,2);
    assert.equal(filterEntriesForAccountAndRange(allEntries,'',null).length,2);
    const {options} = await loadDayStartEntryOptions({
      entries:allEntries, accountKey, dateStr:'2026-01-02', timeZone:'UTC', mt5Status:null,
    });
    assert.equal(options.length,0);
  }
});

test('review tools filter by custom fields, track breaches before recovery and compare paired R', async () => {
  const {matchesTrade,reviewStats,tradeExcursions}=await vite.ssrLoadModule('/src/journalReview.ts');
  const loss={...closedRow(1,-5),custom_fields:{Playbook:'Breakout','Initial risk':'2','Planned R':'3','Primary mistake':'Late entry','Plan adherence':'Off plan'}};
  const rows=[loss,closedRow(1,10,1)];
  assert.ok(matchesTrade(loss,{'field.Playbook':'Breakout',from:'2026-01-01',to:'2026-01-01'},'UTC'));
  assert.ok(!matchesTrade(loss,{to:'2025-12-31'},'UTC'));
  const summary=reviewStats(rows,computeJournalAnalytics(rows),{loss:4,risk:1});
  assert.equal(summary.breached,1);
  assert.equal(summary.oversized,1);
  assert.equal(summary.actual,-2.5);
  assert.equal(summary.planned,3);
  assert.equal(summary.mistakePnl,-5);
  const trade={open_time:30000,close_time:130000,entry_price:100,exit_price:102,side:'BUY'};
  const bars=[{time:0,high:190,low:40},{time:60000,high:104,low:97},{time:120000,high:120,low:22}];
  assert.deepEqual(tradeExcursions(trade,bars),{favorable:4,adverse:3,efficiency:50,minutes:1,expected:1});
  assert.equal(tradeExcursions({...trade,side:'SELL',exit_price:99},bars).favorable,3);
  assert.equal(tradeExcursions(trade,[]),null);
});

test('MT4 import uses net statement results, preserves symbol and rejects duplicate tickets', async () => {
  const {mt4Archive}=await vite.ssrLoadModule('/src/journalArchive.ts');
  const cells=['123','2026.01.01 12:00:00','buy','0.01','BTCUSD.pro','40000','0','0','2026.01.01 12:12:00','40100','-0.1','0','-0.2','1'];
  const html='<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
  const [row]=mt4Archive(html,'EUR',120).entries;
  assert.equal(row.pnl,0.7);
  assert.equal(row.symbol,'BTCUSD.pro');
  assert.equal(row.open_time,Date.UTC(2026,0,1,10));
  assert.throws(()=>mt4Archive(html+html,'EUR',120));
  assert.throws(()=>mt4Archive(html.replace('0.01','0,01'),'EUR',120));
});

test('dashboard customization and filter clearing keep distinct button handlers', async t => {
  const {initDashboard}=await vite.ssrLoadModule('/src/journalDashboard.ts');
  let clears=0, opens=0, tool='';
  const customize={setAttribute(){},before(node){if(node.textContent==='What if')this.scenario=node;else this.clear=node;}};
  const stub=()=>({
    classList:{toggle(){}}, setAttribute(){}, append(){}, prepend(){}, remove(){}, close(){},
    showModal(){opens++;},
    querySelector(selector){
      if(selector==='button[aria-haspopup="dialog"]') return customize;
      if(selector==='button') return customize.clear || customize;
      return stub();
    },
    querySelectorAll(selector){
      if(selector==='button') return [stub(),stub(),stub()];
      if(selector==='.bd-options') return Array.from({length:6},()=>({replaceChildren(){},append(){},parentElement:{}}));
      return [];
    },
    matches(){return false;},dataset:{},hasAttribute(){return false;},
  });
  globalThis.document={createElement:stub,body:stub()};
  t.after(()=>{delete globalThis.document;});
  const ui=initDashboard(stub(),false,{active:()=>true,summary:()=>'BTCUSD',open:k=>tool=k,clear:()=>clears++,close(){}});
  customize.scenario.onclick();
  assert.equal(tool,'What if');
  t.after(()=>ui.destroy());
  ui.render('buttons');
  customize.onclick();
  assert.equal(opens,1);
  customize.clear.onclick();
  assert.equal(clears,1);
  assert.equal(opens,1);
});

test('TWR starting balances, cash flows and first trade outcomes', () => {
  const trade = pnl => ({ pnl });
  const flow = amount => ({ amount });
  const cases = [
    ['first win', 20, [trade(2)], 10],
    ['first loss', 20, [trade(-2)], -10],
    ['first breakeven', 20, [trade(0)], 0],
    ['fund then lose', 0, [flow(20), trade(-2)], -10],
    ['fund then win', 0, [flow(20), trade(2)], 10],
    ['fund then scratch', 0, [flow(20), trade(0)], 0],
    ['add capital', 20, [flow(20), trade(2)], 5],
    ['partial withdrawal', 20, [flow(-10), trade(-2)], -20],
    ['full withdrawal after profit', 20, [trade(2), flow(-22)], 10],
    ['full withdrawal then refund', 20, [flow(-20), flow(10), trade(1)], 10],
    ['unfunded after withdrawal', 20, [flow(-20), trade(1)], null],
    ['overdrawn before loss', 20, [flow(-21), trade(-1)], null],
    ['unfunded win', 0, [trade(2)], null],
    ['unfunded loss', 0, [trade(-2)], null],
    ['unfunded scratch', 0, [trade(0)], null],
    ['late deposit cannot repair first trade', 0, [trade(2), flow(20), trade(1)], null],
    ['negative opening', -5, [flow(25), trade(2)], null],
    ['deposit only', 0, [flow(20)], null],
    ['withdrawal only', 20, [flow(-5)], null],
    ['no activity', 20, [], null],
    ['no balance history', null, [trade(2)], null],
    ['loss of all capital', 20, [trade(-20)], -100],
    ['loss beyond capital is capped', 20, [trade(-25)], -100],
    ['funding after total trading loss', 20, [trade(-20), flow(20), trade(2)], -100],
    ['small balance', 0.01, [trade(0.01)], 100],
  ];
  for (const [label, startingBalance, events, expected] of cases) {
    const rows = [], balanceOps = [];
    events.forEach((e, i) => {
      if ('pnl' in e) rows.push(closedRow(i + 1, e.pnl));
      else balanceOps.push({ id: 'bal-' + i, time_ms: Date.UTC(2026, 0, i + 1),
        op_type: e.amount > 0 ? 'DEPOSIT' : 'WITHDRAWAL', amount: e.amount });
    });
    const a = computeJournalAnalytics(rows, { startingBalance, balanceOps });
    assert.equal(a.returnPct, expected, label);
    if (expected === null) assert.equal(a.maxDrawdownPct, null, label);
    assert.ok(a.accountCurve.every(p => Number.isFinite(p.twrPct)), label);
  }
});

test('same-time MT5 starting entries respect ticket order and custom end date', () => {
  const accountKey = '12|demo';
  const time = Date.UTC(2026, 0, 1, 12);
  const allEntries = [2, -1, 4].map((pnl, i) => ({
    ...closedRow(1, pnl, i), traded_at: i === 2 ? time + 1 : time,
    source: 'mt5', account_key: accountKey, source_trade_id: 'mt5:deal-' + (10 + i * 2),
  }));
  const allBalanceOps = [
    { id: 'bal-9', time_ms: time, amount: 20, op_type: 'DEPOSIT' },
    { id: 'bal-11', time_ms: time, amount: -12, op_type: 'WITHDRAWAL' },
  ];
  for (const [id, opening, expected] of [['bal-9', 0, -1], ['deal-10', 20, -1], ['bal-11', 22, -10], ['deal-12', 10, -10]]) {
    const accountConfig = { start_date_ms: time, start_entry_time_ms: time, start_entry_id: 'mt5:' + id,
      end_mode: 'custom', end_date_ms: time };
    const startingBalance = computeAccountStartingBalance({ currentBalance: 13, accountKey, accountConfig, allEntries, allBalanceOps });
    const a = computeJournalAnalytics(filterEntriesForAccountAndRange(allEntries, accountKey, accountConfig), {
      startingBalance, balanceOps: filterBalanceOpsForAccountAndRange(allBalanceOps, accountConfig),
    });
    assert.equal(startingBalance, opening, id);
    assert.equal(a.returnPct, expected, id);
    assert.equal(a.endingBalance, 9, id);
  }
});

test('dashboard insights use closed trading days, including flats but excluding cash flows', () => {
  const a = computeJournalAnalytics([
    closedRow(5, -4), closedRow(1, 12), closedRow(1, 8, 1), closedRow(2, 0),
    closedRow(3, -6), { ...closedRow(4, 100), status: 'open' },
  ], { timeZone: 'UTC', balanceOps: [{ id: 'dep', time_ms: Date.UTC(2026, 0, 4), op_type: 'DEPOSIT', amount: 500 }] });
  assert.equal(a.dailyBars.length, 5);
  assert.deepEqual(calculateInsights(a), {
    dayRate: 25, pace: 1.25, greenAvg: 20, redAvg: -5, greenCount: 2, redCount: 1,
    streak: 2, direction: 'red', drawdown: -10, underwater: 2, concentration: 200,
    withoutDay: -10, withoutBest: -2, median: 0, recentCount: 5, recentNet: 10,
  });
});

test('insights handle empty, losing and rolling samples', () => {
  const empty = calculateInsights(computeJournalAnalytics([]));
  for (const key of ['pace', 'dayRate', 'concentration', 'median', 'recentNet', 'drawdown']) assert.equal(empty[key], null);
  const loss = calculateInsights(computeJournalAnalytics([closedRow(1, -4)]));
  assert.equal(loss.concentration, null);
  assert.equal(loss.withoutBest, null);
  assert.equal(loss.greenCount, null);
  const rows = Array.from({ length: 20 }, (_, i) => closedRow(i + 2, i + 1));
  const rolling = calculateInsights(computeJournalAnalytics([...rows.reverse(), closedRow(1, -1000)]));
  assert.equal(rolling.recentCount, 20);
  assert.equal(rolling.recentNet, 210);
  assert.equal(rolling.median, 10);
  assert.equal(calculateInsights(computeJournalAnalytics([closedRow(1, 2), closedRow(2, 5)])).median, 3.5);
});

test('all optional summary cards render with unique settings and journal currency', async t => {
  const { buildInsightCards, insightLabels } = await vite.ssrLoadModule('/src/journalInsightCards.ts');
  globalThis.document = { createElement: () => ({
    children: [], dataset: {}, append(...items) { this.children.push(...items); },
    appendChild(item) { this.children.push(item); },
  }) };
  t.after(() => { delete globalThis.document; });
  const cards = buildInsightCards(computeJournalAnalytics([closedRow(1, 8), closedRow(2, -4)]), 'EUR');
  assert.deepEqual(cards.map(c => c.dataset.stat), Object.keys(insightLabels));
  assert.equal(cards.length, 14);
  const value = id => cards.find(c => c.dataset.stat === id).children[1].textContent;
  assert.equal(value('dailyAvg'), '+\u20ac2.00');
  assert.equal(value('drawdownNow'), '-\u20ac4.00');
  assert.equal(value('concentration'), '200.0%');
  assert.equal(value('frequency'), '1.0 / 1.0');
});

test('failed concurrent sync leaves prior balance and cashflows intact',async t=>{
  const store=setup(t), key='12|demo';
  const status={connected:true,account_login:12,server:'demo',journal_terminal:'a',account_balance:100};
  store.getSettings().mt5_binding={path:'a',account_key:key};
  store.getSettings().accounts[key]={start_date_ms:1000,account_balance:20,last_synced_at:2000};
  let reads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.startsWith('/api/trade-history')){
      reads++;
      return Response.json({...status,balance_operations:[{time_ms:5000,amount:80}],closed_trades:[],open_positions:[]});
    }
    return Response.json({}, {status:503});
  });
  const results=await Promise.all([false,true].map(force=>store.syncActiveAccountFromMt5(status,{force})));
  assert.equal(reads,1);
  assert.ok(results.every(r=>r.status==='error'));
  assert.equal(store.getAccountConfig(key).account_balance,20);
  assert.deepEqual(store.getBalanceOps(key),[]);
  assert.equal(store.isMt5Syncing(),false);
});

test('What if respects overlapping trades, partial exits, local midnight and hindsight filters',async()=>{
  const {simulate}=await vite.ssrLoadModule('/src/journalWhatIf.ts');
  const t=Date.UTC(2026,2,8,6);
  const trade=(id,start,end,pnl,pos=id)=>({...closedRow(1,pnl),id:String(id),source:'mt5',position_id:pos,
    open_time:t+start,close_time:t+end,traded_at:t+end,tags:id===1?['FOMO']:[]});
  const rows=[trade(1,0,30,-5),trade(2,0,70,3,1),trade(3,10,60,10),trade(4,40,50,-8),
    trade(5,80,90,1),trade(6,22*3600000,23*3600000,2)];
  const run=rules=>simulate(rows,'America/New_York',rules).kept.map(r=>r.id);
  assert.deepEqual(run({limit:5}),['1','2','3','6']);
  assert.deepEqual(run({losses:1}),run({limit:5}));
  assert.deepEqual(run({exclude:'fomo',limit:5}),['3','4','6']);
  assert.deepEqual(run({cap:1}),['1','2','6']);
  assert.deepEqual(run({skip:'Sunday'}),['6']);
  assert.deepEqual(run({}),rows.map(r=>r.id));
});

test('equity marks exact symbols together, skips absent prices, realizes once and isolates snapshots',async()=>{
  const {estimate,captureEquity,readings,compact}=await vite.ssrLoadModule('/src/journalEquity.ts');
  const rows=[{open_time:1,close_time:40,side:'BUY',symbol:'BTCUSD.pro',lots:0.01,entry_price:47000},
    {open_time:15,close_time:50,side:'SELL',symbol:'NAS.b',lots:1,entry_price:500}];
  const analytics={startingBalance:20,accountCurve:[{timeMs:15,runningBalance:25},{timeMs:40,runningBalance:27},{timeMs:50,runningBalance:30}]};
  const prices={quotes:{'BTCUSD.pro':{factor:1,prices:[[10,47100],[20,47200],[30,47300]]},
    'NAS.b':{factor:2,prices:[[30,500,1],[40,499,0]]}}};
  const {points,missing}=estimate(rows,analytics,prices,1,50);
  assert.equal(missing,0);
  assert.deepEqual(points.map(p=>[p.time,p.val]),[[10,21],[30,26],[40,29],[50,30]]);
  assert.equal(estimate(rows,analytics,{quotes:{}},1,50).points.length,0);
  captureEquity('abc','a',1,1);captureEquity('abc','a',0,2);
  assert.deepEqual(readings('abc','a').map(p=>p.val),[0]);
  assert.deepEqual(readings('abc','b'),[]);
  assert.deepEqual(readings('def','a'),[]);
  const large=compact(Array.from({length:100000},(_,time)=>({time,val:time===171?500:time===172?-500:1})));
  assert.ok(large.length<800&&large.some(p=>p.val===500)&&large.some(p=>p.val===-500));
});

test('journal AI shares only current book, excludes chart credentials and image bytes',async t=>{
  const {journalContext}=await vite.ssrLoadModule('/src/journalAI.ts');
  globalThis.document={createElement:()=>({content:{textContent:'saved note',querySelectorAll:()=>[]}})};
  t.after(()=>{delete globalThis.document;});
  const row={...closedRow(1,8),account_key:'current',source:'mt5',content_html:'secret_image'};
  const store={getActiveJournalId:()=>'one',getSettings:()=>({mt5_binding:{account_key:'current',path:'secret_path'},accounts:{}}),
    getEntries:()=>[row,{...row,account_key:'other',title:'secret_trade'}],getBalanceOps:()=>[]};
  data.set('rawcharting.journal.review.v1.two',JSON.stringify({notes:{a:'secret_review'}}));
  const ctx=journalContext(store,[row],computeJournalAnalytics([{...row,content_html:''}]),'EUR','UTC');
  assert.equal(ctx.rows.length,1);
  assert.match(JSON.stringify(ctx),/saved note/);
  assert.doesNotMatch(JSON.stringify(ctx),/secret_/);
});

test('replay switches native frames at the same instant and keeps one-minute excursions',async t=>{
  const {replayFrames,replayBars,showTradeReplay}=await vite.ssrLoadModule('/src/journalReplay.ts');
  assert.deepEqual(replayFrames.map(tf=>tf.toUpperCase()),['1M','5M','15M','30M','1H','4H','1D']);
  const trade={id:'deal',side:'BUY',entry_price:100,exit_price:102,open_time:1000,close_time:720000};
  const candle=(time,high=104)=>({time,open:100,high,low:99,close:102});
  const minutes=Array.from({length:13},(_,i)=>candle(i*60000));
  const ctx={clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},fillRect(){},fillText(){}};
  globalThis.document={createElement:()=>({style:{},getContext:()=>ctx,setAttribute(){},get valueAsNumber(){return +this.value;}})};
  t.after(()=>{delete globalThis.document;});
  const target={replaceChildren(...children){this.children=children;}};
  const cursor={time:370000};
  t.mock.method(globalThis,'fetch',async url=>{
    const p=new URL(url,'http://localhost').searchParams;
    assert.equal(p.get('journal_id'),'book');
    assert.equal(p.get('entry_id'),'deal');
    const timeframe=p.get('timeframe');
    return Response.json({timeframe,bars:timeframe==='1m'?minutes:timeframe==='5m'?
      [candle(0,999),candle(300000,999),candle(600000,999)]:[candle(0,999)]});
  });
  for(const tf of replayFrames){
    const bars=await replayBars('book',trade,tf);
    showTradeReplay(target,trade,tf,bars,minutes,cursor);
    const [stats,,out,slider,play]=target.children;
    assert.match(stats.textContent,/MFE 4 price units/);
    assert.equal(slider.valueAsNumber,tf==='1m'?7:tf==='5m'?2:1);
    assert.equal(play.disabled,bars.length===1);
    assert.ok(out.textContent.startsWith(tf.toUpperCase()+' · '));
  }
});

test('floating refresh keeps the plot until replacement, preserves it on failure and invalidates stale reads',async t=>{
  const {renderEquityCurveChart}=await vite.ssrLoadModule('/src/journalAnalyticsUi.ts');
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  const el=tag=>({tag,childNodes:[],setAttribute(){},classList:{remove(){}},
    appendChild(n){this.childNodes.push(n);},append(n){this.childNodes.push(n);},
    replaceChildren(...nodes){this.childNodes=nodes;}});
  globalThis.document={createElement:el,createElementNS:(_,tag)=>el(tag)};
  t.after(()=>{delete globalThis.document;});
  let jid='one',read=Promise.withResolvers();
  const cfg={start_date_ms:1,last_synced_at:100};
  const store={getActiveJournalId:()=>jid,getSettings:()=>({mt5_binding:{account_key:'a'},accounts:{a:cfg}}),
    getEntries:()=>[{source:'mt5',account_key:'a',symbol:'BTC',open_time:5,entry_price:10,lots:1,side:'BUY',status:'open'}]};
  t.mock.method(api,'journalEquity',()=>read.promise);
  const chartEl=el('div'),subEl=el('p'),totalEl=el('span');
  const render=()=>renderEquityCurveChart({store,chartEl,subEl,totalEl,currency:'USD',curveMode:'floating',
    analytics:{startingBalance:20,accountCurve:[]}});
  const quotes=price=>({step:1,quotes:{BTC:{factor:1,prices:[[10,price,0]]}}});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  render();
  assert.match(chartEl.childNodes[0].textContent,/Reading/);
  read.resolve(quotes(12));await settle();
  const svg=chartEl.childNodes[0];
  assert.equal(svg.tag,'svg');
  assert.match(totalEl.textContent,/22\.00/);
  render();await settle();
  assert.equal(chartEl.childNodes[0],svg);
  cfg.last_synced_at++;read=Promise.withResolvers();render();
  assert.equal(chartEl.childNodes[0],svg);
  read.reject(Error('Offline'));await settle();
  assert.match(subEl.textContent,/last successful/);
  assert.equal(chartEl.childNodes[0],svg);
  const older=read=Promise.withResolvers();render();
  cfg.last_synced_at++;read=Promise.withResolvers();render();
  read.resolve(quotes(18));await settle();
  older.resolve(quotes(17));await settle();
  assert.match(totalEl.textContent,/28\.00/);
  jid='two';read=Promise.withResolvers();render();
  assert.equal(totalEl.textContent,'');
  assert.match(chartEl.childNodes[0].textContent,/Reading/);
  read.resolve(quotes(13));await settle();
  assert.match(totalEl.textContent,/23\.00/);
});

test('10k display pages preserve order and every trade exactly once', async () => {
  const {pageRange, TRADE_PAGE_SIZE} = await vite.ssrLoadModule('/src/journalPager.ts');
  const rows = Array.from({length:10000}, (_, i) => i);
  const seen = [];
  const {pages} = pageRange(rows.length, 0);
  for (let i=0; i<pages; i++) {
    const {start, end} = pageRange(rows.length, i);
    assert.ok(end - start <= TRADE_PAGE_SIZE);
    seen.push(...rows.slice(start, end));
  }
  assert.deepEqual(seen, rows);
  assert.equal(pageRange(0, 10).page, 0);
  assert.equal(pageRange(9989, 999).end, 9989);
});

test('navigation writes only the selection and handles exhausted browser storage', t => {
  const store = setup(t);
  store.setUiPrefs({activeEntryId:'first'});
  assert.equal(data.has('rawcharting.journal.store.v2'), false);
  assert.equal(store.getUiPrefs().activeEntryId, 'first');
  t.mock.method(localStorage,'setItem',()=>{throw Error('quota')});
  store.setUiPrefs({activeEntryId:'last'});
  assert.equal(store.getUiPrefs().activeEntryId, 'last');
  store.setUiPrefs({activeEntryId:null});
  assert.equal(store.getUiPrefs().activeEntryId, null);
});

test('dense plots preserve original coordinates, endpoints and both extrema', async () => {
  const {plotIndices} = await vite.ssrLoadModule('/src/journalEquity.ts');
  const values = Array(10000).fill(1);
  values[2] = 500;
  values[3] = -500;
  const indices = plotIndices(values.length, 500, i => values[i]);
  assert.ok(indices.length <= 1002);
  assert.deepEqual(indices.slice(0,3), [0,2,3]);
  assert.equal(indices.at(-1), 9999);
  assert.ok(indices.every((i,k) => !k || i > indices[k-1]));
});

test('journal pagination restarts with a consistent snapshot when rows change', async t => {
  const {api} = await vite.ssrLoadModule('/src/api.ts');
  const offsets = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const offset = new URL(url,'http://localhost').searchParams.get('offset');
    offsets.push(offset);
    if (offset === null) return Response.json({entries:[{id:'latest'}]});
    return Response.json({total:2, entries:[{id:offset}], revision:offset});
  });
  assert.deepEqual((await api.getJournalEntries('book')).entries,[{id:'latest'}]);
  assert.deepEqual(offsets,['0','1',null]);
});

test('journal refresh loads all pages and keeps a bounded local cache', async t => {
  const store = setup(t);
  t.mock.method(globalThis, 'fetch', async url => {
    const offset = Number(new URL(url,'http://localhost').searchParams.get('offset'));
    return Response.json({total:1001, revision:'one', entries:Array.from({length:offset ? 1 : 1000},
      (_,i)=>({id:String(i+offset), traded_at:2000-i-offset}))});
  });
  await store.syncFromServer();
  assert.equal(store.getEntries().length,1001);
  const mirror = JSON.parse(data.get('rawcharting.journal.store.v2'));
  assert.equal(mirror.buckets.default.entries.length,50);
});

test('dashboard reuses the matching SQLite snapshot and falls back for filters and local edits', async t => {
  const store=setup(t);
  const {createJournalReport}=await vite.ssrLoadModule('/src/journalReport.ts');
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  const entries=[{id:'one',symbol:'A',status:'win',pnl:10},{id:'two',symbol:'B',status:'loss',pnl:-5}];
  const summary={account:'',start:null,end:null,totalEntries:2,winCount:1,lossCount:1,breakevenCount:0,
    grossProfit:10,grossLoss:5,netPnl:5,profitFactor:2,winRatePct:50,lossRatePct:50,avgPnl:2.5};
  t.mock.method(api,'getJournalEntries',async (id,revision)=>({
    summary,revision:'rev1',unchanged:revision==='rev1',entries:revision?[]:entries,
  }));
  await store.syncFromServer();
  await store.syncFromServer();
  assert.equal(store.getEntries().length,2);
  assert.equal(store.getDashboardSummary(),summary);
  let filtered=false;
  const report=createJournalReport(store,{
    active:()=>filtered,filter:()=>({symbol:'A'}),scope:rows=>rows.filter(e=>e.symbol==='A'),
  },()=>({accountKey:'',config:null,currency:'USD',balance:100}),()=> 'UTC',()=>undefined);
  assert.equal(report().analytics.profitFactor,2);
  assert.equal(report().analytics.netPnl,5);
  filtered=true;
  assert.equal(report().analytics.netPnl,10);
  assert.equal(report().analytics.profitFactor,Infinity);
  filtered=false;
  t.mock.method(api,'saveJournalEntry',async payload=>{
    assert.equal(payload.known_revision,'rev1');
    throw Error('offline');
  });
  await store.saveEntry({...entries[0],pnl:20});
  assert.equal(store.getDashboardSummary(),undefined);
  assert.equal(report().analytics.netPnl,15);
});

test('editing a partial journal offline cannot authorize an incomplete backup', async t => {
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  const {backupBook}=await vite.ssrLoadModule('/src/journalArchive.ts');
  const rows=Array.from({length:100}, (_,i)=>({id:String(i),symbol:'X',traded_at:1000+i,status:'win',pnl:1}));
  let online=true;
  const offline=async()=>{throw Error('offline')};
  t.mock.method(api,'getJournalEntries',async()=>online ? {entries:rows} : offline());
  t.mock.method(api,'saveJournalEntry',offline);
  t.mock.method(api,'deleteJournalEntry',offline);
  const full=setup(t);
  await full.syncFromServer();
  assert.equal(full.hasCompleteHistory(),true);
  online=false;
  const cached=createJournalStore();
  t.after(()=>cached.destroy());
  assert.equal(cached.getEntries().length,50);
  assert.equal(cached.hasCompleteHistory(),false);
  await cached.saveEntry({...cached.getEntries()[0],title:'Offline edit'});
  await cached.deleteEntry('98');
  await cached.saveEntry({id:'new',title:'Pending add',traded_at:2000});
  assert.equal(cached.getActiveJournal().entry_count,100);
  await assert.rejects(backupBook(cached),/full journal/);
  const reopened=createJournalStore();
  t.after(()=>reopened.destroy());
  await assert.rejects(backupBook(reopened),/full journal/);
  online=true;
  let blob, clicks=0;
  globalThis.document={createElement:()=>({click(){clicks++;}})};
  t.after(()=>{delete globalThis.document;});
  t.mock.method(URL,'createObjectURL',value=>{blob=value;return 'test';});
  t.mock.method(globalThis,'setTimeout',()=>0);
  await backupBook(reopened);
  const archive=JSON.parse(await blob.text());
  assert.equal(clicks,1);
  assert.equal(archive.entries.length,100);
  assert.equal(archive.entries.find(e=>e.id==='99').title,'Offline edit');
  assert.ok(archive.entries.some(e=>e.id==='0'));
  assert.ok(archive.entries.some(e=>e.id==='new'));
  assert.ok(!archive.entries.some(e=>e.id==='98'));
});

test('full small mirrors remain usable and unmarked older mirrors require a sync', async t => {
  const {api}=await vite.ssrLoadModule('/src/api.ts');
  const store=setup(t);
  t.mock.method(api,'getJournalEntries',async()=>({entries:[{id:'single'}]}));
  await store.syncFromServer();
  const cached=createJournalStore();
  t.after(()=>cached.destroy());
  assert.equal(cached.hasCompleteHistory(),true);
  const key='rawcharting.journal.store.v2';
  const old=JSON.parse(data.get(key));
  delete old.buckets.default.historyComplete;
  data.set(key,JSON.stringify(old));
  const legacy=createJournalStore();
  t.after(()=>legacy.destroy());
  assert.equal(legacy.hasCompleteHistory(),false);
  await legacy.syncFromServer();
  assert.equal(legacy.hasCompleteHistory(),true);
});

test('profileStorage isolates keys by profile namespace and clears deleted server reviews', async t => {
  const prevNs = globalThis.rawChartingNamespace;
  t.after(() => {
    if (prevNs === undefined) delete globalThis.rawChartingNamespace;
    else globalThis.rawChartingNamespace = prevNs;
  });

  const loadWithNs = async (ns) => {
    globalThis.rawChartingNamespace = ns;
    const srv = await createServer({
      root: fileURLToPath(new URL('../frontend/', import.meta.url)),
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
    });
    t.after(() => srv.close());
    return {
      profile: await srv.ssrLoadModule('/src/profileStorage.ts'),
      alerts: await srv.ssrLoadModule('/src/priceAlerts.ts'),
      sim: await srv.ssrLoadModule('/src/replaySimulator.ts'),
    };
  };

  data.clear();
  const a = await loadWithNs('prof-a');
  const b = await loadWithNs('prof-b');
  assert.notEqual(a.profile.reviewKey('default'), b.profile.reviewKey('default'));
  assert.notEqual(a.profile.equityKey('default'), b.profile.equityKey('default'));
  assert.notEqual(a.sim.REPLAY_SIM_STORAGE_KEY, b.sim.REPLAY_SIM_STORAGE_KEY);
  assert.notEqual(a.sim.LIVE_DEMO_SIM_STORAGE_KEY, b.sim.LIVE_DEMO_SIM_STORAGE_KEY);
  assert.equal(a.profile.profileKey('rawcharting.priceAlerts.v1'), 'rawcharting.priceAlerts.v1.prof-a');
  assert.equal(b.profile.profileKey('rawcharting.priceAlerts.v1'), 'rawcharting.priceAlerts.v1.prof-b');

  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 500 }));
  a.profile.saveReview('default', { goals: { weekly: 10 } });
  const keyA = a.profile.reviewKey('default');
  assert.ok(data.has(keyA + '.pending'));
  assert.equal(data.has(b.profile.reviewKey('default')), false);

  data.set(b.profile.reviewKey('default'), JSON.stringify({ stale: true }));
  b.profile.refreshReview('default', null, JSON.stringify({ stale: true }));
  assert.equal(data.has(b.profile.reviewKey('default')), false);
});

test('computeJournalAnalytics collapses shared Setup legs into one unit and bypasses SQLite summary', async () => {
  const store = await vite.ssrLoadModule('/src/journalStore.ts');
  const base = Date.UTC(2026, 11, 21, 10, 0, 0);
  const min = 60_000;
  const entry = (id, setup, pnl, rr, pips, status, openOff, closeOff) => store.normalizeJournalEntry({
    id, setup, symbol: 'EURUSD', side: 'BUY', lots: 0.1, status,
    entry_price: 1.08, sl_price: 1.078, exit_price: status === 'win' ? 1.084 : 1.0785,
    pnl, rr, pips, pip_group: 'Forex',
    open_time: base + openOff * min, close_time: base + closeOff * min, traded_at: base + closeOff * min,
    source: 'manual',
  });
  const rows = [
    entry('t1', 0, 40, 2.0, 40, 'win', 0, 60),
    entry('t2', 1, 20, 1.0, 20, 'win', 120, 180),
    entry('t3', 1, -15, -0.75, -15, 'loss', 150, 210),
    entry('t4', 2, -20, -1.0, -20, 'loss', 300, 330),
  ];

  // With Setup hidden: 4 separate trades.
  const perTrade = store.computeJournalAnalytics(rows, { hiddenFields: ['setup'], timeZone: 'UTC' });
  assert.equal(perTrade.closedCount, 4);
  assert.equal(perTrade.winCount, 2);
  assert.equal(perTrade.lossCount, 2);
  assert.equal(perTrade.winRatePct, 50);
  assert.equal(perTrade.grossProfit, 60);
  assert.equal(perTrade.grossLoss, 35);
  assert.equal(perTrade.profitFactor, 1.71);
  assert.equal(perTrade.maxDrawdown, 35);

  // With Setup enabled: 3 Setup units, ignoring a stale per-row SQLite summary.
  const fakeSqlSummary = { winCount: 2, lossCount: 2, breakevenCount: 0, netPnl: 25, grossProfit: 60, grossLoss: 35 };
  const grouped = store.computeJournalAnalytics(rows, {
    hiddenFields: [],
    timeZone: 'UTC',
    summary: fakeSqlSummary,
  });
  assert.equal(grouped.closedCount, 3);
  assert.equal(grouped.totalEntries, 3);
  assert.equal(grouped.winCount, 2);
  assert.equal(grouped.lossCount, 1);
  assert.equal(grouped.breakevenCount, 0);
  assert.equal(grouped.winRatePct, 66.7);
  assert.equal(grouped.netPnl, 25);
  assert.equal(grouped.grossProfit, 45);
  assert.equal(grouped.grossLoss, 20);
  assert.equal(grouped.profitFactor, 2.25);
  assert.equal(grouped.avgWin, 22.5);
  assert.equal(grouped.avgLoss, -20);
  assert.equal(grouped.payoffRatio, 1.13);
  assert.equal(grouped.expectancyUsd, 8.33);
  assert.equal(grouped.avgRR, 0.38);
  assert.equal(grouped.expectancyR, 0.38);
  assert.equal(grouped.maxDrawdown, 20);
  assert.equal(grouped.recoveryFactor, 1.25);
  assert.equal(grouped.maxWinStreak, 2);
  assert.equal(grouped.maxLossStreak, 1);
  assert.equal(grouped.currentStreak.count, 1);
  assert.equal(grouped.currentStreak.type, 'loss');
  assert.equal(grouped.avgHoldMs, 60 * min);
  assert.equal(grouped.totalLots, 0.4);
  assert.equal(grouped.avgLots, 0.13);
  assert.equal(grouped.bySymbol[0].count, 3);
  assert.equal(grouped.bySymbol[0].winRatePct, 66.7);
  assert.equal(grouped.bySymbol[0].profitFactor, 2.25);
  assert.equal(grouped.dailyBars[0].count, 3);
  assert.equal(grouped.dailyBars[0].wins, 2);
  assert.equal(grouped.dailyBars[0].pnl, 25);
  assert.equal(grouped.equityCurve.length, 3);
  assert.deepEqual(grouped.equityCurve.map((p) => p.cumPnl), [40, 45, 25]);
  const csv = store.buildJournalCsvContent(rows, { hiddenFields: [], timeZone: 'UTC' }).csv;
  assert.match(csv, /Timeframe,Setup,Direction/);

  // What-If simulator treats a 2-leg Setup as 1 entry and 1 combined outcome when Setup is active.
  const whatIf = await vite.ssrLoadModule('/src/journalWhatIf.ts');
  const lossLegA = store.normalizeJournalEntry({
    id: 'l1', setup: 1, symbol: 'GBPNZD', side: 'BUY', lots: 0.02, status: 'loss',
    pnl: -2.15, open_time: base, close_time: base + 10 * min, traded_at: base + 10 * min, source: 'manual',
  });
  const lossLegB = store.normalizeJournalEntry({
    id: 'l2', setup: 1, symbol: 'GBPNZD', side: 'BUY', lots: 0.02, status: 'loss',
    pnl: -1.95, open_time: base + 5 * min, close_time: base + 10 * min, traded_at: base + 10 * min, source: 'manual',
  });
  const nextWin = store.normalizeJournalEntry({
    id: 'w1', setup: 2, symbol: 'XAUUSD', side: 'SELL', lots: 0.02, status: 'win',
    pnl: 7.66, open_time: base + 20 * min, close_time: base + 30 * min, traded_at: base + 30 * min, source: 'manual',
  });
  const perTradeSim = whatIf.simulate([lossLegA, lossLegB, nextWin], 'UTC', { losses: 2 }, false);
  assert.equal(perTradeSim.kept.length, 2); // stopped before w1
  const setupSim = whatIf.simulate([lossLegA, lossLegB, nextWin], 'UTC', { losses: 2 }, true);
  assert.equal(setupSim.kept.length, 3); // Setup 1 counts as 1 loss, so w1 is kept
});

test('incremental MT5 sync computes safe window, merges cashflows, and keeps audit consistent', async (t) => {
  const { computeMt5SyncFromMs, mergeBalanceOperations } = await vite.ssrLoadModule('/src/journalStore.ts');
  const day = 86_400_000;
  const start = Date.UTC(2026, 0, 5);
  const now = Date.UTC(2026, 1, 10, 12);

  // First sync or forced full sync always reads from start_date_ms.
  assert.deepEqual(computeMt5SyncFromMs(start, null, false, now), { fromMs: start, incremental: false });
  assert.deepEqual(computeMt5SyncFromMs(start, now - 20_000, true, now), { fromMs: start, incremental: false });

  // Recent sync uses a 48h window (covers today + yesterday across all timezones).
  assert.deepEqual(computeMt5SyncFromMs(start, now - 20_000, false, now), {
    fromMs: now - 2 * day,
    incremental: true,
  });

  // Offline 5-day gap starts 1 day before last_synced_at so no closed trades are missed.
  const fiveDaysAgo = now - 5 * day;
  assert.deepEqual(computeMt5SyncFromMs(start, fiveDaysAgo, false, now), {
    fromMs: fiveDaysAgo - day,
    incremental: true,
  });

  // Clamped to start_date_ms when journal is younger than 48h.
  const recentStart = now - day;
  assert.deepEqual(computeMt5SyncFromMs(recentStart, now - 10_000, false, now), {
    fromMs: recentStart,
    incremental: false,
  });

  // Balance operation merging keeps older deposits, updates overlapping tickets, and sorts.
  const op1 = { id: '1', deal_ticket: 1, order_ticket: 0, deal_type: 2, op_type: 'deposit', label: 'Deposit', time_ms: 1000, amount: 500, profit: 500, comment: 'a' };
  const op2Old = { id: '2', deal_ticket: 2, order_ticket: 0, deal_type: 2, op_type: 'withdrawal', label: 'Withdrawal', time_ms: 2000, amount: -50, profit: -50, comment: 'old' };
  const op2New = { ...op2Old, amount: -55, profit: -55, comment: 'updated' };
  const op3 = { id: '3', deal_ticket: 3, order_ticket: 0, deal_type: 2, op_type: 'deposit', label: 'Deposit', time_ms: 3000, amount: 100, profit: 100, comment: 'c' };
  assert.deepEqual(mergeBalanceOperations([op1, op2Old], [op3, op2New]), [op1, op2New, op3]);

  // End-to-end store sync: full sync first, then incremental sync uses narrowed from_ms + merge_cashflows=true.
  const store = setup(t);
  const status = { connected: true, account_login: 12, server: 'demo', journal_terminal: 'C:/T/terminal64.exe' };
  store.getSettings().mt5_binding = { path: status.journal_terminal, account_key: '12|demo' };
  store.getSettings().accounts['12|demo'] = { start_date_ms: start, last_synced_at: null };
  const seen = [];
  let syncCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('/api/trade-history')) {
      const fromMs = Number(new URL(url, 'http://localhost').searchParams.get('from_ms'));
      seen.push({ type: 'history', fromMs });
      return Response.json({
        account_login: 12,
        server: 'demo',
        open_positions: [],
        closed_trades: [],
        balance_operations: syncCalls === 0 ? [op1, op2Old] : [op2New, op3],
      });
    }
    if (url.endsWith('/sync-mt5')) {
      const body = JSON.parse(init.body);
      syncCalls += 1;
      seen.push({ type: 'sync', merge: body.merge_cashflows });
      return Response.json({ entries: [], unchanged: false, created: 0, updated: 0 });
    }
    if (url.endsWith('/settings')) {
      return Response.json(store.getSettings());
    }
    return Response.json({}, { status: 503 });
  });

  // First sync has no last_synced_at -> full scan from start_date_ms.
  await store.syncActiveAccountFromMt5(status);
  assert.equal(seen[0].fromMs, start);
  assert.equal(seen[1].merge, false);
  assert.deepEqual(store.getBalanceOps('12|demo').map((o) => o.deal_ticket), [1, 2]);

  // Second (auto) sync is incremental, sends merge_cashflows=true, and preserves op1.
  await store.syncActiveAccountFromMt5(status);
  assert.ok(seen[2].fromMs > start);
  assert.equal(seen[3].merge, true);
  assert.deepEqual(store.getBalanceOps('12|demo'), [op1, op2New, op3]);

  // Forced manual sync reverts to full scan from start_date_ms with merge_cashflows=false.
  await store.syncActiveAccountFromMt5(status, { force: true });
  assert.equal(seen[4].fromMs, start);
  assert.equal(seen[5].merge, false);

  // Moving start_date_ms earlier clears last_synced_at so even an unforced autosync does a full scan.
  const earlierStart = start - 5 * day;
  await store.saveAccountConfig('12|demo', { start_date_ms: earlierStart });
  assert.equal(store.getAccountConfig('12|demo').last_synced_at, null);
  await store.syncActiveAccountFromMt5(status);
  assert.equal(seen[6].fromMs, earlierStart);
  assert.equal(seen[7].merge, false);
});
