import { profileKey, reviewKey, equityKey, refreshReview, clearJournalCache } from './profileStorage';
import { dailyBehavior, holdBand, holdBands } from './journalBehavior';
import { captureEquity } from './journalEquity';
import {
  assignMissingSetupNumbers,
  buildSetupUnits,
  cleanSetupNumber,
  planSetupCascade,
} from './journalSetup';
import {
  api,
  type BrokerSymbolSpec,
  type JournalAccountConfig,
  type JournalBook,
  type JournalSummary,
  type JournalSnapshot,
  type JournalTotals,
  type JournalCustomFieldDef,
  type JournalCustomFieldType,
  type JournalEntry,
  type JournalEntrySavePayload,
  type JournalOutcome,
  type JournalSettingsResponse,
  type JournalSide,
  type JournalSource,
  type Mt5BalanceOpType,
  type Mt5BalanceOperation,
  type Mt5ClosedTrade,
  type Mt5OpenPosition,
  type Mt5Status,
} from './api';
import {
  extractNoteContent,
  extractNotePreviewText,
  sanitizeNoteHtml,
  sanitizeSnapshotUrl,
} from './noteRichEditor';
import { normalizeBrokerSymbol, resolveHeuristicSpec } from './replayBrokerSpecs';
import {
  identifyPipRule, pipRule, pipStats, pipValues, pricePips, tradePips,
  type PipOverrides, type PipStats,
} from './journalPips';
import {
  endOfDayMsInZone,
  formatInZoneClockTime,
  dateKeyFromParts,
  formatInZoneCsvDateTime,
  formatInZoneDateInput,
  formatInZoneDateTimeInput,
  getZonedDateParts,
  parseZoneDateTimeInput,
  startOfDayMsInZone,
} from './journalTimezone';
import {
  LIVE_DEMO_SIM_STORAGE_KEY,
  REPLAY_SIM_STORAGE_KEY,
  type ReplayClosedTrade,
  type ReplayPosition,
} from './replaySimulator';

export const JOURNAL_LOCAL_STORAGE_KEY = profileKey('rawcharting.journal.v1');
export const JOURNAL_STORE_STORAGE_KEY = profileKey('rawcharting.journal.store.v2');
export const JOURNAL_SETTINGS_STORAGE_KEY = profileKey('rawcharting.journal.settings.v1');
export const JOURNAL_CASHFLOWS_STORAGE_KEY = profileKey('rawcharting.journal.cashflows.v1');
export const JOURNAL_POS_STORAGE_KEY = 'rawcharting.journal.toolboxPos.v1';
export const JOURNAL_SIZE_STORAGE_KEY = 'rawcharting.journal.toolboxSize.v2';
export const JOURNAL_SYNC_CHANNEL = profileKey('rawcharting.journal.sync.v1');
export const DEFAULT_JOURNAL_ID = 'default';

export const JOURNAL_SESSIONS = ['London', 'New York', 'Asian', 'Overlap'] as const;
export const JOURNAL_EMOTIONS = [
  'Calm',
  'Disciplined',
  'Confident',
  'Patient',
  'Hesitant',
  'FOMO',
  'Revenge',
  'Overtrading',
] as const;

export const JOURNAL_OUTCOME_META: Record<
  JournalOutcome,
  { label: string; badge: string; tone: string }
> = {
  win: { label: 'Win', badge: 'WIN', tone: 'win' },
  loss: { label: 'Loss', badge: 'LOSS', tone: 'loss' },
  breakeven: { label: 'Breakeven', badge: 'BE', tone: 'be' },
  open: { label: 'Open', badge: 'OPEN', tone: 'open' },
  planned: { label: 'Planned', badge: 'PLAN', tone: 'planned' },
};

export interface ImportableTradeCandidate {
  source: Exclude<JournalSource, 'manual'>;
  sourceTradeId: string;
  pipRule?: string;
  symbol: string;
  side: Exclude<JournalSide, ''>;
  lots: number;
  entryPrice: number;
  exitPrice: number | null;
  slPrice: number | null;
  tpPrice: number | null;
  pnl: number | null;
  grossProfit?: number | null;
  commission?: number | null;
  swap?: number | null;
  fee?: number | null;
  openTime?: number | null;
  closeTime?: number | null;
  digits?: number | null;
  positionId?: number | null;
  tradedAt: number;
  status: JournalOutcome;
  reason: string;
  comment: string;
}

export interface JournalGroupStat {
  name: string;
  count: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null;
  totalLots: number;
  totalPips: number | null;
  avgRR: number | null;
  avgHoldMs: number | null;
}

export interface JournalEquityPoint {
  id: string;
  title: string;
  symbol: string;
  tradedAt: number;
  pnl: number;
  cumPnl: number;
  drawdown: number;
  rr: number | null;
}

export interface JournalAccountCurvePoint {
  kind: 'trade' | 'balance';
  id: string;
  timeMs: number;
  label: string;
  detail: string;
  amount: number;
  cumTradingPnl: number;
  runningBalance: number;
  twrPct: number;
  drawdownUsd: number;
  opType?: Mt5BalanceOpType;
}

export interface JournalDayBucket {
  dateKey: string;
  pnl: number;
  count: number;
  wins: number;
  losses: number;
  pipsByGroup: Map<string, number>;
  netCashflow: number;
  balanceOpsCount: number;
  entries: JournalEntry[];
}

export interface JournalPerformanceScore {
  overall: number;
  winRateScore: number;
  profitFactorScore: number;
  payoffScore: number;
  consistencyScore: number;
}

export interface JournalCustomFieldAnalytics {
  key: string;
  type: JournalCustomFieldType;
  stats: JournalGroupStat[];
}

export interface JournalAnalytics {
  totalEntries: number;
  closedCount: number;
  openCount: number;
  plannedCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  winRatePct: number | null;
  lossRatePct: number | null;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  totalCommission: number;
  totalSwap: number;
  totalFees: number;
  returnPct: number | null;
  profitFactor: number | null;
  payoffRatio: number | null;
  expectancyUsd: number | null;
  expectancyR: number | null;
  avgPnl: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  avgRR: number | null;
  bestTrade: JournalEntry | null;
  worstTrade: JournalEntry | null;
  totalLots: number;
  avgLots: number | null;
  pipGroups: PipStats[];
  selectedPipGroup: string;
  totalPips: number | null;
  avgPips: number | null;
  avgWinPips: number | null;
  avgLossPips: number | null;
  bestPips: number | null;
  worstPips: number | null;
  avgHoldMs: number | null;
  avgWinHoldMs: number | null;
  avgLossHoldMs: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number | null;
  recoveryFactor: number | null;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  sqn: number | null;
  performanceScore: JournalPerformanceScore | null;
  currentStreak: { type: 'win' | 'loss' | 'none'; count: number };
  maxWinStreak: number;
  maxLossStreak: number;
  tradingDays: number;
  greenDays: number;
  redDays: number;
  greenDayPct: number | null;
  bestDay: JournalDayBucket | null;
  worstDay: JournalDayBucket | null;
  avgDailyPnl: number | null;
  avgRating: number | null;
  checklistAdherencePct: number | null;
  journaledRatePct: number | null;
  totalDeposits: number;
  totalWithdrawals: number;
  totalAdjustments: number;
  netCashflow: number;
  depositCount: number;
  withdrawalCount: number;
  balanceOpsCount: number;
  startingBalance: number | null;
  endingBalance: number | null;
  cashflowEvents: Mt5BalanceOperation[];
  equityCurve: JournalEquityPoint[];
  accountCurve: JournalAccountCurvePoint[];
  dailyBars: JournalDayBucket[];
  dailyMap: Map<string, JournalDayBucket>;
  bySymbol: JournalGroupStat[];
  bySession: JournalGroupStat[];
  bySide: JournalGroupStat[];
  byEmotion: JournalGroupStat[];
  byReason: JournalGroupStat[];
  byTimeframe: JournalGroupStat[];
  byTag: JournalGroupStat[];
  byDuration: JournalGroupStat[];
  bySequence: JournalGroupStat[];
  byPrevious: JournalGroupStat[];
  byRating: JournalGroupStat[];
  byHour: JournalGroupStat[];
  byWeekday: JournalGroupStat[];
  activeFields: Record<string, boolean>;
  byCustomField: JournalCustomFieldAnalytics[];
  unitEntries: JournalEntry[];
}

interface LocalJournalMirror {
  activeEntryId: string | null;
  listOpen: boolean;
  detailsOpen: boolean;
  entries: JournalEntry[];
  dirtyIds: string[];
  deletedIds: string[];
}

interface JournalLocalBucket {
  // Only a complete server snapshot can establish this. Editing a cached page cannot.
  historyComplete: boolean;
  activeEntryId: string | null;
  entries: JournalEntry[];
  dirtyIds: string[];
  deletedIds: string[];
  settings: JournalSettingsResponse;
  cashflowsByAccount: Record<string, Mt5BalanceOperation[]>;
}

interface LocalJournalStoreMirror {
  activeJournalId: string;
  journals: JournalBook[];
  listOpen: boolean;
  detailsOpen: boolean;
  buckets: Record<string, JournalLocalBucket>;
}

export function generateJournalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  }
  return `tj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round((val + Number.EPSILON) * f) / f;
}

function cleanNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function cleanInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function parseOptionalNumber(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function parseJournalTags(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 16);
}

type AccountIdentity = Pick<Mt5Status, 'connected' | 'account_login' | 'active_terminal_path'> & {
  server?: string | null;
};

export function deriveMt5AccountKey(status: AccountIdentity | null | undefined): string {
  if (!status?.connected) return '';
  const login = status.account_login ? String(status.account_login) : '';
  const server = (status.server || '').trim();
  if (login) return `${login}|${server}`;
  const path = (status.active_terminal_path || '').trim();
  return path ? `${path}|${server}` : '';
}

export function formatAccountLabel(cfg: Partial<JournalAccountConfig> | Mt5Status | null | undefined): string {
  if (!cfg) return 'No MT5 Account';
  const broker = ('broker_name' in cfg ? cfg.broker_name : '') || '';
  const login = cfg.account_login ? `#${cfg.account_login}` : '';
  const ccy = cfg.account_currency || '';
  const parts = [broker || 'MT5', login, ccy].filter(Boolean);
  return parts.join(' · ');
}

export function inferTradingSession(tsMs: number): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '';
  const hourUtc = new Date(tsMs).getUTCHours();
  if (hourUtc >= 0 && hourUtc < 7) return 'Asian';
  if (hourUtc >= 7 && hourUtc < 12) return 'London';
  if (hourUtc >= 12 && hourUtc < 16) return 'Overlap';
  if (hourUtc >= 16 && hourUtc < 22) return 'New York';
  return 'Asian';
}

export function computeTradePips(params: {
  overrides?: PipOverrides;
  pip_rule?: string;
  symbol: string;
  side: JournalSide;
  entry_price: number | null;
  exit_price: number | null;
  digits?: number | null;
}): number | null {
  const rule = pipRule(params.symbol, params.overrides, params.pip_rule);
  return pricePips(params.side, params.entry_price, params.exit_price, rule?.size);
}

export function normalizeJournalEntry(raw: Partial<JournalEntry> & { id: string }): JournalEntry {
  const now = Date.now();
  const sideRaw = String(raw.side || '').toUpperCase();
  const side: JournalSide = sideRaw === 'BUY' || sideRaw === 'SELL' ? sideRaw : '';
  const statusRaw = String(raw.status || '').toLowerCase();
  const status: JournalOutcome =
    statusRaw === 'win' ||
    statusRaw === 'loss' ||
    statusRaw === 'breakeven' ||
    statusRaw === 'open' ||
    statusRaw === 'planned'
      ? statusRaw
      : 'planned';
  const sourceRaw = String(raw.source || '').toLowerCase();
  const source: JournalSource =
    sourceRaw === 'mt5' || sourceRaw === 'replay' || sourceRaw === 'live_demo'
      ? sourceRaw
      : 'manual';

  return {
    id: raw.id,
    sl_edited: !!raw.sl_edited,
    tp_edited: !!raw.tp_edited,
    rr_edited: !!raw.rr_edited,
    status_edited: !!raw.status_edited,
    title: String(raw.title || ''),
    symbol: String(raw.symbol || '').trim(),
    timeframe: String(raw.timeframe || '').trim(),
    side,
    status,
    session: String(raw.session || '').trim(),
    lots: cleanNum(raw.lots),
    entry_price: cleanNum(raw.entry_price),
    exit_price: cleanNum(raw.exit_price),
    sl_price: cleanNum(raw.sl_price),
    tp_price: cleanNum(raw.tp_price),
    pnl: cleanNum(raw.pnl),
    rr: cleanNum(raw.rr),
    gross_profit: cleanNum(raw.gross_profit),
    commission: cleanNum(raw.commission),
    swap: cleanNum(raw.swap),
    fee: cleanNum(raw.fee),
    pips: cleanNum(raw.pips),
    pip_rule: raw.pip_rule || '',
    pip_manual: raw.pip_manual ?? (source !== 'mt5' && raw.pips != null),
    reason: String(raw.reason || '').trim(),
    open_time: cleanInt(raw.open_time),
    close_time: cleanInt(raw.close_time),
    digits: cleanInt(raw.digits),
    account_key: String(raw.account_key || '').trim(),
    account_currency: String(raw.account_currency || '').trim().toUpperCase(),
    position_id: cleanInt(raw.position_id),
    emotion: String(raw.emotion || '').trim(),
    rating: Math.max(0, Math.min(5, Math.round(Number(raw.rating || 0)))),
    tags: Array.isArray(raw.tags)
      ? raw.tags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 16)
      : [],
    custom_fields: sanitizeJournalCustomFields(raw.custom_fields),
    traded_at: Number(raw.traded_at || raw.created_at || now),
    source,
    source_trade_id: String(raw.source_trade_id || '').trim(),
    content_html: sanitizeNoteHtml(String(raw.content_html || '')),
    todos_total: Number(raw.todos_total || 0),
    todos_done: Number(raw.todos_done || 0),
    setup: cleanSetupNumber(raw.setup),
    created_at: Number(raw.created_at || now),
    updated_at: Number(raw.updated_at || now),
  };
}

export function sanitizeJournalCustomFields(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const seen = new Set<string>();
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k || '').trim().slice(0, 64);
    if (!key) continue;
    const lower = key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out[key] = v === null || v === undefined ? '' : String(v).trim().slice(0, 240);
    if (Object.keys(out).length >= 30) break;
  }
  return out;
}

const VALID_CUSTOM_FIELD_TYPES = new Set<JournalCustomFieldType>([
  'text',
  'number',
  'select',
  'boolean',
  'date',
  'rating',
]);

// Core trade fields (symbol, direction, outcome, open_time, close_time, entry_price, exit_price, sl_price, tp_price, pnl)
// cannot be removed because core P&L, pips, R:R, hold duration, calendar, and equity calculations depend on them.
export const REMOVABLE_BUILTIN_FIELD_IDS = new Set<string>([
  'timeframe',
  'session',
  'setup',
  'lots',
  'pips',
  'rr',
  'emotion',
  'rating',
  'tags',
]);
export const DEFAULT_HIDDEN_BUILTIN_FIELDS: readonly string[] = [
  'timeframe',
  'session',
  'setup',
  'pips',
  'emotion',
  'rating',
  'tags',
];
export const BUILTIN_FIELDS_VERSION = 1;

function withSetupDefault(hidden: string[], version: number | undefined): string[] {
  if ((version ?? 0) < BUILTIN_FIELDS_VERSION && !hidden.includes('setup')) {
    return [...hidden, 'setup'];
  }
  return hidden;
}

export function sanitizeHiddenBuiltinFields(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const fid = String(item ?? '').trim().toLowerCase().slice(0, 40);
    if (!fid || !REMOVABLE_BUILTIN_FIELD_IDS.has(fid) || seen.has(fid)) continue;
    seen.add(fid);
    out.push(fid);
    if (out.length >= 30) break;
  }
  return out;
}

export function sanitizeCustomFieldDefs(raw: unknown): JournalCustomFieldDef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: JournalCustomFieldDef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<JournalCustomFieldDef>;
    const key = String(obj.key ?? '').trim().slice(0, 64);
    if (!key) continue;
    const lower = key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const rawType = String(obj.type ?? 'text').trim().toLowerCase() as JournalCustomFieldType;
    const type: JournalCustomFieldType = VALID_CUSTOM_FIELD_TYPES.has(rawType) ? rawType : 'text';
    const def: JournalCustomFieldDef = { key, type };
    if (type === 'select') {
      const seenOpts = new Set<string>();
      const opts: string[] = [];
      if (Array.isArray(obj.options)) {
        for (const rawOpt of obj.options) {
          const opt = String(rawOpt ?? '').trim().slice(0, 80);
          if (!opt) continue;
          const optLow = opt.toLowerCase();
          if (seenOpts.has(optLow)) continue;
          seenOpts.add(optLow);
          opts.push(opt);
          if (opts.length >= 50) break;
        }
      }
      def.options = opts;
    }
    out.push(def);
    if (out.length >= 60) break;
  }
  return out;
}

// The store publishes a new derived array when an entry changes.
const importedCurrencies = new WeakMap<JournalEntry[], string>();
export function mt4Currency(rows: JournalEntry[]) {
  if (!importedCurrencies.has(rows)) {
    importedCurrencies.set(rows, rows.find(e => e.source_trade_id?.startsWith('mt4:'))?.account_currency || '');
  }
  return importedCurrencies.get(rows);
}

export function collectKnownCustomFieldKeys(
  entries: ReadonlyArray<Pick<JournalEntry, 'custom_fields'>>,
  defs?: ReadonlyArray<JournalCustomFieldDef>,
): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const d of defs ?? []) {
    const key = String(d.key || '').trim().slice(0, 64);
    if (!key) continue;
    const lower = key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    keys.push(key);
  }
  for (const e of entries) {
    if (!e.custom_fields) continue;
    for (const rawKey of Object.keys(e.custom_fields)) {
      const key = String(rawKey || '').trim().slice(0, 64);
      if (!key) continue;
      const lower = key.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      keys.push(key);
    }
  }
  return keys;
}

export function sortJournalEntries(entries: JournalEntry[]): JournalEntry[] {
  return [...entries].sort((a, b) => {
    const dt = Number(b.traded_at || b.created_at || 0) - Number(a.traded_at || a.created_at || 0);
    if (dt !== 0) return dt;
    return Number(b.updated_at || 0) - Number(a.updated_at || 0);
  });
}

export function createBlankJournalDraft(defaults?: {
  symbol?: string;
  timeframe?: string;
  account_key?: string;
  account_currency?: string;
  setup?: number | null;
}): JournalEntrySavePayload {
  const now = Date.now();
  return {
    title: '',
    symbol: (defaults?.symbol || '').trim(),
    timeframe: (defaults?.timeframe || '').trim(),
    side: '',
    status: 'planned',
    session: '',
    lots: null,
    entry_price: null,
    exit_price: null,
    sl_price: null,
    tp_price: null,
    pnl: null,
    rr: null,
    gross_profit: null,
    commission: null,
    swap: null,
    fee: null,
    pips: null,
    reason: '',
    open_time: now,
    close_time: now,
    digits: null,
    account_key: defaults?.account_key || '',
    account_currency: defaults?.account_currency || '',
    position_id: null,
    emotion: '',
    rating: 0,
    tags: [],
    custom_fields: {},
    setup: cleanSetupNumber(defaults?.setup),
    traded_at: now,
    source: 'manual',
    source_trade_id: '',
    content_html: '',
    todos_total: 0,
    todos_done: 0,
  };
}

