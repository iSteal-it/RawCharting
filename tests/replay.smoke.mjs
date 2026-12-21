// Run against frontend/dist with the same Playwright setup as ui.smoke.mjs.
// All requests are intercepted. No running server or trading terminal is used.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright-core');

const browser = await chromium.launch(process.env.QA_BROWSER
  ? { executablePath: process.env.QA_BROWSER } : { channel: 'msedge' });

try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack || e.message));
  page.setDefaultTimeout(10000);
  await page.routeWebSocket(/.*/, () => {});

  const origin = 'http://127.0.0.1:18770';
  const symbol = 'EURUSD';
  const minutes = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1D': 1440 };

  const jan1Open = Date.UTC(2026, 0, 1, 0, 0);
  const jan1Night = Date.UTC(2026, 0, 1, 23, 55);
  const jan2Midnight = Date.UTC(2026, 0, 2, 0, 0);
  const opening = Date.UTC(2026, 0, 2, 9, 0);
  const latest = Date.UTC(2026, 0, 5, 0, 0);

  // Track which timeframes had 3000+ prior bars fetched during Go To
  const preloadedTfs = new Map();
  let useTickMode = true;
  let denseTickMode = false;
  const denseQuotesStart = Date.UTC(2026, 0, 2, 11, 0);
  const denseQuotes = Array.from({ length: 1800 }, (_, i) => {
    const time = denseQuotesStart + i * 1000;
    const price = i < 1500
      ? Number((1.1000 + Math.sin(i * 0.08) * 0.0008 + i * 0.0000006).toFixed(5))
      : Number((1.1015 + (i - 1500) * 0.00002).toFixed(5));
    return [time, price];
  });

  // Build deterministic 1m bars around 2026-01-01..2026-01-05 so HTF bars (5m, 15m, 30m, 1h, 4h, 1D)
  // are exact aggregations of 1m bars, including:
  // - midnight crossing on 2026-01-01 23:55 -> 2026-01-02 00:05
  // - 09:00..09:29 going UP (open 1.1000, high 1.1050, low 1.0990, close 1.1040)
  // - 09:30..09:59 reversing DOWN (low 1.0940, close 1.0950 -> 1h closes RED!)
  function minuteBarAt(t) {
    if (t >= opening && t < opening + 30 * 60000) {
      const m = (t - opening) / 60000;
      const open = m === 0 ? 1.1000 : 1.1020;
      const high = m === 15 ? 1.1050 : 1.1042;
      const low = m === 5 ? 1.0990 : 1.1000;
      const close = m === 29 ? 1.1040 : 1.1025;
      return { time: t, open, high, low, close, volume: 6 };
    }
    if (t >= opening + 30 * 60000 && t < opening + 60 * 60000) {
      const m = (t - opening) / 60000;
      const open = m === 30 ? 1.1040 : 1.0980;
      const high = m === 30 ? 1.1040 : 1.0990;
      const low = m === 45 ? 1.0940 : 1.0950;
      const close = m === 59 ? 1.0950 : 1.0960;
      return { time: t, open, high, low, close, volume: 6 };
    }
    return { time: t, open: 1.1000, high: 1.1010, low: 1.0990, close: 1.1002, volume: 6 };
  }

  function makeBars(tf, count, endMs) {
    const step = minutes[tf] * 60000;
    const endAligned = Math.floor(endMs / step) * step;
    const startAligned = endAligned - (count - 1) * step;
    const out = [];
    for (let i = 0; i < count; i++) {
      const t = startAligned + i * step;
      if (step === 60000) {
        out.push(minuteBarAt(t));
      } else {
        // Aggregate over the special 09:00..10:00 1h window so HTF OHLC matches 1m precisely
        if (t + step > opening && t < opening + 60 * 60000) {
          const lo = Math.max(t, opening);
          const hi = Math.min(t + step, opening + 60 * 60000);
          let open = 1.1000, high = -Infinity, low = Infinity, close = 1.1002, volume = 0;
          let first = true;
          for (let m = lo; m < hi; m += 60000) {
            const b = minuteBarAt(m);
            if (first) { open = b.open; first = false; }
            if (b.high > high) high = b.high;
            if (b.low < low) low = b.low;
            close = b.close;
            volume += b.volume;
          }
          if (t < opening) open = 1.1000;
          if (t + step > opening + 60 * 60000) close = 1.1002;
          out.push({ time: t, open, high: Math.max(high, 1.1010), low: Math.min(low, 1.0990), close, volume });
        } else {
          out.push({ time: t, open: 1.1000, high: 1.1010, low: 1.0990, close: 1.1002, volume: 6 });
        }
      }
    }
    return out;
  }

  // Real quotes covering midnight (23:55 -> 00:05) and 09:00 -> 10:00
  const realQuotes = [
    [jan1Night, 1.1001],
    [jan1Night + 120000, 1.1003],
    [jan2Midnight, 1.1006],
    [jan2Midnight + 60000, 1.1008],
    [opening, 1.1002],
    [opening + 60000, 1.1004],
    [opening + 90000, 1.1005],
    [opening + 120000, 1.0998],
    // 09:29 -> 09:30 (half-formed 1h candle going UP: close 1.1040 > open 1.1000)
    [opening + 29 * 60000, 1.1040],
    // 09:31 -> 09:59 (1h candle reverses and closes RED at 1.0950)
    [opening + 31 * 60000, 1.0980],
    [opening + 45 * 60000, 1.0940],
    [opening + 59 * 60000, 1.0950],
  ];

  const fixtures = {
    '/api/status': { connected: true, status: 'connected', server: 'Test', company: 'QA', server_offset_ms: 0 },
    '/api/server-time': { server_time_ms: latest, utc_time_ms: latest, mt5_utc_ms: latest, offset_ms: 0 },
    '/api/storage/preferences': { symbol, timeframe: '5m', timezone: 'Etc/UTC', toolbar_timeframes: Object.keys(minutes) },
    '/api/storage/watchlist': { symbols: [symbol] },
    '/api/symbols': { symbols: [{ name: symbol, digits: 5 }] },
    '/api/storage/indicators': { indicators: [] },
    '/api/storage/notes': { notes: [] },
    '/api/storage/chart-notes': { cards: [] },
    '/api/storage/drawings/EURUSD': { drawings: [] },
    '/api/news/sources': { builtins: [], custom_sources: [] },
    '/api/economic-calendar': { events: [] },
    '/api/ai/settings': { provider: 'google', connection: 'google', model: 'fixture', profiles: {}, has_api_key: false, available_models: [], thinking_levels: [], active_skill_ids: [], tools: false },
  };

  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/' || /^\/assets\/[\w.-]+$/.test(path)) {
      const file = path === '/' ? '/index.html' : path;
      return route.fulfill({ path: fileURLToPath(new URL('../frontend/dist' + file, import.meta.url)) });
    }
    if (path === '/api/storage/profile.js') {
      return route.fulfill({ contentType: 'application/javascript', body: "window.rawChartingNamespace=''" });
    }
    const params = url.searchParams;
    const end = Math.min(latest, Number(params.get('to_ms') || latest));
    if (path === '/api/bars') {
      const tf = params.get('tf');
      const count = Math.min(10000, Number(params.get('count')));
      const bars = makeBars(tf, count, end);
      preloadedTfs.set(tf, (preloadedTfs.get(tf) ?? 0) + bars.length);
      return route.fulfill({ json: { symbol, tf, digits: 5, bars } });
    }
    if (path === '/api/replay/ticks') {
      if (!useTickMode) return route.fulfill({ json: [] });
      const start = Number(params.get('from_ms'));
      const source = denseTickMode ? denseQuotes : realQuotes;
      return route.fulfill({ json: source.filter(([time]) => time >= start && time < end) });
    }
    return route.fulfill({ json: fixtures[path] ?? {} });
  });

  await page.goto(origin);
  const field = id => page.locator('#' + id);
  const click = id => field(id).click();
  const ohlcValues = () => page.locator('.chart-ohlc-statusline .ohlc-val').allInnerTexts();
  const waitForPrice = price => page.waitForFunction(
    value => document.getElementById('rp-bid-price')?.innerText === value, price);

  // ---- Scenario 1: Go to 2026-01-01 00:00 downloads 3000+ prior bars for ALL starred TFs ----
  preloadedTfs.clear();
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-01');
  await field('replay-time').fill('00:00');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  assert.match(await field('replay-cursor-info').innerText(), /2026-01-01 00:00:00/);
  for (const tf of Object.keys(minutes)) {
    assert.ok((preloadedTfs.get(tf) ?? 0) >= 3000, `Expected >= 3000 prior bars preloaded for ${tf}`);
  }
  await click('replay-exit-btn');

  // ---- Scenario 2: 5m -> 15m -> 30m -> 1h (half-formed green -> closes red!) -> 4h -> 1D -> 5m ----
  useTickMode = true;
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-02');
  await field('replay-time').fill('09:00');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  assert.match(await field('replay-cursor-info').innerText(), /2026-01-02 09:00:00/);

  await field('replay-speed-slider').evaluate(el => {
    el.value = '2'; // 2x (500ms)
    el.dispatchEvent(new Event('input'));
  });
  await click('replay-play-btn');
  // Test live speed slider adjustment while playing (switch to 20x)
  await field('replay-speed-slider').evaluate(el => {
    el.value = '6'; // 20x (50ms)
    el.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => {
    if (document.getElementById('rp-bid-price')?.innerText !== '1.10400') return false;
    document.getElementById('replay-play-btn')?.click();
    return true;
  }); // Pause synchronously at 09:29:00 with 1.10400 without IPC overshoot
  assert.match(await field('replay-cursor-info').innerText(), /2026-01-02 09:29:00/);

  for (const tf of ['15m', '30m', '1h', '4h', '1D', '5m']) {
    await page.locator('[data-tf="' + tf + '"]').first().click();
    await page.waitForFunction(() => !document.getElementById('chart-container').classList.contains('restoring-replay'));
    assert.match(await field('replay-cursor-info').innerText(), /2026-01-02 09:29:00/);
    assert.equal(await field('rp-bid-price').innerText(), '1.10400');
    assert.equal(await field('replay-play-label').innerText(), 'Play');
    if (tf === '1h') {
      // Half-formed 1h candle at 09:29:00: opened at 1.10000, high 1.10500, low 1.09900 (NOT future 1.09400!), close 1.10400 (GREEN)
      const [o, h, l, c] = await ohlcValues();
      assert.equal(o, '1.10000');
      assert.equal(h, '1.10500');
      assert.equal(l, '1.09900');
      assert.equal(c, '1.10400');
    }
  }

  // Switch to 1h and continue playing through 09:59 until the 09:00 1h candle closes RED at 1.09500!
  await page.locator('[data-tf="1h"]').first().click();
  await page.waitForFunction(() => !document.getElementById('chart-container').classList.contains('restoring-replay'));
  await click('replay-play-btn');
  await waitForPrice('1.09500');
  await page.waitForFunction(() => {
    const vals = [...document.querySelectorAll('.chart-ohlc-statusline .ohlc-val')].map(el => el.textContent);
    return vals[0] === '1.10000' && vals[2] === '1.09400' && vals[3] === '1.09500';
  });
  await click('replay-play-btn'); // pause
  await click('replay-exit-btn');

  // ---- Scenario 3: Crossing midnight + missing tick history (Estimated ticks) ----
  useTickMode = false;
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-01');
  await field('replay-time').fill('23:59');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  assert.match(await field('replay-cursor-info').innerText(), /Estimated ticks/);
  await field('replay-speed-slider').evaluate(el => {
    el.value = '6';
    el.dispatchEvent(new Event('input'));
  });
  await click('replay-play-btn');
  // Wait until replay crosses midnight into 2026-01-02 00:01+
  await page.waitForFunction(() => {
    const txt = document.getElementById('replay-cursor-info')?.innerText || '';
    return /2026-01-02 00:0[1-9]/.test(txt);
  });
  await click('replay-play-btn'); // pause
  const midnightText = await field('replay-cursor-info').innerText();
  const midnightStamp = midnightText.match(/2026-01-02 00:0\d:\d\d/)?.[0];
  assert.ok(midnightStamp, `Expected 2026-01-02 post-midnight stamp, got: ${midnightText}`);
  const midnightPrice = await field('rp-bid-price').innerText();

  for (const tf of ['15m', '30m', '1h', '4h', '1D', '5m']) {
    await page.locator('[data-tf="' + tf + '"]').first().click();
    await page.waitForFunction(() => !document.getElementById('chart-container').classList.contains('restoring-replay'));
    assert.ok((await field('replay-cursor-info').innerText()).includes(midnightStamp));
    assert.equal(await field('rp-bid-price').innerText(), midnightPrice);
  }
  await click('replay-exit-btn');

  // ---- Scenario 4: Manual click-on-chart replay -> HTF switching ----
  await click('replay-toggle-btn');
  const box = await page.locator('#chart-container canvas').first().boundingBox();
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await field('replay-cursor-info').waitFor();
  const clickedText = await field('replay-cursor-info').innerText();
  const clickedStamp = clickedText.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)?.[0];
  assert.ok(clickedStamp, `Expected timestamp after manual candle click, got: ${clickedText}`);
  const clickedPrice = await field('rp-bid-price').innerText();
  for (const tf of ['15m', '30m', '1h', '5m']) {
    await page.locator('[data-tf="' + tf + '"]').first().click();
    await page.waitForFunction(() => !document.getElementById('chart-container').classList.contains('restoring-replay'));
    assert.ok((await field('replay-cursor-info').innerText()).includes(clickedStamp));
    assert.equal(await field('rp-bid-price').innerText(), clickedPrice);
  }
  await click('replay-exit-btn');

  // ---- Scenario 5: 100x speed zips through many 5m candles rapidly ----
  useTickMode = false;
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-02');
  await field('replay-time').fill('10:00');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  await field('replay-speed-slider').evaluate(el => {
    el.value = '8'; // 100x
    el.dispatchEvent(new Event('input'));
  });
  const t0 = Date.now();
  await click('replay-play-btn');
  await page.waitForFunction(() => {
    const txt = document.getElementById('replay-cursor-info')?.innerText || '';
    const m = txt.match(/2026-01-02 (\d{2}):(\d{2})/);
    return m && (Number(m[1]) > 10 || (Number(m[1]) === 10 && Number(m[2]) >= 50));
  }, { timeout: 5000 });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 4000, `Expected >= 10 5m candles in < 4s at 100x, took ${elapsed}ms`);
  await click('replay-play-btn');
  await click('replay-exit-btn');

  // ---- Scenario 6: Open simulator position + SL/TP pills + Trades ledger at 100x with dense ticks ----
  useTickMode = true;
  denseTickMode = true;
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-02');
  await field('replay-time').fill('11:00');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  await click('rp-buy-btn');
  await click('rp-sltp-btn');
  await field('rp-sl-input').fill('1.09500');
  await field('rp-tp-input').fill('1.10220');
  await click('rp-sltp-apply-btn');
  await click('rp-trades-btn');
  await page.locator('.rp-pill-entry').waitFor();
  await page.locator('.rp-pill-sl').waitFor();
  await page.locator('.rp-pill-tp').waitFor();
  await page.locator('#rp-trades-list .rp-trade-card').first().waitFor();
  await field('replay-speed-slider').evaluate(el => {
    el.value = '8'; // 100x
    el.dispatchEvent(new Event('input'));
  });
  const tradeT0 = Date.now();
  await click('replay-play-btn');
  await page.waitForFunction(
    () => document.getElementById('rp-tab-open')?.textContent?.includes('(0)'),
    { timeout: 6000 },
  );
  const tradeElapsed = Date.now() - tradeT0;
  assert.ok(tradeElapsed < 4000, `Expected 100x replay with open trade & ledger in < 4s, took ${tradeElapsed}ms`);
  assert.match(await field('rp-tab-history').innerText(), /Trade History \(1\)/);
  await click('replay-play-btn');
  await click('replay-exit-btn');

  // ---- Scenario 7: Inline Risk % replaces lot box + SL/TP, prefills -10p/+10p SL, 1:1.5 RR auto TP ----
  useTickMode = true;
  denseTickMode = false;
  await click('replay-toggle-btn');
  await field('replay-date').fill('2026-01-02');
  await field('replay-time').fill('09:00');
  await click('replay-go');
  await field('replay-cursor-info').waitFor();
  // Configure 0 spread manually so exact BUY entry = 1.10020 and -10p SL = 1.09920
  await click('rp-account-btn');
  await field('rp-cfg-live-specs').uncheck();
  await field('rp-cfg-spread').fill('0');
  await field('rp-cfg-commission').fill('0');
  await click('rp-cfg-apply-btn');
  const balText = await field('rp-bal-text').innerText();
  const balNum = Number(balText.replace(/[$,]/g, ''));
  await click('rp-risk-btn');
  // Inline mode replaces rp-lot-box and rp-sltp-btn with rp-risk-inline (no popup window)
  assert.equal(await field('rp-lot-box').isHidden(), true);
  assert.equal(await field('rp-sltp-btn').isHidden(), true);
  assert.equal(await field('rp-risk-inline').isVisible(), true);
  assert.equal(await field('rp-risk-status').isVisible(), true);
  // SL auto-prefilled at Bid - 10 pips (1.09920), and + jumps to Ask + 10 pips (1.10120)
  assert.equal(await field('rp-risk-sl-input').inputValue(), '1.09920');
  await click('rp-risk-sl-sell-btn');
  assert.equal(await field('rp-risk-sl-input').inputValue(), '1.10120');
  assert.equal(await field('rp-buy-btn').isDisabled(), true);
  assert.equal(await field('rp-sell-btn').isDisabled(), false);
  await click('rp-risk-sl-buy-btn');
  assert.equal(await field('rp-risk-sl-input').inputValue(), '1.09920');
  await field('rp-risk-pct-input').fill('1');
  await field('rp-risk-rr-input').fill('1:1.5');
  const expectedLots = (Math.floor(((balNum * 0.01) / 100) * 100 + 1e-9) / 100).toFixed(2);
  await page.waitForFunction(
    val => document.getElementById('rp-risk-lots-out')?.innerText === `${val} lot`,
    expectedLots,
  );
  assert.match(await field('rp-risk-status').innerText(), /\$10\.00\/pip\/lot/);
  assert.match(await field('rp-risk-status').innerText(), /TP 1\.10170/);
  assert.equal(await field('rp-sell-btn').isDisabled(), true);
  assert.equal(await field('rp-buy-btn').isDisabled(), false);
  // Clicking main bar BUY places auto-sized order with exact SL & 1:1.5 TP
  await click('rp-buy-btn');
  await click('rp-trades-btn');
  await click('rp-tab-open');
  const cardText = await page.locator('#rp-trades-list .rp-trade-card').first().innerText();
  assert.ok(cardText.includes(`${expectedLots} lot`), `Expected ${expectedLots} lot, got: ${cardText}`);
  assert.ok(cardText.includes('SL: 1.09920'), `Expected SL 1.09920, got: ${cardText}`);
  assert.ok(cardText.includes('TP: 1.10170'), `Expected TP 1.10170, got: ${cardText}`);
  // Toggling Risk % off restores manual lot box and SL/TP button cleanly
  await click('rp-risk-btn');
  assert.equal(await field('rp-lot-box').isVisible(), true);
  assert.equal(await field('rp-sltp-btn').isVisible(), true);
  assert.equal(await field('rp-risk-inline').isHidden(), true);
  assert.equal(await field('rp-sell-btn').isDisabled(), false);
  assert.equal(await field('rp-buy-btn').isDisabled(), false);
  await click('replay-exit-btn');

  assert.deepEqual(errors, []);
  console.log('All replay browser scenarios passed cleanly.');
} finally {
  await browser.close();
}
