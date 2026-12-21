import { getZonedDateParts, zonedWallTimeToUtcMs } from './journalTimezone';
import type { BarItem, BarsResponse } from './api';

export function replayTimestamp(date: string, time: string, zone: string) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const ms = zonedWallTimeToUtcMs(year, month, day, hour, minute, 0, 0, zone);
  const p = getZonedDateParts(ms, zone);
  if (p.year !== year || p.month !== month || p.day !== day || p.hour !== hour || p.minute !== minute)
    throw Error('That time does not exist in the chart timezone.');
  if (ms >= Date.now()) throw Error('Select a past date and time.');
  return ms;
}

// MT5 pages backwards, inclusively. Vela needs the unrevealed candles too,
// so keep the entire playback queue separate from the live chart's LRU.
export async function loadReplaySeries(
  target: number, interval: number, signal: AbortSignal,
  fetchPage: (count: number, to: number) => Promise<BarsResponse>,
  barStart?: (time: number) => number,
) {
  const pages: BarItem[][] = [];
  // Daily/monthly server-date labels can sit up to 14h ahead of UTC Date.now().
  let to = Date.now() + (interval >= 86_400_000 ? 86_400_000 : 0);
  let prior = 0;
  let total = 0;
  while (prior < 3000) {
    signal.throwIfAborted();
    const remaining = 3000 - prior;
    const count = Math.min(50000, remaining + Math.max(0, Math.floor((to - target) / interval) + 1));
    const response = await fetchPage(count, to);
    signal.throwIfAborted();
    const bars = response.bars.filter(b => b.time <= to);
    if (!bars.length) break;
    let lo = 0, hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const stamp = bars[mid].time;
      if ((barStart ? barStart(stamp) : stamp) < target) lo = mid + 1;
      else hi = mid;
    }
    prior += lo;
    pages.push(bars);
    total += bars.length;
    if (total > 1_000_000) throw Error('Too many candles. Choose a more recent date.');
    to = bars[0].time - 1;
  }
  const series = pages.reverse().flat().slice(Math.max(0, prior - 3000));
  const firstStart = series.length ? (barStart ? barStart(series[0].time) : series[0].time) : Infinity;
  if (!series.length || firstStart > target) throw Error('No history at the selected time.');
  return { series, partial: prior < 3000 };
}