export function computeTradeRR(params: {
  side: JournalSide;
  entry_price: number | null;
  sl_price: number | null;
  exit_price: number | null;
  tp_price: number | null;
}): number | null {
  const { side, entry_price, sl_price, exit_price, tp_price } = params;
  if (!side || entry_price === null || sl_price === null) return null;
  const risk = side === 'BUY' ? entry_price - sl_price : sl_price - entry_price;
  if (!Number.isFinite(risk) || risk <= 1e-9) return null;

  const target = exit_price !== null ? exit_price : tp_price;
  if (target === null || !Number.isFinite(target)) return null;
  const reward = side === 'BUY' ? target - entry_price : entry_price - target;
  const ratio = reward / risk;
  if (!Number.isFinite(ratio)) return null;
  return roundTo(ratio, 2);
}

export function inferOutcomeFromPnl(pnl: number | null, isOpen = false): JournalOutcome {
  if (isOpen) return 'open';
  if (pnl === null || !Number.isFinite(pnl)) return 'planned';
  if (pnl > 0.01) return 'win';
  if (pnl < -0.01) return 'loss';
  return 'breakeven';
}

export function formatJournalPnl(
  value: number | null | undefined,
  compact = false,
  currency = 'USD',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0.005 ? '+' : value < -0.005 ? '-' : '';
  const abs = Math.abs(value);
  const ccy = (currency || 'USD').toUpperCase();
  const sym = ccy === 'EUR' ? '€' : ccy === 'GBP' ? '£' : ccy === 'JPY' ? '¥' : '$';
  const suffix = ['USD', 'EUR', 'GBP', 'JPY'].includes(ccy) ? '' : ` ${ccy}`;
  if (compact && abs >= 1000) {
    return `${sign}${sym}${(abs / 1000).toFixed(abs >= 10_000 ? 1 : 2)}k${suffix}`;
  }
  return `${sign}${sym}${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}${suffix}`;
}

export function formatJournalPrice(
  value: number | null | undefined,
  digits?: number | null,
  symbol?: string | null,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (value === 0) return '0';
  if (typeof digits === 'number' && Number.isFinite(digits) && digits >= 0 && digits <= 8) {
    return value.toFixed(digits);
  }
  const cleanSym = String(symbol || '').trim();
  if (cleanSym) return String(value);
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(2);
  if (abs >= 10) return value.toFixed(3);
  return value.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
}

export function formatJournalLots(lots: number | null | undefined): string {
  if (lots === null || lots === undefined || !Number.isFinite(lots)) return '';
  const clean = roundTo(lots, 4);
  if (Math.abs(clean - Math.round(clean)) < 1e-6 && Math.abs(clean) >= 1) {
    return String(Math.round(clean));
  }
  if (clean < 0.01) {
    return clean.toFixed(4).replace(/0+$/, '');
  }
  return clean.toFixed(4).replace(/(\.\d{2})0+$/, '$1').replace(/0+$/, '');
}

const DEFAULT_SYMBOL_ANCHOR_PRICES: Record<string, number> = {
  EURUSD: 1.085,
  GBPUSD: 1.295,
  AUDUSD: 0.65,
  NZDUSD: 0.60,
  USDCAD: 1.40,
  USDCHF: 0.88,
  USDJPY: 150.0,
  EURJPY: 162.5,
  GBPJPY: 195.0,
  AUDJPY: 98.0,
  NZDJPY: 90.0,
  CADJPY: 107.0,
  CHFJPY: 170.0,
  EURGBP: 0.84,
  EURAUD: 1.67,
  EURNZD: 1.81,
  EURCAD: 1.52,
  EURCHF: 0.95,
  GBPAUD: 1.98,
  GBPNZD: 2.15,
  GBPCAD: 1.855,
  GBPCHF: 1.14,
  AUDCAD: 0.91,
  AUDNZD: 1.09,
  AUDCHF: 0.57,
  NZDCAD: 0.84,
  NZDCHF: 0.53,
  CADCHF: 0.63,
  XAUUSD: 2650.0,
  XAUEUR: 2450.0,
  XAUAUD: 4050.0,
  XAGUSD: 30.5,
  XPTUSD: 980.0,
  XPDUSD: 1020.0,
  XTIUSD: 71.5,
  XBRUSD: 75.0,
  USOIL: 71.5,
  UKOIL: 75.0,
  NATGAS: 3.2,
  XNGUSD: 3.2,
  COPPER: 4.25,
  XCUUSD: 4.25,
  COCOA: 8000,
  COFFEE: 250.0,
  SUGAR: 20.5,
  COTTON: 70.0,
  WHEAT: 560.0,
  CORN: 430.0,
  SOYBEAN: 1000.0,
  BTCUSD: 95000.0,
  ETHUSD: 3400.0,
  SOLUSD: 180.0,
  XRPUSD: 2.4,
  DOGEUSD: 0.35,
  ADAUSD: 0.9,
  LTCUSD: 110.0,
  BCHUSD: 480.0,
  BNBUSD: 650.0,
  AVAXUSD: 38.0,
  DOTUSD: 7.5,
  LINKUSD: 18.0,
  US500: 5900.0,
  SPX500: 5900.0,
  SP500: 5900.0,
  US30: 43500.0,
  DJ30: 43500.0,
  WS30: 43500.0,
  NAS100: 20500.0,
  USTEC: 20500.0,
  US100: 20500.0,
  US2000: 2300.0,
  GER40: 19500.0,
  DE40: 19500.0,
  DAX40: 19500.0,
  EU50: 4900.0,
  EUSTX50: 4900.0,
  FRA40: 7400.0,
  CAC40: 7400.0,
  UK100: 8250.0,
  FTSE100: 8250.0,
  JP225: 39000.0,
  JPN225: 39000.0,
  AUS200: 8300.0,
  HK50: 19800.0,
  CN50: 13200.0,
  CHINAA50: 13200.0,
  ESP35: 11800.0,
  SWI20: 11700.0,
  VIX: 15.5,
  USDX: 106.0,
  DXY: 106.0,
};

export interface JournalPricePlaceholders {
  entry: string;
  exit: string;
  sl: string;
  tp: string;
  rr: string;
  digits: number;
}

export function computeJournalPricePlaceholders(params: {
  pipSize?: number;
  symbol: string;
  side: JournalSide;
  digits?: number | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  recentSymbolPrice?: number | null;
}): JournalPricePlaceholders {
  const sym = (params.symbol || '').trim();
  const effSym = sym || 'EURUSD';
  const spec = resolveHeuristicSpec(effSym, params.digits);
  spec.pipSize = params.pipSize ?? pipRule(effSym)?.size ?? spec.point;
  const clean = spec.cleanSymbol || normalizeBrokerSymbol(effSym);

  let anchor =
    params.entryPrice !== null && params.entryPrice !== undefined && params.entryPrice > 0
      ? params.entryPrice
      : params.exitPrice !== null && params.exitPrice !== undefined && params.exitPrice > 0
        ? params.exitPrice
        : params.recentSymbolPrice !== null && params.recentSymbolPrice !== undefined && params.recentSymbolPrice > 0
          ? params.recentSymbolPrice
          : DEFAULT_SYMBOL_ANCHOR_PRICES[clean] ?? 0;

  if (!anchor || !Number.isFinite(anchor) || anchor <= 0) {
    if (spec.assetClass === 'forex') {
      anchor = spec.quoteCurrency === 'JPY' || spec.quoteCurrency === 'HUF' ? 150.0 : 1.1;
    } else if (spec.assetClass === 'metal') {
      anchor = clean.startsWith('XAG') ? 30.5 : 2650.0;
    } else if (spec.assetClass === 'index') {
      anchor = 5000.0;
    } else if (spec.assetClass === 'crypto') {
      anchor = spec.digits >= 4 ? 0.5 : 100.0;
    } else if (spec.assetClass === 'energy') {
      anchor = 72.0;
    } else {
      anchor = 150.0;
    }
  }

  let riskDist: number;
  if (spec.assetClass === 'forex') {
    riskDist = 25 * spec.pipSize;
  } else if (spec.assetClass === 'metal') {
    riskDist = clean.startsWith('XAU')
      ? Math.max(100 * spec.pipSize, roundTo(anchor * 0.003, spec.digits))
      : clean.startsWith('XAG')
        ? 30 * spec.pipSize
        : Math.max(20 * spec.pipSize, roundTo(anchor * 0.005, spec.digits));
  } else if (spec.assetClass === 'index') {
    riskDist = Math.max(15 * spec.pipSize, roundTo(anchor * 0.0025, spec.digits));
  } else if (spec.assetClass === 'crypto') {
    riskDist = Math.max(15 * spec.pipSize, roundTo(anchor * 0.01, spec.digits));
  } else {
    riskDist = Math.max(15 * spec.pipSize, roundTo(anchor * 0.01, spec.digits));
  }

  if (!Number.isFinite(riskDist) || riskDist <= spec.point) {
    riskDist = Math.max(spec.pipSize * 10, spec.point * 10);
  }
  const rewardDist = riskDist * 2;
  const dir = params.side === 'SELL' ? -1 : 1;

  const sampleEntry = anchor;
  const sampleSl = Math.max(spec.point, sampleEntry - dir * riskDist);
  const sampleTp = Math.max(spec.point, sampleEntry + dir * rewardDist);
  const sampleExit =
    params.exitPrice !== null && params.exitPrice !== undefined && params.exitPrice > 0
      ? params.exitPrice
      : sampleTp;

  const fmt = (v: number) => formatJournalPrice(v, spec.digits, effSym);
  return {
    entry: fmt(sampleEntry),
    exit: fmt(sampleExit),
    sl: fmt(sampleSl),
    tp: fmt(sampleTp),
    rr: '2.0',
    digits: spec.digits,
  };
}

export function formatHoldDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  if (hr < 24) return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
  const days = Math.floor(hr / 24);
  const remHr = hr % 24;
  return remHr > 0 ? `${days}d ${remHr}h` : `${days}d`;
}

