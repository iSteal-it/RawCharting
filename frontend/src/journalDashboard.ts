import { profileKey } from './profileStorage';
import type { initReviewTools } from './journalTools';
import { reviewLabels } from './journalReview';
import { insightGroups, insightLabels } from './journalInsightCards';
import { customizeToolbar } from './journalBreakdowns';
import './journalDashboard.css';

const sections: Record<string, string> = {
  stats: 'Summary cards', score: 'Trader performance score', pips: 'Pip performance',
  equity: 'Equity curve & drawdown', daily: 'Daily net P&L', calendar: 'Trading calendar',
  sides: 'Long vs short', hourly: 'Performance by hour', recent: 'Recent trades',
  breakdowns: 'Breakdowns', cashflows: 'Deposits, withdrawals & transfers',
};

export function dashboardPreferences(compact: boolean, journalId: string) {
  const key = profileKey('rawcharting.journal.dashboard.v1.' + (compact ? 'panel.' : 'page.') + journalId);
  // Existing layouts only list hidden cards. New cards require an explicit opt-in.
  const optional = Object.keys({...insightLabels,...reviewLabels}).map(id => 'stat.' + id);
  const hidden = new Set<string>(optional);
  try {
    const saved = localStorage.getItem(key);
    if (saved === null) {
      if (localStorage.getItem(profileKey('rawcharting.journal.pipGraph.v1.' + journalId)) === 'off') hidden.add('curve');
    } else {
      const layout = JSON.parse(saved);
      const ids = Array.isArray(layout) ? layout : layout.hidden;
      if (Array.isArray(layout.enabled)) {
        for (const id of layout.enabled) if (optional.includes(id)) hidden.delete(id);
      }
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') hidden.add(id);
    }
  } catch { /* Use defaults when storage is unavailable. */ }
  return { key, hidden, save() {
    const layout = {
      hidden: [...hidden].filter(id => !optional.includes(id)),
      enabled: optional.filter(id => !hidden.has(id)),
    };
    try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Session only */ }
  } };
}

type Item = { id: string; label: string; node: HTMLElement; parent?: string };

