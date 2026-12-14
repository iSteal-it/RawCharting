import { plotIndices } from './journalEquity';
import { pipDefaults, pipRule, pipValues, type PipOverrides } from './journalPips';
import type { JournalAnalytics, JournalStore } from './journalStore';
import { showAppToast } from './buttonFeedback';
import './journalPips.css';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function settings(store: JournalStore) {
  const jid = store.getActiveJournalId();
  const cfg = store.getSettings();
  const entries = store.getEntries();
  const overrides: PipOverrides = { ...cfg.pip_overrides };
  const dialog = el('dialog');
  dialog.className = 'pip-dialog';
  dialog.setAttribute('aria-label', 'Journal pip settings');
  const form = el('form');
  const head = el('header');
  const close = el('button', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.onclick = () => dialog.close();
  head.append(el('h2', 'Pip settings'), close);
  const body = el('div');
  body.className = 'pip-body';
  body.append(el('p', 'Price change for one journal pip in ' + (store.getActiveJournal()?.name || 'this journal') +
    '. Lot size and broker decimals do not change this unit.'));
  const visible = el('input');
  visible.type = 'checkbox';
  visible.checked = !cfg.hidden_builtin_fields?.includes('pips');
  const label = el('label');
  label.append(visible, ' Show pip statistics and entry fields');
  body.append(label, el('h3', 'Instrument defaults'));
  const grid = el('div');
  grid.className = 'pip-inputs';
  const exact = el('div');
  exact.className = 'pip-inputs';
  const preview = el('output');
  const status = el('p');
  status.setAttribute('role', 'alert');
  const inputs = new Map<string, HTMLInputElement>();
  const symbols = new Map(entries.filter(e => e.symbol).map(e => [e.symbol, e.pip_rule]));
  for (const key of Object.keys(overrides)) if (key.startsWith('symbol:')) symbols.set(key.slice(7), undefined);
  function update() {
    status.textContent = '';
    for (const [key, input] of inputs) {
      if (input.value && input.validity.valid) overrides[key] = input.valueAsNumber;
      else delete overrides[key];
    }
    for (const [symbol, hint] of symbols) {
      const input = inputs.get('symbol:' + symbol);
      if (!input) continue;
      const rule = pipRule(symbol, overrides, hint);
      input.placeholder = rule ? String(rule.size) : 'Set size';
      input.parentElement?.classList.toggle('pip-unknown', !rule);
    }
    const count = entries.filter(e => !e.pip_manual && pipValues(e, overrides).pips !== e.pips).length;
    const unknown = entries.filter(e => e.symbol && !pipRule(e.symbol, overrides, e.pip_rule)).length;
    preview.textContent = entries.length + ' trades · ' + count + ' changed by new rules · ' + unknown + ' unclassified';
  }
  function field(key: string, name: string, container: HTMLElement, fallback?: number) {
    const row = el('label');
    const input = el('input');
    input.type = 'number';
    input.min = '0.0000000001';
    input.max = '10000000000';
    input.step = 'any';
    input.placeholder = fallback == null ? 'Set size' : String(fallback);
    input.value = overrides[key] == null ? '' : String(overrides[key]);
    input.oninput = update;
    row.append(el('span', name), input);
    container.append(row);
    inputs.set(key, input);
  }
  for (const [key, size] of Object.entries(pipDefaults)) field(key, key, grid, size);
  body.append(grid, el('p', 'BTCUSD example · A $100 price change equals 10 pips at the default size of 10.'),
    el('h3', 'Broker symbol overrides'),
    el('p', 'Use the exact broker spelling. Each override gets separate statistics. Clear a field to use the default. Unclassified instruments show — and are excluded from totals.'));
  for (const symbol of [...symbols.keys()].sort()) field('symbol:' + symbol, symbol, exact);
  const add = el('div');
  add.className = 'pip-add';
  const symbol = el('input');
  symbol.placeholder = 'Exact symbol, e.g. BTCUSD.pro';
  symbol.maxLength = 32;
  symbol.setAttribute('aria-label', 'Exact broker symbol');
  const plus = el('button', 'Add symbol');
  plus.type = 'button';
  plus.onclick = () => {
    const name = symbol.value.trim();
    if (!name) return symbol.focus();
    if (!symbols.has(name)) {
      symbols.set(name, undefined);
      field('symbol:' + name, name, exact);
    }
    symbol.value = '';
    update();
    inputs.get('symbol:' + name)?.focus();
  };
  add.append(symbol, plus);
  body.append(exact, add, el('p', 'Recalculation covers the entire journal, including trades outside the date range. Manual pip edits, cash P&L and notes are preserved.'));
  const footer = el('footer');
  const reset = el('button', 'Reset defaults');
  reset.type = 'button';
  reset.onclick = () => { for (const input of inputs.values()) input.value = ''; update(); };
  const save = el('button', 'Save & recalculate');
  save.className = 'pip-save';
  footer.append(preview, status, reset, save);
  form.append(head, body, footer);
  form.onsubmit = async event => {
    event.preventDefault();
    if (store.getActiveJournalId() !== jid) {
      status.textContent = 'The journal changed. Reopen pip settings.';
      return;
    }
    if (symbol.value.trim()) {
      status.textContent = 'Add the symbol or clear its name first.';
      return;
    }
    update();
    save.disabled = true;
    try {
      const updated = await store.recalculatePips(overrides, visible.checked);
      dialog.close();
      showAppToast('Pip settings saved · ' + updated + ' historical values updated', 'success', 3000);
    } catch (err) {
      status.textContent = (err as { status?: number }).status === 404
        ? 'Restart RawCharting to load the new pip settings.'
        : 'Could not apply pip settings. Check the connection and retry.';
    } finally { save.disabled = false; }
  };
  update();
  dialog.append(form);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}

export function initPipUi(store: JournalStore, redraw: () => void) {
  const button = document.getElementById('journal-pip-settings') as HTMLButtonElement;
  const block = document.getElementById('journal-pip-performance')!;
  const selector = el('select');
  selector.setAttribute('aria-label', 'Pip performance group');
  const curve = el('div');
  curve.className = 'pip-curve';
  const numbers = el('div');
  numbers.className = 'pip-metrics';
  const header = el('header');
  header.append(el('strong', 'Pip performance'), selector);
  block.append(header, curve, numbers);
  const selected = new Map<string, string>();
  button.onclick = () => settings(store);
  selector.onchange = () => {
    selected.set(store.getActiveJournalId(), selector.value);
    redraw();
  };
  return {
    group: () => selected.get(store.getActiveJournalId()),
    render(a: JournalAnalytics) {
      block.hidden = !a.activeFields.pips;
      if (block.hidden) return;
      const group = a.pipGroups.find(g => g.name === a.selectedPipGroup);
      if (selector.options.length !== a.pipGroups.length ||
          a.pipGroups.some((g,i) => selector.options[i].value !== g.name)) {
        selector.replaceChildren(...a.pipGroups.map(g => new Option(g.name, g.name)));
      }
      selector.hidden = !group;
      selector.value = a.selectedPipGroup;
      numbers.replaceChildren();
      curve.replaceChildren();
      if (!group) {
        numbers.style.display = 'block';
        numbers.textContent = 'No closed trades with a configured pip size in this range.';
        return;
      }
      numbers.style.display = '';
      selected.set(store.getActiveJournalId(), group.name);
      const values = group.curve;
      const low = values.reduce((a,b) => Math.min(a,b), 0);
      const high = values.reduce((a,b) => Math.max(a,b), 0);
      const y = (v: number) => 57 - 54 * (v - low) / (high - low || 1);
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox','0 0 500 60');
      svg.setAttribute('preserveAspectRatio','none');
      svg.setAttribute('aria-label', group.name + ' cumulative journal pips, closed trades');
      svg.setAttribute('role','img');
      const zero = document.createElementNS(ns, 'path');
      zero.setAttribute('d', 'M0 ' + y(0) + 'h500');
      zero.setAttribute('stroke','currentColor');
      zero.setAttribute('opacity','.25');
      const line = document.createElementNS(ns, 'polyline');
      line.setAttribute('points', plotIndices(values.length, 500, i => values[i])
        .map(i => (500 * i / Math.max(1, values.length - 1)).toFixed(2) + ',' + y(values[i]).toFixed(2)).join(' '));
      line.setAttribute('fill','none');
      line.setAttribute('stroke',group.net < 0 ? '#e45068' : '#0baf87');
      line.setAttribute('stroke-width','2');
      line.setAttribute('vector-effect','non-scaling-stroke');
      svg.append(zero,line);
      curve.append(svg);
      const metrics = { Trades: group.count, Net: group.net, Average: group.average, 'Avg gain': group.avgWin,
        'Avg loss': group.avgLoss, Best: group.best, Worst: group.worst, 'Max drawdown': group.drawdown };
      for (const [label,value] of Object.entries(metrics)) {
        const item = el('span',label);
        item.dataset.metric = label;
        item.append(el('b',value == null ? '—' : String(value)));
        numbers.append(item);
      }
    },
  };
}