export function formatJournalRelativeTime(tsMs: number | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '';
  const ms = tsMs < 1e12 ? tsMs * 1000 : tsMs;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const dt = new Date(ms);
  const now = new Date();
  if (dt.getFullYear() === now.getFullYear()) {
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatJournalDateTime(tsMs: number | undefined, timeZone?: string): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '—';
  const norm = tsMs < 1e12 ? tsMs * 1000 : tsMs;
  const eff = timeZone?.trim();
  const p = getZonedDateParts(norm, eff);
  const sameYear = p.year === getZonedDateParts(Date.now(), eff).year;
  if (eff) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mon = months[p.month - 1] || 'Jan';
    const hour12 = p.hour % 12 || 12;
    const ampm = p.hour >= 12 ? 'PM' : 'AM';
    const hh = String(hour12).padStart(2, '0');
    const mm = String(p.minute).padStart(2, '0');
    return sameYear ? `${mon} ${p.day}, ${hh}:${mm} ${ampm}` : `${mon} ${p.day}, ${p.year}, ${hh}:${mm} ${ampm}`;
  }
  const dt = new Date(norm);
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function toDateTimeLocalInputValue(tsMs: number, timeZone?: string): string {
  const safe = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  return formatInZoneDateTimeInput(safe, timeZone);
}

export function fromDateTimeLocalInputValue(raw: string, timeZone?: string): number {
  if (!raw) return Date.now();
  const parsed = parseZoneDateTimeInput(raw, timeZone);
  return parsed !== null && Number.isFinite(parsed) ? parsed : Date.now();
}

export function toLocalDateInputValue(tsMs: number, timeZone?: string): string {
  const safe = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  return formatInZoneDateInput(safe, timeZone);
}

export function startOfLocalDayMs(dateStr: string, timeZone?: string): number {
  return startOfDayMsInZone(dateStr, timeZone) ?? Date.now();
}

export function endOfLocalDayMs(dateStr: string, timeZone?: string): number {
  return endOfDayMsInZone(dateStr, timeZone) ?? Date.now();
}

export function toLocalDateKey(tsMs: number, timeZone?: string): string {
  return formatInZoneDateInput(Number.isFinite(tsMs) ? tsMs : Date.now(), timeZone);
}

export function countSnapshotsInHtml(html: string): number {
  if (!html) return 0;
  const matches = html.match(/data-snapshot="true"/g);
  return matches ? matches.length : 0;
}

export function extractFirstSnapshotUrl(html: string): string | null {
  if (!html) return null;
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const img = doc.querySelector<HTMLImageElement>('.note-snapshot-card[data-snapshot="true"] img');
  const src = img?.getAttribute('src');
  return sanitizeSnapshotUrl(src);
}

export interface DayStartEntryOption {
  key: string;
  entryId: string | null;
  entryKind: 'trade' | 'balance';
  balanceOpType?: Mt5BalanceOpType;
  source: JournalSource;
  symbol: string;
  side: JournalSide;
  status: JournalOutcome;
  lots: number | null;
  entryPrice: number | null;
  exitPrice: number | null;
  digits: number | null;
  pnl: number | null;
  timeMs: number;
  reason: string;
  comment: string;
  title: string;
  accountCurrency: string;
}

export function isValidIsoDayString(dateStr: string): boolean {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const yr = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  return yr >= 2000 && yr <= 2100 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31;
}

export function formatJournalClockTime(tsMs: number, withSeconds = false, timeZone?: string): string {
  const norm = tsMs < 1e12 ? tsMs * 1000 : tsMs;
  return formatInZoneClockTime(norm, withSeconds, timeZone);
}

export function getJournalEntryEffectiveTime(
  e: Pick<JournalEntry, 'status' | 'traded_at' | 'open_time' | 'close_time' | 'created_at'>,
): number {
  const t = Number(e.traded_at || e.close_time || e.open_time || e.created_at || 0);
  if (e.status === 'open') {
    return Number(e.open_time || t);
  }
  return t;
}

export function getJournalEntryStableKey(e: Pick<JournalEntry, 'id' | 'source_trade_id'>): string {
  return (e.source_trade_id || '').trim() || e.id;
}

export function compareJournalChronoKeys(aKey: string, bKey: string): number {
  const ma = aKey.match(/^mt5:(?:deal|pos|bal)-(\d+)$/i);
  const mb = bKey.match(/^mt5:(?:deal|pos|bal)-(\d+)$/i);
  if (ma && mb) {
    const diff = Number(ma[1]) - Number(mb[1]);
    if (diff !== 0) return diff;
  }
  return aKey.localeCompare(bKey, undefined, { numeric: true, sensitivity: 'base' });
}

export function formatEntryDisplayTitle(entry: Pick<JournalEntry, 'title' | 'symbol' | 'side'>): string {
  const t = entry.title.trim();
  if (t) return t;
  const parts = [entry.symbol.trim(), entry.side].filter(Boolean);
  return parts.length > 0 ? `${parts.join(' ')} Trade` : 'Untitled Trade';
}

export function filterEntriesForAccountAndRange(
  entries: JournalEntry[],
  accountKey: string,
  accountConfig: JournalAccountConfig | null | undefined,
  includePracticeForEditing = false,
): JournalEntry[] {
  return entries.filter((e) => {
    if (accountKey) {
      // The broker balance can only be reconciled with this account's actual deals.
      if (!includePracticeForEditing && e.source !== 'mt5') return false;
      const entryAcct = (e.account_key || '').trim();
      if (entryAcct && entryAcct !== accountKey) {
        return false;
      }
      if (!entryAcct && e.source === 'mt5') {
        return false;
      }
    }

    if (accountConfig && typeof accountConfig.start_date_ms === 'number') {
      const t = getJournalEntryEffectiveTime(e);
      if (t < accountConfig.start_date_ms) return false;

      if (
        accountConfig.start_entry_id &&
        typeof accountConfig.start_entry_time_ms === 'number'
      ) {
        if (t < accountConfig.start_entry_time_ms) return false;
        if (t === accountConfig.start_entry_time_ms) {
          const entryKey = getJournalEntryStableKey(e);
          const samePositionUpgrade =
            typeof e.position_id === 'number' &&
            accountConfig.start_entry_id === `mt5:pos-${e.position_id}`;
          if (
            !samePositionUpgrade &&
            entryKey !== accountConfig.start_entry_id &&
            e.id !== accountConfig.start_entry_id &&
            compareJournalChronoKeys(entryKey, accountConfig.start_entry_id) < 0
          ) {
            return false;
          }
        }
      }

      if (
        accountConfig.end_mode === 'custom' &&
        typeof accountConfig.end_date_ms === 'number' &&
        t > accountConfig.end_date_ms
      ) {
        return false;
      }
    }
    return true;
  });
}

export function filterBalanceOpsForAccountAndRange(
  ops: Mt5BalanceOperation[],
  accountConfig: JournalAccountConfig | null | undefined,
): Mt5BalanceOperation[] {
  return ops.filter((op) => {
    if (accountConfig && typeof accountConfig.start_date_ms === 'number') {
      if (op.time_ms < accountConfig.start_date_ms) return false;
      if (
        accountConfig.start_entry_id &&
        typeof accountConfig.start_entry_time_ms === 'number'
      ) {
        if (op.time_ms < accountConfig.start_entry_time_ms) return false;
        if (op.time_ms === accountConfig.start_entry_time_ms) {
          const opKey = `mt5:${op.id}`;
          if (
            opKey !== accountConfig.start_entry_id &&
            compareJournalChronoKeys(opKey, accountConfig.start_entry_id) < 0
          ) {
            return false;
          }
        }
      }
      if (
        accountConfig.end_mode === 'custom' &&
        typeof accountConfig.end_date_ms === 'number' &&
        op.time_ms > accountConfig.end_date_ms
      ) {
        return false;
      }
    }
    return true;
  });
}

/** Reconstruct true period starting balance by stripping all trades & cashflows since start anchor from live balance. */
export function computeAccountStartingBalance(params: {
  currentBalance: number | null | undefined;
  allEntries: JournalEntry[];
  allBalanceOps: Mt5BalanceOperation[];
  accountKey: string;
  accountConfig: JournalAccountConfig | null | undefined;
}): number | null {
  if (
    typeof params.currentBalance !== 'number' ||
    !Number.isFinite(params.currentBalance)
  ) {
    return null;
  }
  const anchorCfg: JournalAccountConfig | null | undefined = params.accountConfig
    ? { ...params.accountConfig, end_mode: 'present', end_date_ms: null }
    : params.accountConfig;
  const tradesSinceAnchor = filterEntriesForAccountAndRange(
    params.allEntries,
    params.accountKey,
    anchorCfg,
  );
  const closedOutcomes = new Set<JournalOutcome>(['win', 'loss', 'breakeven']);
  const closedTradePnl = tradesSinceAnchor.reduce(
    (acc, e) => (closedOutcomes.has(e.status) ? acc + (e.pnl ?? 0) : acc),
    0,
  );
  const opsSinceAnchor = filterBalanceOpsForAccountAndRange(params.allBalanceOps, anchorCfg);
  const cashflowSinceAnchor = opsSinceAnchor.reduce((acc, op) => acc + (op.amount ?? 0), 0);
  return roundTo(params.currentBalance - closedTradePnl - cashflowSinceAnchor, 2);
}

export function entryDurationMs(e: JournalEntry): number | null {
  if (
    typeof e.open_time === 'number' &&
    typeof e.close_time === 'number' &&
    e.open_time > 0 &&
    e.close_time >= e.open_time
  ) {
    return e.close_time - e.open_time;
  }
  return null;
}

export function entryEffectivePips(e: JournalEntry): number | null {
  return tradePips(e).pips;
}

export function tradingDayResult(pnl: number) {
  return pnl > 0.01 ? 'green' : pnl < -0.01 ? 'red' : 'flat';
}

const notePreviews = new WeakMap<JournalEntry,{html:string; text:string}>();
export function journalPreview(entry: JournalEntry) {
  if (!entry.content_html) return '';
  const cached=notePreviews.get(entry);
  if(cached?.html===entry.content_html)return cached.text;
  const text=extractNotePreviewText(entry.content_html);
  notePreviews.set(entry,{html:entry.content_html,text});
  return text;
}

export function computeJournalAnalytics(
  entries: JournalEntry[],
  opts?: {
    summary?: JournalSummary;
    pipGroup?: string;
    currentBalance?: number | null;
    startingBalance?: number | null;
    balanceOps?: Mt5BalanceOperation[];
    hiddenFields?: ReadonlyArray<string>;
    customFieldDefs?: ReadonlyArray<JournalCustomFieldDef>;
    timeZone?: string;
  },
): JournalAnalytics {
  const hiddenSet = new Set(sanitizeHiddenBuiltinFields(opts?.hiddenFields ?? []));
  const activeFields: Record<string, boolean> = {};
  for (const fid of REMOVABLE_BUILTIN_FIELD_IDS) {
    activeFields[fid] = !hiddenSet.has(fid);
  }
  const hasExplicitCustomDefs = opts?.customFieldDefs !== undefined;
  const activeCustomDefs = sanitizeCustomFieldDefs(opts?.customFieldDefs ?? []);
  const activeCustomKeysLower = new Set(activeCustomDefs.map((d) => d.key.toLowerCase()));

  const setupActive = Boolean(activeFields.setup);
  const sql = setupActive ? undefined : opts?.summary;
  const setupUnits = setupActive ? buildSetupUnits(entries, (e) => tradePips(e)) : null;
  const closedOutcomes = new Set<JournalOutcome>(['win', 'loss', 'breakeven']);
  const closed = setupUnits ? setupUnits.closed : entries.filter((e) => closedOutcomes.has(e.status));
  const summaryEntries = setupUnits ? setupUnits.unitEntries : entries;
  const openCount = setupUnits
    ? setupUnits.openCount
    : sql?.openCount ?? entries.filter((e) => e.status === 'open').length;
  const plannedCount = setupUnits
    ? setupUnits.plannedCount
    : sql?.plannedCount ?? entries.filter((e) => e.status === 'planned').length;
  const totalUnitCount = setupUnits ? setupUnits.totalEntries : entries.length;
  const sortedCashflows = [...(opts?.balanceOps ?? [])].sort(
    (a, b) => a.time_ms - b.time_ms || compareJournalChronoKeys(`mt5:${a.id}`, `mt5:${b.id}`),
  );

  let winCount = sql?.winCount ?? 0;
  let lossCount = sql?.lossCount ?? 0;
  let breakevenCount = sql?.breakevenCount ?? 0;
  let netPnl = sql?.netPnl ?? 0;
  let grossProfit = sql?.grossProfit ?? 0;
  let grossLoss = sql?.grossLoss ?? 0;
  let totalCommission = sql?.totalCommission ?? 0;
  let totalSwap = sql?.totalSwap ?? 0;
  let totalFees = sql?.totalFees ?? 0;
  let rrSum = activeFields.rr ? sql?.rrSum ?? 0 : 0;
  let rrCount = activeFields.rr ? sql?.rrCount ?? 0 : 0;
  let winRrSum = activeFields.rr ? sql?.winRrSum ?? 0 : 0;
  let winRrCount = activeFields.rr ? sql?.winRrCount ?? 0 : 0;
  let lossRrSum = activeFields.rr ? sql?.lossRrSum ?? 0 : 0;
  let lossRrCount = activeFields.rr ? sql?.lossRrCount ?? 0 : 0;
  let totalLots = activeFields.lots ? sql?.totalLots ?? 0 : 0;
  let lotsCount = activeFields.lots ? sql?.lotsCount ?? 0 : 0;

  let holdSum = sql?.holdSum ?? 0;
  let holdCount = sql?.holdCount ?? 0;
  let winHoldSum = sql?.winHoldSum ?? 0;
  let winHoldCount = sql?.winHoldCount ?? 0;
  let lossHoldSum = sql?.lossHoldSum ?? 0;
  let lossHoldCount = sql?.lossHoldCount ?? 0;

  let bestTrade: JournalEntry | null = null;
  let worstTrade: JournalEntry | null = null;

  let ratingSum = activeFields.rating ? sql?.ratingSum ?? 0 : 0;
  let ratingCount = activeFields.rating ? sql?.ratingCount ?? 0 : 0;
  let todosTotalAll = sql?.todosTotalAll ?? 0;
  let todosDoneAll = sql?.todosDoneAll ?? 0;
  let journaledCount = 0;

  for (const e of summaryEntries) {
    if (!sql) {
      if (activeFields.rating && e.rating > 0) {
        ratingSum += e.rating;
        ratingCount += 1;
      }
      todosTotalAll += Number(e.todos_total || 0);
      todosDoneAll += Number(e.todos_done || 0);
    }
    const hasNotes = !e.content_html.startsWith('<p><strong>Synced from MT5') && Boolean(journalPreview(e));
    const hasActiveCustomVal = hasExplicitCustomDefs
      ? Object.entries(e.custom_fields || {}).some(
          ([k, v]) => activeCustomKeysLower.has(k.toLowerCase()) && String(v ?? '').trim().length > 0,
        )
      : Object.keys(e.custom_fields || {}).length > 0;
    if (
      hasNotes ||
      (activeFields.emotion && e.emotion.trim()) ||
      (activeFields.rating && e.rating > 0) ||
      hasActiveCustomVal ||
      countSnapshotsInHtml(e.content_html) > 0
    ) {
      journaledCount += 1;
    }
  }

  const chronological = [...closed].sort(
    (a, b) =>
      Number(a.traded_at || a.close_time || a.created_at || 0) -
      Number(b.traded_at || b.close_time || b.created_at || 0),
  );

  // Use the exact instant, including across DST transitions. Reuse for time breakdowns.
  const dates=new Map<number,{day:string; hour:string; weekday:number}>();
  const local=(time:number)=>{
    let parts=dates.get(time);
    if(!parts){
      const p=getZonedDateParts(time,opts?.timeZone);
      parts={day:dateKeyFromParts(p),hour:String(p.hour).padStart(2,'0')+':00',weekday:p.weekday};
      dates.set(time,parts);
    }
    return parts;
  };
  const pipGroups = pipStats(chronological);
  const selectedPips = pipGroups.find(g => g.name === opts?.pipGroup) ?? pipGroups[0];

  // Sum totals before walking curves so startingBalance & Time-Weighted Return (TWR) stay exact.
  const preTradesNet = sql?.netPnl ?? chronological.reduce((acc, e) => acc + (e.pnl ?? 0), 0);
  const preCashflowNet = sortedCashflows.reduce((acc, op) => acc + (op.amount ?? 0), 0);
  const startingBalance =
    typeof opts?.startingBalance === 'number' && Number.isFinite(opts.startingBalance)
      ? roundTo(opts.startingBalance, 2)
      : typeof opts?.currentBalance === 'number' && Number.isFinite(opts.currentBalance)
        ? roundTo(opts.currentBalance - preTradesNet - preCashflowNet, 2)
        : null;
  // A journal can start immediately before its first funding transfer at zero.
  // Validate capital after processing cash flows, at each trade in chronological order.
  let twrValid = startingBalance !== null && startingBalance >= 0;

  let totalDeposits = 0;
  let totalWithdrawals = 0;
  let totalAdjustments = 0;
  let netCashflow = 0;
  let depositCount = 0;
  let withdrawalCount = 0;

  const pnls: number[] = [];
  let cumPnl = 0;
  let peakPnl = 0;
  let maxDrawdown = 0;
  let runningBalance = startingBalance ?? 0;
  let twrFactor = 1.0;
  let twrPeak = 1.0;
  let maxTwrDdPct = 0;

  const equityCurve: JournalEquityPoint[] = [];
  const accountCurve: JournalAccountCurvePoint[] = [];
  const dailyMap = new Map<string, JournalDayBucket>();

  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let runStreakType: 'win' | 'loss' | 'none' = 'none';
  let runStreakCount = 0;

  type TimelineEvent =
    | { kind: 'trade'; timeMs: number; key: string; entry: JournalEntry }
    | { kind: 'balance'; timeMs: number; key: string; op: Mt5BalanceOperation };

  const timelineEvents: TimelineEvent[] = [
    ...chronological.map((entry) => ({
      kind: 'trade' as const,
      timeMs: Number(entry.traded_at || entry.close_time || entry.created_at || 0),
      key: getJournalEntryStableKey(entry),
      entry,
    })),
    ...sortedCashflows.map((op) => ({
      kind: 'balance' as const,
      timeMs: op.time_ms,
      key: `mt5:${op.id}`,
      op,
    })),
  ].sort((a, b) => a.timeMs - b.timeMs || compareJournalChronoKeys(a.key, b.key));

  for (const ev of timelineEvents) {
    if (ev.kind === 'balance') {
      const op = ev.op;
      const amt = roundTo(op.amount ?? 0, 2);
      netCashflow = roundTo(netCashflow + amt, 2);
      if (op.op_type === 'DEPOSIT' || op.op_type === 'TRANSFER_IN') {
        totalDeposits = roundTo(totalDeposits + amt, 2);
        depositCount += 1;
      } else if (op.op_type === 'WITHDRAWAL' || op.op_type === 'TRANSFER_OUT') {
        totalWithdrawals = roundTo(totalWithdrawals + Math.abs(amt), 2);
        withdrawalCount += 1;
      } else {
        totalAdjustments = roundTo(totalAdjustments + amt, 2);
      }

      runningBalance = roundTo(runningBalance + amt, 2);
      accountCurve.push({
        kind: 'balance',
        id: op.id,
        timeMs: op.time_ms,
        label: op.label,
        detail: op.comment || op.label,
        amount: amt,
        cumTradingPnl: cumPnl,
        runningBalance,
        twrPct: roundTo((twrFactor - 1) * 100, 2),
        drawdownUsd: roundTo(Math.max(0, peakPnl - cumPnl), 2),
        opType: op.op_type,
      });

      const dateKey = local(op.time_ms || Date.now()).day;
      const existing = dailyMap.get(dateKey) ?? {
        dateKey,
        pnl: 0,
        count: 0,
        wins: 0,
        losses: 0,
        pipsByGroup: new Map<string, number>(),
        netCashflow: 0,
        balanceOpsCount: 0,
        entries: [],
      };
      existing.netCashflow = roundTo(existing.netCashflow + amt, 2);
      existing.balanceOpsCount += 1;
      dailyMap.set(dateKey, existing);
      continue;
    }

    const e = ev.entry;
    if (e.status === 'win') {
      if (!sql) winCount += 1;
      if (runStreakType === 'win') {
        runStreakCount += 1;
      } else {
        runStreakType = 'win';
        runStreakCount = 1;
      }
      if (runStreakCount > maxWinStreak) maxWinStreak = runStreakCount;
    } else if (e.status === 'loss') {
      if (!sql) lossCount += 1;
      if (runStreakType === 'loss') {
        runStreakCount += 1;
      } else {
        runStreakType = 'loss';
        runStreakCount = 1;
      }
      if (runStreakCount > maxLossStreak) maxLossStreak = runStreakCount;
    } else if (!sql && e.status === 'breakeven') {
      breakevenCount += 1;
    }

    const pnlVal = e.pnl ?? 0;
    pnls.push(pnlVal);
    if (!sql) {
      netPnl += pnlVal;
      totalCommission += e.commission ?? 0;
      totalSwap += e.swap ?? 0;
      totalFees += e.fee ?? 0;

      if (pnlVal > 0) {
        grossProfit += pnlVal;
      } else if (pnlVal < 0) {
        grossLoss += Math.abs(pnlVal);
      }

      if (activeFields.lots && e.lots !== null && Number.isFinite(e.lots)) {
        totalLots += e.lots;
        lotsCount += 1;
      }

      if (activeFields.rr && e.rr !== null && Number.isFinite(e.rr)) {
        rrSum += e.rr;
        rrCount += 1;
        if (e.status === 'win') {
          winRrSum += e.rr;
          winRrCount += 1;
        } else if (e.status === 'loss') {
          lossRrSum += Math.abs(e.rr);
          lossRrCount += 1;
        }
      }

      const durMs = entryDurationMs(e);
      if (durMs !== null) {
        holdSum += durMs;
        holdCount += 1;
        if (e.status === 'win') {
          winHoldSum += durMs;
          winHoldCount += 1;
        } else if (e.status === 'loss') {
          lossHoldSum += durMs;
          lossHoldCount += 1;
        }
      }
    }
    const { pips: pipsVal, pip_group: pipGroup } = tradePips(e);

    if (e.pnl !== null) {
      if (!bestTrade || (bestTrade.pnl ?? -Infinity) < e.pnl) bestTrade = e;
      if (!worstTrade || (worstTrade.pnl ?? Infinity) > e.pnl) worstTrade = e;
    }

    // Time-Weighted Return (TWR) isolates trading % from mid-period deposits/withdrawals
    // Never silently skip an unfunded trade and present a partial return.
    if (runningBalance <= 0) twrValid = false;
    if (twrValid) {
      const subRet = Math.max(-1, pnlVal / runningBalance);
      twrFactor *= 1 + subRet;
      if (twrFactor > twrPeak) twrPeak = twrFactor;
      const ddPct = twrPeak > 0 ? ((twrPeak - twrFactor) / twrPeak) * 100 : 0;
      if (ddPct > maxTwrDdPct) maxTwrDdPct = ddPct;
    }

    cumPnl = roundTo(cumPnl + pnlVal, 2);
    if (cumPnl > peakPnl) peakPnl = cumPnl;
    const dd = roundTo(peakPnl - cumPnl, 2);
    if (dd > maxDrawdown) maxDrawdown = dd;
    runningBalance = roundTo(runningBalance + pnlVal, 2);
    const twrPctNow = roundTo((twrFactor - 1) * 100, 2);

    const tradedAtMs = Number(e.traded_at || e.close_time || e.created_at || 0);
    equityCurve.push({
      id: e.id,
      title: formatEntryDisplayTitle(e),
      symbol: e.symbol || '—',
      tradedAt: tradedAtMs,
      pnl: roundTo(pnlVal, 2),
      cumPnl,
      drawdown: dd,
      rr: e.rr,
    });

    accountCurve.push({
      kind: 'trade',
      id: e.id,
      timeMs: tradedAtMs,
      label: `${e.symbol || 'Trade'} ${e.side || ''}`.trim(),
      detail: formatEntryDisplayTitle(e),
      amount: roundTo(pnlVal, 2),
      cumTradingPnl: cumPnl,
      runningBalance,
      twrPct: twrPctNow,
      drawdownUsd: dd,
    });

    const dateKey = local(tradedAtMs || Date.now()).day;
    const existing = dailyMap.get(dateKey) ?? {
      dateKey,
      pnl: 0,
      count: 0,
      wins: 0,
      losses: 0,
      pipsByGroup: new Map<string, number>(),
      netCashflow: 0,
      balanceOpsCount: 0,
      entries: [],
    };
    existing.pnl = roundTo(existing.pnl + pnlVal, 2);
    existing.count += 1;
    if (e.status === 'win') existing.wins += 1;
    if (e.status === 'loss') existing.losses += 1;
    if (pipsVal != null && pipGroup) {
      existing.pipsByGroup.set(pipGroup, roundTo((existing.pipsByGroup.get(pipGroup) ?? 0) + pipsVal, 2));
    }
    existing.entries.push(e);
    dailyMap.set(dateKey, existing);
  }

  let streakType: 'win' | 'loss' | 'none' = 'none';
  let streakCount = 0;
  for (let i = chronological.length - 1; i >= 0; i -= 1) {
    const st = chronological[i].status;
    if (st === 'breakeven') continue;
    if (streakType === 'none') {
      streakType = st === 'win' ? 'win' : 'loss';
      streakCount = 1;
    } else if (st === streakType) {
      streakCount += 1;
    } else {
      break;
    }
  }

  const decided = winCount + lossCount;
  const winRatePct = decided > 0 ? roundTo(sql?.winRatePct ?? (winCount / decided) * 100, 1) : null;
  const lossRatePct = decided > 0 ? roundTo(sql?.lossRatePct ?? (lossCount / decided) * 100, 1) : null;
  const avgWin = winCount > 0 ? roundTo(grossProfit / winCount, 2) : null;
  const avgLoss = lossCount > 0 ? roundTo(-grossLoss / lossCount, 2) : null;
  const profitFactor =
    grossLoss > 0 ? roundTo(sql?.profitFactor ?? grossProfit / grossLoss, 2) : grossProfit > 0 ? Infinity : null;
  const payoffRatio =
    avgWin !== null && avgLoss !== null && Math.abs(avgLoss) > 0
      ? roundTo(avgWin / Math.abs(avgLoss), 2)
      : null;

  const expectancyUsd = closed.length > 0 ? roundTo(sql?.avgPnl ?? netPnl / closed.length, 2) : null;
  let expectancyR: number | null = null;
  if (winRrCount > 0 && lossRrCount > 0 && winRatePct !== null && lossRatePct !== null) {
    const wr = winRatePct / 100;
    const lr = lossRatePct / 100;
    expectancyR = roundTo(wr * (winRrSum / winRrCount) - lr * (lossRrSum / lossRrCount), 2);
  } else if (rrCount > 0) {
    expectancyR = roundTo(rrSum / rrCount, 2);
  }

  let sharpeRatio: number | null = null;
  let sortinoRatio: number | null = null;
  let sqn: number | null = null;
  if (pnls.length >= 2) {
    const mean = netPnl / pnls.length;
    const variance = pnls.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (pnls.length - 1);
    const stdev = Math.sqrt(variance);
    if (stdev > 1e-9) {
      sharpeRatio = roundTo(mean / stdev, 2);
      sqn = roundTo(Math.sqrt(Math.min(pnls.length, 100)) * (mean / stdev), 2);
    }
    const downsideSq = pnls.reduce((acc, v) => acc + (v < 0 ? v * v : 0), 0) / pnls.length;
    const downsideDev = Math.sqrt(downsideSq);
    if (downsideDev > 1e-9) {
      sortinoRatio = roundTo(mean / downsideDev, 2);
    }
  }

  const endingBalance =
    startingBalance !== null ? roundTo(startingBalance + netPnl + netCashflow, 2) : null;
  const returnPct =
    twrValid && closed.length > 0 ? roundTo((twrFactor - 1) * 100, 2) : null;
  const maxDrawdownPct =
    twrValid && maxTwrDdPct > 0 ? roundTo(maxTwrDdPct, 2) : null;
  const recoveryFactor =
    maxDrawdown > 0 ? roundTo(netPnl / maxDrawdown, 2) : netPnl > 0 && closed.length > 0 ? Infinity : null;

  const dailyBars = Array.from(dailyMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const tradingDayBars = dailyBars.filter((d) => d.count > 0);
  let greenDays = 0;
  let redDays = 0;
  let bestDay: JournalDayBucket | null = null;
  let worstDay: JournalDayBucket | null = null;
  for (const d of tradingDayBars) {
    const result = tradingDayResult(d.pnl);
    if (result === 'green') greenDays += 1;
    else if (result === 'red') redDays += 1;
    if (!bestDay || d.pnl > bestDay.pnl) bestDay = d;
    if (!worstDay || d.pnl < worstDay.pnl) worstDay = d;
  }
  const activeDaysDecided = greenDays + redDays;
  const greenDayPct = activeDaysDecided > 0 ? roundTo((greenDays / activeDaysDecided) * 100, 1) : null;
  const avgDailyPnl = tradingDayBars.length > 0 ? roundTo(netPnl / tradingDayBars.length, 2) : null;

  let performanceScore: JournalPerformanceScore | null = null;
  if (closed.length >= 1) {
    const winRateScore = roundTo(Math.min(25, ((winRatePct ?? 0) / 70) * 25), 1);
    const pfCapped = profitFactor === Infinity ? 3.5 : Math.min(3.5, Math.max(0, profitFactor ?? 0));
    const profitFactorScore = roundTo((pfCapped / 3.5) * 25, 1);
    const payoffCapped = Math.min(
      3,
      Math.max(0, payoffRatio ?? (expectancyR !== null && expectancyR > 0 ? 1.5 : 0)),
    );
    const payoffScore = roundTo((payoffCapped / 3) * 25, 1);
    const ddPenalty =
      grossProfit > 0 ? Math.min(1, maxDrawdown / Math.max(grossProfit, 1)) : maxDrawdown > 0 ? 1 : 0;
    const greenFactor = (greenDayPct ?? 50) / 100;
    const consistencyScore = roundTo(((1 - ddPenalty) * 0.6 + greenFactor * 0.4) * 25, 1);
    const overall = roundTo(
      Math.max(0, Math.min(100, winRateScore + profitFactorScore + payoffScore + consistencyScore)),
      0,
    );
    performanceScore = {
      overall,
      winRateScore,
      profitFactorScore,
      payoffScore,
      consistencyScore,
    };
  }

  const behavior = dailyBehavior(closed, time => local(time).day);

  function buildGroup(keyFn: (e: JournalEntry) => string | string[], sortByKey = false): JournalGroupStat[] {
    const map = new Map<
      string,
      {
        count: number;
        wins: number;
        losses: number;
        netPnl: number;
        grossProfit: number;
        grossLoss: number;
        totalLots: number;
        pipsSum: number;
        pipsCount: number;
        pipGroups: Set<string>;
        rrSum: number;
        rrCount: number;
        holdSum: number;
        holdCount: number;
      }
    >();
    function addEntry(e: JournalEntry, key: string) {
      const k = key.trim() || 'Unspecified';
      const cur = map.get(k) ?? {
        count: 0,
        wins: 0,
        losses: 0,
        netPnl: 0,
        grossProfit: 0,
        grossLoss: 0,
        totalLots: 0,
        pipsSum: 0,
        pipsCount: 0,
        pipGroups: new Set<string>(),
        rrSum: 0,
        rrCount: 0,
        holdSum: 0,
        holdCount: 0,
      };
      cur.count += 1;
      if (e.status === 'win') cur.wins += 1;
      if (e.status === 'loss') cur.losses += 1;
      const pVal = e.pnl ?? 0;
      cur.netPnl += pVal;
      if (pVal > 0) cur.grossProfit += pVal;
      else if (pVal < 0) cur.grossLoss += Math.abs(pVal);
      if (activeFields.lots && e.lots !== null && Number.isFinite(e.lots)) cur.totalLots += e.lots;
      const { pips: pipsV, pip_group } = tradePips(e);
      if (pipsV !== null && pip_group) {
        cur.pipGroups.add(pip_group);
        cur.pipsSum += pipsV;
        cur.pipsCount += 1;
      }
      if (activeFields.rr && e.rr !== null && Number.isFinite(e.rr)) {
        cur.rrSum += e.rr;
        cur.rrCount += 1;
      }
      const dMs = entryDurationMs(e);
      if (dMs !== null) {
        cur.holdSum += dMs;
        cur.holdCount += 1;
      }
      map.set(k, cur);
    }
    for (const e of closed) {
      const keys = keyFn(e);
      if (typeof keys === 'string') addEntry(e, keys);
      else if (!keys.length) addEntry(e, '');
      else for (const key of new Set(keys)) addEntry(e, key);
    }
    const list = Array.from(map.entries()).map(([name, s]) => {
      const dec = s.wins + s.losses;
      return {
        name,
        count: s.count,
        wins: s.wins,
        losses: s.losses,
        winRatePct: dec > 0 ? roundTo((s.wins / dec) * 100, 1) : null,
        netPnl: roundTo(s.netPnl, 2),
        grossProfit: roundTo(s.grossProfit, 2),
        grossLoss: roundTo(s.grossLoss, 2),
        profitFactor:
          s.grossLoss > 0 ? roundTo(s.grossProfit / s.grossLoss, 2) : s.grossProfit > 0 ? Infinity : null,
        totalLots: roundTo(s.totalLots, 2),
        totalPips: s.pipsCount === s.count && s.pipGroups.size === 1 ? roundTo(s.pipsSum, 2) : null,
        avgRR: s.rrCount > 0 ? roundTo(s.rrSum / s.rrCount, 2) : null,
        avgHoldMs: s.holdCount > 0 ? Math.round(s.holdSum / s.holdCount) : null,
      };
    });
    if (sortByKey) {
      return list.sort((a, b) => a.name.localeCompare(b.name));
    }
    return list.sort((a, b) => b.count - a.count || b.netPnl - a.netPnl);
  }

  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekdayOrder: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

  return {
    totalEntries: totalUnitCount,
    closedCount: closed.length,
    openCount,
    plannedCount,
    winCount,
    lossCount,
    breakevenCount,
    winRatePct,
    lossRatePct,
    netPnl: roundTo(netPnl, 2),
    grossProfit: roundTo(grossProfit, 2),
    grossLoss: roundTo(grossLoss, 2),
    totalCommission: roundTo(totalCommission, 2),
    totalSwap: roundTo(totalSwap, 2),
    totalFees: roundTo(totalFees, 2),
    returnPct,
    profitFactor,
    payoffRatio,
    expectancyUsd,
    expectancyR,
    avgPnl: expectancyUsd,
    avgWin,
    avgLoss,
    avgRR: rrCount > 0 ? roundTo(rrSum / rrCount, 2) : null,
    bestTrade,
    worstTrade,
    totalLots: roundTo(totalLots, 2),
    avgLots: lotsCount > 0 ? roundTo(totalLots / lotsCount, 2) : null,
    pipGroups,
    selectedPipGroup: selectedPips?.name ?? '',
    totalPips: selectedPips?.net ?? null,
    avgPips: selectedPips?.average ?? null,
    avgWinPips: selectedPips?.avgWin ?? null,
    avgLossPips: selectedPips?.avgLoss ?? null,
    bestPips: selectedPips?.best ?? null,
    worstPips: selectedPips?.worst ?? null,
    avgHoldMs: holdCount > 0 ? Math.round(holdSum / holdCount) : null,
    avgWinHoldMs: winHoldCount > 0 ? Math.round(winHoldSum / winHoldCount) : null,
    avgLossHoldMs: lossHoldCount > 0 ? Math.round(lossHoldSum / lossHoldCount) : null,
    maxDrawdown,
    maxDrawdownPct,
    recoveryFactor,
    sharpeRatio,
    sortinoRatio,
    sqn,
    performanceScore,
    currentStreak: { type: streakType, count: streakCount },
    maxWinStreak,
    maxLossStreak,
    tradingDays: tradingDayBars.length,
    greenDays,
    redDays,
    greenDayPct,
    bestDay,
    worstDay,
    avgDailyPnl,
    avgRating: ratingCount > 0 ? roundTo(ratingSum / ratingCount, 1) : null,
    checklistAdherencePct: todosTotalAll > 0 ? roundTo((todosDoneAll / todosTotalAll) * 100, 1) : null,
    journaledRatePct: totalUnitCount > 0 ? roundTo((journaledCount / totalUnitCount) * 100, 1) : null,
    totalDeposits: roundTo(totalDeposits, 2),
    totalWithdrawals: roundTo(totalWithdrawals, 2),
    totalAdjustments: roundTo(totalAdjustments, 2),
    netCashflow: roundTo(netCashflow, 2),
    depositCount,
    withdrawalCount,
    balanceOpsCount: sortedCashflows.length,
    startingBalance,
    endingBalance,
    cashflowEvents: sortedCashflows,
    equityCurve,
    accountCurve,
    dailyBars,
    dailyMap,
    byTimeframe: activeFields.timeframe ? buildGroup(e => e.timeframe) : [],
    byTag: activeFields.tags ? buildGroup(e => e.tags) : [],
    byDuration: buildGroup(e => holdBand(entryDurationMs(e)))
      .sort((a, b) => holdBands.indexOf(a.name) - holdBands.indexOf(b.name)),
    bySequence: buildGroup(e => behavior.get(e)?.sequence ?? '', true),
    byPrevious: buildGroup(e => behavior.get(e)?.previous ?? ''),
    byRating: activeFields.rating ? buildGroup(e => e.rating ? e.rating + ' ★' : '', true) : [],
    bySymbol: buildGroup((e) => e.symbol),
    bySession: activeFields.session ? buildGroup((e) => e.session) : [],
    bySide: buildGroup((e) => e.side || 'Unspecified'),
    byEmotion: activeFields.emotion ? buildGroup((e) => e.emotion) : [],
    byReason: buildGroup((e) => e.reason || 'Manual'),
    byHour: buildGroup(e => local(Number(e.open_time || e.traded_at || e.created_at || 0)).hour,true),
    byWeekday: buildGroup(
      (e) =>
        weekdays[
          local(Number(e.traded_at || e.close_time || e.created_at || 0)).weekday
        ] || '—',
    ).sort((a, b) => (weekdayOrder[a.name] ?? 9) - (weekdayOrder[b.name] ?? 9)),
    activeFields,
    byCustomField: activeCustomDefs.map((def) => ({
      key: def.key,
      type: def.type,
      stats: buildGroup((e) => {
        const raw = e.custom_fields ?? {};
        const matchKey = Object.keys(raw).find((k) => k.toLowerCase() === def.key.toLowerCase());
        const val = matchKey ? String(raw[matchKey] ?? '').trim() : '';
        if (!val) return '';
        if (def.type === 'boolean') {
          const low = val.toLowerCase();
          return low === 'true' ? 'True' : low === 'false' ? 'False' : val;
        }
        if (def.type === 'rating') {
          const n = Math.round(Number(val));
          return Number.isFinite(n) && n >= 1 && n <= 5 ? `${n} ★` : val;
        }
        return val;
      }),
    })),
    unitEntries: closed,
  };
}

// ---------------- Trade Importers (MT5, Live Demo, Replay) ----------------

export function loadSimImportCandidates(source: 'live_demo' | 'replay'): ImportableTradeCandidate[] {
  const key = source === 'live_demo' ? LIVE_DEMO_SIM_STORAGE_KEY : REPLAY_SIM_STORAGE_KEY;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      openPositions?: ReplayPosition[];
      closedTrades?: ReplayClosedTrade[];
    };
    const out: ImportableTradeCandidate[] = [];
    for (const pos of parsed.openPositions ?? []) {
      out.push({
        source,
        sourceTradeId: `${source}:open:${pos.id}`,
        symbol: pos.symbol || pos.cleanSymbol || 'EURUSD',
        side: pos.side,
        lots: pos.lots,
        entryPrice: pos.openPrice,
        exitPrice: null,
        slPrice: pos.sl ?? null,
        tpPrice: pos.tp ?? null,
        pnl: roundTo(pos.netPnlUsd, 2),
        grossProfit: roundTo(pos.floatingGrossUsd, 2),
        commission: roundTo(pos.commissionUsd, 2),
        swap: roundTo(pos.swapUsd, 2),
        openTime: pos.openTime,
        closeTime: null,
        digits: pos.digits,
        tradedAt: pos.openTime,
        status: 'open',
        reason: 'Open Position',
        comment: source === 'live_demo' ? 'Live Demo' : 'Candle Replay',
      });
    }
    for (const tr of parsed.closedTrades ?? []) {
      out.push({
        source,
        sourceTradeId: `${source}:closed:${tr.id}`,
        symbol: tr.symbol || tr.cleanSymbol || 'EURUSD',
        side: tr.side,
        lots: tr.lots,
        entryPrice: tr.openPrice,
        exitPrice: tr.closePrice,
        slPrice: tr.sl ?? null,
        tpPrice: tr.tp ?? null,
        pnl: roundTo(tr.netPnlUsd, 2),
        grossProfit: roundTo(tr.grossPnlUsd, 2),
        commission: roundTo(tr.commissionUsd, 2),
        swap: roundTo(tr.swapUsd, 2),
        openTime: tr.openTime,
        closeTime: tr.closeTime,
        digits: tr.digits,
        tradedAt: tr.closeTime || tr.openTime,
        status: inferOutcomeFromPnl(tr.netPnlUsd, false),
        reason: tr.reason || 'Closed',
        comment: source === 'live_demo' ? 'Live Demo' : 'Candle Replay',
      });
    }
    out.sort((a, b) => b.tradedAt - a.tradedAt);
    return out;
  } catch {
    return [];
  }
}

