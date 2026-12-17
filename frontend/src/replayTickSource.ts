import { timeframeToMs, type OHLCV, type ReplayTick } from '@luxalgo/vela';
import { api, jsonFetch } from './api';
import { brokerOffsetAt } from './replayBrokerSpecs';
function createSeededRandom(seed: number): () => number {
  let state = (Math.floor(seed) ^ 0x9e3779b9) >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate a deterministic intrabar price path strictly inside `[bar.low, bar.high]`,
 * opening at `bar.open`, visiting both extremes, and settling on `bar.close`.
 */
export function synthesizeBarTicks(
  bar: Pick<OHLCV, 'time' | 'open' | 'high' | 'low' | 'close' | 'volume'>,
  steps: number,
  includeOpen = true,
): ReplayTick[] {
  const safeSteps = Math.max(1, Math.floor(steps));
  const { open, high, low, close } = bar;

  if (!(high > low) || safeSteps === 1) {
    return [
      {
        ...(includeOpen ? { open } : {}),
        high,
        low,
        price: close,
        ...(bar.volume !== undefined ? { volume: bar.volume } : {}),
      },
    ];
  }

  const rand = createSeededRandom(Math.floor(bar.time / 1000) ^ Math.round(close * 1e5));
  const bullish = close >= open;
  const flipOrder = rand() < 0.25;
  const firstExtreme = bullish ? (flipOrder ? high : low) : flipOrder ? low : high;
  const secondExtreme = firstExtreme === low ? high : low;

  let path: number[];
  if (safeSteps === 2) {
    const mid = Math.abs(firstExtreme - open) > 0 ? firstExtreme : secondExtreme;
    path = [mid, close];
  } else if (safeSteps === 3) {
    path = [firstExtreme, secondExtreme, close];
  } else {
    const i1 = Math.max(1, Math.min(safeSteps - 2, Math.round(safeSteps * (0.18 + rand() * 0.2))));
    const i2 = Math.max(
      i1 + 1,
      Math.min(safeSteps - 1, Math.round(safeSteps * (0.62 + rand() * 0.22))),
    );
    const anchors: Array<{ idx: number; val: number }> = [
      { idx: 0, val: open },
      { idx: i1, val: firstExtreme },
      { idx: i2, val: secondExtreme },
      { idx: safeSteps, val: close },
    ];
    const spread = high - low;
    const pts = new Array<number>(safeSteps + 1);
    pts[0] = open;
    for (let a = 0; a < anchors.length - 1; a += 1) {
      const start = anchors[a];
      const end = anchors[a + 1];
      const span = end.idx - start.idx;
      for (let i = start.idx + 1; i <= end.idx; i += 1) {
        if (i === end.idx) {
          pts[i] = end.val;
        } else {
          const u = (i - start.idx) / span;
          const linear = start.val + (end.val - start.val) * u;
          const jitter = (rand() - 0.5) * 2 * Math.sin(Math.PI * u) * spread * 0.16;
          pts[i] = Math.min(high, Math.max(low, linear + jitter));
        }
      }
    }
    path = pts.slice(1);
  }

  const volEach = bar.volume !== undefined ? bar.volume / path.length : undefined;
  return path.map((price, idx) => ({
    ...(idx === 0 && includeOpen ? { open } : {}),
    price,
    ...(volEach !== undefined ? { volume: volEach } : {}),
  }));
}


const MINUTE = 60_000;
export interface ReplayPoint {
  time: number;
  price: number;
  // MT5 can record several quotes with the same timestamp.
  ordinal: number;
}
export type TimedTick = ReplayPoint & ReplayTick & { estimated?: boolean };

export interface ReplayPageOptions {
  fast?: boolean;
}

export function candleWindow(time: number, tf: string) {
  const duration = timeframeToMs(tf);
  const date = new Date(time);
  const monthMatch = /^(\d*)M$/.exec(tf);
  const next = monthMatch
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + Number(monthMatch[1] || 1), 1)
    : time + duration;
  // MT5 intraday bars are UTC instants. Daily and larger bars carry server date labels.
  const utc = (t: number) => duration >= 86400000 ? t - brokerOffsetAt(t) : t;
  return { start: utc(time), end: utc(next) };
}

