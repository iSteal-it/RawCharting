import type { JournalEntry, JournalOutcome, JournalSide } from './api';

export interface SetupIdentity {
  id: string;
  symbol: string;
  side: JournalSide;
  setup?: number | null;
  open_time?: number | null;
  close_time?: number | null;
  traded_at?: number | null;
  created_at?: number | null;
  source_trade_id?: string;
}

export interface SetupPipInfo {
  pips: number | null;
  pip_group: string | null;
}

export interface SetupUnitResult {
  /** Closed entries collapsed into Setup units (singletons kept as-is). */
  closed: JournalEntry[];
  /** Count of open units (a setup with any open leg counts as 1 open unit). */
  openCount: number;
  /** Count of planned units. */
  plannedCount: number;
  /** Total units (closed + open + planned). */
  totalEntries: number;
  /** Map from synthetic/representative unit entry id -> all underlying entries in that unit. */
  legsByUnitId: Map<string, JournalEntry[]>;
  /** All entries (closed units + representative open/planned entries) for journaled-rate etc. */
  unitEntries: JournalEntry[];
}

const CLOSED_OUTCOMES = new Set<JournalOutcome>(['win', 'loss', 'breakeven']);

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  const r = Math.sign(val) * Math.round((Math.abs(val) + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : r;
}

export function normalizeSetupSymbol(symbol: string | null | undefined): string {
  return String(symbol || '').trim().toUpperCase();
}

export function cleanSetupNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null;
  return n;
}

export function parseSetupInput(raw: string): { value: number | null; valid: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, valid: true };
  if (!/^\d+$/.test(trimmed)) return { value: null, valid: false };
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 0) return { value: null, valid: false };
  return { value: n, valid: true };
}

function compareStableKeys(aKey: string, bKey: string): number {
  const ma = aKey.match(/^mt5:(?:deal|pos|bal)-(\d+)$/i);
  const mb = bKey.match(/^mt5:(?:deal|pos|bal)-(\d+)$/i);
  if (ma && mb) {
    const diff = Number(ma[1]) - Number(mb[1]);
    if (diff !== 0) return diff;
  }
  return aKey.localeCompare(bKey, undefined, { numeric: true, sensitivity: 'base' });
}

export function sortEntriesForSetupOrder<T extends SetupIdentity>(entries: ReadonlyArray<T>): T[] {
  return [...entries].sort((a, b) => {
    const aStart = Number(a.open_time || a.traded_at || a.created_at || 0);
    const bStart = Number(b.open_time || b.traded_at || b.created_at || 0);
    if (aStart !== bStart) return aStart - bStart;
    const aTrade = Number(a.traded_at || a.created_at || 0);
    const bTrade = Number(b.traded_at || b.created_at || 0);
    if (aTrade !== bTrade) return aTrade - bTrade;
    const keyCmp = compareStableKeys((a.source_trade_id || '').trim() || a.id, (b.source_trade_id || '').trim() || b.id);
    if (keyCmp !== 0) return keyCmp;
    return a.id.localeCompare(b.id);
  });
}

function setupGroupKey(entry: Pick<SetupIdentity, 'id' | 'symbol' | 'side' | 'setup'>): string {
  const num = cleanSetupNumber(entry.setup);
  const sym = normalizeSetupSymbol(entry.symbol);
  if (num !== null && sym && (entry.side === 'BUY' || entry.side === 'SELL')) {
    return `setup:${num}|${sym}|${entry.side}`;
  }
  return `single:${entry.id}`;
}

