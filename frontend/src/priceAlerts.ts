import { profileKey } from './profileStorage';
import type { RawChartingLiveBridge } from './rawChartingProvider';
import { AlertEngine, modes, validAlert, type PriceAlert } from './priceAlertEngine';
import './priceAlerts.css';
import { createAlertMarkers } from './priceAlertMarkers';

const key = profileKey('rawcharting.priceAlerts.v1');
const pageSize = 40;
const el = (id: string) => document.getElementById('pa-' + id)!;
const button = (id: string) => el(id) as HTMLButtonElement;

const soundKey = profileKey('rawcharting.alertSound.v1');
// Each note is [start in seconds, frequency in Hz, decay rate].
const sounds: Record<string, [number, number, number][]> = {
  'Classic': [[0, 740, 6], [0.18, 988, 6]],
  'Soft bell': [[0, 523, 4], [0.02, 1047, 11]],
  'Double beep': [[0, 1200, 17], [0.16, 1200, 17]],
  'Rising trio': [[0, 523, 8], [0.16, 659, 8], [0.32, 784, 6]],
  'Doorbell': [[0, 784, 5], [0.45, 622, 4]],
  'Urgent': [[0, 880, 9], [0.18, 1320, 9], [0.36, 880, 9], [0.54, 1320, 9]],
};

// A single looping buffer keeps simultaneous triggers at a constant volume.
function chime(ctx: AudioContext, sound: string) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (const [start, hz, decay] of sounds[sound]) {
    for (let i = 0; i < ctx.sampleRate; i++) {
      const t = i / ctx.sampleRate;
      data[i + Math.round(start * ctx.sampleRate)] +=
        0.32 * Math.min(1, t * 120, (1 - t) * 50) * Math.exp(-decay * t) * Math.sin(2 * Math.PI * hz * t);
    }
  }
  return buffer;
}