export function findReplayBar(bars: OHLCV[], tf: string, time: number) {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candleWindow(bars[mid].time, tf).start <= time) lo = mid + 1;
    else hi = mid;
  }
  return bars[lo - 1];
}

function lowerBound(bars: OHLCV[], time: number) {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Build the first visible tick from completed minutes and ONLY the observed
// part of the current minute. Never use a parent candle's final high or low.
export function foldReplayPrefix(open: number, minutes: OHLCV[], ticks: TimedTick[], point: ReplayPoint): TimedTick {
  let high = Math.max(open, point.price), low = Math.min(open, point.price), volume = 0;
  for (const bar of minutes) {
    if (bar.time + MINUTE > point.time) break;
    high = Math.max(high, bar.high);
    low = Math.min(low, bar.low);
    volume += bar.volume ?? 0;
  }
  for (const tick of ticks) {
    if (tick.time > point.time || (tick.time === point.time && tick.ordinal > point.ordinal)) break;
    high = Math.max(high, tick.price);
    low = Math.min(low, tick.price);
    volume += tick.volume ?? 1;
  }
  return { ...point, open, high, low, volume };
}

export function createReplayFeed(getSeries: (symbol: string, tf: string) => OHLCV[] | undefined) {
  let cached: { symbol: string; start: number; end: number; ticks: TimedTick[] } | undefined;
  let minCached: { symbol: string; start: number; end: number; bars: OHLCV[] } | undefined;

  async function loadRangeBars(symbol: string, tf: string, stepMs: number, start: number, end: number, signal: AbortSignal) {
    if (end <= start) return [];
    const known = getSeries(symbol, tf);
    if (known?.length && known[0].time <= start && known[known.length - 1].time >= end - stepMs) {
      return known.slice(lowerBound(known, start), lowerBound(known, end));
    }
    if (tf === '1m' && minCached?.symbol === symbol && minCached.start <= start && minCached.end >= end) {
      return minCached.bars.slice(lowerBound(minCached.bars, start), lowerBound(minCached.bars, end));
    }
    const prefetchEnd = tf === '1m' && end - start <= 3_600_000
      ? Math.max(end, Math.min(Date.now() + MINUTE, start + 3_600_000))
      : end;
    const collected: OHLCV[] = [];
    let to = prefetchEnd - 1;
    let reachedGenesis = false;
    while (to >= start) {
      signal.throwIfAborted();
      const count = Math.min(50000, Math.ceil((to + 1 - start) / stepMs) + 4);
      const response = await api.getBars(symbol, tf, count, to, signal);
      signal.throwIfAborted();
      const pageBars = response.bars.filter(b => b.time >= start && b.time <= to);
      if (!pageBars.length) {
        reachedGenesis = true;
        break;
      }
      collected.unshift(...pageBars);
      if (pageBars[0].time <= start || response.bars.length < count) {
        if (response.bars.length < count) reachedGenesis = true;
        break;
      }
      to = pageBars[0].time - 1;
    }
    if (tf === '1m' && collected.length > 0) {
      minCached = {
        symbol,
        start: reachedGenesis ? Math.min(start, collected[0].time) : collected[0].time,
        end: prefetchEnd,
        bars: collected,
      };
    }
    return collected.filter(b => b.time >= start && b.time < end);
  }

  async function minutes(symbol: string, start: number, end: number, signal: AbortSignal) {
    return loadRangeBars(symbol, '1m', MINUTE, start, end, signal);
  }

  async function quotes(symbol: string, start: number, end: number, signal: AbortSignal) {
    let rawTicks: TimedTick[];
    if (cached?.symbol === symbol && cached.start <= start && cached.end >= end) {
      rawTicks = cached.ticks.filter(t => t.time >= start && t.time < end);
    } else {
      const fetchEnd = Math.max(end, start + 3_600_000);
      const params = new URLSearchParams({ symbol, from_ms: String(start), to_ms: String(fetchEnd) });
      const rows = await jsonFetch<[number,number][]>('/api/replay/ticks?' + params, { signal })
        .catch(() => []);
      signal.throwIfAborted();
      const all: TimedTick[] = [];
      for (const [time, price] of Array.isArray(rows) ? rows : []) {
        const last = all[all.length - 1];
        all.push({ time, price, volume: 1, ordinal: last?.time === time ? last.ordinal + 1 : 0 });
      }
      cached = { symbol, start, end: fetchEnd, ticks: all };
      rawTicks = all.filter(t => t.time >= start && t.time < end);
    }
    // Older terminals may only have historical minute bars. Use the same
    // deterministic minute path on every timeframe in that case.
    if (!rawTicks.length) {
      const ticks: TimedTick[] = [];
      const minStart = Math.floor(start / MINUTE) * MINUTE;
      for (const bar of await minutes(symbol, minStart, end, signal)) {
        const path = [{price: bar.open, volume: 0}, ...synthesizeBarTicks(bar, 6)];
        path.forEach((tick, index) => {
          const time = bar.time + Math.floor(index * MINUTE / path.length);
          if (time >= start && time < end) {
            ticks.push({ ...tick, estimated: true, ordinal: 0, time });
          }
        });
      }
      return ticks;
    }
    return rawTicks;
  }

  async function fastSpanTicks(symbol: string, start: number, end: number, signal: AbortSignal): Promise<TimedTick[]> {
    const span = end - start;
    const subTf = span <= 86_400_000 ? '15m' : span <= 7 * 86_400_000 ? '1h' : '4h';
    const subMs = timeframeToMs(subTf);
    const bars = await loadRangeBars(symbol, subTf, subMs, start, end, signal);
    return bars.map(b => {
      const w = candleWindow(b.time, subTf);
      const time = Math.min(end - 1, Math.max(start, w.end - 1));
      return {
        time,
        price: b.close,
        high: b.high,
        low: b.low,
        volume: b.volume ?? 1,
        ordinal: Infinity,
      };
    });
  }

  return {
    clear() { cached = undefined; minCached = undefined; },
    async page(symbol: string, tf: string, bar: OHLCV, point: ReplayPoint | null, signal: AbortSignal, opts?: ReplayPageOptions) {
      const { start, end } = candleWindow(bar.time, tf);
      let from = Math.max(start, Math.floor((point?.time ?? start) / MINUTE) * MINUTE);
      if (opts?.fast && !point && end - from > 3_600_000) {
        const fastTicks = await fastSpanTicks(symbol, from, end, signal);
        if (fastTicks.length > 0) {
          return { prefix: null, future: fastTicks, until: end, end, estimated: false };
        }
      }
      let until = Math.min(end, from + 3600000);
      let ticks = await quotes(symbol, from, until, signal);
      let future = point ? ticks.filter(t => t.time > point.time ||
        (t.time === point.time && t.ordinal > point.ordinal)) : ticks;
      if (opts?.fast && point && end - until > 3_600_000 && !future.length) {
        const fastTicks = await fastSpanTicks(symbol, until, end, signal);
        if (fastTicks.length > 0) {
          const earlier = await minutes(symbol, start, until, signal);
          const observed = !Number.isFinite(point.price)
            ? { ...point, price: ticks.filter(t => t.time <= point.time).pop()?.price ??
                earlier[earlier.length - 1]?.close ?? bar.open }
            : point;
          const prefix = foldReplayPrefix(bar.open, earlier, ticks, observed);
          signal.throwIfAborted();
          return { prefix, future: fastTicks, until: end, end, estimated: false };
        }
      }
      while (!future.length && until < end) {
        from = until;
        until = Math.min(end, from + 3600000);
        ticks = await quotes(symbol, from, until, signal);
        future = point ? ticks.filter(t => t.time > point.time ||
          (t.time === point.time && t.ordinal > point.ordinal)) : ticks;
      }
      const earlier = point ? await minutes(symbol, start, from, signal) : [];
      const observed = point && !Number.isFinite(point.price)
        ? { ...point, price: ticks.filter(t => t.time <= point.time).pop()?.price ??
            earlier[earlier.length - 1]?.close ?? bar.open }
        : point;
      const prefix = observed ? foldReplayPrefix(bar.open, earlier, ticks, observed) : null;
      signal.throwIfAborted();
      return { prefix, future, until, end, estimated: ticks.some(t => t.estimated) };
    },
  };
}