export function validateSetupAssignment(
  setup: number | null | undefined,
  candidate: Pick<SetupIdentity, 'id' | 'symbol' | 'side'>,
  entries: ReadonlyArray<SetupIdentity>,
): { ok: true } | { ok: false; message: string } {
  if (setup === null || setup === undefined) return { ok: true };
  if (typeof setup !== 'number' || !Number.isInteger(setup) || setup < 0) {
    return { ok: false, message: 'Setup must be a non-negative whole number (0, 1, 2, ...).' };
  }
  const candSym = normalizeSetupSymbol(candidate.symbol);
  const candSide = candidate.side;
  for (const other of entries) {
    if (other.id === candidate.id) continue;
    if (cleanSetupNumber(other.setup) !== setup) continue;
    const otherSym = normalizeSetupSymbol(other.symbol);
    if (!candSym || !candSide) {
      return {
        ok: false,
        message: `Set Symbol and Direction before sharing Setup ${setup}.`,
      };
    }
    if (!otherSym || !other.side || otherSym !== candSym || other.side !== candSide) {
      const otherLabel = [other.symbol.trim() || 'Unknown', other.side || '—'].join(' ');
      return {
        ok: false,
        message: `Setup ${setup} belongs to ${otherLabel}. Only trades on the same pair and direction can share a Setup.`,
      };
    }
  }
  return { ok: true };
}

export interface SetupCascadeUpdate {
  id: string;
  setup: number;
}

export type SetupCascadePlan =
  | { ok: true; updates: SetupCascadeUpdate[] }
  | { ok: false; message: string };

/**
 * Validate assigning `newSetup` to `candidate` and plan any cascading renumbering
 * for chronologically later entries:
 * - Moving down (e.g. 4 -> 3) shifts later setups down (5,6,7,8 -> 4,5,6,7).
 * - Splitting back out to `prev + 1` (e.g. 3 -> 4) shifts later setups up (4,5,6,7 -> 5,6,7,8).
 * - Later entries sharing the same number stay grouped together.
 * - Later entries explicitly linked to an earlier setup (before `candidate`) stay attached to it.
 */
