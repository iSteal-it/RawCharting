import type { BrokerSymbolSpec, JournalEntry, JournalEntrySavePayload } from './api';

export type PipOverrides = Record<string, number>;
export const pipDefaults = {
  Forex: 0.0001, 'JPY pairs': 0.01, Gold: 0.1, Silver: 0.01, Bitcoin: 10, Ethereum: 1,
  Nasdaq: 1, 'US 30': 1, 'US 500': 1, 'WTI oil': 0.01, 'Brent oil': 0.01,
};
type Rule = keyof typeof pipDefaults;
const aliases = new Map<string, Rule>();
function alias(key: Rule, names: string) {
  for (const name of names.split(' ')) aliases.set(name, key);
}
alias('Gold', 'XAUUSD GOLD GOLDUSD');
alias('Silver', 'XAGUSD SILVER SILVERUSD');
alias('Bitcoin', 'BTCUSD XBTUSD BTCUSDT');
alias('Ethereum', 'ETHUSD ETHUSDT');
alias('Nasdaq', 'NAS NAS100 NASDAQ100 US100 USTEC USTECH100 USDTECH100 USNAS100');
alias('US 30', 'US30 DJ30 WS30 DJIA');
alias('US 500', 'US500 SP500 SPX500 SPX');
alias('WTI oil', 'USOIL XTIUSD WTI WTIUSD');
alias('Brent oil', 'UKOIL XBRUSD BRENT BRENTUSD');

const currencies = new Set(('USD EUR GBP CHF AUD NZD CAD JPY SGD HKD NOK SEK DKK ZAR MXN TRY CNH CNY PLN CZK').split(' '));
function fx(key: string): Rule | undefined {
  if (key.length !== 6 || !currencies.has(key.slice(0, 3)) || !currencies.has(key.slice(3))) return;
  return key.endsWith('JPY') ? 'JPY pairs' : 'Forex';
}

// Keep the exact broker symbol on the trade. Only the lookup key is normalized.
export function identifyPipRule(symbol: string, spec?: BrokerSymbolSpec): Rule | undefined {
  const raw = symbol.trim();
  const key = raw.replace(/^rawcharting:/i, '')
    .replace(/(?:[._-](?:pro|raw|std|ecn|var|fix|zero|mini|micro|cent|cash|spot|[rabceimsx])|[#+])$/i, '')
    .replace(/(?<=[A-Z0-9]{5})[mc]$/, '').toUpperCase();
  const known = aliases.get(key) ?? fx(key);
  if (known) return known;
  // Only use metadata returned with this terminal's history for this exact instrument.
  if (!spec || spec.symbol !== raw) return;
  const pair = ((spec.currency_base || '') + (spec.currency_profit || '')).toUpperCase();
  const path = spec.path || '';
  if (/forex|\bfx\b/i.test(path)) return fx(pair);
  if (/metal|gold|silver|crypto/i.test(path)) return aliases.get(pair);
  if (/indic|index/i.test(path)) {
    const description = spec.description || '';
    if (/\b(?:nasdaq|us tech)[ -]?100\b/i.test(description)) return 'Nasdaq';
    if (/\b(?:S&P|US)[ -]?500\b/i.test(description)) return 'US 500';
    if (/\b(?:Dow Jones|US)[ -]?30\b/i.test(description)) return 'US 30';
  }
}

export function pipRule(symbol: string, overrides: PipOverrides = {}, hint?: string | null) {
  const exact = (symbol || '').trim();
  if (!exact) return null;
  const key = identifyPipRule(exact) ?? (hint && Object.hasOwn(pipDefaults, hint) ? hint as Rule : undefined);
  const individual = overrides['symbol:' + exact];
  const size = individual ?? (key ? overrides[key] ?? pipDefaults[key] : null);
  if (!size || !Number.isFinite(size) || size <= 0) return null;
  const group = individual ? exact + ' (custom)' : key === 'JPY pairs' ? 'Forex' : key!;
  return { group, size, key };
}

export function pricePips(side: string, entry: number | null, exit: number | null, size?: number | null): number | null {
  if (!size || size <= 0 || !Number.isFinite(size) || entry == null || exit == null ||
      (side !== 'BUY' && side !== 'SELL')) return null;
  const move = ((exit - entry) * (side === 'SELL' ? -1 : 1)) / size;
  if (!Number.isFinite(move)) return null;
  // Correct binary cancellation at half-centipip boundaries.
  const error = Math.min(1e-7, Number.EPSILON * (Math.abs(exit) + Math.abs(entry)) / size);
  return Math.sign(move) * Math.round((Math.abs(move) + error) * 100) / 100;
}

type Trade = Pick<JournalEntrySavePayload, 'symbol' | 'side' | 'entry_price' | 'exit_price' | 'pip_rule' | 'pips' | 'pip_manual'>;
export function pipValues(e: Trade, overrides?: PipOverrides) {
  const rule = pipRule(e.symbol, overrides, e.pip_rule);
  const pips = e.pip_manual && Number.isFinite(e.pips) ? e.pips! :
    pricePips(e.side, e.entry_price, e.exit_price, rule?.size);
  return { pips, pip_group: rule?.group ?? null, pip_size: rule?.size ?? null };
}

export interface PipStats {
  name: string;
  count: number;
  net: number;
  average: number;
  avgWin: number | null;
  avgLoss: number | null;
  best: number;
  worst: number;
  drawdown: number;
  curve: number[];
}

export function pipStats(chronological: JournalEntry[]): PipStats[] {
  const groups = new Map<string, number[]>();
  for (const e of chronological) {
    const { pips, pip_group } = tradePips(e);
    if (pips == null || !pip_group) continue;
    if (!groups.has(pip_group)) groups.set(pip_group, []);
    groups.get(pip_group)!.push(pips);
  }
  const round = (n: number) => Number(n.toFixed(2));
  return [...groups].map(([name, values]) => {
    let net = 0, peak = 0, drawdown = 0, wins = 0, losses = 0, positive = 0, negative = 0;
    let best = values[0], worst = best;
    const curve = [0];
    for (const p of values) {
      net = round(net + p);
      curve.push(net);
      peak = Math.max(peak, net);
      drawdown = Math.max(drawdown, peak - net);
      best = Math.max(best, p);
      worst = Math.min(worst, p);
      if (p > 0) { wins++; positive += p; }
      if (p < 0) { losses++; negative += p; }
    }
    return { name, count: values.length, net, average: round(net / values.length),
      avgWin: wins ? round(positive / wins) : null, avgLoss: losses ? round(negative / losses) : null,
      best, worst, drawdown: round(drawdown), curve };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function tradePips(e: JournalEntry) {
  return e.pip_group === undefined ? pipValues(e) : { pips: e.pips ?? null, pip_group: e.pip_group };
}
