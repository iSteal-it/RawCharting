import { reviewKey } from './profileStorage';
import type { JournalEntry as Trade, JournalCustomFieldDef } from './api';
import { toLocalDateKey, getJournalEntryEffectiveTime, type JournalAnalytics } from './journalStore';
import { buildAnalyticsStatCard } from './journalAnalyticsUi';
import { formatJournalPnl } from './journalStore';

export type Filter = Record<string, string>;
export function reviewValue(e: Trade, key: string) {
  const values = e.custom_fields || {};
  const match = Object.keys(values).find(k => k.toLowerCase() === key.toLowerCase());
  return match ? values[match].trim() : '';
}
export type Review = {
  saved: Record<string, Filter>;
  notes: Record<string, string>;
  templates: Record<string, string>;
  plans: Record<string, string>;
  goals: Record<string, number>;
};
export { reviewKey };
export function readReview(id: string): Review {
  const defaults = { saved: {}, notes: {}, templates: {}, plans: {}, goals: {} };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(reviewKey(id)) || '{}') }; }
  catch { return defaults; }
}

export function matchesTrade(t: Trade, filter: Filter, zone?: string) {
  for (const [key, value] of Object.entries(filter)) {
    if (!value) continue;
    if (key === 'from' || key === 'to') {
      const date = toLocalDateKey(getJournalEntryEffectiveTime(t), zone);
      if (key === 'from' ? date < value : date > value) return false;
    } else if (key === 'tag') {
      if (!t.tags.includes(value)) return false;
    } else if (key.startsWith('field.')) {
      if (reviewValue(t, key.slice(6)) !== value) return false;
    } else if (String(t[key as keyof Trade]) !== value) return false;
  }
  return true;
}

export const reviewFields: JournalCustomFieldDef[] = [
  { key: 'Playbook', type: 'select', options: ['Breakout', 'Pullback', 'Reversal'] },
  { key: 'Plan adherence', type: 'select', options: ['Followed plan', 'Partial', 'Off plan', 'No plan'] },
  { key: 'Primary mistake', type: 'select', options: ['None', 'Chased entry', 'Entered early', 'Oversized', 'Moved stop', 'Exited early', 'Revenge trade', 'Other'] },
  { key: 'Initial risk', type: 'number' },
  { key: 'Planned R', type: 'number' },
  { key: 'Broken rule', type: 'text' },
];
export const reviewLabels = {
  reviewPlan: 'Plan adherence', reviewMistake: 'Trades with mistakes', reviewRisk: 'Average initial risk',
  reviewR: 'Realized vs planned R', reviewLimit: 'Daily loss limit breaches', reviewGoal: 'P&L goal',
  reviewCoverage: 'Review target', reviewSize: 'Risk limit breaches',
};

export function reviewStats(rows: Trade[], a: JournalAnalytics, goals: Review['goals']) {
  const closed = a.activeFields.setup
    ? a.unitEntries
    : rows.filter(e => ['win','loss','breakeven'].includes(e.status));
  const field = reviewValue;
  const rated = closed.filter(e => field(e,'Plan adherence'));
  const followed = rated.filter(e => field(e,'Plan adherence') === 'Followed plan');
  const mistakes = closed.filter(e => field(e,'Primary mistake') && field(e,'Primary mistake').toLowerCase() !== 'none');
  const risk = (e: Trade) => Number(field(e,'Initial risk'));
  const measured = closed.filter(e => risk(e) > 0 && Number.isFinite(risk(e)) && e.pnl != null);
  const paired = measured.filter(e => Number(field(e,'Planned R')) > 0);
  const avg = (list: Trade[], val: (e: Trade) => number) =>
    list.length ? list.reduce((sum,e) => sum + val(e),0) / list.length : null;
  let breached = 0;
  if (goals.loss > 0) for (const day of a.dailyBars) {
    let total = 0;
    if (day.entries.some(e => (total += Math.round((e.pnl ?? 0) * 100)) <= -Math.round(goals.loss * 100))) breached++;
  }
  return { rated: rated.length, followed: followed.length, mistakes: mistakes.length,
    mistakePnl: mistakes.reduce((sum,e)=>sum+(e.pnl ?? 0),0),
    riskCount: measured.length, risk: avg(measured, risk), oversized: measured.filter(e => risk(e) > goals.risk).length,
    actual: avg(paired.length ? paired : measured, e => e.pnl! / risk(e)),
    planned: avg(paired, e => Number(field(e,'Planned R'))), paired: paired.length, breached };
}

export function reviewCards(rows: Trade[], a: JournalAnalytics, currency: string, goals: Review['goals']) {
  const v = reviewStats(rows, a, goals);
  const money = (n: number | null) => formatJournalPnl(n, false, currency);
  const pct = (n: number) => n.toFixed(1) + '%';
  const r = (n: number | null) => n === null ? '—' : n.toFixed(2) + 'R';
  const card = (id: keyof typeof reviewLabels, value: string, detail: string) => {
    const node = buildAnalyticsStatCard(id, reviewLabels[id], value, detail);
    node.dataset.insight = 'true';
    node.title = detail;
    return node;
  };
  return [
    card('reviewPlan', v.rated ? pct(100*v.followed/v.rated) : '—', v.followed + ' followed · ' + v.rated + ' assessed'),
    card('reviewMistake', v.mistakes ? money(v.mistakePnl) : '—', v.mistakes + ' flagged trades · net P&L'),
    card('reviewRisk', money(v.risk), v.riskCount + ' trades with risk recorded'),
    card('reviewR', r(v.actual) + ' / ' + r(v.planned), v.paired ? v.paired + ' matched trades' : 'Add planned R for comparison'),
    card('reviewLimit', goals.loss && a.tradingDays ? String(v.breached) : '—', goals.loss ? 'Closed P&L reached ' + money(-goals.loss) : 'Set a daily loss limit'),
    card('reviewGoal', goals.profit ? pct(100*a.netPnl/goals.profit) : '—', goals.profit ? money(a.netPnl) + ' of ' + money(goals.profit) : 'Set a profit goal'),
    card('reviewCoverage', a.journaledRatePct === null ? '—' : pct(a.journaledRatePct), goals.coverage ? 'Target ' + goals.coverage + '%' : 'Set a journal completion target'),
    card('reviewSize', goals.risk && v.riskCount ? String(v.oversized) : '—', goals.risk ? 'Initial risk above ' + money(goals.risk) : 'Set a per-trade limit'),
  ];
}

export type Candle = {time:number; open:number; high:number; low:number; close:number};
export function tradeExcursions(t: Trade, bars: Candle[]) {
  const { entry_price: entry, exit_price: exit, open_time: start, close_time: end } = t;
  if (entry == null || exit == null || !start || !end || end < start || !t.side) return null;
  // Boundary candles include movement outside the trade. Only include complete minutes and fills.
  const inside = bars.filter(b => b.time >= start && b.time + 60000 <= end);
  if (!inside.length) return null;
  const low = inside.reduce((n,b) => Math.min(n,b.low), Math.min(entry,exit));
  const high = inside.reduce((n,b) => Math.max(n,b.high), Math.max(entry,exit));
  const long = t.side === 'BUY';
  const favorable = long ? high-entry : entry-low;
  const adverse = long ? entry-low : high-entry;
  return { favorable, adverse, efficiency: favorable ? (long ? exit-entry : entry-exit)*100/favorable : null,
    minutes: inside.length, expected: Math.floor(end/60000)-Math.ceil(start/60000) };
}