export function planSetupCascade(
  entries: ReadonlyArray<SetupIdentity>,
  candidate: Pick<SetupIdentity, 'id' | 'symbol' | 'side' | 'open_time' | 'close_time' | 'traded_at' | 'created_at' | 'source_trade_id'>,
  newSetup: number | null | undefined,
): SetupCascadePlan {
  if (newSetup === null || newSetup === undefined) {
    return { ok: true, updates: [] };
  }
  if (typeof newSetup !== 'number' || !Number.isInteger(newSetup) || newSetup < 0) {
    return { ok: false, message: 'Setup must be a non-negative whole number (0, 1, 2, ...).' };
  }

  const prevRecord = entries.find((e) => e.id === candidate.id);
  const oldSetup = cleanSetupNumber(prevRecord?.setup);

  if (oldSetup === newSetup) {
    const check = validateSetupAssignment(newSetup, candidate, entries);
    return check.ok ? { ok: true, updates: [] } : check;
  }

  const candSym = normalizeSetupSymbol(candidate.symbol);
  const candSide = candidate.side;
  const placed: SetupIdentity = {
    id: candidate.id,
    symbol: candidate.symbol,
    side: candidate.side,
    setup: newSetup,
    open_time: candidate.open_time ?? prevRecord?.open_time ?? null,
    close_time: candidate.close_time ?? prevRecord?.close_time ?? null,
    traded_at: candidate.traded_at ?? prevRecord?.traded_at ?? null,
    created_at: candidate.created_at ?? prevRecord?.created_at ?? null,
    source_trade_id: candidate.source_trade_id ?? prevRecord?.source_trade_id,
  };
  const ordered = sortEntriesForSetupOrder([
    ...entries.filter((e) => e.id !== candidate.id),
    placed,
  ]);
  const idx = ordered.findIndex((e) => e.id === candidate.id);

  const ownersBefore = new Map<number, { sym: string; side: string; label: string }>();
  let prevBefore: number | null = null;
  for (let i = 0; i < idx; i += 1) {
    const e = ordered[i];
    const num = cleanSetupNumber(e.setup);
    if (num === null) continue;
    prevBefore = num;
    if (!ownersBefore.has(num)) {
      ownersBefore.set(num, {
        sym: normalizeSetupSymbol(e.symbol),
        side: e.side,
        label: [e.symbol.trim() || 'Unknown', e.side || '—'].join(' '),
      });
    }
  }

  const ownerAtNew = ownersBefore.get(newSetup);
  if (ownerAtNew) {
    if (!candSym || !candSide) {
      return { ok: false, message: `Set Symbol and Direction before sharing Setup ${newSetup}.` };
    }
    if (!ownerAtNew.sym || !ownerAtNew.side || ownerAtNew.sym !== candSym || ownerAtNew.side !== candSide) {
      return {
        ok: false,
        message: `Setup ${newSetup} belongs to ${ownerAtNew.label}. Only trades on the same pair and direction can share a Setup.`,
      };
    }
  }

  const isSplitToNext = prevBefore !== null ? newSetup === prevBefore + 1 : oldSetup !== null && newSetup === 0;
  const shouldCascade = oldSetup !== null && (newSetup < oldSetup || isSplitToNext);

  if (!shouldCascade) {
    const check = validateSetupAssignment(newSetup, candidate, entries);
    return check.ok ? { ok: true, updates: [] } : check;
  }

  const fixedOccupied = new Set<number>(ownersBefore.keys());
  fixedOccupied.add(newSetup);
  let cursor = newSetup + 1;
  const remap = new Map<number, { target: number; sym: string; side: string }>();
  const updates: SetupCascadeUpdate[] = [];

  for (let i = idx + 1; i < ordered.length; i += 1) {
    const e = ordered[i];
    const oldNum = cleanSetupNumber(e.setup);
    if (oldNum === null) continue;
    const sym = normalizeSetupSymbol(e.symbol);
    const side = e.side;

    const earlierOwner = ownersBefore.get(oldNum);
    if (earlierOwner && sym && side && earlierOwner.sym === sym && earlierOwner.side === side) {
      // Keep explicit links to setups defined before the edited trade intact.
      continue;
    }

    const mapped = remap.get(oldNum);
    if (mapped && sym && side && mapped.sym === sym && mapped.side === side) {
      if (mapped.target !== oldNum) {
        updates.push({ id: e.id, setup: mapped.target });
      }
      continue;
    }

    while (fixedOccupied.has(cursor)) {
      cursor += 1;
    }
    const target = cursor;
    cursor += 1;
    fixedOccupied.add(target);
    if (!remap.has(oldNum)) {
      remap.set(oldNum, { target, sym, side });
    }
    if (target !== oldNum) {
      updates.push({ id: e.id, setup: target });
    }
  }

  return { ok: true, updates };
}

/**
 * Default setup number for a new entry:
 * `(previous trade entry's setup) + 1`, skipping any integer already occupied
 * so a new trade never silently collides with or auto-joins an existing setup.
 */
export function getNextSetupNumber(
  entries: ReadonlyArray<SetupIdentity>,
  excludeId?: string,
): number {
  const ordered = sortEntriesForSetupOrder(
    excludeId ? entries.filter((e) => e.id !== excludeId) : entries,
  );
  const occupied = new Set<number>();
  let prevSetup: number | null = null;
  for (const e of ordered) {
    const num = cleanSetupNumber(e.setup);
    if (num === null) continue;
    occupied.add(num);
    prevSetup = num;
  }
  let candidate = prevSetup === null ? 0 : prevSetup + 1;
  while (occupied.has(candidate)) {
    candidate += 1;
  }
  return candidate;
}

/**
 * Assign sequential setup numbers (`0, 1, 2, ...`) chronologically to entries missing one,
 * preserving existing manual assignments and skipping occupied integers.
 */
export function assignMissingSetupNumbers<T extends SetupIdentity>(
  entries: ReadonlyArray<T>,
): Array<{ id: string; setup: number }> {
  const ordered = sortEntriesForSetupOrder(entries);
  const occupied = new Set<number>();
  for (const e of ordered) {
    const num = cleanSetupNumber(e.setup);
    if (num !== null) occupied.add(num);
  }
  const updates: Array<{ id: string; setup: number }> = [];
  let prevSetup: number | null = null;
  for (const e of ordered) {
    const existing = cleanSetupNumber(e.setup);
    if (existing !== null) {
      prevSetup = existing;
      continue;
    }
    let candidate: number = prevSetup === null ? 0 : prevSetup + 1;
    while (occupied.has(candidate)) {
      candidate += 1;
    }
    occupied.add(candidate);
    prevSetup = candidate;
    updates.push({ id: e.id, setup: candidate });
  }
  return updates;
}

