import type { OHLCV, ReplayTick, Vela } from '@luxalgo/vela';
import { api } from './api';
import { candleWindow, createReplayFeed, findReplayBar, type ReplayPoint, type TimedTick } from './replayTickSource';

export type ReplayQuote = { time: number; price: number };
type CoalescedTick = TimedTick & { rawTicks?: ReplayQuote[] };

interface ReplayDeps {
  chart: Vela;
  market: () => { symbol: string; tf: string };
  series: (symbol: string, tf: string) => OHLCV[] | undefined;
  lookup: (symbol: string, tf: string, time: number) => OHLCV | null;
  interval: () => number;
  hasActiveTrades: () => boolean;
  changed: () => void;
  warn: (message: string) => void;
}

export function maxUpdatesForInterval(intervalMs: number): number {
  if (intervalMs <= 12) return 3;
  if (intervalMs <= 25) return 8;
  if (intervalMs <= 60) return 20;
  if (intervalMs <= 120) return 30;
  return 60;
}

export function coalesceReplayTicks(ticks: readonly TimedTick[], maxUpdates: number): CoalescedTick[] {
  const n = ticks.length;
  if (n <= maxUpdates || maxUpdates <= 0) return ticks.slice();
  const out: CoalescedTick[] = [];
  for (let k = 0; k < maxUpdates; k += 1) {
    const startIdx = Math.floor((k * n) / maxUpdates);
    const endIdx = Math.floor(((k + 1) * n) / maxUpdates);
    if (endIdx <= startIdx) continue;
    let hi = -Infinity;
    let lo = Infinity;
    let vol = 0;
    for (let i = startIdx; i < endIdx; i += 1) {
      const t = ticks[i];
      const tHi = t.high ?? t.price;
      const tLo = t.low ?? t.price;
      if (tHi > hi) hi = tHi;
      if (tLo < lo) lo = tLo;
      vol += t.volume ?? 1;
    }
    const last = ticks[endIdx - 1];
    const count = endIdx - startIdx;
    out.push({
      ...last,
      high: hi,
      low: lo,
      volume: vol,
      ...(count > 1 ? { rawTicks: ticks.slice(startIdx, endIdx) } : {}),
    });
  }
  return out;
}