export function initDashboard(root: HTMLElement, compact: boolean, tools: ReturnType<typeof initReviewTools>) {
  const toolbar = customizeToolbar('Dashboard');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'jt-active';
  clear.hidden = true;
  clear.onclick = tools.clear;
  const customize = toolbar.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  customize.before(clear);
  if(!compact){
    const scenario=document.createElement('button');
    scenario.type='button';
    scenario.className='tb-btn';
    scenario.textContent='What if';
    scenario.onclick=()=>tools.open('What if');
    customize.before(scenario);
  }
  root.prepend(toolbar);
  const dialog = document.createElement('dialog');
  dialog.className = 'bd-settings';
  dialog.setAttribute('aria-label', 'Customize dashboard');
  dialog.innerHTML = `
    <header><h2>Customize dashboard</h2><button type="button" aria-label="Close">×</button></header>
    <div class="bd-body">
      <p>Saved for this journal in the ${compact ? 'floating panel' : 'full analytics page'}.</p>
      <fieldset><legend>Sections</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Summary cards</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Trading days</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Risk &amp; consistency</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Review &amp; goals</legend><div class="bd-options"></div></fieldset>
      <fieldset><legend>Pip performance</legend><div class="bd-options"></div></fieldset>
    </div>
    <footer><button type="button">Show all</button><button type="button" class="tb-btn primary">Done</button></footer>`;
  document.body.append(dialog);
  const [close, all, done] = dialog.querySelectorAll('button');
  const boxes = dialog.querySelectorAll<HTMLElement>('.bd-options');
  const launch = document.createElement('button');
  launch.type = 'button';
  launch.className = 'jt-launch';
  launch.textContent = 'Journal tools ↗';
  launch.onclick = () => { dialog.close(); tools.open(); };
  dialog.querySelector('.bd-body')!.prepend(launch);
  close.onclick = done.onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  let current: string | undefined;
  let prefs: ReturnType<typeof dashboardPreferences>;
  let items: Item[] = [];
  const inputs = new Map<string, HTMLInputElement>();

  function apply() {
    const { hidden } = prefs;
    let shown = 0;
    let total = 0;
    for (const { id, node, parent } of items) {
      const off = hidden.has(id) || (tools.active() &&
        ['cashflows','stat.balance','stat.deposits','stat.withdrawals'].includes(id));
      node.classList.toggle('dashboard-hidden', off);
      if (id === 'breakdowns') node.previousElementSibling?.classList.toggle('dashboard-hidden', off);
      if (!parent) {
        total++;
        if (!off) shown++;
      }
      const input = inputs.get(id);
      if (input) {
        input.checked = !hidden.has(id);
        input.disabled = !!parent && hidden.has(parent);
      }
    }
    toolbar.querySelector('span')!.textContent = shown + ' of ' + total;
    // Collapse nested columns first so a remaining chart can fill the row.
    for (const row of [...root.querySelectorAll('.jp-side-analytics-col, .jp-analytics-top, .jp-analytics-grid')].reverse()) {
      const count = row.querySelectorAll(':scope > :not(.dashboard-hidden, [hidden])').length;
      row.classList.toggle('dashboard-hidden', !count);
      row.classList.toggle('dashboard-single', count === 1);
    }
  }

  function change(id: string, on: boolean) {
    const { hidden } = prefs;
    if (on) hidden.delete(id);
    else hidden.add(id);
    const parent = items.find(item => item.id === id)?.parent ?? id;
    if (parent === 'stats' || parent === 'pips') {
      const children = items.filter(item => item.parent === parent);
      if (children.length && children.every(item => hidden.has(item.id))) {
        if (on && id === parent) children.forEach(item => hidden.delete(item.id));
        else hidden.add(parent);
      }
    }
    prefs.save();
    apply();
  }

  function fill() {
    inputs.clear();
    for (const box of boxes) box.replaceChildren();
    for (const { id, label, parent, node } of items) {
      const row = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.onchange = () => change(id, input.checked);
      inputs.set(id, input);
      row.append(input, label);
      const stat = node.dataset.stat;
      if (node.hasAttribute('data-insight')) row.title = node.title;
      const group = stat && stat in insightGroups['Trading days'] ? 2
        : stat && stat in insightGroups['Risk & consistency'] ? 3
        : stat && stat in reviewLabels ? 4 : parent === 'stats' ? 1 : parent === 'pips' ? 5 : 0;
      boxes[group].append(row);
    }
    for (const box of boxes) box.parentElement!.hidden = !box.childElementCount;
    apply();
  }

  customize.onclick = () => { fill(); dialog.showModal(); };
  all.onclick = () => { prefs.hidden.clear(); prefs.save(); apply(); };

  function render(journalId: string) {
    clear.hidden = !tools.active();
    clear.textContent = 'Clear filters × ' + tools.summary();
    clear.title = tools.summary();
    if (current !== journalId) {
      tools.close();
      dialog.close();
      current = journalId;
      prefs = dashboardPreferences(compact, journalId);
    }
    const next: Item[] = [];
    const stats = root.querySelector<HTMLElement>('.jp-analytics-cards, .journal-panel-kpis')!;
    next.push({ id: 'stats', label: sections.stats, node: stats });
    for (const node of root.querySelectorAll<HTMLElement>('[data-dashboard]')) {
      if (node.hidden) continue;
      const id = node.dataset.dashboard!;
      next.push({ id, label: sections[id], node });
      if (id === 'pips' && node.querySelector('[data-metric]')) {
        next.push({ id: 'curve', label: 'Cumulative pip graph', node: node.querySelector<HTMLElement>('.pip-curve')!, parent: id });
        for (const metric of node.querySelectorAll<HTMLElement>('[data-metric]')) {
          const label = metric.dataset.metric!;
          next.push({ id: 'metric.' + label, label, node: metric, parent: id });
        }
      }
    }
    for (const node of stats.querySelectorAll<HTMLElement>('[data-stat]')) {
      const label = node.dataset.stat === 'pips' ? 'Pip summary' : node.querySelector('.jp-stat-label')!.textContent!;
      next.push({ id: 'stat.' + node.dataset.stat, label, node, parent: 'stats' });
    }
    for (const { id, node, label } of next) {
      if (!node.matches('.jp-card, .jp-stat-card') || node.querySelector(':scope > .dashboard-remove')) continue;
      const remove = document.createElement('button');
      remove.className = 'dashboard-remove';
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = 'Hide ' + label;
      remove.setAttribute('aria-label', remove.title);
      remove.onclick = () => change(id, false);
      node.append(remove);
    }
    const refresh = dialog.open && (items.length !== next.length || next.some((item, i) => item.label !== items[i].label));
    items = next;
    if (refresh) fill();
    else apply();
  }

  function onStorage(event: StorageEvent) {
    if (current === undefined || (event.key !== null && event.key !== prefs.key)) return;
    prefs = dashboardPreferences(compact, current);
    apply();
  }
  window.addEventListener('storage', onStorage);
  return { render, destroy() {
    window.removeEventListener('storage', onStorage);
    tools.close();
    dialog.remove();
    toolbar.remove();
    root.querySelectorAll('.dashboard-remove').forEach(button => button.remove());
  } };
}