function sumNullable(values: ReadonlyArray<number | null | undefined>, decimals = 2): number | null {
  let found = false;
  let total = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      total += v;
      found = true;
    }
  }
  return found ? roundTo(total, decimals) : null;
}

function inferUnitOutcome(pnl: number | null, fallback: JournalOutcome): JournalOutcome {
  if (pnl === null || !Number.isFinite(pnl)) return fallback;
  if (pnl > 0.01) return 'win';
  if (pnl < -0.01) return 'loss';
  return 'breakeven';
}

function computeSetupWeightedPips(
  legs: ReadonlyArray<JournalEntry>,
  getPipInfo: (e: JournalEntry) => SetupPipInfo,
): { pips: number | null; pip_group: string | null } {
  const groups = new Set<string>();
  const valid: Array<{ pips: number; lots: number | null }> = [];
  for (const leg of legs) {
    const info = getPipInfo(leg);
    if (info.pips === null || !Number.isFinite(info.pips) || !info.pip_group) continue;
    groups.add(info.pip_group);
    const lots = typeof leg.lots === 'number' && Number.isFinite(leg.lots) && leg.lots > 0 ? leg.lots : null;
    valid.push({ pips: info.pips, lots });
  }
  if (valid.length === 0 || groups.size !== 1) {
    return { pips: null, pip_group: null };
  }
  const pipGroup = Array.from(groups)[0];
  const allHaveLots = valid.every((v) => v.lots !== null);
  if (allHaveLots) {
    let weighted = 0;
    let totalLots = 0;
    for (const v of valid) {
      weighted += v.pips * v.lots!;
      totalLots += v.lots!;
    }
    if (totalLots > 0) {
      return { pips: roundTo(weighted / totalLots, 2), pip_group: pipGroup };
    }
  }
  const avg = valid.reduce((acc, v) => acc + v.pips, 0) / valid.length;
  return { pips: roundTo(avg, 2), pip_group: pipGroup };
}

function computeSetupRiskWeightedRR(legs: ReadonlyArray<JournalEntry>, netPnl: number | null): number | null {
  const risks: Array<number | null> = legs.map((leg) => {
    const rr = leg.rr;
    if (typeof rr !== 'number' || !Number.isFinite(rr) || Math.abs(rr) <= 1e-9) return null;
    // Prefer gross_profit because realized R:R is computed from price move before commissions/swaps.
    const basis =
      typeof leg.gross_profit === 'number' && Number.isFinite(leg.gross_profit) && Math.abs(leg.gross_profit) > 1e-9
        ? leg.gross_profit
        : leg.pnl;
    if (typeof basis === 'number' && Number.isFinite(basis) && Math.abs(basis) > 1e-9) {
      const r = basis / rr;
      if (Number.isFinite(r) && r > 0) return r;
    }
    return null;
  });

  // Derive risk-per-(stopDistance * lots) from legs with reliable |rr| >= 0.25 first
  // (tiny R values rounded to 2 decimals distort unit risk), falling back to any valid leg.
  const collectUnitRisk = (minAbsRr: number): { sum: number; count: number } => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      const r = risks[i];
      if (r === null || typeof leg.rr !== 'number' || Math.abs(leg.rr) < minAbsRr) continue;
      if (
        typeof leg.entry_price === 'number' &&
        typeof leg.sl_price === 'number' &&
        typeof leg.lots === 'number' &&
        leg.lots > 0
      ) {
        const dist = Math.abs(leg.entry_price - leg.sl_price);
        if (dist > 1e-9) {
          sum += r / (dist * leg.lots);
          count += 1;
        }
      }
    }
    return { sum, count };
  };

  let unit = collectUnitRisk(0.25);
  if (unit.count === 0) unit = collectUnitRisk(0);

  if (unit.count > 0) {
    const unitRisk = unit.sum / unit.count;
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      const hasStop =
        typeof leg.entry_price === 'number' &&
        typeof leg.sl_price === 'number' &&
        typeof leg.lots === 'number' &&
        leg.lots > 0 &&
        Math.abs(leg.entry_price - leg.sl_price) > 1e-9;
      if (!hasStop) continue;
      // Fill missing risk (e.g. BE leg or commission-flipped tiny-R leg) and sharpen tiny-R legs (<0.25R).
      if (risks[i] === null || (typeof leg.rr === 'number' && Math.abs(leg.rr) < 0.25)) {
        risks[i] = Math.abs(leg.entry_price! - leg.sl_price!) * leg.lots! * unitRisk;
      }
    }
  }

  let totalRisk = 0;
  let resolvedRiskCount = 0;
  for (const r of risks) {
    if (r !== null && Number.isFinite(r) && r > 0) {
      totalRisk += r;
      resolvedRiskCount += 1;
    }
  }
  // Never divide all legs' combined P&L by only a subset of legs' risk (e.g. when one leg has no SL).
  if (resolvedRiskCount === legs.length && netPnl !== null && Number.isFinite(netPnl) && totalRisk > 1e-9) {
    return roundTo(netPnl / totalRisk, 2);
  }
  return null;
}