export async function fetchMt5ImportCandidates(
  days = 30,
  symbolFilter = '*',
  status: Mt5Status,
): Promise<ImportableTradeCandidate[]> {
  if (!status.connected || !status.journal_terminal) throw new Error('Connect the locked MT5 terminal first.');
  const toMs = Date.now() + 60_000;
  const fromMs = Date.now() - Math.max(1, days) * 86_400_000;
  const res = await api.getTradeHistory(symbolFilter || '*', fromMs, toMs, true, undefined, status.journal_terminal);
  if (deriveMt5AccountKey({ ...res, connected: true }) !== deriveMt5AccountKey(status)) {
    throw new Error('MT5 account changed. Refresh the trade list.');
  }
  return mapMt5HistoryToCandidates(res.closed_trades ?? [], res.open_positions ?? [], res.symbol_specs);
}

export async function loadDayStartEntryOptions(params: {
  entries: JournalEntry[];
  accountKey: string;
  mt5Status: Mt5Status | null;
  dateStr: string;
  timeZone?: string;
}): Promise<{ options: DayStartEntryOption[]; error: string | null }> {
  if (!isValidIsoDayString(params.dateStr)) {
    return { options: [], error: null };
  }
  const dayStartMs = startOfLocalDayMs(params.dateStr, params.timeZone);
  const dayEndMs = endOfLocalDayMs(params.dateStr, params.timeZone);
  const map = new Map<string, DayStartEntryOption>();

  const acctCurrencyFallback = params.mt5Status?.account_currency || 'USD';

  for (const e of filterEntriesForAccountAndRange(params.entries, params.accountKey, null)) {
    const timeMs = getJournalEntryEffectiveTime(e);
    if (timeMs < dayStartMs || timeMs > dayEndMs) continue;
    const key = getJournalEntryStableKey(e);
    map.set(key, {
      key,
      entryId: e.id,
      entryKind: 'trade',
      source: e.source,
      symbol: e.symbol || '',
      side: e.side || '',
      status: e.status,
      lots: e.lots,
      entryPrice: e.entry_price,
      exitPrice: e.exit_price,
      digits: e.digits ?? null,
      pnl: e.pnl,
      timeMs,
      reason: e.reason || '',
      comment: '',
      title: formatEntryDisplayTitle(e),
      accountCurrency: e.account_currency || acctCurrencyFallback,
    });
  }

  let fetchError: string | null = null;
  const liveKey = deriveMt5AccountKey(params.mt5Status);
  if (params.mt5Status?.connected && params.mt5Status.journal_terminal && liveKey === params.accountKey) {
    try {
      const hist = await api.getTradeHistory('*', dayStartMs, dayEndMs, true, undefined, params.mt5Status.journal_terminal);
      if (deriveMt5AccountKey({ ...hist, connected: true }) !== liveKey) {
        throw new Error('MT5 account changed while loading trades. Refresh and try again.');
      }
      const ccy = hist.account_currency || acctCurrencyFallback;
      const candidates = mapMt5HistoryToCandidates(
        hist.closed_trades ?? [],
        hist.open_positions ?? [],
      );
      for (const c of candidates) {
        if (c.tradedAt < dayStartMs || c.tradedAt > dayEndMs) continue;
        const existing = map.get(c.sourceTradeId);
        map.set(c.sourceTradeId, {
          key: c.sourceTradeId,
          entryId: existing?.entryId ?? null,
          entryKind: 'trade',
          source: 'mt5',
          symbol: c.symbol || existing?.symbol || '',
          side: c.side,
          status: c.status,
          lots: c.lots,
          entryPrice: c.entryPrice,
          exitPrice: c.exitPrice,
          digits: c.digits ?? existing?.digits ?? null,
          pnl: c.pnl,
          timeMs: c.tradedAt,
          reason: c.reason || existing?.reason || '',
          comment: c.comment || '',
          title: existing?.title || `${c.symbol} ${c.side === 'BUY' ? 'Long' : 'Short'}`,
          accountCurrency: ccy,
        });
      }

      for (const op of hist.balance_operations ?? []) {
        if (op.time_ms < dayStartMs || op.time_ms > dayEndMs) continue;
        const opKey = `mt5:${op.id}`;
        map.set(opKey, {
          key: opKey,
          entryId: null,
          entryKind: 'balance',
          balanceOpType: op.op_type,
          source: 'mt5',
          symbol: op.label,
          side: '',
          status: op.amount >= 0 ? 'win' : 'loss',
          lots: null,
          entryPrice: null,
          exitPrice: null,
          digits: null,
          pnl: op.amount,
          timeMs: op.time_ms,
          reason: op.comment || op.label,
          comment: op.comment || '',
          title: op.label,
          accountCurrency: ccy,
        });
      }
    } catch (err: any) {
      fetchError = err?.message || 'Could not load MT5 entries for this date';
    }
  }

  const list = Array.from(map.values()).sort(
    (a, b) => a.timeMs - b.timeMs || compareJournalChronoKeys(a.key, b.key),
  );

  return { options: list, error: fetchError };
}

export function mapMt5HistoryToCandidates(
  closedTrades: Mt5ClosedTrade[],
  openPositions: Mt5OpenPosition[],
  specs?: Record<string, BrokerSymbolSpec>,
): ImportableTradeCandidate[] {
  const out: ImportableTradeCandidate[] = [];

  for (const pos of openPositions) {
    out.push({
      source: 'mt5',
      sourceTradeId: `mt5:${pos.id}`,
      symbol: pos.symbol,
      pipRule: identifyPipRule(pos.symbol, specs?.[pos.symbol]),
      side: pos.side,
      lots: pos.lots,
      entryPrice: pos.open_price,
      exitPrice: pos.current_price ?? null,
      slPrice: pos.sl ?? null,
      tpPrice: pos.tp ?? null,
      pnl: roundTo(pos.net_pnl, 2),
      grossProfit: roundTo(pos.profit, 2),
      commission: roundTo(pos.commission, 2),
      swap: roundTo(pos.swap, 2),
      fee: roundTo(pos.fee, 2),
      openTime: pos.open_time,
      closeTime: null,
      digits: pos.digits ?? null,
      positionId: pos.position_id,
      tradedAt: pos.open_time,
      status: 'open',
      reason: pos.reason || 'Open',
      comment: pos.comment || '',
    });
  }

  for (const tr of closedTrades) {
    out.push({
      source: 'mt5',
      sourceTradeId: `mt5:${tr.id}`,
      symbol: tr.symbol,
      pipRule: identifyPipRule(tr.symbol, specs?.[tr.symbol]),
      side: tr.side,
      lots: tr.lots,
      entryPrice: tr.open_price,
      exitPrice: tr.close_price,
      slPrice: tr.sl ?? null,
      tpPrice: tr.tp ?? null,
      pnl: roundTo(tr.net_pnl, 2),
      grossProfit: roundTo(tr.profit, 2),
      commission: roundTo(tr.commission, 2),
      swap: roundTo(tr.swap, 2),
      fee: roundTo(tr.fee, 2),
      openTime: tr.open_time,
      closeTime: tr.close_time,
      digits: tr.digits ?? null,
      positionId: tr.position_id,
      tradedAt: tr.close_time || tr.open_time,
      status: inferOutcomeFromPnl(tr.net_pnl, false),
      reason: tr.reason || 'Closed',
      comment: tr.comment || '',
    });
  }

  out.sort((a, b) => b.tradedAt - a.tradedAt);
  return out;
}

