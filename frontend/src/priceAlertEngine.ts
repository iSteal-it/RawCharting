export const modes = {
  once: 'Touch · Ring once',
  repeat: 'Touch · Ring until stopped',
  above: 'Ring while above',
  below: 'Ring while below',
};
export interface PriceAlert {
  symbol: string;
  level: number;
  mode: keyof typeof modes;
  state: 'Active' | 'Paused' | 'Triggered';
}

export function validAlert(a: PriceAlert) {
  return a && typeof a.symbol === 'string' && a.symbol.length > 0 &&
    Number.isFinite(a.level) && a.level > 0 && Object.hasOwn(modes, a.mode) &&
    ['Active', 'Paused', 'Triggered'].includes(a.state);
}

export class AlertEngine {
  private levels = new Map<string, PriceAlert[]>();
  private last = new Map<string, number>();
  readonly ringing = new Set<PriceAlert>();

  activeLevels(symbol: string): readonly PriceAlert[] {
    return this.levels.get(symbol) ?? [];
  }

  index(alerts: PriceAlert[]) {
    this.levels.clear();
    const active = new Set(alerts.filter(a => a.state === 'Active'));
    for (const a of this.ringing) if (!active.has(a)) this.ringing.delete(a);
    for (const a of active) {
      let list = this.levels.get(a.symbol);
      if (!list) this.levels.set(a.symbol, list = []);
      list.push(a);
    }
    for (const list of this.levels.values()) list.sort((a,b) => a.level - b.level);
    for (const symbol of this.last.keys()) if (!this.levels.has(symbol)) this.last.delete(symbol);
    return [...this.levels.keys()].sort();
  }

  // A new alert needs an initial check even if this symbol hasn't moved.
  arm(a: PriceAlert, current?: number) {
    if (!this.last.has(a.symbol) && current && current > 0) this.last.set(a.symbol, current);
    const price = this.last.get(a.symbol);
    // Arming establishes a baseline. There is no prior move to cross the level.
    return price !== undefined && this.evaluate(a, price);
  }

  private evaluate(a: PriceAlert, price: number, previous?: number) {
    if (a.state !== 'Active') return false;
    const before = this.ringing.has(a);
    if (a.mode === 'above' || a.mode === 'below') {
      const match = a.mode === 'above' ? price > a.level : price < a.level;
      if (match) this.ringing.add(a);
      else this.ringing.delete(a);
      return before !== match;
    }
    const crossed = previous !== undefined && (
      (previous < a.level && price > a.level) ||
      (previous > a.level && price < a.level)
    );
    if (before || (price !== a.level && !crossed)) return false;
    if (a.mode === 'once') a.state = 'Triggered';
    else this.ringing.add(a);
    return true;
  }

  tick(symbol: string, price: number, changed: (a: PriceAlert) => void) {
    const list = this.levels.get(symbol);
    const previous = this.last.get(symbol);
    if (!list || !Number.isFinite(price) || price <= 0 || price === previous) return;
    this.last.set(symbol, price);
    // After the first quote only levels between the two prices can change.
    let lo = 0, hi = list.length;
    const min = previous === undefined ? -Infinity : Math.min(previous, price);
    const max = previous === undefined ? Infinity : Math.max(previous, price);
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].level < min) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < list.length && list[lo].level <= max; lo++) {
      if (this.evaluate(list[lo], price, previous)) changed(list[lo]);
    }
  }
}
