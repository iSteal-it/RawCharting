import { profileKey } from './profileStorage';
import { createPager, pageRange } from './journalPager';
import './journalBreakdowns.css';
import { formatHoldDuration, formatJournalPnl, type JournalAnalytics, type JournalGroupStat } from './journalStore';

type Breakdown = { id: string; label: string; stats: JournalGroupStat[]; optional?: boolean };
type Column = {
  id: string;
  label: string;
  width: number;
  optional?: boolean;
  format: (row: JournalGroupStat) => string;
};
type Preferences = {
  cards: Record<string, boolean>;
  columns: Record<string, boolean>;
  hideUnspecified: boolean;
  hideEmpty: boolean;
  allRows: boolean;
};

function defaults(): Preferences {
  return { cards: {}, columns: {}, hideUnspecified: false, hideEmpty: false, allRows: false };
}

function preferenceKey(compact: boolean, journalId: string) {
  return profileKey('rawcharting.breakdowns.v1.' + (compact ? 'panel.' : 'page.') + journalId);
}

function loadPreferences(key: string): Preferences {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || 'null');
    if (stored?.cards && stored?.columns) return { ...defaults(), ...stored };
  } catch { /* Use defaults */ }
  return defaults();
}

export function setFieldCardVisibility(journalId: string, field: string, page: boolean, panel: boolean) {
  for (const compact of [false, true]) {
    const key = preferenceKey(compact, journalId);
    const prefs = loadPreferences(key);
    prefs.cards['field:' + field.toLowerCase()] = compact ? panel : page;
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Storage unavailable */ }
    window.dispatchEvent(new CustomEvent('journal-card-change', { detail: key }));
  }
}

function optionsFor(a: JournalAnalytics, currency: string, compact: boolean) {
  const fields = a.activeFields;
  const cards: Breakdown[] = [{ id: 'symbol', label: 'Currency Pair / Symbol', stats: a.bySymbol }];
  if (fields.session !== false) cards.push({ id: 'session', label: 'Trading Session', stats: a.bySession });
  if (fields.emotion !== false) cards.push({ id: 'emotion', label: 'Mindset / Emotion', stats: a.byEmotion });
  for (const cf of a.byCustomField) {
    cards.push({ id: 'field:' + cf.key.toLowerCase(), label: cf.key, stats: cf.stats });
  }
  cards.push(
    { id: 'reason', label: 'Close Reason', stats: a.byReason, optional: compact },
    { id: 'weekday', label: 'Day of Week', stats: a.byWeekday, optional: compact },
    { id: 'side', label: 'Trade Direction', stats: a.bySide, optional: true },
    { id: 'duration', label: 'Holding Time', stats: a.byDuration, optional: true },
    { id: 'sequence', label: 'Trade Number of Day', stats: a.bySequence, optional: true },
    { id: 'previous', label: 'Previous Result (Same Day)', stats: a.byPrevious, optional: true },
    { id: 'hour', label: 'Opening Hour', stats: a.byHour, optional: true },
  );

  if (fields.timeframe !== false) cards.push({ id: 'timeframe', label: 'Timeframe', stats: a.byTimeframe, optional: true });
  if (fields.tags !== false) cards.push({ id: 'tags', label: 'Tag', stats: a.byTag, optional: true });
  if (fields.rating !== false) cards.push({ id: 'rating', label: 'Execution Rating', stats: a.byRating, optional: true });

  const columns: Column[] = [
    { id: 'count', label: fields.setup ? 'Setups' : 'Trades', width: 47, format: s => String(s.count) },
    { id: 'win', label: 'Win %', width: 46, format: s => s.winRatePct === null ? '—' : s.winRatePct.toFixed(0) + '%' },
  ];
  if (fields.pips !== false) columns.push({
    id: 'pips', label: 'Pips', width: 60,
    format: s => s.totalPips === null ? '—' : (s.totalPips > 0 ? '+' : '') + s.totalPips + 'p',
  });
  columns.push(
    { id: 'pf', label: 'PF', width: 45, format: s => s.profitFactor === null ? '—' : s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2) },
    { id: 'net', label: 'Net P&L', width: 80, format: s => formatJournalPnl(s.netPnl, false, currency) },
    { id: 'average', label: 'Avg P&L', width: 80, optional: true, format: s => formatJournalPnl(s.netPnl / s.count, false, currency) },
    { id: 'wins', label: 'Wins', width: 44, optional: true, format: s => String(s.wins) },
    { id: 'losses', label: 'Losses', width: 49, optional: true, format: s => String(s.losses) },
    { id: 'hold', label: 'Avg hold', width: 84, optional: true, format: s => formatHoldDuration(s.avgHoldMs) },
  );
  if (fields.lots !== false) columns.push({ id: 'lots', label: 'Lots', width: 60, optional: true, format: s => s.totalLots.toFixed(2) });
  if (fields.rr !== false) columns.push({ id: 'rr', label: 'Avg R:R', width: 64, optional: true, format: s => s.avgRR?.toFixed(2) ?? '—' });
  return { cards, columns };
}