export function candidateToJournalPayload(
  c: ImportableTradeCandidate,
  opts?: {
    defaultTimeframe?: string;
    accountKey?: string;
    accountCurrency?: string;
    isAutoSync?: boolean;
    pipOverrides?: PipOverrides;
  },
): JournalEntrySavePayload {
  const rr = computeTradeRR({
    side: c.side,
    entry_price: c.entryPrice,
    sl_price: c.slPrice,
    exit_price: c.status === 'open' ? null : c.exitPrice,
    tp_price: c.tpPrice,
  });
  const pips = computeTradePips({
    symbol: c.symbol,
    side: c.side,
    entry_price: c.entryPrice,
    exit_price: c.exitPrice,
    digits: c.digits,
    pip_rule: c.pipRule,
    overrides: opts?.pipOverrides,
  });
  const sourceLabel = c.source === 'mt5' ? 'MT5' : c.source === 'live_demo' ? 'Live Demo' : 'Replay';
  const sideLabel = c.side === 'BUY' ? 'Long' : 'Short';
  const session = inferTradingSession(c.openTime || c.tradedAt);
  const intro = opts?.isAutoSync
    ? `<p><strong>Synced from ${sourceLabel}</strong> (${c.reason}${c.comment ? ` · ${c.comment}` : ''})</p>`
    : `<p><strong>Imported from ${sourceLabel}</strong> (${c.reason}${c.comment ? ` · ${c.comment}` : ''})</p>`;
  return {
    title: `${c.symbol} ${sideLabel}`,
    symbol: c.symbol,
    timeframe: opts?.defaultTimeframe || '',
    side: c.side,
    status: c.status,
    session,
    lots: c.lots,
    entry_price: c.entryPrice,
    exit_price: c.exitPrice,
    sl_price: c.slPrice,
    tp_price: c.tpPrice,
    pnl: c.pnl,
    rr,
    gross_profit: c.grossProfit ?? null,
    commission: c.commission ?? null,
    swap: c.swap ?? null,
    fee: c.fee ?? null,
    pips,
    pip_rule: c.pipRule,
    pip_manual: false,
    reason: c.reason,
    open_time: c.openTime ?? null,
    close_time: c.closeTime ?? null,
    digits: c.digits ?? null,
    account_key: opts?.accountKey || '',
    account_currency: opts?.accountCurrency || '',
    position_id: c.positionId ?? null,
    emotion: '',
    rating: 0,
    tags: [sourceLabel],
    custom_fields: {},
    traded_at: c.tradedAt,
    source: c.source,
    source_trade_id: c.sourceTradeId,
    content_html: intro,
    todos_total: 0,
    todos_done: 0,
  };
}

// ---------------- Export Helpers ----------------

function triggerBlobDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function exportJournalAsJson(entries: JournalEntry[], timeZone?: string): void {
  const stamp = toLocalDateKey(Date.now(), timeZone);
  triggerBlobDownload(
    `rawcharting-trade-journal-${stamp}.json`,
    JSON.stringify(entries, null, 2),
    'application/json;charset=utf-8',
  );
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export interface CsvExportOptions {
  balanceOps?: Mt5BalanceOperation[];
  startLabel?: string;
  endLabel?: string;
  hiddenFields?: ReadonlyArray<string>;
  customFieldDefs?: ReadonlyArray<JournalCustomFieldDef>;
  timeZone?: string;
}

const JOURNAL_SNAPSHOT_SRC_RE =
  /^\/api\/storage\/journal\/snapshots\/([A-Za-z0-9_-]{4,64}\.(png|jpe?g|webp))$/i;
const JOURNAL_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const EXPORT_YIELD_INTERVAL = 150;
const EXPORT_WEBP_CONCURRENCY = 4;

export type JournalXlsxImageSpec = { filename?: string; data_url?: string };

export interface JournalExportRow {
  kind: 'trade' | 'cashflow';
  values: Array<string | number>;
  imageSources: string[];
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function convertImageSrcToPngDataUrl(src: string): Promise<string | null> {
  try {
    let sourceUrl = src;
    let objectUrl: string | null = null;
    if (!src.startsWith('data:')) {
      const res = await fetch(src);
      if (!res.ok) return null;
      objectUrl = URL.createObjectURL(await res.blob());
      sourceUrl = objectUrl;
    }
    try {
      return await new Promise<string | null>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, img.naturalWidth);
          canvas.height = Math.max(1, img.naturalHeight);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = () => resolve(null);
        img.src = sourceUrl;
      });
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return null;
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const count = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx]);
      }
    }),
  );
}

function normalizeExportCell(v: unknown): string | number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  return String(v ?? '');
}

function formatExportCashflowNote(op: Mt5BalanceOperation): string {
  const label = (op.label || '').trim();
  const comment = (op.comment || '').trim();
  const parts: string[] = [];
  if (label) parts.push(label);
  if (comment && comment.toLowerCase() !== label.toLowerCase()) {
    parts.push(comment);
  } else if (op.deal_ticket) {
    parts.push(`Deal #${op.deal_ticket}`);
  }
  return parts.join(' · ');
}

function prepareJournalExportMeta(entries: JournalEntry[], opts?: CsvExportOptions) {
  const hiddenSet = new Set(sanitizeHiddenBuiltinFields(opts?.hiddenFields ?? []));
  const customKeys =
    opts?.customFieldDefs !== undefined
      ? sanitizeCustomFieldDefs(opts.customFieldDefs).map((d) => d.key)
      : collectKnownCustomFieldKeys(entries);
  const customKeysLower = customKeys.map((k) => k.toLowerCase());

  const activeFieldCols: Array<{
    fid?: string;
    header: string;
    getVal: (e: JournalEntry) => unknown;
    getCashflowVal?: (op: Mt5BalanceOperation) => unknown;
  }> = [
    {
      header: 'Symbol',
      getVal: (e) => e.symbol,
      getCashflowVal: (op) => op.label || 'Transaction',
    },
    { fid: 'timeframe', header: 'Timeframe', getVal: (e) => e.timeframe },
    { fid: 'setup', header: 'Setup', getVal: (e) => e.setup ?? '' },
    {
      header: 'Direction',
      getVal: (e) => e.side,
      getCashflowVal: (op) => (op.amount >= 0 ? 'IN' : 'OUT'),
    },
    {
      header: 'Outcome',
      getVal: (e) => JOURNAL_OUTCOME_META[e.status]?.label || e.status,
      getCashflowVal: () => 'Transaction',
    },
    {
      header: 'Open Time',
      getVal: (e) => {
        const ts = Number(e.open_time || e.traded_at || e.created_at || 0);
        return ts ? formatInZoneCsvDateTime(ts, opts?.timeZone) : '';
      },
      getCashflowVal: (op) =>
        op.time_ms ? formatInZoneCsvDateTime(op.time_ms, opts?.timeZone) : '',
    },
    {
      header: 'Close Time',
      getVal: (e) => {
        const ts = Number(
          e.close_time || (e.status !== 'open' && e.status !== 'planned' ? (e.traded_at || 0) : 0),
        );
        return ts ? formatInZoneCsvDateTime(ts, opts?.timeZone) : '';
      },
    },
    { fid: 'session', header: 'Session', getVal: (e) => e.session },
    { fid: 'lots', header: 'Lots', getVal: (e) => e.lots ?? '' },
    { fid: 'pips', header: 'Pip group', getVal: (e) => tradePips(e).pip_group ?? '' },
    { fid: 'pips', header: 'Pip size', getVal: (e) => e.pip_size ?? '' },
    { fid: 'pips', header: 'Pips', getVal: (e) => entryEffectivePips(e) ?? '' },
    { header: 'Entry Price', getVal: (e) => e.entry_price ?? '' },
    { header: 'Exit Price', getVal: (e) => e.exit_price ?? '' },
    { header: 'Stop Loss', getVal: (e) => e.sl_price ?? '' },
    { header: 'Take Profit', getVal: (e) => e.tp_price ?? '' },
    {
      header: 'Net P&L',
      getVal: (e) => e.pnl ?? '',
      getCashflowVal: (op) => roundTo(op.amount, 2),
    },
    { fid: 'rr', header: 'R:R', getVal: (e) => e.rr ?? '' },
    { fid: 'emotion', header: 'Mindset / Emotion', getVal: (e) => e.emotion },
    { fid: 'rating', header: 'Execution Rating', getVal: (e) => e.rating || '' },
    { fid: 'tags', header: 'Tags', getVal: (e) => e.tags.join(', ') },
  ];

  const visibleCols = activeFieldCols.filter((c) => !c.fid || !hiddenSet.has(c.fid));
  const headers = [...visibleCols.map((c) => c.header), ...customKeys, 'Notes'];

  type ExportEvent =
    | { kind: 'trade'; timeMs: number; chronoKey: string; entry: JournalEntry }
    | { kind: 'cashflow'; timeMs: number; chronoKey: string; op: Mt5BalanceOperation };

  const events: ExportEvent[] = [
    ...entries.map((entry) => ({
      kind: 'trade' as const,
      timeMs: getJournalEntryEffectiveTime(entry),
      chronoKey: getJournalEntryStableKey(entry),
      entry,
    })),
    ...(opts?.balanceOps ?? []).map((op) => ({
      kind: 'cashflow' as const,
      timeMs: Number(op.time_ms || 0),
      chronoKey: `mt5:${op.id}`,
      op,
    })),
  ];

  events.sort(
    (a, b) => a.timeMs - b.timeMs || compareJournalChronoKeys(a.chronoKey, b.chronoKey),
  );

  const cleanSeg = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const stamp = toLocalDateKey(Date.now(), opts?.timeZone);
  const rangePart =
    opts?.startLabel || opts?.endLabel
      ? `${cleanSeg(opts.startLabel || 'start')}_to_${cleanSeg(opts.endLabel || 'present')}`
      : stamp;

  return {
    visibleCols,
    customKeys,
    customKeysLower,
    headers,
    events,
    tradeCount: entries.length,
    cashflowCount: (opts?.balanceOps ?? []).length,
    filenameStem: `rawcharting-trade-journal-${rangePart}`,
  };
}

function buildExportRow(
  ev: ReturnType<typeof prepareJournalExportMeta>['events'][number],
  visibleCols: ReturnType<typeof prepareJournalExportMeta>['visibleCols'],
  customKeysLower: string[],
): JournalExportRow {
  if (ev.kind === 'cashflow') {
    const values = new Array<string | number>(visibleCols.length + customKeysLower.length + 1);
    let pos = 0;
    for (const c of visibleCols) {
      values[pos++] = normalizeExportCell(c.getCashflowVal ? c.getCashflowVal(ev.op) : '');
    }
    for (let i = 0; i < customKeysLower.length; i++) values[pos++] = '';
    values[pos] = formatExportCashflowNote(ev.op);
    return { kind: 'cashflow', values, imageSources: [] };
  }

  const e = ev.entry;
  const note = extractNoteContent(e.content_html);
  const values = new Array<string | number>(visibleCols.length + customKeysLower.length + 1);
  let pos = 0;
  for (const c of visibleCols) {
    values[pos++] = normalizeExportCell(c.getVal(e));
  }
  if (customKeysLower.length > 0) {
    const rawCustom = e.custom_fields;
    if (rawCustom) {
      const lowerMap = new Map<string, string>();
      for (const rk in rawCustom) {
        if (Object.prototype.hasOwnProperty.call(rawCustom, rk)) {
          const lk = rk.toLowerCase();
          if (!lowerMap.has(lk)) lowerMap.set(lk, String(rawCustom[rk] ?? ''));
        }
      }
      for (const lk of customKeysLower) {
        values[pos++] = lowerMap.get(lk) ?? '';
      }
    } else {
      for (let i = 0; i < customKeysLower.length; i++) values[pos++] = '';
    }
  }
  values[pos] = note.text;
  return { kind: 'trade', values, imageSources: note.images };
}

export function buildJournalExportTable(
  entries: JournalEntry[],
  opts?: CsvExportOptions,
): {
  headers: string[];
  rows: JournalExportRow[];
  rowCount: number;
  tradeCount: number;
  cashflowCount: number;
  filenameStem: string;
} {
  const meta = prepareJournalExportMeta(entries, opts);
  const rows = meta.events.map((ev) =>
    buildExportRow(ev, meta.visibleCols, meta.customKeysLower),
  );
  return {
    headers: meta.headers,
    rows,
    rowCount: meta.events.length,
    tradeCount: meta.tradeCount,
    cashflowCount: meta.cashflowCount,
    filenameStem: meta.filenameStem,
  };
}

export async function buildJournalExportTableAsync(
  entries: JournalEntry[],
  opts?: CsvExportOptions,
): Promise<{
  headers: string[];
  rows: JournalExportRow[];
  rowCount: number;
  tradeCount: number;
  cashflowCount: number;
  filenameStem: string;
}> {
  const meta = prepareJournalExportMeta(entries, opts);
  const rows: JournalExportRow[] = new Array(meta.events.length);
  for (let i = 0; i < meta.events.length; i++) {
    rows[i] = buildExportRow(meta.events[i], meta.visibleCols, meta.customKeysLower);
    if (i > 0 && i % EXPORT_YIELD_INTERVAL === 0) {
      await yieldToMain();
    }
  }
  return {
    headers: meta.headers,
    rows,
    rowCount: meta.events.length,
    tradeCount: meta.tradeCount,
    cashflowCount: meta.cashflowCount,
    filenameStem: meta.filenameStem,
  };
}

export function buildJournalCsvContent(
  entries: JournalEntry[],
  opts?: CsvExportOptions,
): { csv: string; rowCount: number; tradeCount: number; cashflowCount: number; filename: string } {
  const table = buildJournalExportTable(entries, opts);
  const rows = table.rows.map((r) => r.values.map(csvCell).join(','));
  const csv = '\uFEFF' + [table.headers.join(','), ...rows].join('\r\n');
  return {
    csv,
    rowCount: table.rowCount,
    tradeCount: table.tradeCount,
    cashflowCount: table.cashflowCount,
    filename: `${table.filenameStem}.csv`,
  };
}

export function exportJournalAsCsv(
  entries: JournalEntry[],
  opts?: CsvExportOptions,
): { rowCount: number; tradeCount: number; cashflowCount: number; filename: string } {
  const result = buildJournalCsvContent(entries, opts);
  triggerBlobDownload(result.filename, result.csv, 'text/csv;charset=utf-8');
  return {
    rowCount: result.rowCount,
    tradeCount: result.tradeCount,
    cashflowCount: result.cashflowCount,
    filename: result.filename,
  };
}

export async function exportJournalAsXlsx(
  entries: JournalEntry[],
  opts?: CsvExportOptions & { sheetName?: string; onProgress?: (label: string) => void },
): Promise<{
  rowCount: number;
  tradeCount: number;
  cashflowCount: number;
  imageCount: number;
  skippedImageCount: number;
  filename: string;
}> {
  opts?.onProgress?.('Preparing…');
  const table = await buildJournalExportTableAsync(entries, opts);
  const filename = `${table.filenameStem}.xlsx`;

  // Collect unique WebP sources and convert with bounded concurrency so large journals never spike RAM.
  const webpSources: string[] = [];
  const webpSet = new Set<string>();
  for (const row of table.rows) {
    for (const src of row.imageSources) {
      const snapMatch = JOURNAL_SNAPSHOT_SRC_RE.exec(src);
      const isWebp =
        (snapMatch && snapMatch[2].toLowerCase() === 'webp') ||
        /^data:image\/webp;/i.test(src);
      if (isWebp && !webpSet.has(src)) {
        webpSet.add(src);
        webpSources.push(src);
      }
    }
  }

  const webpCache = new Map<string, string | null>();
  if (webpSources.length > 0) {
    opts?.onProgress?.(`Converting ${webpSources.length} pics…`);
    await runWithConcurrency(webpSources, EXPORT_WEBP_CONCURRENCY, async (src) => {
      webpCache.set(src, await convertImageSrcToPngDataUrl(src));
    });
  }

  let clientSkipped = 0;
  const rows: Array<{ values: Array<string | number>; images: JournalXlsxImageSpec[] }> =
    new Array(table.rows.length);
  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const images: JournalXlsxImageSpec[] = [];
    for (const src of row.imageSources) {
      const snapMatch = JOURNAL_SNAPSHOT_SRC_RE.exec(src);
      if (snapMatch) {
        const [, snapFile, ext] = snapMatch;
        if (ext.toLowerCase() === 'webp') {
          const converted = webpCache.get(src);
          if (converted) images.push({ data_url: converted });
          else clientSkipped += 1;
        } else {
          images.push({ filename: snapFile });
        }
      } else if (JOURNAL_IMAGE_DATA_URL_RE.test(src)) {
        if (/^data:image\/webp;/i.test(src)) {
          const converted = webpCache.get(src);
          if (converted) images.push({ data_url: converted });
          else clientSkipped += 1;
        } else {
          images.push({ data_url: src });
        }
      }
    }
    rows[i] = { values: row.values, images };
    if (i > 0 && i % EXPORT_YIELD_INTERVAL === 0) {
      await yieldToMain();
    }
  }

  opts?.onProgress?.('Building Excel…');
  const res = await fetch('/api/storage/journal/export/xlsx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename,
      sheet_name: opts?.sheetName || 'Journal',
      headers: table.headers,
      rows,
    }),
  });
  if (res.status === 404) {
    throw new Error('Restart the RawCharting backend to enable Excel (.xlsx) export.');
  }
  if (!res.ok) {
    throw new Error(`Could not export Excel file (${res.status}).`);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);

  const attachedHeader = Number(res.headers.get('X-Attached-Images') || 0);
  const skippedHeader = Number(res.headers.get('X-Skipped-Images') || 0);
  return {
    rowCount: table.rowCount,
    tradeCount: table.tradeCount,
    cashflowCount: table.cashflowCount,
    imageCount: Number.isFinite(attachedHeader) ? attachedHeader : 0,
    skippedImageCount: (Number.isFinite(skippedHeader) ? skippedHeader : 0) + clientSkipped,
    filename,
  };
}

// ---------------- Cross-Tab, Account Settings & Server Sync Store ----------------