function mergeSetupLegs(
  legs: ReadonlyArray<JournalEntry>,
  getPipInfo: (e: JournalEntry) => SetupPipInfo,
): JournalEntry {
  const ordered = sortEntriesForSetupOrder(legs);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];

  const hasAnyPnl = ordered.some((l) => typeof l.pnl === 'number' && Number.isFinite(l.pnl));
  const netPnl = hasAnyPnl
    ? roundTo(ordered.reduce((acc, l) => acc + (l.pnl ?? 0), 0), 2)
    : null;
  const status = ordered.every((l) => l.status === 'breakeven')
    ? 'breakeven'
    : inferUnitOutcome(netPnl, first.status);

  const openTimes = ordered
    .map((l) => Number(l.open_time || l.traded_at || l.created_at || 0))
    .filter((t) => t > 0);
  const closeTimes = ordered
    .map((l) => Number(l.close_time || l.traded_at || l.created_at || 0))
    .filter((t) => t > 0);
  const earliestOpen = openTimes.length > 0 ? Math.min(...openTimes) : first.open_time ?? null;
  const latestClose = closeTimes.length > 0 ? Math.max(...closeTimes) : last.close_time ?? null;
  const latestTradedAt = Math.max(
    ...ordered.map((l) => Number(l.traded_at || l.close_time || l.created_at || 0)),
    latestClose ?? 0,
  );

  const { pips, pip_group } = computeSetupWeightedPips(ordered, getPipInfo);
  const rr = computeSetupRiskWeightedRR(ordered, netPnl);

  const ratings = ordered.map((l) => l.rating).filter((r) => typeof r === 'number' && r > 0);
  const rating = ratings.length > 0 ? Math.round(ratings.reduce((a, b) => a + b, 0) / ratings.length) : 0;

  const tagSet = new Set<string>();
  for (const l of ordered) {
    for (const t of l.tags || []) {
      const clean = String(t || '').trim();
      if (clean) tagSet.add(clean);
    }
  }

  const customFields: Record<string, string> = {};
  const seenCfLower = new Set<string>();
  for (const l of ordered) {
    for (const [k, v] of Object.entries(l.custom_fields || {})) {
      const cleanVal = String(v ?? '').trim();
      if (!cleanVal) continue;
      const low = k.toLowerCase();
      if (seenCfLower.has(low)) continue;
      seenCfLower.add(low);
      customFields[k] = cleanVal;
    }
  }

  const notedLeg = ordered.find(
    (l) =>
      (l.content_html && !l.content_html.startsWith('<p><strong>Synced from MT5') && l.content_html.trim().length > 0) ||
      (l.content_html && l.content_html.includes('data-snapshot="true"')),
  );

  const setupNum = cleanSetupNumber(first.setup);
  const labelSide = first.side === 'BUY' ? 'Long' : first.side === 'SELL' ? 'Short' : first.side;
  const title =
    setupNum !== null
      ? `Setup ${setupNum} · ${first.symbol} ${labelSide} (${ordered.length} trades)`
      : first.title;

  return {
    ...first,
    title,
    status,
    setup: setupNum,
    lots: sumNullable(ordered.map((l) => l.lots), 4),
    pnl: netPnl,
    rr,
    gross_profit: sumNullable(ordered.map((l) => l.gross_profit), 2),
    commission: sumNullable(ordered.map((l) => l.commission), 2),
    swap: sumNullable(ordered.map((l) => l.swap), 2),
    fee: sumNullable(ordered.map((l) => l.fee), 2),
    pips,
    pip_group,
    pip_manual: pips !== null,
    open_time: earliestOpen,
    close_time: latestClose,
    traded_at: latestTradedAt || first.traded_at,
    timeframe: ordered.find((l) => l.timeframe.trim())?.timeframe ?? '',
    session: ordered.find((l) => l.session.trim())?.session ?? '',
    reason: ordered.find((l) => (l.reason || '').trim())?.reason ?? '',
    emotion: ordered.find((l) => l.emotion.trim())?.emotion ?? '',
    rating,
    tags: Array.from(tagSet),
    custom_fields: customFields,
    content_html: notedLeg?.content_html ?? first.content_html,
    todos_total: ordered.reduce((acc, l) => acc + Number(l.todos_total || 0), 0),
    todos_done: ordered.reduce((acc, l) => acc + Number(l.todos_done || 0), 0),
  };
}

