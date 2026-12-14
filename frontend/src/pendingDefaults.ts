type Quote = { bid: number | null; ask: number | null; tickSize?: number; stopDistance?: number };

export function pendingPrices(kind: string, quote: Quote, entry?: number, limit?: number) {
  const {bid, ask, tickSize: tick, stopDistance = 0} = quote;
  if (!kind.includes('_') || !bid || !ask || bid <= 0 || ask < bid || !tick || tick <= 0) return;
  const buy = kind.startsWith('BUY');
  const direction = buy ? 1 : -1;
  const ref = buy ? ask : bid;
  const above = buy === kind.includes('STOP');
  // Work in ticks so non-decimal increments such as 0.25 are respected.
  const gap = Math.ceil(Math.max(ref * 0.0005, 2 * (ask - bid), stopDistance + tick, 2 * tick) / tick - 1e-8);
  const trigger = above ? Math.ceil(ref / tick - 1e-8) + gap : Math.floor(ref / tick + 1e-8) - gap;
  const price = entry === undefined ? trigger : Math.round(entry / tick);
  const stopLimit = kind.endsWith('_STOP_LIMIT');
  const fill = stopLimit ? (limit === undefined ? price - direction * gap : Math.round(limit / tick)) : price;
  const value = (ticks: number) => ticks > 0 ? Number((ticks * tick).toPrecision(14)) : undefined;
  return {
    price: value(price), limit: stopLimit ? value(fill) : undefined,
    sl: value(fill - direction * gap), tp: value(fill + direction * 2 * gap),
  };
}
