// Run after building frontend/dist. See QA_AUDIT.md for the optional Playwright setup.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const browser = await chromium.launch(process.env.QA_BROWSER
  ? { executablePath: process.env.QA_BROWSER } : { channel: 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const perf = await page.context().newCDPSession(page);
  await perf.send('Performance.enable');
  const metrics = async () => Object.fromEntries(
    (await perf.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  async function measureIdle(label) {
    // A short idle sample of renderer main-thread time, separate from the bridge and GPU.
    const before = await metrics();
    await page.waitForTimeout(3000);
    const after = await metrics();
    const busy = 100 * (after.TaskDuration - before.TaskDuration) / (after.Timestamp - before.Timestamp);
    console.log(label, (after.JSHeapUsedSize / 1048576).toFixed(1), 'MiB JS heap,',
      busy.toFixed(1) + '% renderer main-thread busy over 3s');
  }
  const failures = [];
  const instantSends = [];
  let expectedInstant = '';
  const saves = [];
  const origin = 'http://127.0.0.1:18770';
  const symbol = 'EURUSD';
  const now = Date.now();
  const bars = Array.from({ length: 300 }, (_, i) => ({
    time: (Math.floor(now / 60000) - 300 + i) * 60000,
    open: 1.1, high: 1.101, low: 1.099, close: 1.1001, volume: 5,
  }));
  const noteReads = [];
  let offline = false;
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let cardsSaved = [];
  const notes = Array.from({length:10000}, (_,i) => ({
    id:'note'+i, title:'Saved '+i, preview:'Text '+i, updated_at:now-i,
  }));
  const fixtures = {
    '/api/ai/settings': {provider:'google',connection:'google',model:'fixture',profiles:{},has_api_key:true,
      available_models:[],thinking_levels:[],active_skill_ids:[],tools:false},
    '/api/ai/chat': {session_id:'test',status:'done',text:'Fixture reply'},
    '/api/ai/reset': {reset:true},
    '/api/status': { connected: true, status: 'connected', server: 'Test', company: 'QA',
      active_terminal_path:'fixture/terminal64.exe', account_login:101, account_mode:'Demo' },
    '/api/economic-calendar': {updated:new Date(now).toISOString(),events:[
      {ts:Math.floor(now/1000)+600,title:'Economic release fixture',currency:'USD',impact:'high',previous:'2.1%',forecast:'2.2%'}]},
    '/api/trading/snapshot': {balance:10000,equity:10000,currency:'USD',minimum:.01,step:.01,bid:1.1,ask:1.1001,tickSize:.00001,
      positions:[[77,symbol,'Buy',.04,1.0997,1.0994,1.1008,1.55]],orders:[[78,symbol,'Buy Limit',.02,1.0992,0,0,0,0]]},
    '/api/trading/history': {first:'2026-12-08',end:'2026-12-14',older:false,
      rows:Array.from({length:101},(_,i)=>[i,'2026-12-14',symbol,'Buy',1,1.1,25])},
    '/api/trading/review': {token:'fixture',margin_free:5000,details:{},bid:1.1,ask:1.1001},
    '/api/server-time': { server_time_ms: now, utc_time_ms: now, offset_ms: 0 },
    '/api/storage/preferences': { symbol, timeframe: '1m', watchlist_open: true },
    '/api/storage/notes': { notes: [] },
    '/api/storage/watchlist': {symbols:[symbol],active_id:'qa',lists:[{id:'qa',name:'Test',items:Array.from(
      {length:10000}, (_,i)=>({type:'symbol',symbol:i===1?'EURUSD':i===2?'GBPUSD':'TEST'+i,label:'',flag:null}))}]},
    '/api/storage/indicators': { indicators: [] },
    '/api/storage/chart-notes': { cards: Array.from({length:120}, (_,i) => ({
      id:'card'+i,noteId:i === 119 ? 'note8123' : '',time:bars[295].time,price:i === 0 ? 1.1001 : 999, w:150,h:110,title:'Test',contentHtml:'<p>Test</p>'
    })) },
    '/api/storage/drawings/EURUSD': { drawings: [] },
    '/api/symbol-specs': { specs: {} },
    '/api/storage/journals': { journals: [] },
    '/api/storage/journal': { entries: [] },
    '/api/news/sources': { builtins: [], custom_sources: [] },
    '/api/ai/skills': { skills: [] },
  };
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => failures.push(error.stack));
  let socket;
  await page.routeWebSocket(/.*/, ws => { socket = ws; });
  // Fulfill every request in memory, including HTML and assets. Never contact a running bridge.
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/' || path === '/journal.html' || /^\/assets\/[\w.-]+$/.test(path)) {
      const file = path === '/' ? '/index.html' : path;
      return route.fulfill({ path: fileURLToPath(new URL('../frontend/dist' + file, import.meta.url)) });
    }
    if (path === '/api/storage/profile.js') return route.fulfill({contentType:'application/javascript', body:"window.rawChartingNamespace=''"});
    let json = fixtures[path] ?? {};
    if (path === '/api/trading/review' && expectedInstant) {
      const kind=req.postDataJSON().ticket.kind;
      json={...json,token:'instant-'+kind};
    }
    if (path === '/api/trading/send') {
      const token=req.postDataJSON().token;
      if (!expectedInstant || token!=='instant-'+expectedInstant) failures.push('Unexpected trade submission');
      instantSends.push(token);
      expectedInstant='';
      json={order:77,comment:'Executed',partial:false};
    }
    if (path === '/api/trading/review' && req.postDataJSON().ticket.kind === 'BUY_LIMIT') {
      const ticket = req.postDataJSON().ticket;
      if (ticket.price === 7010) return route.fulfill({status:400, json:{
        detail:'Buy Limit entry 7010 must be below the Ask of 3713.04 at the time of review.'
      }});
      const {tp,expires,...manual} = ticket;
      assert.deepEqual(manual,{kind:'BUY_LIMIT',volume:0.01,price:3710,sl:3709});
      assert.ok(tp > manual.price && expires > Date.now()/1000);
      json = {...json, bid:3712.91, ask:3713.04};
    }
    if (path === '/api/trading/accounts') failures.push('Unexpected account discovery');
    if (path === '/api/bars') json = { symbol, tf: '1m', digits: 5, bars: url.searchParams.has('to_ms') ? [] : bars };
    if (path === '/api/storage/notes' && req.method() === 'GET') {
      const ids = url.searchParams.get('ids')?.split(',');
      if (ids) {
        noteReads.push(ids);
        if (ids[0] === 'note40') await delayed;
        json = {notes: ids.map(id => {
          const n = notes[Number(id.slice(4))];
          return {...n,content_html:'<p>'+n.preview+'</p>'};
        })};
      } else if (url.searchParams.has('summary')) {
        const q = (url.searchParams.get('search') || '').toLowerCase();
        json = {notes: notes.filter(n => (n.title + ' ' + n.preview).toLowerCase().includes(q))};
      }
      else failures.push('Unexpected complete note read');
    }
    if (path === '/api/storage/chart-notes' && req.method() === 'POST') {
      cardsSaved = req.postDataJSON().cards;
      json = {cards: cardsSaved};
    }
    if (path === '/api/storage/notes' && req.method() === 'POST') {
      if (offline) return route.abort();

      json = { ...req.postDataJSON(), updated_at: Date.now() };
      saves.push(json.id);
    }
    if (path === '/api/symbols') {
      const query = url.searchParams.get('q') || '';
      json = { symbols: ['EURUSD','GBPUSD'].filter(s => s.includes(query)).map(name => ({ name, digits: 5 })) };
    }
    return route.fulfill({ json });
  });

  await page.addInitScript(() => {
    if (location.pathname !== '/') return;
    localStorage.setItem('rawcharting_live_demo_sim_v1', JSON.stringify({
      closedTrades: Array.from({length:200}, (_, i) => ({
        id:i+1, cleanSymbol:'EURUSD', side:'BUY', lots:0.1, openPrice:1, closePrice:1.1,
        digits:5, reason:'Manual', openTime:Date.now()-60000, closeTime:Date.now(),
        netPnlUsd:1, grossPnlUsd:1, commissionUsd:0, swapUsd:0,
      })),
    }));
  });
  await page.goto(origin);
  const field = id => page.locator('#' + id);
  const click = id => field(id).click();
  await page.locator('[data-wl-symbol="TEST0"]').waitFor();
  const chartBox = await field('chart-container').boundingBox();
  await page.evaluate(() => {
    window.chimes = [];
    window.tones = [];
    const proto = AudioBufferSourceNode.prototype;
    for (const op of ['start','stop']) {
      const original = proto[op];
      proto[op] = function(...args) {
        window.chimes.push([op, this.loop, this.context.state]);
        if (op === 'start') {
          const samples = this.buffer.getChannelData(0);
          window.tones.push(Array.from({length:100}, (_,i) => samples[i * 379]).join(','));
        }
        return original.apply(this, args);
      };
    }
  });
  const x = chartBox.x + chartBox.width * .6;
  const y = chartBox.y + chartBox.height * .35;
  await page.mouse.move(x, y);
  await page.waitForTimeout(150);
  await page.mouse.click(x, y, { button: 'right' });
  const addAlert = page.getByText('Add price alert', {exact:true});
  await addAlert.waitFor();
  assert.ok(await addAlert.evaluate(label => {
    const row = label.closest('button, [role="menuitem"]') ?? label.parentElement;
    return !!row?.querySelector('svg path')?.getBoundingClientRect().width;
  }), 'The price alert menu item should show a bell');
  await addAlert.click();
  const level = Number(await field('pa-price').inputValue());
  assert.ok(level > 1 && level < 1.2);
  // Seed the live chart quote before saving, as happens on a connected chart.
  socket.send(JSON.stringify({type:'bar_update', symbol, tf:'5m',
    bars:[{...bars.at(-1), close:level - .01, low:level - .01}]}));
  await field('pa-mode').selectOption('repeat');
  await click('pa-save');
  assert.equal(await field('pa-banner').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.chimes), []);
  const marker = page.locator('.pa-marker');
  await marker.waitFor();
  const markerBox = await marker.boundingBox();
  assert.ok(Math.abs(markerBox.y + markerBox.height / 2 - y) < 5, JSON.stringify({markerBox,chartBox,y,level}));
  const inset = chartBox.x + chartBox.width - markerBox.x - markerBox.width;
  assert.ok(inset > 20 && inset < 130, JSON.stringify({inset,chartBox,markerBox}));
  assert.equal(await marker.getAttribute('title'), symbol + ' alert at ' + level);
  const quote = value => socket.send(JSON.stringify({type:'alert_prices', prices:{EURUSD:value}}));
  quote(level - .01);
  quote(level + .01);
  await field('pa-banner').getByText('Stop', {exact:true}).click();
  await marker.waitFor({state:'hidden'});
  await click('rail-alerts-btn');
  await field('pa-list').getByText('Paused').waitFor();
  assert.deepEqual(await page.evaluate(() => window.chimes), [['start',true,'running'],['stop',true,'running']]);
  assert.equal(await field('pa-sound').inputValue(), 'Classic');
  const names = await field('pa-sound').locator('option').allTextContents();
  assert.equal(names.length, 6);
  for (const name of names) {
    await field('pa-sound').selectOption(name);
    await click('pa-preview');
  }
  await page.waitForFunction(() => window.tones.length === 7);
  assert.equal(await page.evaluate(() => new Set(window.tones.slice(1)).size), 6);
  assert.equal(await page.evaluate(() => localStorage.getItem('rawcharting.alertSound.v1')), 'Urgent');
  await click('pa-add');
  await field('pa-price').fill(String(level));
  await click('pa-save');
  await field('pa-list').getByText('Active', {exact:true}).waitFor();
  await marker.waitFor();
  assert.equal(await field('pa-banner').isVisible(), false);
  quote(level);
  await field('pa-list').getByText('Triggered').waitFor();
  await marker.waitFor({state:'hidden'});
  quote(level + .01);
  quote(level);
  await field('pa-banner').getByText('Dismiss').click();
  assert.deepEqual(await page.evaluate(() => window.chimes.slice(-2)), [['start',false,'running'],['stop',false,'running']]);
  assert.equal(await page.evaluate(() => window.tones.length === 8 && window.tones[7] === window.tones[6]), true);
  for (const delta of [0, .00002]) {
    await click('pa-add');
    await field('pa-price').fill((level + delta).toFixed(5));
    await click('pa-save');
  }
  await marker.nth(1).waitFor();
  const near = await marker.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().x));
  assert.ok(Math.abs(near[0] - near[1]) >= 18);
  page.once('dialog', d => d.accept());
  await click('pa-delete');
  assert.equal(await marker.count(), 0);
  assert.equal(await field('pa-page').innerText(), '0 alerts');
  await click('rail-watchlist-btn');
  assert.ok(await page.locator('.wl-row').count() < 100);
  await field('wl-list').evaluate(e => e.scrollTop = e.scrollHeight);
  await page.locator('[data-wl-symbol="TEST9999"]').waitFor();
  assert.ok(await page.locator('.wl-row').count() < 100);
  await page.locator('[data-card-id="card0"]').waitFor({state:'attached'});
  assert.equal(await page.locator('.chart-note-card').count(), 1);
  assert.equal(noteReads.length, 0);
  await click('rail-notes-btn');
  await field('notes-list').getByText('Saved 0',{exact:true}).waitFor();
  assert.equal(await page.locator('.notes-list-item').count(), 40);
  assert.ok(noteReads.flat().length <= 40);
  await measureIdle('Chart with Notes open');
  const notesPage = page.getByLabel('Saved notes page',{exact:true});
  const slowRequest = page.waitForRequest(r => r.url().includes('ids=note40%'));
  const slowReply = page.waitForEvent('requestfailed', r => r.url().includes('ids=note40%'));
  await notesPage.fill('2');
  await notesPage.press('Enter');
  await slowRequest;
  await notesPage.fill('250');
  await notesPage.press('Enter');
  await field('notes-list').getByText('Saved 9999',{exact:true}).click();
  release();
  await slowReply;
  await field('notes-list').getByText('Saved 9999',{exact:true}).waitFor();
  assert.equal(await field('notes-title-input').inputValue(),'Saved 9999');
  assert.equal(await field('notes-editor').innerText(),'Text 9999');
  await field('notes-search-input').fill('Text 8123');
  await field('notes-list').getByText('Saved 8123',{exact:true}).waitFor();
  assert.ok(noteReads.every(ids => ids.length <= 40));
  await field('notes-list').getByText('Saved 8123',{exact:true}).click();
  offline = true;
  await field('notes-title-input').fill('Edited offline');
  const savedCards = page.waitForResponse(r => r.url().includes('/storage/chart-notes') && r.request().method() === 'POST');
  await field('notes-title-input').press('Control+s');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('rawcharting.notes.v1')).dirtyIds.includes('note8123'));
  await savedCards;
  assert.equal(cardsSaved.length,120);
  assert.equal(cardsSaved.find(c => c.id === 'card119').title,'Edited offline');
  await field('notes-search-input').fill('');
  await field('notes-list').getByText('Saved 0',{exact:true}).waitFor();
  await click('notes-close-btn');
  offline = false;
  const retry = page.waitForResponse(r => r.url().endsWith('/storage/notes') && r.request().method() === 'POST');
  await click('rail-notes-btn');
  await retry;
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('rawcharting.notes.v1')).dirtyIds.length);
  assert.equal(saves.shift(),'note8123');
  console.log('10,000 notes, 10,000 watchlist symbols and offscreen chart cards checked');
  await click('notes-new-btn');
  for (const id of ['notes-title-input', 'notes-editor']) {
    await field(id).fill('Shortcut test');
    const response = page.waitForResponse(r => r.url().endsWith('/storage/notes') && r.request().method() === 'POST');
    await field(id).press('Control+s');
    await response;
    await page.waitForFunction(() => !document.querySelector('#notes-save-btn').classList.contains('is-dirty'));
  }
  await click('notes-close-btn');
  assert.equal(saves.length, 2);
  assert.equal(new Set(saves).size, 1);

  await click('rail-gemini-btn');
  await field('ai-prompt-input').waitFor();
  await click('ai-snapshot-btn');
  await page.waitForFunction(() => document.getElementById('ai-snapshot-img').naturalWidth > 0);
  const snapshot = await field('ai-snapshot-img').getAttribute('src');
  for (let i=0;i<23;i++) {
    await field('ai-prompt-input').fill('Question '+i);
    const reply = page.waitForResponse(r => r.url().endsWith('/api/ai/chat'));
    await click('ai-send-btn');
    const response = await reply;
    if (i === 0) assert.equal(response.request().postDataJSON().snapshot_base64,snapshot);
    await page.waitForFunction(() => document.querySelector('#ai-messages').lastElementChild?.textContent.includes('Fixture reply'));
  }
  assert.equal(await page.locator('.ai-msg').count(),46);
  for(let i=0;i<10;i++) {
    await click('ai-new-chat-btn');
    await field('ai-prompt-input').fill('Thread '+i);
    await click('ai-send-btn');
    await field('ai-messages').getByText('Fixture reply',{exact:true}).waitFor();
  }
  await click('ai-new-chat-btn');
  assert.equal(await page.locator('.ai-msg').count(),0);
  await click('ai-history-btn');
  const previews=page.locator('.chat-history-open');
  await previews.nth(9).waitFor();
  assert.equal(await previews.count(),10);
  assert.equal(await previews.first().locator('strong').textContent(),'Thread 9');
  await page.getByRole('group',{name:'Chat history pages'}).getByText('Next ›').click();
  await previews.filter({hasText:'Question 0'}).waitFor();
  assert.equal(await previews.count(),1);
  await previews.first().click();
  await field('ai-messages').getByText('Question 0',{exact:true}).waitFor();
  assert.equal(await page.locator('.ai-msg').count(),46);
  await page.locator('.ai-msg-img').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.ai-msg-img')?.naturalWidth > 0);
  await field('ai-prompt-input').fill('Follow up');
  const followUp=page.waitForRequest(r=>r.url().endsWith('/api/ai/chat'));
  await click('ai-send-btn');
  const resumed=(await followUp).postDataJSON();
  assert.equal(resumed.session_id,'test');
  assert.equal(resumed.history.at(-2).text,'Question 22');
  await click('ai-history-btn');
  await previews.first().getByText('Question 0').waitFor();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Delete chat Question 0'}).click();
  await previews.first().getByText('Thread 9').waitFor();
  assert.equal(await page.locator('.ai-msg').count(),0);
  await click('ai-history-back');
  await click('ai-close-btn');
  console.log('AI history pagination, snapshots, resume and deletion checked');
  await click('symbol-picker-btn');
  await field('symbol-search-input').fill('GBP');
  await field('symbol-search-list').getByText('GBPUSD', { exact: true }).first().waitFor();
  await field('symbol-search-input').fill('EUR');
  assert.doesNotMatch(await field('symbol-search-list').innerText(), /GBPUSD/);
  await click('symbol-modal-close');

  const tradeIcon = (pair,kind) => page.locator('[data-wl-symbol="'+pair+'"] .wl-trade-'+kind);
  if (!await field('watchlist-panel').isVisible()) await click('rail-watchlist-btn');
  await field('wl-list').evaluate(e=>e.scrollTop=0);
  await page.locator('[data-wl-symbol="GBPUSD"]').waitFor();
  fixtures['/api/trading/snapshot'].orders.push([79,'GBPUSD','Sell Limit',.02,1.32,0,0,0,0]);
  await click('trade-accounts-btn');
  assert.equal(await page.locator('#trade-accounts button').count(), 2);
  await click('desk-current');
  assert.match(await field('live-demo-toggle-label').innerText(), /101/);
  await tradeIcon('EURUSD','buy').waitFor();
  await tradeIcon('EURUSD','pending').waitFor();
  await tradeIcon('GBPUSD','pending').waitFor();
  assert.equal(await tradeIcon('GBPUSD','buy').count(),0);
  await field('wl-list').evaluate(e=>e.scrollTop=e.scrollHeight);
  await page.locator('[data-wl-symbol="TEST9999"]').waitFor();
  assert.equal(await page.locator('.wl-trade-icon').count(),0);
  await field('wl-list').evaluate(e=>e.scrollTop=0);
  await tradeIcon('GBPUSD','pending').waitFor();
  fixtures['/api/trading/snapshot'].orders.pop();
  await click('live-demo-toggle-btn');
  await tradeIcon('GBPUSD','pending').waitFor({state:'detached'});
  await click('rail-watchlist-btn');
  await field('broker-bar').waitFor();
  const instant=field('broker-one-click');
  assert.equal(await instant.getAttribute('aria-pressed'),'false');
  assert.equal(await field('trade-desk').isVisible(),false);
  await click('broker-lot-inc-btn');
  await page.waitForFunction(()=>!document.getElementById('broker-buy-btn').disabled);
  await field('broker-lots-input').fill('0.02');
  await click('broker-sltp-btn');
  await field('broker-sltp-target-select').selectOption('preset');
  await field('broker-sl-input').fill('1.099');
  await click('broker-sltp-apply-btn');
  await click('broker-buy-btn');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(),/BUY[\s\S]*0.02 lots[\s\S]*SL 1.099/);
  await click('desk-back');
  await click('broker-manage');
  await field('desk-quote').getByText(/Bid/).waitFor();
  const dragLine = async (fieldName, expected) => {
    const handle = page.locator(fieldName === 'price' ? '.managed-line[data-pending] button[data-field="price"]' :
      '.rp-chart-pill[data-rp-kind="sl"] .rp-chart-pill-main').first();
    await handle.waitFor();
    const box = await handle.boundingBox();
    await page.mouse.move(box.x+8,box.y+8);
    await page.mouse.down();
    await page.mouse.move(box.x+8,box.y-12,{steps:4});
    await page.mouse.up();
    await field('desk-confirm').waitFor();
    assert.match(await field('desk-summary').innerText(), expected);
    await click('desk-back');
    await page.waitForFunction(()=>document.getElementById('trade-desk').hidden || !document.getElementById('desk-review').disabled);
  };
  await dragLine('sl',/PROTECT/);
  await page.locator('#trade-desk [data-tab=orders]').click();
  await page.waitForFunction(()=>!document.getElementById('desk-review').disabled);
  await dragLine('price',/MODIFY/);
  await page.locator('#trade-desk [data-tab=ticket]').click();
  await page.waitForFunction(()=>!document.getElementById('desk-review').disabled);
  const deskBounds = () => field('trade-desk').boundingBox();
  const beforeDrag = await deskBounds();
  assert.ok(beforeDrag.height < 100, JSON.stringify(beforeDrag));
  const grip = await field('desk-grip').boundingBox();
  await page.mouse.move(grip.x + 5, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x - 65, grip.y - 100, {steps:6});
  await page.mouse.up();
  const moved = await deskBounds();
  assert.ok(Math.abs(moved.x - beforeDrag.x + 70) <= 1 && Math.abs(moved.y - beforeDrag.y + 110) <= 1);
  await click('desk-hide');
  await click('broker-manage');
  assert.equal((await deskBounds()).y,moved.y);
  await field('desk-grip').dblclick();
  assert.ok(Math.abs((await deskBounds()).y - beforeDrag.y) <= 1);
  const checkPreview = async () => {
    const draft = key => page.locator('.managed-line[data-draft="'+key+'"]');
    assert.equal(await page.locator('.managed-line[data-draft=price]').count(),0);
    await field('desk-kind').selectOption('BUY_LIMIT');
    assert.match(await draft('price').textContent(), /Draft · Buy limit/);
    await field('desk-sl').fill('0.85');
    await field('desk-tp').fill('1.5');
    await field('desk-kind').selectOption('SELL_LIMIT');
    await click('desk-refresh');
    await page.waitForFunction(()=>!document.getElementById('desk-review').disabled);
    assert.match(await draft('price').textContent(), /Draft · Sell limit/);
    for (const key of ['price','sl','tp']) {
      assert.equal(await draft(key).getAttribute('data-price'),await field('desk-'+key).inputValue());
    }
    const entry = Number(await field('desk-price').inputValue());
    assert.ok(Number(await field('desk-sl').inputValue()) > entry);
    assert.ok(Number(await field('desk-tp').inputValue()) < entry);
    await field('desk-kind').selectOption('SELL');
    assert.equal(await page.locator('.managed-line[data-draft]').count(),0);
  };
  await checkPreview();
  const checkPending = async () => {
    assert.equal(await field('desk-review').innerText(), 'Place');
    const number = async key => Number(await field('desk-'+key).inputValue());
    assert.equal(await number('volume'), .01);
    const expiration = new Date(await field('desk-expiry').inputValue()).getTime();
    assert.ok(Math.abs(expiration - Date.now() - 86400000) < 61000);
    assert.ok(await number('sl') > 0 && await number('sl') < await number('price'));
    assert.ok(await number('tp') > await number('price'));
  };
  await field('desk-kind').selectOption('BUY_STOP_LIMIT');
  assert.equal(await page.locator('.managed-line[data-draft=limit]').getAttribute('data-price'), await field('desk-limit').inputValue());
  await checkPending();
  assert.ok(Number(await field('desk-limit').inputValue()) < Number(await field('desk-price').inputValue()));
  assert.ok((await deskBounds()).height < 100);
  await field('desk-volume').fill('0.01');
  await field('desk-price').fill('1.20');
  await field('desk-limit').fill('1.19');
  await click('desk-review');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(), /BUY STOP LIMIT/);
  await click('desk-back');
  await field('desk-kind').selectOption('BUY_LIMIT');
  await field('desk-price').fill('7010');
  await field('desk-sl').fill('7009');
  await click('desk-review');
  await field('desk-result').getByText(/7010.*3713\.04/).waitFor();
  await field('desk-price').fill('3710');
  assert.equal(await field('desk-result').textContent(), '');
  await field('desk-sl').fill('3709');
  await click('desk-review');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(), /Entry 3710[\s\S]*SL 3709/);
  await click('desk-back');
  await page.locator('#trade-desk [data-tab=positions]').click();
  await field('trade-desk').getByText('SL/TP',{exact:true}).click();
  await field('dm-fields').getByText('SL to breakeven').click();
  await click('dm-apply');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(),/SL 1.0997/);
  await click('desk-back');
  await field('trade-desk').getByText('Partial',{exact:true}).click();
  await field('dm-fields').getByText('50%').click();
  assert.equal(await field('dm-fields').locator('input').inputValue(),'0.02');
  await click('dm-apply');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(), /Close 0.02 of 0.04/);
  await click('desk-back');
  await field('trade-desk').getByText('Exits',{exact:true}).click();
  await field('dm-fields').locator('input').first().fill('0.0002');
  await click('dm-apply');
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(), /Trail distance 0.0002/);
  await click('desk-back');
  await click('desk-hide');
  await click('broker-trades-btn');
  await field('broker-trades-list').getByText('Close',{exact:true}).click();
  await field('desk-confirm').waitFor();
  assert.match(await field('desk-summary').innerText(),/Close 0.04 of 0.04/);
  await click('desk-back');
  await click('broker-tab-pending');
  assert.match(await field('broker-trades-list').innerText(),/BUY LIMIT/);
  await click('broker-tab-history');
  await field('desk-period').selectOption('7');
  await page.locator('#broker-trades-list .rp-trade-card').first().waitFor();
  assert.equal(await page.locator('#broker-trades-list .rp-trade-card').count(),40);
  await page.locator('#broker-trades-popover .journal-pager button').last().click();
  assert.match(await field('broker-trades-list').innerText(), /#40 /);
  await field('desk-period').selectOption('custom');
  await field('desk-from').fill('2026-12-08');
  await field('desk-to').fill('2026-12-14');
  await page.locator('#desk-custom button').click();
  await page.locator('#broker-trades-list .rp-trade-card').first().waitFor();
  await click('broker-trades-close');
  await dragLine('price',/MODIFY/);
  await click('broker-one-click');
  assert.equal(await instant.getAttribute('aria-pressed'),'true');
  async function fastTrade(kind,action) {
    expectedInstant=kind;
    const sent=page.waitForResponse(r=>r.url().endsWith('/api/trading/send'));
    await action();
    await sent;
    assert.equal(await field('desk-confirm').isVisible(),false);
    assert.equal(instantSends.at(-1),'instant-'+kind);
  }
  await fastTrade('BUY',()=>click('broker-buy-btn'));
  await click('broker-trades-btn');
  await fastTrade('CLOSE',()=>field('broker-trades-list').getByText('Close',{exact:true}).click());
  await click('broker-tab-pending');
  await field('broker-trades-list').getByText('Edit',{exact:true}).click();
  assert.equal(await field('dm-apply').innerText(),'Apply to MT5');
  await field('dm-fields').locator('input').first().fill('1.0991');
  await fastTrade('MODIFY',()=>click('dm-apply'));
  assert.equal(instantSends.length,3);
  await click('broker-one-click');
  await click('broker-buy-btn');
  await field('desk-confirm').waitFor();
  await click('desk-back');
  await click('broker-one-click');
  await click('rail-watchlist-btn');
  await tradeIcon('EURUSD','buy').waitFor();
  await click('trade-accounts-btn');
  await click('desk-demo');
  assert.equal(await page.locator('.wl-trade-icon').count(),0);
  assert.equal(await instant.getAttribute('aria-pressed'),'false');
  await click('live-demo-toggle-btn');
  await click('ld-manage');
  await checkPreview();
  await field('desk-kind').selectOption('BUY_LIMIT');
  await checkPending();
  await field('desk-price').fill('0.9');
  assert.ok(Number(await field('desk-sl').inputValue()) < 0.9);
  await field('desk-expiry').fill('');
  await field('desk-sl').fill('0.89');
  await click('desk-refresh');
  assert.equal(await field('desk-sl').inputValue(), '0.89');
  assert.equal(await field('desk-expiry').inputValue(), '');
  await field('desk-volume').fill('0.02');
  await click('desk-review');
  await tradeIcon('EURUSD','pending').waitFor();
  assert.equal(await tradeIcon('EURUSD','buy').count(),0);
  await page.locator('#trade-desk [data-tab=orders]').click();
  await field('trade-desk').getByText('Cancel',{exact:true}).click();
  await tradeIcon('EURUSD','pending').waitFor({state:'detached'});
  await page.locator('#trade-desk [data-tab=ticket]').click();
  await field('desk-kind').selectOption('BUY_LIMIT');
  await field('desk-price').fill('1.0997');
  await field('desk-sl').fill('1.0993');
  await field('desk-tp').fill('1.1006');
  await click('desk-review');
  await click('desk-hide');
  assert.equal(await field('ld-trades-count').innerText(),'1');
  const changes = [];
  for (const key of ['price','sl','tp']) {
    const line = page.locator('.managed-line[data-pending]').filter({has:page.locator('[data-field="'+key+'"]')});
    const old = Number(await line.getAttribute('data-price'));
    const box = await line.locator('button').first().boundingBox();
    await page.mouse.move(box.x+8,box.y+8);
    await page.mouse.down();
    await page.mouse.move(box.x+8,box.y-12,{steps:4});
    await page.mouse.up();
    const updated = Number(await line.getAttribute('data-price'));
    assert.ok(updated > old, key+' drag failed');
    changes.push(updated);
  }
  await click('ld-trades-btn');
  await click('ld-tab-pending');
  assert.equal(await field('ld-tab-pending').innerText(),'Pending Orders (1)');
  for (const value of changes) assert.ok((await field('ld-trades-list').innerText()).includes(String(value)));
  await field('ld-trades-list').getByText('Cancel',{exact:true}).click();
  assert.equal(await page.locator('.managed-line[data-pending]').count(),0);
  await click('ld-tab-open');
  await click('ld-trades-close');
  for (const value of ['', '-1', '0', '0.001', '101']) {
    await field('ld-lots-input').fill(value);
    await click('ld-buy-btn');
    assert.equal(await field('ld-trades-count').textContent(), '0');
  }
  await field('ld-lots-input').fill('0.10');
  await click('ld-account-btn');
  await field('ld-cfg-balance').fill('3');
  await click('ld-cfg-apply-btn');
  assert.ok(await field('ld-cfg-balance').isVisible());
  await field('ld-cfg-balance').fill('1500.25');
  await click('ld-cfg-apply-btn');
  assert.match(await field('ld-bal-text').textContent(), /1,500\.25/);
  await click('ld-buy-btn');
  await click('ld-sell-btn');
  await tradeIcon('EURUSD','buy').waitFor();
  await tradeIcon('EURUSD','sell').waitFor();
  assert.equal(await field('ld-trades-count').textContent(), '2');
  await click('ld-trades-btn');
  await click('ld-close-all-btn');
  assert.equal(await page.locator('.wl-trade-icon').count(),0);
  assert.equal(await field('ld-trades-count').textContent(), '0');
  await click('ld-tab-history');
  assert.equal(await field('ld-tab-history').textContent(),'Trade History (202)');
  assert.match(await field('ld-stat-winrate').textContent(), /200\/202/);
  assert.equal(await field('ld-trades-list').locator('.rp-trade-card').count(),40);
  const demoPage = page.getByLabel('Demo trades page',{exact:true});
  await demoPage.fill('6');
  await demoPage.press('Enter');
  assert.equal(await field('ld-trades-list').locator('.rp-trade-card').count(),2);
  assert.match(await field('ld-trades-list').innerText(),/#200 EURUSD/);
  await click('rail-calendar-btn');
  await field('econ').getByText('Economic release fixture').waitFor();
  await field('econ').getByLabel('Currency').selectOption('JPY');
  await field('econ').getByText('No events match these filters.').waitFor();
  await click('rail-calendar-btn');
  await page.locator('.chart-ohlc-statusline').waitFor();
  await click('chart-settings-btn');
  await page.getByText('Status line',{exact:true}).click();
  await page.getByText('Show symbol and OHLC',{exact:true}).locator('..').locator('label.vela-switch').click();
  await page.locator('.chart-ohlc-statusline').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>localStorage.getItem('rawcharting.statusLine.visible')),'false');
  await page.keyboard.press('Escape');
  await click('chart-style-btn');
  await page.locator('.chart-style-item[data-style=line]').click();
  await page.evaluate(()=>document.addEventListener('pane-ready',e=>{
    e.target.qaChart=e.detail.chart;
  },true));
  const paneCounts=()=>page.locator('.grid-pane iframe').evaluateAll(frames=>
    frames.map(frame=>frame.qaChart.drawings.all().length));
  await click('chart-grid-btn');
  const count = page.getByLabel('Chart count');
  await count.selectOption('4');
  await page.locator('.grid-pane[data-ready=true]').nth(2).waitFor({timeout:15000});
  assert.equal(await page.locator('.grid-pane[data-status="Unavailable"]').count(),0);
  const firstPane = page.frameLocator('.grid-pane iframe').first();
  await firstPane.locator('canvas').first().waitFor();
  assert.equal(await firstPane.locator('.chart-ohlc-statusline').isVisible(),false);
  await page.getByLabel(/Chart 4 ·/).check();
  await page.getByLabel('Sync drawings by symbol').uncheck();
  await page.keyboard.press('Escape');
  const paneStyles=page.getByLabel('Pane chart style');
  assert.deepEqual(await paneStyles.evaluateAll(items=>items.map(i=>i.value)),['line','line','line']);
  assert.equal(await firstPane.locator('a[href*="velacharts.dev"]:visible').count(),0);
  await paneStyles.first().selectOption('bars');
  assert.deepEqual(await paneStyles.evaluateAll(items=>items.map(i=>i.value)),['bars','line','line']);
  const gridPane=page.locator('.grid-pane').first();
  await gridPane.locator('[data-copy]').click();
  assert.equal(await paneStyles.first().inputValue(),'line');
  const drawOnPane=async slot=>{
    const b=await page.locator('.grid-pane iframe').nth(slot).boundingBox();
    await page.mouse.click(b.x+130,b.y+175);
    await page.mouse.move(b.x+240,b.y+225);
    await page.mouse.click(b.x+240,b.y+225);
    return page.evaluate(i=>JSON.parse(localStorage.getItem('rawcharting.grid.drawings.v1.'+i+'.EURUSD'))?.doc.drawings.at(-1)?.type,slot);
  };
  await page.locator('.vela-dtb-cell[data-group="lines-channels-pitchforks"]:visible .vela-dtb-icon').click();
  assert.equal(await drawOnPane(2),undefined);
  assert.equal(await drawOnPane(0),'trendline');
  await gridPane.locator('[data-draw]').click();
  await firstPane.locator('.vela-dtb-cell').nth(1).click();
  assert.equal(await page.locator('.vela-dtb-cell[data-group="fibonacci-gann"]:visible').getAttribute('data-active'),'1');
  assert.equal(await drawOnPane(1),'fibretracement');
  await gridPane.locator('[data-clear]').click();
  assert.deepEqual(await paneCounts(),[0,0,0]);
  await click('chart-grid-btn');
  await page.getByLabel('Sync drawings by symbol').check();
  await page.keyboard.press('Escape');
  await firstPane.locator('#nav-pan-left-btn').click();
  await firstPane.locator('#nav-reset-view-btn').click();
  const drawFromMain=()=>page.locator('.vela-dtb-cell[data-group="lines-channels-pitchforks"]:visible .vela-dtb-icon').click();
  const drawingSave=page.waitForRequest(r=>r.method()==='POST' && r.url().includes('/storage/drawings/EURUSD') && r.postDataJSON().drawings.length===1);
  await drawFromMain();
  await drawOnPane(1);
  await drawingSave;
  assert.deepEqual(await paneCounts(),[1,1,1]);
  await drawFromMain();
  await drawOnPane(0);
  assert.deepEqual(await paneCounts(),[2,2,2]);
  await click('clear-drawings-only-btn');
  assert.deepEqual(await paneCounts(),[0,0,0]);
  await gridPane.locator('[data-settings]').click();
  await firstPane.getByText('Chart settings',{exact:true}).first().waitFor();
  await page.keyboard.press('Escape');
  const input = page.getByLabel('Pane symbol').first();
  await input.fill('GBPUSD');
  await input.press('Enter');
  await click('chart-grid-btn');
  assert.equal(await page.getByLabel('Sync symbol').isChecked(),false);
  await page.getByLabel('Sync symbol').check();
  assert.equal(await input.inputValue(),'EURUSD');
  await page.getByLabel('Sync timeframe').check();
  assert.equal(await page.getByLabel('Pane timeframe').first().inputValue(),'1m');
  await page.getByLabel('Sync date range').check();
  await count.selectOption('1');
  assert.equal(await page.locator('.grid-pane').count(),0);
  console.log('Management, calendar and synchronized layout checks passed');
  // Exercise display limits independently of the complete analytics dataset.
  await page.goto('about:blank');
  const base = new Date().setHours(12, 0, 0, 0);
  const entries = Array.from({ length: 10000 }, (_, i) => ({
    id: 'trade-' + i, reason: 'Reason ' + i, account_key: 'test', source: 'mt5', source_trade_id: 'mt5:deal-' + (100000 + i),
    symbol: i % 2 ? 'EURUSD' : 'BTCUSD', title: 'Trade ' + i,
    status: i % 2 ? 'win' : 'loss', side: 'BUY', pnl: i % 2 ? 2 : -1,
    traded_at: base - i * 1000, open_time: base - i * 1000 - 60000, close_time: base - i * 1000,
    entry_price: 1, exit_price: 1.01, created_at: base, updated_at: base,
  }));
  fixtures['/api/storage/journals'] = { active_journal_id: 'default', journals: [{id:'default',name:'Test',entry_count:entries.length}] };
  fixtures['/api/storage/journal/settings'] = {
    last_account_key: 'test', accounts: {test: {account_key: 'test', account_currency: 'USD',
      start_date_ms: base - 43200000, end_mode: 'present'}}, journal_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  };
  fixtures['/api/storage/journal'] = { entries };
  page.setDefaultTimeout(15000);
  await page.goto(origin + '/journal.html');
  await page.getByText('10000 entries').waitFor();
  const cards = page.locator('.jp-entry-card');
  assert.equal(await cards.count(), 40);
  const firstCard = await cards.first().elementHandle();
  await cards.nth(2).click();
  await cards.nth(2).and(page.locator('.active')).waitFor();
  assert.ok(await firstCard.evaluate(e => e.isConnected));
  await page.locator('.jp-list-pages').getByText('Next ›').click();
  await page.locator('[data-entry-id="trade-40"]').waitFor();
  await page.locator('.jp-list-pages').getByText('‹ Previous').click();
  await page.locator('[data-entry-id="trade-0"]').waitFor();
  const jump = async (label, number) => {
    const input = page.getByLabel(label + ' page', {exact:true});
    await input.fill(String(number));
    await input.press('Enter');
  };
  await jump('Journal entries',250);
  await page.locator('[data-entry-id="trade-9999"]').click();
  assert.equal(await field('jp-title-input').inputValue(), 'Trade 9999');
  await field('jp-search-input').fill('EURUSD');
  await page.getByText('5000 of 10000 entries').waitFor();
  await click('jp-export-btn');
  const jsonDownload = page.waitForEvent('download');
  await click('jp-export-json-btn');
  const exported = JSON.parse(await readFile(await (await jsonDownload).path(), 'utf8'));
  assert.equal(exported.length, 10000);
  assert.equal(new Set(exported.map(e => e.id)).size, 10000);
  await click('jp-clear-filters-btn');
  await click('jp-start-entry-btn');
  await page.locator('#jp-day-picker-list .journal-pager').waitFor();
  await jump('Starting entry', 250);
  assert.equal(await page.locator('#jp-day-picker-list .journal-day-opt-idx').last().textContent(), '#10000');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    localStorage.setItem('rawcharting_replay_sim_v1', JSON.stringify({
      closedTrades: Array.from({length:10000}, (_, i) => ({
        id:i, symbol:'EURUSD', side:'BUY', lots:0.1, openPrice:1, closePrice:1.1,
        closeTime:Date.now()-i*1000, netPnlUsd:i, grossPnlUsd:i, commissionUsd:0, swapUsd:0,
      })),
    }));
  });
  await click('jp-import-open-btn');
  await page.locator('[data-import-tab=replay]').click();
  await jump('Import trades',250);
  assert.equal(await page.locator('.jp-import-row').count(),40);
  await click('jp-import-modal-close');
  await click('jp-tab-analytics');
  assert.equal(await field('jp-top-count').textContent(), '10000');
  assert.match((await field('jp-top-pnl').textContent()).replaceAll(',', ''), /5000/);
  await measureIdle('Journal analytics');
  await page.locator('button.jp-cal-cell:has(.jp-cal-day-cnt)').first().click();
  assert.equal(await page.locator('button.jp-cal-detail-row').count(),40);
  await jump('Daily trades',250);
  await page.getByRole('button',{name:'What if',exact:true}).click();
  await page.locator('.jt-dialog nav').getByText('Filters',{exact:true}).click();
  const reason = page.getByLabel('Find Reason', {exact:true});
  await reason.fill('Reason 8765');
  assert.equal(await page.locator('.jt-dialog select option[value="Reason 8765"]').count(),1);
  await page.locator('.jt-dialog nav').getByText('Replay',{exact:true}).click();
  const picker = page.locator('.jt-replay-controls select').first();
  assert.equal(await picker.locator('option').count(),40);
  assert.equal(await picker.inputValue(),'trade-9999');
  await page.getByLabel('Find a closed trade').fill('deal-108765');
  await picker.locator('option[value="trade-8765"]').waitFor({state:'attached'});
  assert.equal(await picker.locator('option').count(),1);
  const request = page.waitForRequest(req => req.url().includes('/journal/replay?'));
  await page.getByRole('button', {name:'Load replay & excursions'}).click();
  assert.equal(new URL((await request).url()).searchParams.get('entry_id'), 'trade-8765');
  await page.getByLabel('Find a closed trade').fill('NO_MATCH');
  await page.getByText('No matching trades',{exact:true}).waitFor();
  assert.ok(await picker.isDisabled());
  await page.keyboard.press('Escape');
  console.log('10,000-trade journal checks passed');
  assert.deepEqual(failures, []);
  console.log('Browser checks passed');
} finally {
  await browser.close();
}