function enabled(map: Record<string, boolean>, item: Breakdown | Column) {
  return map[item.id] ?? !item.optional;
}

function makeCard(group: Breakdown, rows: JournalGroupStat[], columns: Column[], hide: () => void) {
  const card = document.createElement('section');
  card.className = 'jp-card jp-breakdown-card';
  const header = document.createElement('div');
  header.className = 'bd-title';
  const title = document.createElement('h3');
  title.className = 'jp-card-title';
  title.textContent = 'By ' + group.label;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '×';
  remove.title = 'Hide ' + group.label;
  remove.setAttribute('aria-label', remove.title);
  remove.onclick = hide;
  header.append(title, remove);
  card.append(header);
  if (group.id === 'tags' && rows.length) {
    const note = document.createElement('p');
    note.className = 'jp-card-sub';
    note.textContent = 'A trade counts once under each of its tags.';
    card.append(note);
  }
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty small';
    empty.textContent = group.stats.length ? 'No specified groups.' : 'No closed trades yet.';
    card.append(empty);
    return card;
  }
  const table = document.createElement('div');
  table.className = 'jp-breakdown-table';
  table.style.gridTemplateColumns = ['minmax(94px,1fr)', ...columns.map(c => c.width + 'px')].join(' ');
  function addRow(s?: JournalGroupStat) {
    const row = document.createElement('div');
    row.className = s ? 'jp-bd-row' : 'jp-bd-row jp-bd-hdr';
    const label = document.createElement('span');
    label.className = 'jp-bd-name';
    label.textContent = label.title = s?.name ?? 'Group';
    row.append(label);
    for (const col of columns) {
      const cell = document.createElement('span');
      cell.textContent = cell.title = s ? col.format(s) : col.label;
      if (s && col.id === 'net') cell.className = s.netPnl > 0 ? 'pos' : s.netPnl < 0 ? 'neg' : '';
      row.append(cell);
    }
    table.append(row);
  }
  const pager = createPager(group.label, drawPage);
  function drawPage(requested: number) {
    const { page, pages, start, end } = pageRange(rows.length, requested);
    table.replaceChildren();
    table.scrollTop = 0;
    addRow();
    rows.slice(start, end).forEach(addRow);
    pager.update(page, pages);
  }
  drawPage(0);
  if (!pager.node.hidden) card.append(pager.node);
  card.append(table);
  return card;
}

export function customizeToolbar(title: string) {
  const toolbar = document.createElement('div');
  toolbar.className = 'bd-toolbar';
  toolbar.innerHTML = `
    <h3 class="jp-card-title"></h3><span aria-live="polite"></span>
    <button type="button" aria-haspopup="dialog">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>
      </svg>Customize
    </button>`;
  toolbar.querySelector('h3')!.textContent = title;
  toolbar.querySelector('button')!.setAttribute('aria-label', 'Customize ' + title.toLowerCase());
  return toolbar;
}