export function initPriceAlerts(bridge: RawChartingLiveBridge, current: () => string,
  close: () => void, warn: (message: string) => void, chartContainer: HTMLElement) {
  const engine = new AlertEngine();
  const markers = createAlertMarkers(chartContainer, () => engine.activeLevels(current()));
  const panel = document.getElementById('alerts-panel')!;
  const editor = el('editor') as HTMLDialogElement;
  const price = el('price') as HTMLInputElement;
  const mode = el('mode') as HTMLSelectElement;
  const sound = el('sound') as HTMLSelectElement;
  for (const name of Object.keys(sounds)) sound.add(new Option(name, name));
  try {
    const saved = localStorage.getItem(soundKey);
    if (saved && Object.hasOwn(sounds, saved)) sound.value = saved;
  } catch { /* Use Classic if storage is unavailable. */ }
  const search = el('search') as HTMLInputElement;
  const banner = el('banner');
  const stop = banner.querySelector('button')!;
  let alerts: PriceAlert[] = [];
  let page = 0;
  let subscription = '';
  let audio: AudioContext | undefined;
  let buffer: AudioBuffer | undefined;
  let source: AudioBufferSourceNode | undefined;
  let notice = '';
  let timeout: number | undefined;

  function play(loop: boolean) {
    if (!audio || audio.state !== 'running') return;
    if (source?.loop) return;
    source?.stop();
    const node = audio.createBufferSource();
    node.buffer = buffer ??= chime(audio, sound.value);
    node.loop = loop;
    node.connect(audio.destination);
    node.onended = () => { if (source === node) source = undefined; };
    source = node;
    node.start();
  }

  async function enable() {
    try {
      audio ??= new AudioContext();
      await audio.resume();
      if (engine.ringing.size) play(true);
      updateBanner();
    } catch { warn('Sound is unavailable. Check your browser audio settings.'); }
  }

  function updateBanner() {
    const count = engine.ringing.size;
    const first = engine.ringing.values().next().value as PriceAlert | undefined;
    const locked = alerts.some(a => a.state === 'Active') && audio?.state !== 'running';
    const message = first ? first.symbol + ' · ' + first.level + (count > 1 ? ' and ' + (count - 1) + ' more' : '') :
      notice || (locked ? 'Click to enable alert sounds' : '');
    banner.hidden = !message;
    banner.querySelector('span')!.textContent = message;
    stop.textContent = count ? (count > 1 ? 'Stop all' : 'Stop') : notice ? 'Dismiss' : 'Enable';
    if (!count && source?.loop) {
      source.stop();
      source = undefined;
    }
    if (count) play(true);
  }

  function notify(a: PriceAlert, count: number) {
    notice = a.symbol + ' touched ' + a.level + (count > 1 ? ' (+' + (count - 1) + ')' : '');
    play(false);
    clearTimeout(timeout);
    timeout = window.setTimeout(() => { notice = ''; updateBanner(); }, 10000);
  }

  function render() {
    const count = alerts.filter(a => a.state === 'Active').length;
    el('count').textContent = count > 99 ? '99+' : String(count);
    el('count').classList.toggle('hidden', !count);
    if (panel.classList.contains('hidden')) return;
    const query = search.value.trim().toLowerCase();
    const items = query ? alerts.filter(a => a.symbol.toLowerCase().includes(query)) : alerts;
    page = Math.max(0, Math.min(page, Math.ceil(items.length / pageSize) - 1));
    const start = page * pageSize;
    button('prev').disabled = !page;
    button('next').disabled = start + pageSize >= items.length;
    button('delete').disabled = !alerts.length;
    el('page').textContent = items.length ? (start + 1) + '–' + Math.min(start + pageSize, items.length) + ' of ' + items.length : '0 alerts';
    const list = el('list');
    list.replaceChildren();
    if (!items.length) list.textContent = query ? 'No matching alerts' : 'Right-click a price on the chart or choose Create alert.';
    for (const a of items.slice(start, start + pageSize)) {
      const row = document.createElement('article');
      const ringing = engine.ringing.has(a);
      row.innerHTML = '<div class="pa-line"><strong></strong><span></span></div><p></p><div class="pa-actions"></div>';
      row.querySelector('strong')!.textContent = a.symbol + ' · ' + a.level;
      const status = row.querySelector('span')!;
      status.textContent = ringing ? 'Ringing' : a.state;
      status.style.color = ringing ? 'var(--red)' : a.state === 'Active' ? 'var(--green)' : 'var(--text-secondary)';
      row.querySelector('p')!.textContent = modes[a.mode];
      function action(label: string, run: () => void) {
        const b = document.createElement('button');
        b.className = 'tb-btn';
        b.textContent = label;
        b.onclick = run;
        row.lastElementChild!.append(b);
      }
      action(ringing ? 'Stop' : a.state === 'Active' ? 'Pause' : 'Restart', () => {
        if (a.state === 'Active') { a.state = 'Paused'; commit(); }
        else { void enable(); a.state = 'Active'; commit(a); }
      });
      action('Edit', () => open(a.symbol, a.level, a));
      action('Delete', () => { alerts.splice(alerts.indexOf(a), 1); commit(); });
      list.append(row);
    }
  }

  function commit(armed?: PriceAlert, save = true) {
    const symbols = engine.index(alerts);
    if (armed && engine.arm(armed, bridge.currentChartPrice(armed.symbol)) && armed.mode === 'once') {
      notify(armed, 1);
      return commit();
    }
    const next = JSON.stringify(symbols);
    markers.refresh();
    if (next !== subscription) {
      subscription = next;
      bridge.setAlertSymbols(symbols);
    }
    if (save) {
      try { localStorage.setItem(key, JSON.stringify(alerts)); }
      catch { warn('Alerts are running in this tab but could not be saved.'); }
    }
    render();
    updateBanner();
  }

  bridge.onAlertPrices = prices => {
    let changed = false;
    const once: PriceAlert[] = [];
    for (const [symbol, value] of Object.entries(prices)) {
      engine.tick(symbol, value, a => {
        changed = true;
        if (a.mode === 'once') once.push(a);
      });
    }
    if (once.length) { notify(once[0], once.length); commit(); }
    else if (changed) { render(); updateBanner(); }
  };

  stop.onclick = () => {
    if (engine.ringing.size) {
      for (const a of engine.ringing) a.state = 'Paused';
      notice = '';
      commit();
    } else if (notice) {
      notice = '';
      source?.stop();
      updateBanner();
    } else void enable();
  };
  for (const [value, label] of Object.entries(modes)) mode.add(new Option(label, value));
  function describe() {
    el('help').textContent = mode.value === 'once' ? 'Rings once when the live price touches or crosses this level. Restart to use it again.' :
      mode.value === 'repeat' ? 'Keeps ringing after a touch or crossing, even if the price moves away.' :
      'Goes quiet when the condition clears and rings on re-entry. Stop pauses the alert.';
  }
  mode.onchange = describe;
  function open(symbol: string, level?: number, editing?: PriceAlert) {
    void enable();
    el('title').textContent = (editing ? 'Edit alert · ' : 'Create alert · ') + symbol;
    price.value = level == null ? '' : editing ? String(level) : level.toFixed(bridge.getDigits(symbol));
    mode.value = editing?.mode ?? 'once';
    describe();
    el('save').textContent = editing ? 'Save and activate' : 'Create alert';
    editor.querySelector('form')!.onsubmit = e => {
      e.preventDefault();
      const a: PriceAlert = { symbol, level: price.valueAsNumber, mode: mode.value as PriceAlert['mode'], state: 'Active' };
      if (!validAlert(a)) return;
      if (editing) alerts.splice(alerts.indexOf(editing), 1);
      alerts.unshift(a);
      page = 0;
      search.value = '';
      editor.close();
      commit(a);
    };
    editor.showModal();
    price.select();
  }
  const create = (level?: number) => open(current(), level ?? bridge.currentChartPrice(current()));
  editor.querySelector('button')!.onclick = () => editor.close();
  editor.onkeydown = e => e.stopPropagation();
  sound.onchange = () => {
    try { localStorage.setItem(soundKey, sound.value); }
    catch { warn('Sound changed for this tab only.'); }
    buffer = undefined;
    source?.stop();
    source = undefined;
    if (engine.ringing.size) play(true);
  };
  el('preview').onclick = el('test').onclick = async () => { await enable(); play(false); };
  el('add').onclick = () => create();
  el('close').onclick = close;
  el('delete').onclick = () => {
    if (!confirm('Delete all ' + alerts.length + ' price alerts across all symbols?')) return;
    alerts = [];
    notice = '';
    source?.stop();
    commit();
  };
  search.oninput = () => { page = 0; render(); };
  for (const dir of [-1, 1]) el(dir < 0 ? 'prev' : 'next').onclick = () => {
    page += dir;
    el('list').scrollTop = 0;
    render();
  };
  try { alerts = JSON.parse(localStorage.getItem(key) || '[]').filter(validAlert); }
  catch { warn('Saved price alerts could not be loaded.'); }
  commit(undefined, false);
  if (alerts.length) {
    window.addEventListener('pointerdown', enable, { once: true });
    window.addEventListener('keydown', enable, { once: true });
  }
  return { create, markers, setOpen(show: boolean) {
    panel.classList.toggle('hidden', !show);
    if (show) render();
  }};
}