function createEmptyBucket(): JournalLocalBucket {
  return {
    historyComplete: false,
    activeEntryId: null,
    entries: [],
    dirtyIds: [],
    deletedIds: [],
    settings: {
      last_account_key: '',
      accounts: {},
      hidden_builtin_fields: [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
      builtin_fields_version: BUILTIN_FIELDS_VERSION,
      custom_field_defs: [],
      journal_timezone: 'local',
    },
    cashflowsByAccount: {},
  };
}

function normalizeBucket(raw: Partial<JournalLocalBucket> | null | undefined): JournalLocalBucket {
  const entries = Array.isArray(raw?.entries)
    ? sortJournalEntries(
        raw.entries
          .filter((e): e is JournalEntry => Boolean(e && typeof e === 'object' && typeof e.id === 'string'))
          .map((e) => normalizeJournalEntry(e)),
      )
    : [];
  const settingsRaw = raw?.settings;
  const settings: JournalSettingsResponse = {
    mt5_binding: settingsRaw?.mt5_binding,
    pip_overrides: settingsRaw?.pip_overrides,
    last_account_key: typeof settingsRaw?.last_account_key === 'string' ? settingsRaw.last_account_key : '',
    accounts:
      settingsRaw?.accounts && typeof settingsRaw.accounts === 'object' ? settingsRaw.accounts : {},
    hidden_builtin_fields:
      settingsRaw?.hidden_builtin_fields !== undefined
        ? withSetupDefault(
            sanitizeHiddenBuiltinFields(settingsRaw.hidden_builtin_fields),
            settingsRaw.builtin_fields_version,
          )
        : [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
    builtin_fields_version: settingsRaw?.builtin_fields_version ?? 0,
    custom_field_defs: sanitizeCustomFieldDefs(settingsRaw?.custom_field_defs),
    journal_timezone:
      typeof settingsRaw?.journal_timezone === 'string' && settingsRaw.journal_timezone.trim()
        ? settingsRaw.journal_timezone.trim()
        : 'local',
  };
  const cashflowsByAccount =
    raw?.cashflowsByAccount && typeof raw.cashflowsByAccount === 'object' ? raw.cashflowsByAccount : {};
  return {
    historyComplete: raw?.historyComplete === true && entries.length === raw.entries?.length,
    activeEntryId: typeof raw?.activeEntryId === 'string' ? raw.activeEntryId : null,
    entries,
    dirtyIds: Array.isArray(raw?.dirtyIds)
      ? raw.dirtyIds.filter((x): x is string => typeof x === 'string')
      : [],
    deletedIds: Array.isArray(raw?.deletedIds)
      ? raw.deletedIds.filter((x): x is string => typeof x === 'string')
      : [],
    settings,
    cashflowsByAccount,
  };
}

function loadMirror(): LocalJournalMirror {
  try {
    const raw = localStorage.getItem(JOURNAL_LOCAL_STORAGE_KEY);
    if (!raw) {
      return {
        activeEntryId: null,
        listOpen: true,
        detailsOpen: true,
        entries: [],
        dirtyIds: [],
        deletedIds: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<LocalJournalMirror>;
    const entries = Array.isArray(parsed.entries)
      ? sortJournalEntries(
          parsed.entries
            .filter((e): e is JournalEntry => Boolean(e && typeof e === 'object' && typeof e.id === 'string'))
            .map((e) => normalizeJournalEntry(e)),
        )
      : [];
    return {
      activeEntryId: typeof parsed.activeEntryId === 'string' ? parsed.activeEntryId : null,
      listOpen: parsed.listOpen !== false,
      detailsOpen: parsed.detailsOpen !== false,
      entries,
      dirtyIds: Array.isArray(parsed.dirtyIds)
        ? parsed.dirtyIds.filter((x): x is string => typeof x === 'string')
        : [],
      deletedIds: Array.isArray(parsed.deletedIds)
        ? parsed.deletedIds.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return {
      activeEntryId: null,
      listOpen: true,
      detailsOpen: true,
      entries: [],
      dirtyIds: [],
      deletedIds: [],
    };
  }
}

function loadLocalSettings(): JournalSettingsResponse {
  try {
    const raw = localStorage.getItem(JOURNAL_SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<JournalSettingsResponse>;
      return {
        last_account_key: typeof parsed.last_account_key === 'string' ? parsed.last_account_key : '',
        accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
        hidden_builtin_fields:
          parsed.hidden_builtin_fields !== undefined
            ? withSetupDefault(
                sanitizeHiddenBuiltinFields(parsed.hidden_builtin_fields),
                parsed.builtin_fields_version,
              )
            : [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
        builtin_fields_version: parsed.builtin_fields_version ?? 0,
        custom_field_defs: sanitizeCustomFieldDefs(parsed.custom_field_defs),
        journal_timezone:
          typeof parsed.journal_timezone === 'string' && parsed.journal_timezone.trim()
            ? parsed.journal_timezone.trim()
            : 'local',
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    last_account_key: '',
    accounts: {},
    hidden_builtin_fields: [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
    custom_field_defs: [],
    journal_timezone: 'local',
  };
}

function loadLocalCashflows(): Record<string, Mt5BalanceOperation[]> {
  try {
    const raw = localStorage.getItem(JOURNAL_CASHFLOWS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, Mt5BalanceOperation[]>;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function loadStoreMirror(): LocalJournalStoreMirror {
  try {
    const raw = localStorage.getItem(JOURNAL_STORE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalJournalStoreMirror>;
      const journals: JournalBook[] = Array.isArray(parsed.journals)
        ? parsed.journals
            .filter((j): j is JournalBook => Boolean(j && typeof j === 'object' && typeof j.id === 'string' && j.id.trim()))
            .map((j) => ({
              id: j.id.trim(),
              name: String(j.name || 'Journal').trim() || 'Journal',
              entry_count: typeof j.entry_count === 'number' ? j.entry_count : undefined,
              created_at: typeof j.created_at === 'number' ? j.created_at : undefined,
              updated_at: typeof j.updated_at === 'number' ? j.updated_at : undefined,
            }))
        : [];
      const fallbackJournals =
        journals.length > 0 ? journals : [{ id: DEFAULT_JOURNAL_ID, name: 'Main Journal' }];
      const activeIdRaw = typeof parsed.activeJournalId === 'string' ? parsed.activeJournalId.trim() : '';
      const activeJournalId = fallbackJournals.some((j) => j.id === activeIdRaw)
        ? activeIdRaw
        : fallbackJournals[0].id;
      const buckets: Record<string, JournalLocalBucket> = {};
      if (parsed.buckets && typeof parsed.buckets === 'object') {
        for (const [k, v] of Object.entries(parsed.buckets)) {
          if (k.trim()) buckets[k.trim()] = normalizeBucket(v);
        }
      }
      if (!buckets[activeJournalId]) {
        buckets[activeJournalId] = createEmptyBucket();
      }
      for (const book of fallbackJournals) {
        const bucket = buckets[book.id];
        if (bucket && (book.entry_count ?? 0) > bucket.entries.length + bucket.deletedIds.length)
          bucket.historyComplete = false;
      }
      const normalizedMirror: LocalJournalStoreMirror = {
        activeJournalId,
        journals: fallbackJournals,
        listOpen: parsed.listOpen !== false,
        detailsOpen: parsed.detailsOpen !== false,
        buckets,
      };
      return normalizedMirror;
    }
  } catch {
    // ignore parse errors and migrate from v1
  }

  const legacy = loadMirror();
  const legacySettings = loadLocalSettings();
  const legacyCashflows = loadLocalCashflows();
  return {
    activeJournalId: DEFAULT_JOURNAL_ID,
    journals: [
      {
        id: DEFAULT_JOURNAL_ID,
        name: 'Main Journal',
        entry_count: legacy.entries.length,
      },
    ],
    listOpen: legacy.listOpen,
    detailsOpen: legacy.detailsOpen,
    buckets: {
      [DEFAULT_JOURNAL_ID]: {
        historyComplete: false,
        activeEntryId: legacy.activeEntryId,
        entries: legacy.entries,
        dirtyIds: legacy.dirtyIds,
        deletedIds: legacy.deletedIds,
        settings: legacySettings,
        cashflowsByAccount: legacyCashflows,
      },
    },
  };
}

function saveStoreMirror(mirror: LocalJournalStoreMirror): boolean {
  try {
    localStorage.setItem(JOURNAL_STORE_STORAGE_KEY, JSON.stringify(mirror));
    return true;
  } catch {
    return false;
  }
}

export type JournalStoreEventReason =
  | 'sync'
  | 'save'
  | 'delete'
  | 'external'
  | 'settings'
  | 'sync_status'
  | 'mt5_sync'
  | 'journals';

export interface JournalStore {
  getJournals: () => JournalBook[];
  getActiveJournalId: () => string;
  getActiveJournal: () => JournalBook | null;
  loadJournalsFromServer: () => Promise<{ active_journal_id: string; journals: JournalBook[] }>;
  switchJournal: (journalId: string) => Promise<void>;
  createJournal: (name: string, opts?: { switchTo?: boolean }) => Promise<JournalBook>;
  renameJournal: (journalId: string, name: string) => Promise<JournalBook>;
  deleteJournal: (journalId: string) => Promise<void>;
  getEntries: () => JournalEntry[];
  hasCompleteHistory: () => boolean;
  getDashboardSummary?: () => JournalSummary | undefined;
  getEntry: (id: string) => JournalEntry | null;
  getBalanceOps: (accountKey: string) => Mt5BalanceOperation[];
  restoreCashflows: (jid: string, accountKey: string, ops: Mt5BalanceOperation[]) => void;
  getUiPrefs: () => { activeEntryId: string | null; listOpen: boolean; detailsOpen: boolean };
  setUiPrefs: (patch: Partial<{ activeEntryId: string | null; listOpen: boolean; detailsOpen: boolean }>) => void;
  recalculatePips: (overrides: PipOverrides, visible: boolean) => Promise<number>;
  enableSetupField: () => Promise<number>;
  bindTerminal: (jid: string, path: string, accountKey: string) => Promise<void>;
  getSettings: () => JournalSettingsResponse;
  getAccountConfig: (accountKey: string) => JournalAccountConfig | null;
  loadSettingsFromServer: (journalId?: string) => Promise<JournalSettingsResponse>;
  saveAccountConfig: (
    accountKey: string,
    patch: Partial<JournalAccountConfig>,
    setAsLast?: boolean,
  ) => Promise<JournalSettingsResponse>;
  saveFieldSettings: (patch: {
    hidden_builtin_fields?: string[];
    custom_field_defs?: JournalCustomFieldDef[];
    journal_timezone?: string;
  }) => Promise<JournalSettingsResponse>;
  syncActiveAccountFromMt5: (
    status: Mt5Status | null,
    opts?: { force?: boolean },
  ) => Promise<{
    status: 'synced' | 'needs_start_date' | 'disconnected' | 'error';
    accountKey: string;
    created?: number;
    updated?: number;
    error?: string;
  }>;
  isMt5Syncing: () => boolean;
  saveEntry: (payload: JournalEntrySavePayload, keepalive?: boolean) => Promise<JournalEntry>;
  deleteEntry: (id: string) => Promise<void>;
  syncFromServer: (journalId?: string) => Promise<void>;
  subscribe: (cb: (entries: JournalEntry[], reason: JournalStoreEventReason) => void) => () => void;
  destroy: () => void;
}

const SYNC_DAY_MS = 86_400_000;

export function computeMt5SyncFromMs(
  startDateMs: number,
  lastSyncedAt: number | null | undefined,
  forceFull: boolean,
  nowMs = Date.now(),
): { fromMs: number; incremental: boolean } {
  if (
    forceFull ||
    typeof lastSyncedAt !== 'number' ||
    !Number.isFinite(lastSyncedAt) ||
    lastSyncedAt <= 0
  ) {
    return { fromMs: startDateMs, incremental: false };
  }
  const windowStart = Math.min(nowMs - SYNC_DAY_MS, lastSyncedAt) - SYNC_DAY_MS;
  const fromMs = Math.max(startDateMs, windowStart);
  return { fromMs, incremental: fromMs > startDateMs };
}

function cashflowDedupeKey(op: Mt5BalanceOperation): string {
  if (op.deal_ticket) return `t:${op.deal_ticket}`;
  return `f:${op.time_ms}|${op.op_type}|${op.amount}|${op.comment ?? ''}`;
}

export function mergeBalanceOperations(
  existing: Mt5BalanceOperation[],
  incoming: Mt5BalanceOperation[],
): Mt5BalanceOperation[] {
  const byKey = new Map<string, Mt5BalanceOperation>();
  for (const op of existing) byKey.set(cashflowDedupeKey(op), op);
  for (const op of incoming) byKey.set(cashflowDedupeKey(op), op);
  return Array.from(byKey.values()).sort(
    (a, b) => a.time_ms - b.time_ms || a.deal_ticket - b.deal_ticket,
  );
}

export function createJournalStore(editing:()=>boolean = ()=>false): JournalStore {
  const initial = loadStoreMirror();
  const emptyOps: Mt5BalanceOperation[] = [];
  let activeJournalId = initial.activeJournalId;
  let journals: JournalBook[] = initial.journals;
  let listOpen = initial.listOpen;
  let detailsOpen = initial.detailsOpen;
  const buckets = new Map<string, JournalLocalBucket>(Object.entries(initial.buckets));

  const dirtyIdsByJournal = new Map<string, Set<string>>();
  const deletedIdsByJournal = new Map<string, Set<string>>();
  for (const [jid, bucket] of buckets.entries()) {
    dirtyIdsByJournal.set(jid, new Set(bucket.dirtyIds));
    deletedIdsByJournal.set(jid, new Set(bucket.deletedIds));
  }

  const listeners = new Set<(entries: JournalEntry[], reason: JournalStoreEventReason) => void>();
  const tabId = generateJournalId();
  const channel =
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(JOURNAL_SYNC_CHANNEL) : null;

  // Navigating the list must not serialize every trade or trigger a cross-tab history reload.
  const selectionKey = (jid: string) => profileKey('rawcharting.journal.selection.' + jid);
  const pendingSelections = new Map<string, string | null>();
  function selectedEntry(jid: string) {
    if (pendingSelections.has(jid)) return pendingSelections.get(jid) ?? null;
    const bucket = ensureBucket(jid);
    try {
      const stored = localStorage.getItem(selectionKey(jid));
      if (stored !== null) return stored || null;
    } catch { /* The in-memory selection still works with storage disabled. */ }
    return bucket.activeEntryId;
  }
  function rememberEntry(jid: string, entry: string | null) {
    ensureBucket(jid).activeEntryId = entry;
    try {
      localStorage.setItem(selectionKey(jid), entry ?? '');
      pendingSelections.delete(jid);
    } catch {
      pendingSelections.set(jid, entry);
    }
  }

  function ensureBucket(jid: string): JournalLocalBucket {
    let bucket = buckets.get(jid);
    if (!bucket) {
      bucket = createEmptyBucket();
      buckets.set(jid, bucket);
    }
    if (!dirtyIdsByJournal.has(jid)) dirtyIdsByJournal.set(jid, new Set(bucket.dirtyIds));
    if (!deletedIdsByJournal.has(jid)) deletedIdsByJournal.set(jid, new Set(bucket.deletedIds));
    return bucket;
  }

  function getDirtySet(jid: string): Set<string> {
    let set = dirtyIdsByJournal.get(jid);
    if (!set) {
      set = new Set();
      dirtyIdsByJournal.set(jid, set);
    }
    return set;
  }

  function getDeletedSet(jid: string): Set<string> {
    let set = deletedIdsByJournal.get(jid);
    if (!set) {
      set = new Set();
      deletedIdsByJournal.set(jid, set);
    }
    return set;
  }

  function syncBookEntryCount(jid: string): void {
    const bucket = buckets.get(jid);
    if (!bucket?.historyComplete) return;
    journals = journals.map((j) => (j.id === jid ? { ...j, entry_count: bucket.entries.length } : j));
  }

  function persist(): boolean {
    const serializedBuckets: Record<string, JournalLocalBucket> = {};
    for (const [jid, bucket] of buckets.entries()) {
      // Keep pending edits outside the recent page too. Never upgrade a partial
      // mirror if deletions later shrink it below the cache limit.
      const dirty = getDirtySet(jid);
      const entries = bucket.entries.length <= 50 ? bucket.entries :
        bucket.entries.filter((entry, i) => i < 50 || dirty.has(entry.id));
      serializedBuckets[jid] = {
        ...bucket, entries,
        historyComplete: bucket.historyComplete && entries.length === bucket.entries.length,
        dirtyIds: Array.from(getDirtySet(jid)),
        deletedIds: Array.from(getDeletedSet(jid)),
      };
    }
    return saveStoreMirror({
      activeJournalId,
      journals,
      listOpen,
      detailsOpen,
      buckets: serializedBuckets,
    });
  }

  // Re-derive legacy values on read, including offline mirrors. Keep dirty record identity intact.
  const calculated = new WeakMap<JournalEntry, { rules: string; row: JournalEntry }>();
  let preview: {source:JournalEntry[]; rules:string; entries:JournalEntry[]; index:Map<string,JournalEntry>} | undefined;
  function getEntries(): JournalEntry[] {
    const bucket = ensureBucket(activeJournalId);
    const rules = bucket.settings.pip_overrides;
    const signature = JSON.stringify(rules ?? {});
    if(preview?.source===bucket.entries && preview.rules===signature)return preview.entries;
    const entries = bucket.entries.map(e => {
      const cached = calculated.get(e);
      if (cached && cached.rules === signature) return cached.row;
      const row = { ...e, ...pipValues(e, rules) };
      calculated.set(e, { rules:signature, row });
      return row;
    });
    preview={source:bucket.entries, rules:signature, entries, index:new Map(entries.map(e=>[e.id,e]))};
    return entries;
  }

  function emit(reason: JournalStoreEventReason): void {
    const currentEntries = getEntries();
    for (const cb of listeners) cb(currentEntries, reason);
  }

  function broadcastMutation(
    kind:
      | 'journal-updated'
      | 'settings-updated'
      | 'cashflows-updated'
      | 'journals-updated' = 'journal-updated',
  ): void {
    try {
      channel?.postMessage({ type: kind, sender: tabId, at: Date.now() });
    } catch {
      // ignore broadcast errors
    }
  }

  function applyFreshMirror(): void {
    const fresh = loadStoreMirror();
    if (!editing() || !fresh.journals.some(j=>j.id===activeJournalId)) activeJournalId = fresh.activeJournalId;
    journals = fresh.journals;
    listOpen = fresh.listOpen;
    detailsOpen = fresh.detailsOpen;
    // Keep pending writes attached to the same bucket until they settle.
    const pending=new Set<string>();
    for (const jid of buckets.keys()) {
      if (getDirtySet(jid).size || getDeletedSet(jid).size) {
        pending.add(jid);
      } else {
        // A small offline mirror cannot replace the complete dashboard history.
        const incoming = fresh.buckets[jid];
        const current = buckets.get(jid)!;
        if (incoming && snapshots.has(current.entries) && !incoming.dirtyIds.length && !incoming.deletedIds.length) {
          incoming.entries = current.entries;
          incoming.historyComplete = current.historyComplete;
        }
        buckets.delete(jid);
        dirtyIdsByJournal.delete(jid);
        deletedIdsByJournal.delete(jid);
      }
    }
    for (const [jid, bucket] of Object.entries(fresh.buckets)) {
      if (pending.has(jid)) continue;
      buckets.set(jid, bucket);
      dirtyIdsByJournal.set(jid, new Set(bucket.dirtyIds));
      deletedIdsByJournal.set(jid, new Set(bucket.deletedIds));
    }
    ensureBucket(activeJournalId);
  }

  function reloadFromMirrorAndServer(emitReason: JournalStoreEventReason = 'external'): void {
    applyFreshMirror();
    emit(emitReason);
    void loadJournalsFromServer();
    void syncFromServer(activeJournalId);
    void loadSettingsFromServer(activeJournalId);
  }

  const onChannelMsg = (ev: MessageEvent) => {
    const data = ev.data as { type?: string; sender?: string } | null;
    if (!data || data.sender === tabId) return;
    if (data.type === 'journals-updated') {
      reloadFromMirrorAndServer('journals');
    } else if (data.type === 'journal-updated') {
      reloadFromMirrorAndServer('external');
    } else if (data.type === 'settings-updated') {
      applyFreshMirror();
      emit('settings');
      void loadSettingsFromServer(activeJournalId);
    } else if (data.type === 'cashflows-updated') {
      applyFreshMirror();
      emit('mt5_sync');
    }
  };

  const onStorage = (ev: StorageEvent) => {
    if (ev.key === JOURNAL_STORE_STORAGE_KEY && ev.newValue) {
      reloadFromMirrorAndServer('journals');
    }
  };

  channel?.addEventListener('message', onChannelMsg);
  if (!channel) {
    window.addEventListener('storage', onStorage);
  }

  function applyJournalsResponse(res: { active_journal_id: string; journals: JournalBook[] }): boolean {
    const prevActive = activeJournalId;
    const validIds = new Set(res.journals.map((j) => j.id));
    for (const book of res.journals) {
      const bucket = buckets.get(book.id);
      if (bucket && (book.entry_count ?? 0) > bucket.entries.length + getDeletedSet(book.id).size)
        bucket.historyComplete = false;
    }
    journals = res.journals.length > 0 ? res.journals : [{ id: DEFAULT_JOURNAL_ID, name: 'Main Journal' }];
    if (!editing() || !validIds.has(activeJournalId)) {
      activeJournalId = validIds.has(res.active_journal_id) ? res.active_journal_id : journals[0].id;
    }

    for (const key of Array.from(buckets.keys())) {
      if (!validIds.has(key)) {
        buckets.delete(key);
        dirtyIdsByJournal.delete(key);
        deletedIdsByJournal.delete(key);
      }
    }
    ensureBucket(activeJournalId);
    persist();
    return prevActive !== activeJournalId;
  }

  async function loadJournalsFromServer(): Promise<{ active_journal_id: string; journals: JournalBook[] }> {
    const requested=activeJournalId;
    try {
      const res = await api.getJournals();
      if(requested!==activeJournalId)return {active_journal_id:activeJournalId,journals};
      const switched = applyJournalsResponse(res);
      emit('journals');
      if (switched) {
        await Promise.all([loadSettingsFromServer(activeJournalId), syncFromServer(activeJournalId)]);
      }
    } catch {
      // Keep local journals mirror when backend is unavailable
    }
    return { active_journal_id: activeJournalId, journals };
  }

  async function switchJournal(journalId: string): Promise<void> {
    const clean = journalId.trim();
    if (!clean || clean === activeJournalId) return;
    if (!journals.some((j) => j.id === clean)) return;
    activeJournalId = clean;
    ensureBucket(activeJournalId);
    persist();
    emit('journals');
    broadcastMutation('journals-updated');
    try {
      const res = await api.setActiveJournal(clean);
      if(activeJournalId!==clean)return;
      applyJournalsResponse(res);
      emit('journals');
      broadcastMutation('journals-updated');
    } catch {
      // Keep local active journal selection
    }
    await Promise.all([loadSettingsFromServer(clean), syncFromServer(clean)]);
  }

  async function createJournal(name: string, opts?: { switchTo?: boolean }): Promise<JournalBook> {
    const switchTo = opts?.switchTo !== false;
    const res = await api.createJournal(name, switchTo);
    applyJournalsResponse(res);
    const created =
      res.journal ??
      journals.find((j) => j.id === res.active_journal_id) ??
      journals[journals.length - 1];
    ensureBucket(created.id);
    if (switchTo) {
      activeJournalId = created.id;
    }
    persist();
    emit('journals');
    broadcastMutation('journals-updated');
    if (switchTo) {
      await Promise.all([loadSettingsFromServer(created.id), syncFromServer(created.id)]);
    }
    return created;
  }

  async function renameJournal(journalId: string, name: string): Promise<JournalBook> {
    const res = await api.renameJournal(journalId, name);
    applyJournalsResponse(res);
    persist();
    emit('journals');
    broadcastMutation('journals-updated');
    return res.journal ?? journals.find((j) => j.id === journalId) ?? journals[0];
  }

  async function deleteJournal(journalId: string): Promise<void> {
    const res = await api.deleteJournal(journalId);
    pendingSelections.delete(journalId);
    try {
      localStorage.removeItem(selectionKey(journalId));
      clearJournalCache(journalId);
    } catch { /* Storage disabled */ }
    buckets.delete(journalId);
    dirtyIdsByJournal.delete(journalId);
    deletedIdsByJournal.delete(journalId);
    applyJournalsResponse(res);
    persist();
    emit('journals');
    broadcastMutation('journals-updated');
    await Promise.all([loadSettingsFromServer(activeJournalId), syncFromServer(activeJournalId)]);
  }

  async function loadSettingsFromServer(targetJournalId = activeJournalId): Promise<JournalSettingsResponse> {
    const bucket = ensureBucket(targetJournalId);
    const previous = bucket.settings;
    try {
      const serverSettings = await api.getJournalSettings(targetJournalId);
      if (bucket.settings !== previous || buckets.get(targetJournalId)!==bucket) return bucket.settings;
      bucket.settings = {
        pip_overrides: serverSettings.pip_overrides ?? bucket.settings.pip_overrides,
        mt5_binding: serverSettings.mt5_binding ?? bucket.settings.mt5_binding,
        last_account_key: serverSettings.last_account_key || bucket.settings.last_account_key || '',
        accounts: { ...bucket.settings.accounts, ...(serverSettings.accounts || {}) },
        hidden_builtin_fields:
          serverSettings.hidden_builtin_fields !== undefined
            ? withSetupDefault(
                sanitizeHiddenBuiltinFields(serverSettings.hidden_builtin_fields),
                serverSettings.builtin_fields_version,
              )
            : withSetupDefault(
                sanitizeHiddenBuiltinFields(bucket.settings.hidden_builtin_fields),
                bucket.settings.builtin_fields_version,
              ),
        builtin_fields_version:
          serverSettings.builtin_fields_version ?? bucket.settings.builtin_fields_version ?? 0,
        custom_field_defs:
          serverSettings.custom_field_defs !== undefined
            ? sanitizeCustomFieldDefs(serverSettings.custom_field_defs)
            : sanitizeCustomFieldDefs(bucket.settings.custom_field_defs),
        journal_timezone:
          typeof serverSettings.journal_timezone === 'string' && serverSettings.journal_timezone.trim()
            ? serverSettings.journal_timezone.trim()
            : bucket.settings.journal_timezone || 'local',
      };
      persist();
      if (targetJournalId === activeJournalId) {
        emit('settings');
      }
    } catch {
      // Keep local settings when backend unavailable
    }
    return bucket.settings;
  }

  async function saveAccountConfig(
    accountKey: string,
    patch: Partial<JournalAccountConfig>,
    setAsLast = true,
    targetJournalId = activeJournalId,
  ): Promise<JournalSettingsResponse> {
    const bucket = ensureBucket(targetJournalId);
    if (bucket.settings.mt5_binding && bucket.settings.mt5_binding.account_key !== accountKey) {
      throw new Error('This journal is locked to a different MT5 account.');
    }
    const prev = bucket.settings.accounts[accountKey];
    const startDateChanged =
      patch.start_date_ms !== undefined && patch.start_date_ms !== prev?.start_date_ms;
    const nextCfg: JournalAccountConfig = {
      account_key: accountKey,
      broker_name: patch.broker_name ?? prev?.broker_name ?? '',
      account_login: patch.account_login !== undefined ? patch.account_login : (prev?.account_login ?? null),
      server: patch.server ?? prev?.server ?? '',
      broker_offset_ms:
        patch.broker_offset_ms !== undefined ? patch.broker_offset_ms : (prev?.broker_offset_ms ?? null),
      account_currency: patch.account_currency ?? prev?.account_currency ?? 'USD',
      account_balance:
        patch.account_balance !== undefined ? patch.account_balance : (prev?.account_balance ?? null),
      account_equity:
        patch.account_equity !== undefined ? patch.account_equity : (prev?.account_equity ?? null),
      start_date_ms: patch.start_date_ms !== undefined ? patch.start_date_ms : (prev?.start_date_ms ?? null),
      start_entry_id:
        patch.start_entry_id !== undefined ? patch.start_entry_id : (prev?.start_entry_id ?? null),
      start_entry_time_ms:
        patch.start_entry_time_ms !== undefined
          ? patch.start_entry_time_ms
          : (prev?.start_entry_time_ms ?? null),
      start_entry_label:
        patch.start_entry_label !== undefined
          ? patch.start_entry_label
          : (prev?.start_entry_label ?? null),
      end_mode: patch.end_mode ?? prev?.end_mode ?? 'present',
      end_date_ms: patch.end_date_ms !== undefined ? patch.end_date_ms : (prev?.end_date_ms ?? null),
      last_synced_at:
        patch.last_synced_at !== undefined
          ? patch.last_synced_at
          : startDateChanged
            ? null
            : (prev?.last_synced_at ?? null),
    };
    bucket.settings = {
      ...bucket.settings,
      last_account_key: setAsLast ? accountKey : bucket.settings.last_account_key,
      accounts: {
        ...bucket.settings.accounts,
        [accountKey]: nextCfg,
      },
    };
    const pending=bucket.settings;
    // A broker sync publishes the complete snapshot once after saving its account.
    const brokerSync=patch.last_synced_at!==undefined;
    persist();
    if (!brokerSync) {
      if (targetJournalId === activeJournalId) emit('settings');
      broadcastMutation('settings-updated');
    }

    try {
      const saved = await api.saveJournalSettings({
        journal_id: targetJournalId,
        last_account_key: setAsLast ? accountKey : undefined,
        account_config: nextCfg,
      });
      if (pending!==bucket.settings || buckets.get(targetJournalId)!==bucket) return bucket.settings;
      bucket.settings = {
        ...saved,
        hidden_builtin_fields: withSetupDefault(
          sanitizeHiddenBuiltinFields(saved.hidden_builtin_fields),
          saved.builtin_fields_version,
        ),
        builtin_fields_version: saved.builtin_fields_version ?? bucket.settings.builtin_fields_version ?? 0,
        custom_field_defs: sanitizeCustomFieldDefs(saved.custom_field_defs),
        journal_timezone:
          typeof saved.journal_timezone === 'string' && saved.journal_timezone.trim()
            ? saved.journal_timezone.trim()
            : bucket.settings.journal_timezone || 'local',
      };
      if (JSON.stringify(pending)!==JSON.stringify(bucket.settings)) {
        persist();
        if (!brokerSync) {
          if (targetJournalId === activeJournalId) emit('settings');
          broadcastMutation('settings-updated');
        }
      }
    } catch {
      // Local settings remain stored
    }
    return bucket.settings;
  }

  async function saveFieldSettings(
    patch: {
      hidden_builtin_fields?: string[];
      custom_field_defs?: JournalCustomFieldDef[];
      journal_timezone?: string;
    },
    targetJournalId = activeJournalId,
  ): Promise<JournalSettingsResponse> {
    const bucket = ensureBucket(targetJournalId);
    const nextHidden =
      patch.hidden_builtin_fields !== undefined
        ? sanitizeHiddenBuiltinFields(patch.hidden_builtin_fields)
        : sanitizeHiddenBuiltinFields(bucket.settings.hidden_builtin_fields);
    const nextVer =
      patch.hidden_builtin_fields !== undefined
        ? BUILTIN_FIELDS_VERSION
        : bucket.settings.builtin_fields_version ?? 0;
    const nextDefs =
      patch.custom_field_defs !== undefined
        ? sanitizeCustomFieldDefs(patch.custom_field_defs)
        : sanitizeCustomFieldDefs(bucket.settings.custom_field_defs);
    const nextTz =
      typeof patch.journal_timezone === 'string' && patch.journal_timezone.trim()
        ? patch.journal_timezone.trim()
        : bucket.settings.journal_timezone || 'local';
    bucket.settings = {
      ...bucket.settings,
      hidden_builtin_fields: nextHidden,
      builtin_fields_version: nextVer,
      custom_field_defs: nextDefs,
      journal_timezone: nextTz,
    };
    persist();
    if (targetJournalId === activeJournalId) {
      emit('settings');
    }
    broadcastMutation('settings-updated');

    try {
      const saved = await api.saveJournalSettings({
        journal_id: targetJournalId,
        hidden_builtin_fields: nextHidden,
        custom_field_defs: nextDefs,
        journal_timezone: nextTz,
      });
      bucket.settings = {
        ...saved,
        hidden_builtin_fields: withSetupDefault(
          sanitizeHiddenBuiltinFields(saved.hidden_builtin_fields),
          saved.builtin_fields_version,
        ),
        builtin_fields_version: saved.builtin_fields_version ?? bucket.settings.builtin_fields_version ?? 0,
        custom_field_defs: sanitizeCustomFieldDefs(saved.custom_field_defs),
        journal_timezone:
          typeof saved.journal_timezone === 'string' && saved.journal_timezone.trim()
            ? saved.journal_timezone.trim()
            : nextTz,
      };
      persist();
      if (targetJournalId === activeJournalId) {
        emit('settings');
      }
      broadcastMutation('settings-updated');
    } catch {
      // Local settings remain stored
    }
    return bucket.settings;
  }

  // A local mutation replaces the array, invalidating its server totals and revision.
  const snapshots = new WeakMap<JournalEntry[], {revision: string; summary: JournalSummary}>();
  function mergeServerEntries(jid: string, bucket: JournalLocalBucket, snapshot: JournalSnapshot) {
    if (!snapshot.unchanged) mergeRows(jid, bucket, snapshot.entries);
    rememberTotals(jid, bucket, snapshot);
  }

  function rememberTotals(jid: string, bucket: JournalLocalBucket, snapshot: JournalTotals) {
    if (snapshot.summary && snapshot.revision && !getDirtySet(jid).size && !getDeletedSet(jid).size) {
      snapshots.set(bucket.entries, {revision:snapshot.revision, summary:snapshot.summary});
    } else {
      snapshots.delete(bucket.entries);
    }
  }

  function mergeRows(jid: string, bucket: JournalLocalBucket, entries: JournalEntry[]) {
    const dirty = getDirtySet(jid);
    const deleted = getDeletedSet(jid);
    const merged = new Map<string, JournalEntry>();
    const previous = new Map(bucket.entries.map(e=>[e.id,e]));
    for (const entry of entries) {
      if (deleted.has(entry.id) || dirty.has(entry.id)) continue;
      const row=normalizeJournalEntry(entry);
      const old=previous.get(entry.id);
      // Preserve derived pips and cached note previews on an unchanged broker snapshot.
      const same=old && old.updated_at===row.updated_at && (Object.keys(row) as (keyof JournalEntry)[]).every(k=>
        old[k]===row[k] || ((k==='tags'||k==='custom_fields') && JSON.stringify(old[k])===JSON.stringify(row[k])));
      merged.set(entry.id, same ? old! : row);
    }
    for (const local of bucket.entries) {
      if (dirty.has(local.id)) merged.set(local.id, local);
    }
    if(merged.size!==bucket.entries.length || bucket.entries.some(e=>merged.get(e.id)!==e)){
      bucket.entries = sortJournalEntries(Array.from(merged.values()));
    }
    bucket.historyComplete = true;
    syncBookEntryCount(jid);
  }

  const syncs = new Map<string,Promise<{
    status: 'synced' | 'needs_start_date' | 'disconnected' | 'error';
    accountKey: string;
    created?: number;
    updated?: number;
    error?: string;
  }>>();

  async function syncActiveAccountFromMt5(
    mt5Status: Mt5Status | null,
    opts?: { force?: boolean },
  ) {
    const accountKey = deriveMt5AccountKey(mt5Status);
    if (!mt5Status?.connected || !accountKey) {
      return { status: 'disconnected' as const, accountKey: '' };
    }

    const targetJid = activeJournalId;
    const binding = ensureBucket(targetJid).settings.mt5_binding;
    if (!binding || binding.path !== mt5Status.journal_terminal || binding.account_key !== accountKey) {
      return { status: 'error' as const, accountKey, error: 'Use the locked MT5 terminal and account.' };
    }
    const pending = syncs.get(targetJid);
    if (pending) return pending;

    const run = async () => {
      emit('sync_status');
      try {
        const bucket = ensureBucket(targetJid);
        if (!bucket.settings.accounts[accountKey]) {
          await loadSettingsFromServer(targetJid);
        }
        const cfg = bucket.settings.accounts[accountKey];
        const nextBroker = mt5Status.broker_name || cfg?.broker_name || 'MT5';
        const nextLogin = mt5Status.account_login ?? cfg?.account_login ?? null;
        const nextServer = mt5Status.server ?? cfg?.server ?? '';
        const nextBrokerOffset =
          mt5Status.server_offset_ms !== undefined && mt5Status.server_offset_ms !== null
            ? mt5Status.server_offset_ms
            : (cfg?.broker_offset_ms ?? null);
        const nextCurrency = mt5Status.account_currency || cfg?.account_currency || 'USD';
        const nextBalance =
          mt5Status.account_balance !== undefined
            ? mt5Status.account_balance
            : (cfg?.account_balance ?? null);
        const nextEquity =
          mt5Status.account_equity !== undefined
            ? mt5Status.account_equity
            : (cfg?.account_equity ?? null);

        const metadataChanged =
          !cfg ||
          bucket.settings.last_account_key !== accountKey ||
          cfg.broker_name !== nextBroker ||
          cfg.account_login !== nextLogin ||
          cfg.server !== nextServer ||
          (cfg.broker_offset_ms ?? null) !== nextBrokerOffset ||
          cfg.account_currency !== nextCurrency ||
          cfg.account_balance !== nextBalance ||
          cfg.account_equity !== nextEquity;

        if (metadataChanged && typeof cfg?.start_date_ms !== "number") {
          await saveAccountConfig(
            accountKey,
            {
              broker_name: nextBroker,
              account_login: nextLogin,
              server: nextServer,
              broker_offset_ms: nextBrokerOffset,
              account_currency: nextCurrency,
              account_balance: nextBalance,
              account_equity: nextEquity,
            },
            true,
            targetJid,
          );
        }

        const activeCfg = bucket.settings.accounts[accountKey];
        if (!activeCfg || typeof activeCfg.start_date_ms !== 'number') {
          return { status: 'needs_start_date' as const, accountKey };
        }

        const startDateMs = activeCfg.start_date_ms;
        const hasCachedCashflows = Boolean(bucket.cashflowsByAccount[accountKey]);
        const nowMs = Date.now();
        const { fromMs, incremental } = computeMt5SyncFromMs(
          startDateMs,
          activeCfg.last_synced_at,
          Boolean(opts?.force) || !hasCachedCashflows,
          nowMs,
        );
        const toMs = nowMs + 60_000;

        const hist = await api.getTradeHistory('*', fromMs, toMs, true, undefined, mt5Status.journal_terminal);
        const readAt = Date.now();
        if (deriveMt5AccountKey({ ...hist, connected: true }) !== accountKey) {
          throw new Error('MT5 account changed during sync. Refresh and try again.');
        }
        const ops = [...(hist.balance_operations ?? [])].sort(
          (a, b) => a.time_ms - b.time_ms || a.deal_ticket - b.deal_ticket,
        );
        const candidates = mapMt5HistoryToCandidates(
          hist.closed_trades ?? [],
          hist.open_positions ?? [],
          hist.symbol_specs,
        );
        const payloads = candidates.map((c) =>
          candidateToJournalPayload(c, {
            accountKey,
            accountCurrency: hist.account_currency || activeCfg.account_currency || 'USD',
            isAutoSync: true,
            pipOverrides: bucket.settings.pip_overrides,
          }),
        );

        if (bucket.settings.accounts[accountKey]?.start_date_ms !== startDateMs) {
          throw Error('Journal start changed during sync. Sync again.');
        }
        if(buckets.get(targetJid)!==bucket)throw Error('Journal changed. Sync again.');
        const beforeSync=bucket.entries;
        const synced = await api.syncMt5Journal({
          terminal_path: binding.path,
          account_key: accountKey,
          journal_id: targetJid,
          trades: payloads,
          known_revision: snapshots.get(beforeSync)?.revision,
          cashflows: ops,
          merge_cashflows: incremental,
          equity: typeof hist.account_equity === 'number' && Number.isFinite(hist.account_equity)
            ? {time: readAt, val: hist.account_equity} : undefined,
          prune_stale_open: true,
        });

        if(bucket.entries!==beforeSync || buckets.get(targetJid)!==bucket || bucket.settings.accounts[accountKey]?.start_date_ms!==startDateMs){
          throw Error('Journal changed during sync. Sync again.');
        }
        const previousOps=bucket.cashflowsByAccount[accountKey] ?? emptyOps;
        const nextOps = incremental ? mergeBalanceOperations(previousOps, ops) : ops;
        if(previousOps.length!==nextOps.length || JSON.stringify(previousOps)!==JSON.stringify(nextOps)){
          bucket.cashflowsByAccount = {...bucket.cashflowsByAccount, [accountKey]:nextOps};
        }
        mergeServerEntries(targetJid, bucket, synced);
        captureEquity(targetJid, accountKey, hist.account_equity, readAt);
        // Keep only a compact, per-journal reference to the last successful broker read.
        try {
          const auditKey = profileKey('rawcharting.journal.audit.' + targetJid);
          const deals = payloads.filter(p => p.status !== 'open').map(p => [p.source_trade_id, p.pnl] as [string, number | null]);
          if (!incremental) {
            localStorage.setItem(auditKey, JSON.stringify({
              accountKey, fromMs, toMs, deals, at: Date.now(),
            }));
          } else {
            const rawPrev = localStorage.getItem(auditKey);
            const prev = rawPrev ? JSON.parse(rawPrev) as {
              accountKey?: string; fromMs?: number; toMs?: number; deals?: [string, number | null][];
            } : null;
            if (
              prev?.accountKey === accountKey &&
              prev.fromMs === startDateMs &&
              typeof prev.toMs === 'number' &&
              prev.toMs >= fromMs &&
              Array.isArray(prev.deals)
            ) {
              const mergedDeals = new Map<string, number | null>(prev.deals);
              for (const [sid, pnl] of deals) mergedDeals.set(sid, pnl);
              localStorage.setItem(auditKey, JSON.stringify({
                accountKey,
                fromMs: startDateMs,
                toMs: Math.max(prev.toMs, toMs),
                deals: Array.from(mergedDeals.entries()),
                at: Date.now(),
              }));
            }
          }
        } catch { /* Sync still works if browser storage is full. */ }

        await saveAccountConfig(
          accountKey,
          {
            broker_name: nextBroker, account_login: nextLogin, server: nextServer,
            account_balance:
              hist.account_balance !== undefined ? hist.account_balance : nextBalance,
            account_equity:
              hist.account_equity !== undefined ? hist.account_equity : nextEquity,
            account_currency: hist.account_currency || nextCurrency,
            broker_offset_ms:
              hist.server_offset_ms ?? mt5Status.server_offset_ms ?? activeCfg.broker_offset_ms ?? null,
            last_synced_at: readAt,
          },
          true,
          targetJid,
        );

        if (targetJid === activeJournalId) {
          emit('mt5_sync');
        }
        broadcastMutation('journal-updated');
        return {
          status: 'synced' as const,
          accountKey,
          created: synced.created,
          updated: synced.updated,
        };
      } catch (err: any) {
        return {
          status: 'error' as const,
          accountKey,
          error: err?.message || 'Failed to sync MT5 account trades',
        };
      } finally {
        syncs.delete(targetJid);
        emit('sync_status');
      }
    };

    const p = Promise.resolve().then(run);
    syncs.set(targetJid,p);
    return p;
  }

  async function saveEntry(payload: JournalEntrySavePayload, keepalive = false): Promise<JournalEntry> {
    const targetJid = activeJournalId;
    const bucket = ensureBucket(targetJid);
    const dirtyIds = getDirtySet(targetJid);
    const deletedIds = getDeletedSet(targetJid);
    const now = Date.now();
    const localId = payload.id || generateJournalId();
    const existing = bucket.entries.find((e) => e.id === localId);
    const setupHidden = (bucket.settings.hidden_builtin_fields ?? []).includes('setup');
    const setupUnchanged = cleanSetupNumber(payload.setup) === cleanSetupNumber(existing?.setup);
    const setupPlan =
      setupHidden && setupUnchanged
        ? { ok: true as const, updates: [] }
        : planSetupCascade(
            bucket.entries,
            {
              id: localId,
              symbol: payload.symbol,
              side: payload.side,
              open_time: payload.open_time,
              close_time: payload.close_time,
              traded_at: payload.traded_at,
              source_trade_id: payload.source_trade_id,
            },
            cleanSetupNumber(payload.setup),
          );
    if (!setupPlan.ok) {
      throw new Error(setupPlan.message);
    }
    if (payload.source === 'mt5' && !existing &&
        (!bucket.settings.mt5_binding || payload.account_key !== bucket.settings.mt5_binding.account_key)) {
      throw new Error('This trade does not belong to the locked account.');
    }
    if (!payload.pip_manual) {
      payload = { ...payload, pips: pipValues(payload, bucket.settings.pip_overrides).pips, pip_manual: false };
    }
    const closedOutcomeSet = new Set<JournalOutcome>(['win', 'loss', 'breakeven']);
    const statusEdited = Boolean(
      existing?.status_edited ||
        (existing &&
          closedOutcomeSet.has(existing.status) &&
          closedOutcomeSet.has(payload.status) &&
          payload.status !== existing.status),
    );
    const localRecord = normalizeJournalEntry({
      ...payload,
      status_edited: statusEdited,
      id: localId,
      created_at: existing?.created_at || now,
      updated_at: now,
    });

    const revision = snapshots.get(bucket.entries)?.revision;
    dirtyIds.add(localId);
    deletedIds.delete(localId);
    const prevSnapshot = existing;
    const prevCascade = new Map<string, { prev: JournalEntry; optimistic: JournalEntry }>();
    const preIdx = bucket.entries.findIndex((e) => e.id === localId);
    if (preIdx >= 0) {
      bucket.entries[preIdx] = localRecord;
    } else {
      bucket.entries.unshift(localRecord);
    }
    for (const upd of setupPlan.updates) {
      const cIdx = bucket.entries.findIndex((e) => e.id === upd.id);
      if (cIdx < 0) continue;
      const prev = bucket.entries[cIdx];
      const optimistic = { ...prev, setup: upd.setup, updated_at: now };
      prevCascade.set(upd.id, { prev, optimistic });
      bucket.entries[cIdx] = optimistic;
      dirtyIds.add(upd.id);
    }
    bucket.entries = sortJournalEntries(bucket.entries);
    syncBookEntryCount(targetJid);
    const mirrored=persist();

    const pending = bucket.entries;
    let totals: JournalTotals | undefined;
    let saved = localRecord;
    try {
      const serverEntry = await api.saveJournalEntry(
        { ...payload, known_revision: revision, id: localId, journal_id: targetJid, terminal_path: bucket.settings.mt5_binding?.path },
        keepalive,
      );
      saved = normalizeJournalEntry(serverEntry);
      if (bucket.entries === pending) totals = serverEntry;
      if (Array.isArray(serverEntry.setup_updates)) {
        for (const upd of serverEntry.setup_updates) {
          const tracked = prevCascade.get(upd.id);
          const cIdx = bucket.entries.findIndex((e) => e.id === upd.id);
          if (cIdx >= 0 && (!tracked || bucket.entries[cIdx] === tracked.optimistic)) {
            bucket.entries[cIdx] = { ...bucket.entries[cIdx], setup: upd.setup, updated_at: upd.updated_at };
            dirtyIds.delete(upd.id);
          }
        }
      } else if (prevCascade.size > 0) {
        // Older backend process (not yet restarted) doesn't return setup_updates; persist
        // cascaded entries individually instead of clearing dirtyIds and letting sync revert them.
        const entriesToPush = Array.from(prevCascade.entries());
        const movingUp = entriesToPush.some(([, tr]) => (tr.optimistic.setup ?? 0) > (tr.prev.setup ?? 0));
        if (movingUp) entriesToPush.reverse();
        for (const [updId, tracked] of entriesToPush) {
          try {
            const synced = await api.saveJournalEntry(
              { ...tracked.optimistic, id: updId, journal_id: targetJid, terminal_path: bucket.settings.mt5_binding?.path },
              keepalive,
            );
            const cIdx = bucket.entries.indexOf(tracked.optimistic);
            if (cIdx >= 0) bucket.entries[cIdx] = normalizeJournalEntry(synced);
            dirtyIds.delete(updId);
          } catch {
            // Keep dirtyId so the next sync persists the cascaded setup number.
          }
        }
      }
    } catch (err: any) {
      const status = err?.status;
      const msg = String(err?.message || '');
      if ((status === 400 || status === 409) && /setup/i.test(msg)) {
        dirtyIds.delete(localId);
        const curIdx = bucket.entries.indexOf(localRecord);
        if (curIdx >= 0) {
          if (prevSnapshot) bucket.entries[curIdx] = prevSnapshot;
          else bucket.entries.splice(curIdx, 1);
        }
        for (const [updId, tracked] of prevCascade.entries()) {
          dirtyIds.delete(updId);
          const cIdx = bucket.entries.indexOf(tracked.optimistic);
          if (cIdx >= 0) bucket.entries[cIdx] = tracked.prev;
        }
        bucket.entries = sortJournalEntries(bucket.entries);
        syncBookEntryCount(targetJid);
        persist();
        if (targetJid === activeJournalId) emit('save');
        throw err instanceof Error ? err : new Error(msg);
      }
      // keep dirty for next server sync
    }

    // A newer edit or deletion may have superseded this request.
    const idx = bucket.entries.indexOf(localRecord);
    if (idx < 0) return bucket.entries.find((e) => e.id === localId) ?? saved;
    if (saved !== localRecord) dirtyIds.delete(localId);
    bucket.entries[idx] = saved;
    bucket.entries = sortJournalEntries(bucket.entries);
    if (totals) rememberTotals(targetJid, bucket, totals);
    syncBookEntryCount(targetJid);
    if (saved !== localRecord) persist();
    else if (!mirrored) throw Error('Could not save to the server or browser storage. Keep this journal open and retry.');
    if (targetJid === activeJournalId) {
      emit('save');
    }
    broadcastMutation('journal-updated');
    return saved;
  }

  async function deleteEntry(id: string): Promise<void> {
    const targetJid = activeJournalId;
    const bucket = ensureBucket(targetJid);
    const dirtyIds = getDirtySet(targetJid);
    const deletedIds = getDeletedSet(targetJid);

    const revision = snapshots.get(bucket.entries)?.revision;
    bucket.entries = bucket.entries.filter((e) => e.id !== id);
    const pending = bucket.entries;
    dirtyIds.delete(id);
    deletedIds.add(id);
    syncBookEntryCount(targetJid);
    persist();
    try {
      const totals = await api.deleteJournalEntry(id, targetJid, revision);
      deletedIds.delete(id);
      if (bucket.entries === pending && totals) rememberTotals(targetJid, bucket, totals);
    } catch (err: any) {
      if (err?.status === 404) deletedIds.delete(id);
    }
    if (selectedEntry(targetJid) === id) {
      rememberEntry(targetJid, bucket.entries[0]?.id ?? null);
    }
    syncBookEntryCount(targetJid);
    persist();
    if (targetJid === activeJournalId) {
      emit('delete');
    }
    broadcastMutation('journal-updated');
  }

  const syncingJournals = new Set<string>();
  async function syncFromServer(targetJid = activeJournalId): Promise<void> {
    if (syncingJournals.has(targetJid)) return;
    syncingJournals.add(targetJid);
    try {
      const bucket = ensureBucket(targetJid);
      const dirtyIds = getDirtySet(targetJid);
      const deletedIds = getDeletedSet(targetJid);

      for (const delId of Array.from(deletedIds)) {
        try {
          await api.deleteJournalEntry(delId, targetJid);
          deletedIds.delete(delId);
        } catch (err: any) {
          if (err?.status === 404) deletedIds.delete(delId);
        }
      }
      for (const dirtyId of Array.from(dirtyIds)) {
        const local = bucket.entries.find((e) => e.id === dirtyId);
        if (!local) {
          dirtyIds.delete(dirtyId);
          continue;
        }
        try {
          const synced = await api.saveJournalEntry({ ...local, journal_id: targetJid, terminal_path: bucket.settings.mt5_binding?.path });
          const idx = bucket.entries.indexOf(local);
          if (idx >= 0) {
            bucket.entries[idx] = normalizeJournalEntry(synced);
            preview=undefined;
            dirtyIds.delete(dirtyId);
          }
        } catch {
          // keep dirty for next sync
        }
      }

      const before=bucket.entries;
      let previousReview: string | null = null;
      try { previousReview = localStorage.getItem(reviewKey(targetJid)); } catch { /* Storage disabled */ }
      const res = await api.getJournalEntries(targetJid, snapshots.get(before)?.revision);
      if (buckets.get(targetJid)!==bucket || bucket.entries!==before) return;
      if (res.cashflows) Object.assign(bucket.cashflowsByAccount, res.cashflows);
      try {
        refreshReview(targetJid, res.review, previousReview);
        if (res.equity) localStorage.setItem(equityKey(targetJid), JSON.stringify(res.equity));
      } catch { /* Browser quota must not interrupt a journal refresh. */ }
      mergeServerEntries(targetJid, bucket, res);
      persist();
      if (targetJid === activeJournalId) {
        emit('sync');
      }
    } catch {
      // Backend unavailable — local mirror stays active
    } finally {
      syncingJournals.delete(targetJid);
    }
  }

  return {
    getJournals: () => journals,
    getActiveJournalId: () => activeJournalId,
    getActiveJournal: () => journals.find((j) => j.id === activeJournalId) ?? journals[0] ?? null,
    loadJournalsFromServer,
    switchJournal,
    createJournal,
    renameJournal,
    deleteJournal,
    getEntries,
    hasCompleteHistory: () => ensureBucket(activeJournalId).historyComplete,
    getDashboardSummary: () => snapshots.get(ensureBucket(activeJournalId).entries)?.summary,
    getEntry: (id: string) => { getEntries(); return preview!.index.get(id) ?? null; },
    restoreCashflows: (jid, accountKey, ops) => {
      ensureBucket(jid).cashflowsByAccount[accountKey] = ops;
      persist();
      broadcastMutation('cashflows-updated');
    },
    getBalanceOps: (accountKey: string) => {
      const map = ensureBucket(activeJournalId).cashflowsByAccount;
      return map[accountKey] ?? emptyOps;
    },
    getUiPrefs: () => ({
      activeEntryId: selectedEntry(activeJournalId),
      listOpen,
      detailsOpen,
    }),
    setUiPrefs: (patch) => {
      if (patch.activeEntryId !== undefined && patch.activeEntryId !== selectedEntry(activeJournalId)) {
        rememberEntry(activeJournalId, patch.activeEntryId);
      }
      if ((patch.listOpen === undefined || patch.listOpen === listOpen) &&
          (patch.detailsOpen === undefined || patch.detailsOpen === detailsOpen)) return;
      if (patch.listOpen !== undefined) listOpen = patch.listOpen;
      if (patch.detailsOpen !== undefined) detailsOpen = patch.detailsOpen;
      persist();
    },
    recalculatePips: async (overrides, visible) => {
      const jid = activeJournalId;
      const bucket = ensureBucket(jid);
      const sizes = Object.fromEntries(bucket.entries.filter(e => e.symbol).map(e =>
        [e.symbol, pipRule(e.symbol, overrides, e.pip_rule)?.size ?? null]));
      const result = await api.recalculatePips(jid, sizes, overrides, visible);
      const target = ensureBucket(jid);
      target.settings = result.settings;
      preview=undefined;
      for (const e of target.entries) {
        if (!e.pip_manual) e.pips = pipValues(e, overrides).pips;
        calculated.delete(e);
      }
      persist();
      if (jid === activeJournalId) emit('settings');
      broadcastMutation('settings-updated');
      return result.updated;
    },
    enableSetupField: async () => {
      const jid = activeJournalId;
      const bucket = ensureBucket(jid);
      const revision = snapshots.get(bucket.entries)?.revision;
      try {
        const res = await api.enableJournalSetup(jid, revision);
        const target = ensureBucket(jid);
        target.settings = {
          ...res.settings,
          hidden_builtin_fields: withSetupDefault(
            sanitizeHiddenBuiltinFields(res.settings.hidden_builtin_fields),
            res.settings.builtin_fields_version,
          ),
          builtin_fields_version: res.settings.builtin_fields_version ?? BUILTIN_FIELDS_VERSION,
          custom_field_defs: sanitizeCustomFieldDefs(res.settings.custom_field_defs),
          journal_timezone:
            typeof res.settings.journal_timezone === 'string' && res.settings.journal_timezone.trim()
              ? res.settings.journal_timezone.trim()
              : target.settings.journal_timezone || 'local',
        };
        mergeServerEntries(jid, target, res);
        preview = undefined;
        persist();
        if (jid === activeJournalId) emit('sync');
        broadcastMutation('settings-updated');
        broadcastMutation('journal-updated');
        return res.updated;
      } catch {
        // Offline fallback: unhide locally and auto-number unnumbered entries chronologically.
        const target = ensureBucket(jid);
        const nextHidden = sanitizeHiddenBuiltinFields(
          (target.settings.hidden_builtin_fields ?? []).filter((id) => id !== 'setup'),
        );
        target.settings = {
          ...target.settings,
          hidden_builtin_fields: nextHidden,
          builtin_fields_version: BUILTIN_FIELDS_VERSION,
        };
        const updates = assignMissingSetupNumbers(target.entries);
        if (updates.length > 0) {
          const map = new Map(updates.map((u) => [u.id, u.setup]));
          const now = Date.now();
          const dirty = getDirtySet(jid);
          target.entries = target.entries.map((e) => {
            if (!map.has(e.id)) return e;
            dirty.add(e.id);
            return { ...e, setup: map.get(e.id)!, updated_at: now };
          });
          preview = undefined;
        }
        persist();
        if (jid === activeJournalId) emit('sync');
        broadcastMutation('settings-updated');
        broadcastMutation('journal-updated');
        return updates.length;
      }
    },
    bindTerminal: async (jid, path, accountKey) => {
      const settings = await api.bindJournalTerminal(jid, path, accountKey);
      ensureBucket(jid).settings = settings;
      persist();
      if (jid === activeJournalId) emit('settings');
      broadcastMutation('settings-updated');
    },
    getSettings: () => ensureBucket(activeJournalId).settings,
    getAccountConfig: (accountKey: string) =>
      accountKey ? ensureBucket(activeJournalId).settings.accounts[accountKey] ?? null : null,
    loadSettingsFromServer: (jid?: string) => loadSettingsFromServer(jid || activeJournalId),
    saveAccountConfig: (accountKey, patch, setAsLast = true) =>
      saveAccountConfig(accountKey, patch, setAsLast, activeJournalId),
    saveFieldSettings: (patch) => saveFieldSettings(patch, activeJournalId),
    syncActiveAccountFromMt5,
    isMt5Syncing: () => syncs.has(activeJournalId),
    saveEntry,
    deleteEntry,
    syncFromServer: (jid?: string) => syncFromServer(jid || activeJournalId),
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    destroy: () => {
      channel?.removeEventListener('message', onChannelMsg);
      channel?.close();
      window.removeEventListener('storage', onStorage);
      listeners.clear();
    },
  };
}