export function createBreakdownView(grid: HTMLElement, compact: boolean) {
  const toolbar = customizeToolbar('Breakdowns');
  grid.before(toolbar);
  const dialog = document.createElement('dialog');
  dialog.className = 'bd-settings';
  dialog.setAttribute('aria-label', 'Customize breakdowns');
  dialog.innerHTML = `
    <header><h2>Customize breakdowns</h2><button type="button" aria-label="Close">×</button></header>
    <div class="bd-body">
      <p>Saved for this journal in the ${compact ? 'floating panel' : 'full analytics page'}.</p>
      <fieldset><legend>System cards</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Field cards</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Table columns</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Rows</legend><div class="bd-options"></div></fieldset>
    </div>
    <footer><button type="button">Reset to default</button><button type="button" class="tb-btn primary">Done</button></footer>`;
  document.body.append(dialog);
  const [cardBox, fieldBox, columnBox, rowBox] = dialog.querySelectorAll<HTMLElement>('.bd-options');
  const [close, reset, done] = dialog.querySelectorAll('button');
  close.onclick = done.onclick = () => dialog.close();
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  let key = '';
  let prefs = defaults();
  let cards: Breakdown[] = [];
  let columns: Column[] = [];
  let signature = '';

  function draw() {
    const visible = columns.filter(c => enabled(prefs.columns, c));
    const output: HTMLElement[] = [];
    for (const group of cards) {
      if (!enabled(prefs.cards, group)) continue;
      const stats = prefs.hideUnspecified ? group.stats.filter(s => s.name !== 'Unspecified') : group.stats;
      if (prefs.hideEmpty && !stats.length) continue;
      const rows = prefs.allRows ? stats : stats.slice(0, compact ? 8 : 12);
      output.push(makeCard(group, rows, visible, () => {
        prefs.cards[group.id] = false;
        save();
      }));
    }
    toolbar.querySelector('span')!.textContent = output.length + ' of ' + cards.length;
    grid.replaceChildren(...output);
    if (!output.length) {
      const empty = document.createElement('div');
      empty.className = 'bd-empty';
      empty.textContent = 'No breakdowns shown. Choose Customize to show cards or change row filters.';
      grid.append(empty);
    }
  }

  function save() {
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Session only */ }
    draw();
  }

  function check(box: HTMLElement, text: string, value: boolean, change: (on: boolean) => void) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = value;
    input.onchange = () => { change(input.checked); save(); };
    label.append(input, text);
    box.append(label);
  }

  function fillEditor() {
    for (const box of [cardBox, fieldBox, columnBox, rowBox]) box.replaceChildren();
    for (const card of cards) {
      check(card.id.startsWith('field:') ? fieldBox : cardBox, card.label, enabled(prefs.cards, card), on => { prefs.cards[card.id] = on; });
    }
    fieldBox.parentElement!.hidden = !fieldBox.childElementCount;
    for (const col of columns) {
      check(columnBox, col.id === 'pf' ? 'Profit factor (PF)' : col.label,
        enabled(prefs.columns, col), on => { prefs.columns[col.id] = on; });
    }
    check(rowBox, 'Hide “Unspecified” rows', prefs.hideUnspecified, on => { prefs.hideUnspecified = on; });
    check(rowBox, 'Hide empty cards', prefs.hideEmpty, on => { prefs.hideEmpty = on; });
    check(rowBox, 'Show all rows', prefs.allRows, on => { prefs.allRows = on; });
  }
  toolbar.querySelector('button')!.onclick = () => {
    fillEditor();
    dialog.showModal();
  };
  reset.onclick = () => {
    prefs = defaults();
    save();
    fillEditor();
  };

  function refreshPreferences(changedKey: string | null) {
    if (changedKey !== key) return;
    prefs = loadPreferences(key);
    if (dialog.open) fillEditor();
    draw();
  }
  window.addEventListener('storage', e => refreshPreferences(e.key));
  window.addEventListener('journal-card-change', e => refreshPreferences((e as CustomEvent<string>).detail));

  return (analytics: JournalAnalytics, currency: string, journalId: string) => {
    const nextKey = preferenceKey(compact, journalId);
    if (nextKey !== key) {
      key = nextKey;
      dialog.close();
      prefs = loadPreferences(key);
    }
    ({ cards, columns } = optionsFor(analytics, currency, compact));
    const next = JSON.stringify([...cards, ...columns].map(option => option.id));
    if (dialog.open && signature !== next) fillEditor();
    signature = next;
    draw();
  };
}