/**
 * Collapse entries sharing the same `(setup, symbol, side)` into one unit.
 * If any leg in a setup is still open, the entire setup stays open (excluded from closed stats).
 */
export function buildSetupUnits(
  entries: ReadonlyArray<JournalEntry>,
  getPipInfo: (e: JournalEntry) => SetupPipInfo,
): SetupUnitResult {
  const groups = new Map<string, JournalEntry[]>();
  for (const e of entries) {
    const key = setupGroupKey(e);
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }

  const closed: JournalEntry[] = [];
  const unitEntries: JournalEntry[] = [];
  const legsByUnitId = new Map<string, JournalEntry[]>();
  let openCount = 0;
  let plannedCount = 0;

  for (const legs of groups.values()) {
    if (legs.length === 1) {
      const only = legs[0];
      unitEntries.push(only);
      legsByUnitId.set(only.id, legs);
      if (CLOSED_OUTCOMES.has(only.status)) closed.push(only);
      else if (only.status === 'open') openCount += 1;
      else if (only.status === 'planned') plannedCount += 1;
      continue;
    }

    const ordered = sortEntriesForSetupOrder(legs);
    if (ordered.some((l) => l.status === 'open')) {
      const rep = ordered[0];
      unitEntries.push({ ...rep, status: 'open' });
      legsByUnitId.set(rep.id, ordered);
      openCount += 1;
      continue;
    }

    const settledLegs = ordered.filter((l) => CLOSED_OUTCOMES.has(l.status));
    if (settledLegs.length === 0) {
      const rep = ordered[0];
      unitEntries.push({ ...rep, status: 'planned' });
      legsByUnitId.set(rep.id, ordered);
      plannedCount += 1;
      continue;
    }

    const unit = settledLegs.length === 1 ? settledLegs[0] : mergeSetupLegs(settledLegs, getPipInfo);
    closed.push(unit);
    unitEntries.push(unit);
    legsByUnitId.set(unit.id, ordered);
  }

  return {
    closed,
    openCount,
    plannedCount,
    totalEntries: closed.length + openCount + plannedCount,
    legsByUnitId,
    unitEntries,
  };
}
