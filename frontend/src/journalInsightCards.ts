import { buildAnalyticsStatCard } from './journalAnalyticsUi';
import { formatJournalPnl, tradingDayResult as result, type JournalAnalytics } from './journalStore';

export const insightGroups = {
  'Trading days': {
    dayRate: 'Day win rate', dailyAvg: 'Average daily P&L', pace: 'Trades per day',
    greenAvg: 'Average green day', redAvg: 'Average red day',
    bestDay: 'Best trading day', worstDay: 'Worst trading day', dayRun: 'Trading day streak',
  },
  'Risk & consistency': {
    frequency: 'Trades on green vs red days', drawdownNow: 'Current drawdown',
    concentration: 'Best day share of profit', withoutBest: 'P&L without top trade',
    median: 'Median trade P&L', recentNet: 'Last 20 trades',
  },
};

export const insightLabels = { ...insightGroups['Trading days'], ...insightGroups['Risk & consistency'] };
type Insight = keyof typeof insightLabels;
const explanations: Partial<Record<Insight, string>> = {
  dayRate: 'Green days divided by all trading days, including flat days.',
  dayRun: 'Consecutive trading days with the same result. Days without trades are skipped.',
  frequency: 'Average number of closed trades on green days compared with red days.',
  drawdownNow: 'Closed trading P&L below its highest point in the selected range. Cash flows are excluded.',
  concentration: 'Best day divided by net profit. Losses on other days can push this above 100%.',
  withoutBest: 'Net trading P&L after removing the single highest P&L trade.',
  median: 'The middle result after sorting closed trades by P&L.',
  recentNet: 'Net P&L for up to 20 most recent closed trades in the selected range.',
};

// Work from the same chronological trades and timezone-adjusted buckets as the charts.
export function calculateInsights(a: JournalAnalytics) {
  const days = a.dailyBars.filter(d => d.count > 0);
  const trades = a.equityCurve;
  const green = days.filter(d => result(d.pnl) === 'green');
  const red = days.filter(d => result(d.pnl) === 'red');
  const average = (rows: typeof days, field: 'count' | 'pnl') =>
    rows.length ? rows.reduce((sum, d) => sum + d[field], 0) / rows.length : null;
  const last = days[days.length - 1];
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && result(days[i].pnl) === result(last.pnl); i--) streak++;
  const pnls = trades.map(t => t.pnl).sort((x, y) => x - y);
  const mid = Math.floor(pnls.length / 2);
  const median = !pnls.length ? null : pnls.length % 2 ? pnls[mid] : (pnls[mid - 1] + pnls[mid]) / 2;
  const recent = trades.slice(-20);
  let underwater = 0;
  for (let i = trades.length - 1; i >= 0 && trades[i].drawdown > 0; i--) underwater++;
  return {
    dayRate: days.length ? green.length * 100 / days.length : null,
    pace: average(days, 'count'), greenAvg: average(green, 'pnl'), redAvg: average(red, 'pnl'),
    greenCount: average(green, 'count'), redCount: average(red, 'count'),
    streak, direction: last ? result(last.pnl) : null,
    drawdown: trades.length ? -trades[trades.length - 1].drawdown : null, underwater,
    concentration: a.netPnl > 0 && a.bestDay ? a.bestDay.pnl * 100 / a.netPnl : null,
    withoutDay: days.length > 1 && a.bestDay ? a.netPnl - a.bestDay.pnl : null,
    withoutBest: trades.length > 1 ? a.netPnl - pnls[pnls.length - 1] : null,
    median, recentCount: recent.length,
    recentNet: recent.length ? recent.reduce((sum, trade) => sum + trade.pnl, 0) : null,
  };
}

export function buildInsightCards(a: JournalAnalytics, currency: string) {
  const v = calculateInsights(a);
  const money = (n: number | null) => formatJournalPnl(n, false, currency);
  const decimal = (n: number | null) => n === null ? '—' : n.toFixed(1);
  const percent = (n: number | null) => n === null ? '—' : decimal(n) + '%';
  const count = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');
  const card = (id: Insight, value: number | string | null, note: string) => {
    const tone = typeof value !== 'number' ? '' : value > 0.005 ? 'pos' : value < -0.005 ? 'neg' : '';
    const node = buildAnalyticsStatCard(id, insightLabels[id], typeof value === 'string' ? value : money(value), note, tone);
    node.dataset.insight = 'true';
    node.title = [explanations[id], note].filter(Boolean).join(' ');
    return node;
  };
  const day = (id: 'bestDay' | 'worstDay', d: JournalAnalytics['bestDay']) =>
    card(id, d?.pnl ?? null, d ? d.dateKey + ' · ' + count(d.count, 'trade') : 'No trading days');
  return [
    card('dayRate', percent(v.dayRate), a.greenDays + ' green · ' + a.redDays + ' red · ' + (a.tradingDays - a.greenDays - a.redDays) + ' flat'),
    card('dailyAvg', a.avgDailyPnl, count(a.tradingDays, 'trading day')),
    card('pace', decimal(v.pace), count(a.closedCount, 'closed trade')),
    card('greenAvg', v.greenAvg, count(a.greenDays, 'green day')),
    card('redAvg', v.redAvg, count(a.redDays, 'red day')),
    day('bestDay', a.bestDay), day('worstDay', a.worstDay),
    card('dayRun', v.direction ? count(v.streak, v.direction + ' day') : '—', 'Through last trading day'),
    card('frequency', decimal(v.greenCount) + ' / ' + decimal(v.redCount), 'Average trades per day'),
    card('drawdownNow', v.drawdown, count(v.underwater, 'trade') + ' below peak'),
    card('concentration', percent(v.concentration), v.concentration === null ? 'Requires positive net P&L' : 'Without best day ' + money(v.withoutDay)),
    card('withoutBest', v.withoutBest, a.closedCount > 1 ? 'Excluded ' + money(a.bestTrade?.pnl ?? null) : 'Needs two closed trades'),
    card('median', v.median, 'Mean ' + money(a.avgPnl)),
    card('recentNet', v.recentNet, count(v.recentCount, 'closed trade') + ' in range'),
  ];
}