// The chart cursor is a bar label, never the replay clock. Step Vela explicitly
// so a page of ticks can end without prematurely closing a weekly/monthly bar.
export function createReplayClock(deps: ReplayDeps) {
  const { chart } = deps;
  const feed = createReplayFeed(deps.series);
  type Page = Omit<Awaited<ReturnType<typeof feed.page>>, 'future'> & {
    bar: OHLCV;
    index: number;
    future: CoalescedTick[];
    maxUpdates: number;
    needsRepace: boolean;
  };
  let page: Page | null = null;
  let point: ReplayPoint | null = null;
  let stepQuotes: ReplayQuote[] | null = null;
  let playing = false;
  let timer = 0;
  let rafId = 0;
  let anchorTime = 0;
  let stepsDone = 0;
  let overrideSpeedMs: number | undefined;
  let loading = new AbortController();
  let restoring = false;

  const currentInterval = () => overrideSpeedMs && overrideSpeedMs > 0 ? overrideSpeedMs : deps.interval();

  function clearScheduled() {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function pause() {
    playing = false;
    overrideSpeedMs = undefined;
    clearScheduled();
    loading.abort();
    loading = new AbortController();
    if (chart.replay.state.playing) chart.replay.pause();
  }

  function reset() {
    pause();
    point = page = stepQuotes = null;
    feed.clear();
    if (!chart.replay.state.active) chart.replay.setTicks(null);
  }

  function closed(time: number, knownBar?: OHLCV | null) {
    const { symbol, tf } = deps.market();
    const bar = knownBar?.time === time ? knownBar : deps.lookup(symbol, tf, time);
    point = bar?.time === time ? { time: candleWindow(time, tf).end - 1, price: bar.close, ordinal: Infinity } : null;
    stepQuotes = null;
    page = null;
  }

  async function prepare(bar: OHLCV, at: ReplayPoint | null, signal: AbortSignal, forPlayback = false) {
    const { symbol, tf } = deps.market();
    const intervalMs = currentInterval();
    const maxUpdates = maxUpdatesForInterval(intervalMs);
    // A span of candle closes is enough for navigation, but can miss an SL/TP
    // between closes. Always give the simulator the underlying quote sequence.
    const fast = forPlayback && intervalMs <= 25 && !deps.hasActiveTrades();
    let data = await feed.page(symbol, tf, bar, at, signal, { fast });
    if (data.aggregated && deps.hasActiveTrades()) {
      data = await feed.page(symbol, tf, bar, at, signal);
    }
    signal.throwIfAborted();
    if (at && at.ordinal === -1 && !data.future.length && data.until >= data.end) {
      page = null;
      return false;
    }
    const future = forPlayback || intervalMs <= 25 ? coalesceReplayTicks(data.future, maxUpdates) : data.future;
    restoring = true;
    try {
      if (at || chart.replay.state.nextTime !== bar.time) {
        await chart.replay.start({ from: bar.time - 1 });
        signal.throwIfAborted();
      }
      if (chart.replay.state.nextTime !== bar.time) throw Error('Replay requires an earlier candle.');
      // Vela settles a bar on the last update. Reserve it for the actual
      // boundary, even if the final quote arrived well before the close.
      const ticks: ReplayTick[] = [...(data.prefix ? [data.prefix] : []), ...future, { price: bar.close }];
      if (!data.prefix && ticks.length > 0 && ticks[0].open === undefined) {
        ticks[0] = { ...ticks[0], open: bar.open };
      }
      chart.replay.setTicks(b => b.time === bar.time ? ticks : []);
      page = { ...data, future, bar, index: 0, maxUpdates, needsRepace: false };
      if (data.prefix) {
        point = data.prefix;
        stepQuotes = null;
        chart.replay.stepUpdate();
      }
      return true;
    } finally {
      restoring = false;
    }
  }

  async function seek(at: ReplayPoint, bars: OHLCV[]) {
    pause();
    const signal = loading.signal;
    const { tf } = deps.market();
    const bar = findReplayBar(bars, tf, at.time);
    if (!bar) throw Error('No candle available for the replay time.');
    const window = candleWindow(bar.time, tf);
    if (at.time >= window.end - 1) {
      restoring = true;
      try {
        await chart.replay.start({ from: bar.time });
        signal.throwIfAborted();
        page = null;
        stepQuotes = null;
        point = at;
      } finally {
        restoring = false;
      }
    } else {
      await prepare(bar, at, signal, false);
    }
    deps.changed();
  }

  async function advance(signal: AbortSignal): Promise<boolean> {
    if (page && point && (page.needsRepace || (page.aggregated && deps.hasActiveTrades()))) {
      const targetBar = page.bar;
      await prepare(targetBar, point, signal, true);
      signal.throwIfAborted();
    }
    if (!page) {
      const next = chart.replay.state.nextTime;
      if (next == null) {
        pause();
        return false;
      }
      const { symbol, tf } = deps.market();
      let bar = deps.lookup(symbol, tf, next);
      if (bar?.time !== next) bar = (await api.getBars(symbol, tf, 2, next, signal)).bars.find(b => b.time === next) ?? null;
      if (!bar) throw Error('No price history for the next replay candle.');
      await prepare(bar, null, signal, true);
    }
    signal.throwIfAborted();
    let current = page;
    if (!current) return false;
    let tick = current.future[current.index++];
    if (!tick && current.until < current.end) {
      const price = point?.price ?? current.bar.open;
      const prepared = await prepare(current.bar, { time: current.until, price, ordinal: -1 }, signal, true);
      signal.throwIfAborted();
      if (!prepared) {
        page = null;
        stepQuotes = null;
        chart.replay.step();
        return chart.replay.state.active;
      }
      current = page;
      if (!current) return false;
      tick = current.future[current.index++];
    }
    if (tick) {
      point = tick;
      stepQuotes = tick.rawTicks ?? null;
      chart.replay.stepUpdate();
      stepQuotes = null;
    } else {
      page = null;
      stepQuotes = null;
      chart.replay.step();
    }
    return playing && chart.replay.state.active;
  }

  function scheduleNext(signal: AbortSignal) {
    if (!playing || signal.aborted) return;
    const intervalMs = currentInterval();
    if (intervalMs < 40 && typeof window.requestAnimationFrame === 'function' && !document.hidden) {
      rafId = window.requestAnimationFrame(() => void runBeat(signal));
    } else {
      const targetAt = anchorTime + (stepsDone + 1) * intervalMs;
      const delay = Math.max(0, targetAt - performance.now());
      timer = window.setTimeout(() => void runBeat(signal), delay);
    }
  }

  const runBeat = async (signal: AbortSignal) => {
    timer = 0;
    rafId = 0;
    if (!playing || signal.aborted) return;
    try {
      const intervalMs = currentInterval();
      const now = performance.now();
      const dueTotal = Math.floor((now - anchorTime) / intervalMs);
      let pending = dueTotal - stepsDone;
      if (pending <= 0) {
        if (intervalMs >= 40 || typeof window.requestAnimationFrame !== 'function' || document.hidden) {
          pending = 1;
        } else {
          scheduleNext(signal);
          return;
        }
      }
      if (pending > 8) {
        anchorTime = now - 8 * intervalMs;
        stepsDone = 0;
        pending = 8;
      }
      while (pending-- > 0 && playing && !signal.aborted) {
        const cont = await advance(signal);
        if (!cont || !playing || signal.aborted) break;
        stepsDone += 1;
      }
      if (!signal.aborted && playing) scheduleNext(signal);
    } catch (err) {
      if (signal.aborted) return;
      pause();
      deps.warn(err instanceof Error ? err.message : 'Could not load replay ticks.');
      deps.changed();
    }
  };

  function play(speedMs?: number) {
    if (!chart.replay.state.active) return;
    pause();
    playing = true;
    overrideSpeedMs = speedMs;
    anchorTime = performance.now();
    stepsDone = 0;
    const nextMax = maxUpdatesForInterval(currentInterval());
    if (page && page.maxUpdates !== nextMax) {
      page.needsRepace = true;
    }
    const signal = loading.signal;
    scheduleNext(signal);
    deps.changed();
  }

  function repace() {
    if (!playing) return;
    anchorTime = performance.now();
    stepsDone = 0;
    const nextMax = maxUpdatesForInterval(currentInterval());
    if (page && page.maxUpdates !== nextMax) {
      page.needsRepace = true;
    }
    if (timer || rafId) {
      clearScheduled();
      scheduleNext(loading.signal);
    }
  }

  return { pause, play, repace, reset, seek, closed,
    get point() { return point; },
    get stepQuotes() { return stepQuotes; },
    get playing() { return playing; },
    get restoring() { return restoring; },
    get estimated() { return page?.estimated ?? false; },
  };
}
