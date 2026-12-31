export interface Mt5Status {
  journal_terminal?: string;
  connected: boolean;
  status: string;
  message: string;
  broker_name?: string | null;
  server: string | null;
  company: string | null;
  account_mode: string | null;
  account_login?: number | null;
  account_currency?: string | null;
  account_balance?: number | null;
  account_equity?: number | null;
  terminal_name: string | null;
  active_terminal_path?: string | null;
  default_terminal_path?: string | null;
  server_time_ms?: number | null;
  utc_time_ms?: number | null;
  mt5_utc_ms?: number | null;
  server_offset_ms?: number | null;
}

export interface Mt5TerminalItem {
  path: string;
  norm_path: string;
  running: boolean;
  pids: number[];
  connected: boolean;
  is_default: boolean;
  broker_name: string;
  company: string | null;
  server: string | null;
  terminal_name: string | null;
  account_mode: string | null;
  account_login: number | null;
  account_currency: string | null;
}

export interface Mt5TerminalsResponse {
  terminals: Mt5TerminalItem[];
  active_terminal_path: string | null;
  default_terminal_path: string | null;
}

export interface Mt5TerminalSelectResponse extends Mt5TerminalsResponse {
  status: Mt5Status;
}

export interface ServerTimeResponse {
  server_time_ms: number;
  utc_time_ms: number;
  mt5_utc_ms?: number;
  offset_ms: number;
}

export interface SymbolItem {
  name: string;
  description: string;
  path: string;
  digits: number;
  visible: boolean;
}

export interface BrokerSymbolSpec {
  symbol: string;
  description: string;
  path: string;
  digits: number;
  point: number;
  spread: number;
  contract_size: number;
  tick_size: number;
  tick_value: number;
  tick_value_usd: number;
  calc_mode: number;
  currency_base: string;
  currency_profit: string;
  currency_margin: string;
  account_currency: string;
  account_to_usd?: number;
  swap_mode: number;
  swap_long: number;
  swap_short: number;
  swap_rollover3days: number;
  volume_min: number;
  volume_max: number;
  volume_step: number;
  visible: boolean;
}

export interface BarItem {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface BarsResponse {
  symbol: string;
  tf: string;
  digits: number;
  bars: BarItem[];
}

export interface WatchlistTick {
  symbol: string;
  price: number | null;
  bid?: number | null;
  ask?: number | null;
  spread?: number | null;
  high?: number | null;
  low?: number | null;
  open?: number | null;
  prev_close?: number | null;
  change?: number | null;
  change_pct: number | null;
  volume?: number | null;
  time_ms?: number | null;
  swap_long?: number | null;
  swap_short?: number | null;
  digits: number;
}

export type WatchlistFlagColor =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'blue'
  | 'purple';

export interface WatchlistSymbolItem {
  type: 'symbol';
  symbol: string;
  flag?: WatchlistFlagColor | null;
  label?: string;
}

export interface WatchlistSectionItem {
  type: 'section';
  id: string;
  title: string;
  collapsed?: boolean;
}

export type WatchlistItem = WatchlistSymbolItem | WatchlistSectionItem;

export interface WatchlistList {
  id: string;
  name: string;
  items: WatchlistItem[];
}

export interface WatchlistStateResponse {
  symbols: string[];
  active_id: string;
  lists: WatchlistList[];
  flag_names?: Record<string, string>;
}

export interface SavedIndicator {
  id: string;
  name: string;
  code: string;
  active?: boolean;
  visible: boolean;
  inputs: Record<string, number | string | boolean>;
  props?: Record<string, number | string | boolean>;
  created_at?: number;
  updated_at?: number;
}

export interface SavedNote {
  id: string;
  title: string;
  content_html: string;
  todos_total?: number;
  todos_done?: number;
  setup?: number | null;
  created_at?: number;
  updated_at?: number;
}

export interface SavedNoteSnapshot {
  filename: string;
  url: string;
  bytes: number;
}

export type JournalSide = 'BUY' | 'SELL' | '';
export type JournalOutcome = 'win' | 'loss' | 'breakeven' | 'open' | 'planned';
export type JournalSource = 'manual' | 'mt5' | 'replay' | 'live_demo';

export interface JournalEntry {
  id: string;
  sl_edited?: boolean;
  tp_edited?: boolean;
  rr_edited?: boolean;
  status_edited?: boolean;
  title: string;
  symbol: string;
  timeframe: string;
  side: JournalSide;
  status: JournalOutcome;
  session: string;
  lots: number | null;
  entry_price: number | null;
  exit_price: number | null;
  sl_price: number | null;
  tp_price: number | null;
  pnl: number | null;
  rr: number | null;
  gross_profit?: number | null;
  commission?: number | null;
  swap?: number | null;
  fee?: number | null;
  pips?: number | null;
  pip_rule?: string;
  pip_manual?: boolean;
  pip_group?: string | null;
  pip_size?: number | null;
  reason?: string;
  open_time?: number | null;
  close_time?: number | null;
  digits?: number | null;
  account_key?: string;
  account_currency?: string;
  position_id?: number | null;
  emotion: string;
  rating: number;
  tags: string[];
  custom_fields?: Record<string, string>;
  traded_at: number;
  source: JournalSource;
  source_trade_id: string;
  content_html: string;
  todos_total?: number;
  todos_done?: number;
  setup?: number | null;
  created_at?: number;
  updated_at?: number;
}

export type JournalEntrySavePayload = {
  id?: string;
  title: string;
  symbol: string;
  timeframe: string;
  side: JournalSide;
  status: JournalOutcome;
  session: string;
  lots: number | null;
  entry_price: number | null;
  exit_price: number | null;
  sl_price: number | null;
  tp_price: number | null;
  pnl: number | null;
  rr: number | null;
  gross_profit?: number | null;
  commission?: number | null;
  swap?: number | null;
  fee?: number | null;
  pips?: number | null;
  pip_rule?: string;
  pip_manual?: boolean;
  pip_group?: string | null;
  pip_size?: number | null;
  reason?: string;
  open_time?: number | null;
  close_time?: number | null;
  digits?: number | null;
  account_key?: string;
  account_currency?: string;
  position_id?: number | null;
  emotion: string;
  rating: number;
  tags: string[];
  custom_fields?: Record<string, string>;
  traded_at: number;
  source: JournalSource;
  source_trade_id: string;
  content_html: string;
  todos_total?: number;
  todos_done?: number;
  setup?: number | null;
};

export interface ChartNoteCardRecord {
  id: string;
  paneId: string;
  time: number;
  price: number;
  w: number;
  h: number;
  noteId: string;
  title: string;
  contentHtml: string;
  toolbarCollapsed?: boolean;
}

export interface NativeIndicatorPref {
  type: string;
  inputs?: Record<string, number | string | boolean>;
  visible?: boolean;
}

export interface Mt5ClosedTrade {
  id: string;
  position_id: number;
  deal_ticket: number;
  order_ticket: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  lots: number;
  open_time: number;
  open_price: number;
  close_time: number;
  close_price: number;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  net_pnl: number;
  reason: string;
  comment: string;
  digits?: number;
  sl?: number | null;
  tp?: number | null;
}

export interface Mt5OpenPosition {
  id: string;
  position_id: number;
  ticket: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  lots: number;
  open_time: number;
  open_price: number;
  current_price: number;
  sl: number | null;
  tp: number | null;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  net_pnl: number;
  reason: string;
  comment: string;
  digits?: number;
}

export type Mt5BalanceOpType =
  | 'DEPOSIT'
  | 'WITHDRAWAL'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT'
  | 'CREDIT'
  | 'BONUS'
  | 'ADJUSTMENT';

export interface Mt5BalanceOperation {
  id: string;
  deal_ticket: number;
  order_ticket: number;
  deal_type: number;
  op_type: Mt5BalanceOpType;
  label: string;
  time_ms: number;
  amount: number;
  profit: number;
  comment: string;
}

export interface Mt5TradeHistoryResponse {
  symbol: string;
  resolved_symbol: string;
  digits: number;
  broker_name?: string | null;
  account_mode?: string | null;
  active_terminal_path?: string | null;
  account_currency: string;
  account_login?: number | null;
  account_balance?: number | null;
  account_equity?: number | null;
  server?: string | null;
  server_offset_ms?: number | null;
  from_ms: number;
  to_ms: number;
  closed_trades: Mt5ClosedTrade[];
  open_positions: Mt5OpenPosition[];
  balance_operations?: Mt5BalanceOperation[];
  symbol_specs?: Record<string, BrokerSymbolSpec>;
}

export interface JournalAccountConfig {
  account_key: string;
  broker_name: string;
  account_login: number | null;
  server: string;
  broker_offset_ms?: number | null;
  account_currency: string;
  account_balance: number | null;
  account_equity: number | null;
  start_date_ms: number | null;
  start_entry_id?: string | null;
  start_entry_time_ms?: number | null;
  start_entry_label?: string | null;
  end_mode: 'present' | 'custom';
  end_date_ms: number | null;
  last_synced_at: number | null;
}

export type JournalCustomFieldType = 'text' | 'number' | 'select' | 'boolean' | 'date' | 'rating';

export interface JournalCustomFieldDef {
  key: string;
  type: JournalCustomFieldType;
  options?: string[];
}

export interface JournalTerminalBinding {
  path: string;
  account_key: string;
}

export interface JournalSettingsResponse {
  pip_overrides?: Record<string, number>;
  mt5_binding?: JournalTerminalBinding | null;
  last_account_key: string;
  accounts: Record<string, JournalAccountConfig>;
  hidden_builtin_fields?: string[];
  builtin_fields_version?: number;
  custom_field_defs?: JournalCustomFieldDef[];
  journal_timezone?: string;
}

export interface JournalBook {
  id: string;
  name: string;
  entry_count?: number;
  created_at?: number;
  updated_at?: number;
}

export interface JournalBooksResponse {
  active_journal_id: string;
  journals: JournalBook[];
  journal?: JournalBook;
}

export interface Preferences {
  symbol: string;
  timeframe: string;
  toolbar_timeframes?: string[];
  custom_timeframes?: string[];
  watchlist_open?: boolean;
  volume_visible?: boolean;
  trade_history_visible?: boolean;
  theme?: 'light' | 'dark';
  timezone?: string | null;
  custom_timezones?: string[];
  chart_config?: Record<string, any> | null;
  native_indicators?: NativeIndicatorPref[] | null;
  drawing_tool_defaults?: Record<string, any> | null;
  drawing_tool_templates?: Record<string, any> | null;
}

export interface AIModelOption {
  id: string;
  label: string;
  tier: string;
  default_thinking: string;
}

export interface AISettings {
  provider: string;
  connection: string;
  endpoint: string;
  tools: boolean;
  profiles: Record<string, { model: string; tools: boolean; mask: string }>;
  has_api_key: boolean;
  api_key_masked: string;
  model: string;
  thinking_level: string;
  active_skill_ids: string[];
  panel_open: boolean;
  available_models: AIModelOption[];
  thinking_levels: string[];
}

export interface SavedSkill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface AIToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface AIActionLog {
  name: string;
  args?: Record<string, any>;
  ok: boolean;
}

export interface AIChatResponse {
  status: 'done' | 'tool_calls';
  session_id: string;
  text?: string;
  thoughts?: string;
  model?: string;
  thinking_level?: string;
  fallback_from?: string;
  notice?: string;
  actions?: AIActionLog[];
  pending_tool_calls?: AIToolCall[];
}

export interface AIToolResultItem {
  id: string;
  name: string;
  response: Record<string, any>;
  image_base64?: string | null;
}

export interface NewsChartImage {
  url: string;
  fallback_url?: string;
  caption?: string;
}

export interface NewsItem {
  id: string;
  source_id: string;
  source: string;
  category: 'analysis' | 'news' | string;
  title: string;
  summary: string;
  url: string;
  published_ts: number | null;
  published_utc: string;
  date_only?: boolean;
  charts: NewsChartImage[];
  thumbnail_url?: string;
  has_charts: boolean;
  pair_tag?: string;
  categories?: string[];
  match_label?: string;
  relevance_score?: number;
}

export interface NewsFeedResponse {
  ok: boolean;
  symbol: string | null;
  hours: number;
  category: string;
  pair_only: boolean;
  query: string | null;
  fetched_utc: string;
  total_matched: number;
  count: number;
  active_sources: string[];
  items: NewsItem[];
  errors?: Array<{ source: string; error: string }>;
}

export interface NewsArticleDetail {
  id: string;
  url: string;
  title: string;
  source: string;
  category: string;
  published_utc: string;
  summary: string;
  paragraphs: string[];
  charts: NewsChartImage[];
  thumbnail_url?: string;
  has_charts: boolean;
  external_note?: string;
  fetch_error?: string;
}

export interface NewsBuiltinSource {
  id: string;
  name: string;
  url: string;
  description: string;
  enabled: boolean;
}

export interface NewsCustomSource {
  id: string;
  name: string;
  url: string;
  category: 'all' | 'analysis' | 'news' | string;
  enabled: boolean;
  created_at?: number;
}

export interface NewsSettings {
  builtins: NewsBuiltinSource[];
  custom_sources: NewsCustomSource[];
  panel_open: boolean;
  default_hours: number;
  pair_only: boolean;
  category: 'all' | 'analysis' | 'news' | string;
}

export interface UpdateStatus {
  current_version: string;
  github_repo: string;
  configured: boolean;
  checked: boolean;
  status: 'not_configured' | 'idle' | 'checking' | 'downloading' | 'ready' | 'up_to_date' | 'error';
  update_available: boolean;
  latest_version: string;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  download_progress: number;
  error: string | null;
  clickable: boolean;
  restart_required: boolean;
}

export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      detail = body?.detail?.message || body?.detail?.[0]?.msg || body?.detail || detail;
    } catch {
      // ignore parse failure
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

async function ndjsonFetch<T>(
  url: string,
  init: RequestInit,
  onStatus?: (message: string) => void,
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson, application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      detail = body?.detail?.message || body?.detail || detail;
    } catch {
      // ignore parse failure
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('ndjson') || !res.body) {
    return res.json() as Promise<T>;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | undefined;

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const ev = JSON.parse(trimmed);
    if (ev?.type === 'status' && typeof ev.message === 'string') {
      onStatus?.(ev.message);
    } else if (ev?.type === 'result') {
      finalResult = ev.data as T;
    } else if (ev?.type === 'error') {
      throw new Error(String(ev.detail || 'AI request failed.'));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nlIdx = buffer.indexOf('\n');
    while (nlIdx !== -1) {
      const line = buffer.slice(0, nlIdx);
      buffer = buffer.slice(nlIdx + 1);
      processLine(line);
      nlIdx = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    processLine(buffer);
  }

  if (finalResult === undefined) {
    throw new Error('AI stream ended before returning a result.');
  }
  return finalResult;
}

// Preserve save order per resource and let a rapid switch back read the latest save.
const pendingRequests = new Map<string, Promise<unknown>>();

function orderedFetch<T>(url: string, init?: RequestInit, key = url): Promise<T> {
  const previous = pendingRequests.get(key);
  const send = () => jsonFetch<T>(url, init);
  if (key === url && init?.method !== 'POST') return previous ? previous.then(send, send) : send();
  const request = previous ? previous.then(send, send) : send();
  pendingRequests.set(key, request);
  const clear = () => {
    if (pendingRequests.get(key) === request) pendingRequests.delete(key);
  };
  void request.then(clear, clear);
  return request;
}

export type JournalSummary = {
  account: string; start: number | null; end: number | null;
  totalEntries: number; openCount: number; plannedCount: number;
  winCount: number; lossCount: number; breakevenCount: number;
  netPnl: number; grossProfit: number; grossLoss: number;
  totalCommission: number; totalSwap: number; totalFees: number;
  totalLots: number; lotsCount: number; rrSum: number; rrCount: number;
  winRrSum: number; winRrCount: number; lossRrSum: number; lossRrCount: number;
  holdSum: number; holdCount: number; winHoldSum: number; winHoldCount: number;
  lossHoldSum: number; lossHoldCount: number; ratingSum: number; ratingCount: number;
  todosTotalAll: number; todosDoneAll: number;
  winRatePct: number | null; lossRatePct: number | null;
  profitFactor: number | null; avgPnl: number | null;
};

export type JournalSetupUpdate = { id: string; setup: number; updated_at: number };
export type JournalTotals = { revision?: string; summary?: JournalSummary; setup_updates?: JournalSetupUpdate[] };
export type JournalSnapshot = JournalTotals & {
  entries: JournalEntry[]; unchanged?: boolean;
};

export const api = {
  getStatus: (reset = false) =>
    jsonFetch<Mt5Status>(`/api/status${reset ? '?reset=true' : ''}`, { cache: 'no-store' }),

  getJournalStatus: async (path: string): Promise<Mt5Status> => {
    const status = await jsonFetch<Mt5Status>(
      `/api/journal/terminal-status?path=${encodeURIComponent(path)}`, { cache: 'no-store' },
    );
    return { ...status, journal_terminal: path };
  },

  getTerminals: () =>
    jsonFetch<Mt5TerminalsResponse>('/api/terminals', { cache: 'no-store' }),

  selectTerminal: (path: string, makeDefault = false) =>
    jsonFetch<Mt5TerminalSelectResponse>('/api/terminals/select', {
      method: 'POST',
      body: JSON.stringify({ path, make_default: makeDefault }),
    }),

  setDefaultTerminal: (path: string) =>
    jsonFetch<Mt5TerminalsResponse>('/api/terminals/default', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),

  getServerTime: (signal?: AbortSignal) =>
    jsonFetch<ServerTimeResponse>('/api/server-time', { signal, cache: 'no-store' }),

  getSymbols: (q = '') =>
    jsonFetch<{ symbols: SymbolItem[]; scope: string }>(
      `/api/symbols${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),

  selectSymbol: (symbol: string) =>
    jsonFetch<SymbolItem>('/api/symbols/select', {
      method: 'POST',
      body: JSON.stringify({ symbol }),
    }),

  getSymbolSpec: (symbol: string) =>
    jsonFetch<BrokerSymbolSpec>(`/api/symbol-spec?symbol=${encodeURIComponent(symbol)}`),

  getSymbolSpecs: (symbols?: string[]) =>
    jsonFetch<{ account_currency: string; specs: Record<string, BrokerSymbolSpec> }>(
      symbols && symbols.length > 0
        ? `/api/symbol-specs?symbols=${encodeURIComponent(symbols.join(','))}`
        : '/api/symbol-specs',
    ),

  getBars: (symbol: string, tf: string, count = 5000, toMs?: number, signal?: AbortSignal) => {
    const params = new URLSearchParams({
      symbol,
      tf,
      count: String(count),
    });
    if (typeof toMs === 'number' && Number.isFinite(toMs)) {
      params.set('to_ms', String(Math.floor(toMs)));
    }
    if (typeof window !== 'undefined' && window.frameElement && location.search.includes('linkedChart'))
      params.set('linked', 'true');
    return jsonFetch<BarsResponse>(`/api/bars?${params.toString()}`, { signal });
  },

  getTradeHistory: (
    symbol: string,
    fromMs: number,
    toMs: number,
    includeOpen = true,
    signal?: AbortSignal,
    journalTerminal?: string,
  ) => {
    const params = new URLSearchParams({
      symbol,
      from_ms: String(Math.floor(fromMs)),
      to_ms: String(Math.floor(toMs)),
      include_open: String(includeOpen),
    });
    if (journalTerminal) params.set('journal_terminal', journalTerminal);
    return jsonFetch<Mt5TradeHistoryResponse>(`/api/trade-history?${params.toString()}`, {
      signal,
      cache: 'no-store',
    });
  },

  getPreferences: () => jsonFetch<Preferences>('/api/storage/preferences'),

  savePreferences: (
    payload: {
      symbol: string;
      timeframe: string;
      toolbar_timeframes?: string[];
      custom_timeframes?: string[];
      watchlist_open?: boolean;
      volume_visible?: boolean;
      trade_history_visible?: boolean;
      theme?: 'light' | 'dark';
      timezone?: string | null;
      custom_timezones?: string[];
      chart_config?: Record<string, any> | null;
      native_indicators?: NativeIndicatorPref[] | null;
      drawing_tool_defaults?: Record<string, any> | null;
      drawing_tool_templates?: Record<string, any> | null;
    },
    keepalive = false,
  ) => {
    const body = JSON.stringify(payload);
    return jsonFetch<Preferences>('/api/storage/preferences', {
      method: 'POST',
      body,
      keepalive: keepalive && body.length < 60_000,
    });
  },

  getWatchlist: () => jsonFetch<WatchlistStateResponse>('/api/storage/watchlist'),

  saveWatchlist: (payload: {
    active_id?: string;
    lists?: WatchlistList[];
    flag_names?: Record<string, string>;
    symbols?: string[];
  }) =>
    orderedFetch<WatchlistStateResponse>('/api/storage/watchlist', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDrawings: (symbol: string) =>
    orderedFetch<{ symbol: string; drawings: unknown[]; groups?: unknown[] }>(
      `/api/storage/drawings/${encodeURIComponent(symbol)}`,
    ),

  saveDrawings: (
    symbol: string,
    drawings: unknown[],
    groups?: unknown[],
    keepalive = false,
  ) =>
    orderedFetch<{ symbol: string; drawings: unknown[]; groups?: unknown[] }>(
      `/api/storage/drawings/${encodeURIComponent(symbol)}`,
      {
        method: 'POST',
        body: JSON.stringify({ drawings, groups }),
        keepalive,
      },
    ),

  getIndicators: () => jsonFetch<{ indicators: SavedIndicator[] }>('/api/storage/indicators'),

  saveIndicator: (
    payload: {
      id?: string;
      name: string;
      code: string;
      active?: boolean;
      visible?: boolean;
      inputs?: Record<string, number | string | boolean>;
      props?: Record<string, number | string | boolean>;
    },
    keepalive = false,
  ) =>
    jsonFetch<SavedIndicator>('/api/storage/indicators', {
      method: 'POST',
      body: JSON.stringify(payload),
      keepalive,
    }),

  deleteIndicator: (id: string) =>
    jsonFetch<{ deleted: boolean; id: string }>(
      `/api/storage/indicators/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  getNoteIndex: (search = '', signal?: AbortSignal) =>
    jsonFetch<{notes: Array<Omit<SavedNote, 'content_html'> & {content_html?: string; preview?: string}>}>(
      '/api/storage/notes?' + new URLSearchParams({summary: 'true', search}), {cache:'no-store', signal}),
  getNoteBodies: (ids: string[], signal?: AbortSignal) =>
    jsonFetch<{notes: SavedNote[]}>('/api/storage/notes?ids=' + encodeURIComponent(ids.join(',')), {cache:'no-store', signal}),

  saveNote: (
    payload: {
      id?: string;
      title: string;
      content_html: string;
      todos_total?: number;
      todos_done?: number;
    },
    keepalive = false,
  ) =>
    orderedFetch<SavedNote>('/api/storage/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
      keepalive,
    }, `note:${payload.id ?? ''}`),

  deleteNote: (id: string) =>
    orderedFetch<{ deleted: boolean; id: string }>(
      `/api/storage/notes/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      `note:${id}`,
    ),

  uploadNoteSnapshot: (imageDataUrl: string) =>
    jsonFetch<SavedNoteSnapshot>('/api/storage/notes/snapshots', {
      method: 'POST',
      body: JSON.stringify({ image_data_url: imageDataUrl }),
    }),

  deleteNoteSnapshot: (filename: string) =>
    jsonFetch<{ deleted: boolean; filename: string }>(
      `/api/storage/notes/snapshots/${encodeURIComponent(filename)}`,
      { method: 'DELETE' },
    ),

  getJournals: () =>
    jsonFetch<JournalBooksResponse>('/api/storage/journals', { cache: 'no-store' }),

  createJournal: (name: string, activate = true) =>
    jsonFetch<JournalBooksResponse>('/api/storage/journals', {
      method: 'POST',
      body: JSON.stringify({ name, activate }),
    }),

  setActiveJournal: (journalId: string) =>
    jsonFetch<JournalBooksResponse>('/api/storage/journals/active', {
      method: 'POST',
      body: JSON.stringify({ journal_id: journalId }),
    }),

  renameJournal: (journalId: string, name: string) =>
    jsonFetch<JournalBooksResponse>(`/api/storage/journals/${encodeURIComponent(journalId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deleteJournal: (journalId: string) =>
    jsonFetch<JournalBooksResponse>(`/api/storage/journals/${encodeURIComponent(journalId)}`, {
      method: 'DELETE',
    }),

  journalEquity: (journal_id:string, account:string) =>
    jsonFetch<{step:number; quotes:Record<string,{factor:number|null; prices:[number,number,number][]}>}>(
      '/api/storage/journal/equity?'+new URLSearchParams({journal_id,account}), {cache:'no-store'}),

  getJournalSettings: (journalId?: string) =>
    jsonFetch<JournalSettingsResponse>(
      journalId
        ? `/api/storage/journal/settings?journal_id=${encodeURIComponent(journalId)}`
        : '/api/storage/journal/settings',
      { cache: 'no-store' },
    ),

  saveJournalSettings: (payload: {
    journal_id?: string;
    last_account_key?: string;
    account_config?: Partial<JournalAccountConfig> & { account_key: string };
    hidden_builtin_fields?: string[];
    custom_field_defs?: JournalCustomFieldDef[];
    journal_timezone?: string;
  }) =>
    jsonFetch<JournalSettingsResponse>('/api/storage/journal/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  enableJournalSetup: (journal_id: string, known_revision?: string) =>
    orderedFetch<JournalSnapshot & { settings: JournalSettingsResponse; updated: number }>(
      '/api/storage/journal/setup/enable',
      { method: 'POST', body: JSON.stringify({ journal_id, known_revision }) },
      `journal:${journal_id}`,
    ),

  recalculatePips: (journal_id: string, sizes: Record<string, number | null>, overrides: Record<string, number>, visible: boolean) =>
    orderedFetch<{ updated: number; settings: JournalSettingsResponse }>(
      '/api/storage/journal/pips',
      { method: 'POST', body: JSON.stringify({ journal_id, sizes, overrides, visible }) },
      `journal:${journal_id}`,
    ),

  bindJournalTerminal: (journal_id: string, path: string, account_key: string) =>
    jsonFetch<JournalSettingsResponse>('/api/storage/journal/terminal', {
      method: 'POST',
      body: JSON.stringify({ journal_id, path, account_key }),
    }),

  syncMt5Journal: (payload: {
    terminal_path: string;
    account_key: string;
    journal_id?: string;
    trades: JournalEntrySavePayload[];
    prune_stale_open?: boolean;
    cashflows?: Mt5BalanceOperation[];
    merge_cashflows?: boolean;
    equity?: {time:number; val:number};
    known_revision?: string;
  }) =>
    orderedFetch<JournalSnapshot & { created: number; updated: number }>(
      '/api/storage/journal/sync-mt5',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      `journal:${payload.journal_id ?? ''}`,
    ),

  getJournalEntries: async (journalId?: string, revision?: string) => {
    type Page = JournalSnapshot & {
      total?: number; review?: object | null;
      equity?: object; cashflows?: Record<string, Mt5BalanceOperation[]>;
    };
    const load = (offset?: number) => {
      const params = new URLSearchParams();
      if (journalId) params.set('journal_id', journalId);
      if (offset === 0 && revision) params.set('known_revision', revision);
      if (offset !== undefined) {
        params.set('limit', '1000');
        params.set('offset', String(offset));
      }
      return orderedFetch<Page>('/api/storage/journal?' + params, {cache: 'no-store'}, `journal:${journalId ?? ''}`);
    };
    // Analytics and exports need a consistent set. Never merge pages from different revisions.
    const first = await load(0);
    if (first.unchanged) return first;
    while (first.total !== undefined && first.entries.length < first.total) {
      const page = await load(first.entries.length);
      if (!page.entries.length || page.revision !== first.revision) return load();
      first.entries.push(...page.entries);
    }
    return first;
  },

  saveJournalEntry: (payload: JournalEntrySavePayload & { journal_id?: string; terminal_path?: string; known_revision?: string }, keepalive = false) =>
    orderedFetch<JournalEntry & JournalTotals>('/api/storage/journal', {
      method: 'POST',
      body: JSON.stringify(payload),
      keepalive,
    }, `journal:${payload.journal_id ?? ''}`),

  deleteJournalEntry: (id: string, journalId?: string, revision?: string) =>
    orderedFetch<JournalTotals & { deleted: boolean; id: string }>(
      journalId
        ? `/api/storage/journal/${encodeURIComponent(id)}?journal_id=${encodeURIComponent(journalId)}` +
          (revision ? `&known_revision=${encodeURIComponent(revision)}` : '')
        : `/api/storage/journal/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      `journal:${journalId ?? ''}`,
    ),

  uploadJournalSnapshot: (imageDataUrl: string) =>
    jsonFetch<SavedNoteSnapshot>('/api/storage/journal/snapshots', {
      method: 'POST',
      body: JSON.stringify({ image_data_url: imageDataUrl }),
    }),

  deleteJournalSnapshot: (filename: string) =>
    jsonFetch<{ deleted: boolean; filename: string }>(
      `/api/storage/journal/snapshots/${encodeURIComponent(filename)}`,
      { method: 'DELETE' },
    ),

  getChartNotes: (symbol: string) =>
    orderedFetch<{ symbol: string; cards: ChartNoteCardRecord[]; updated_at?: number }>(
      `/api/storage/chart-notes?symbol=${encodeURIComponent(symbol)}`,
      { cache: 'no-store' },
    ),

  saveChartNotes: (symbol: string, cards: ChartNoteCardRecord[], keepalive = false) =>
    orderedFetch<{ symbol: string; cards: ChartNoteCardRecord[]; updated_at?: number }>(
      `/api/storage/chart-notes?symbol=${encodeURIComponent(symbol)}`,
      {
        method: 'POST',
        body: JSON.stringify({ cards }),
        keepalive,
      },
    ),

  getAISettings: () => jsonFetch<AISettings>('/api/ai/settings'),

  saveAISettings: (payload: {
    provider?: string;
    endpoint?: string;
    tools?: boolean;
    api_key?: string;
    clear_api_key?: boolean;
    model?: string;
    thinking_level?: string;
    active_skill_ids?: string[];
    panel_open?: boolean;
  }) =>
    jsonFetch<AISettings>('/api/ai/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSkills: () => jsonFetch<{ skills: SavedSkill[] }>('/api/ai/skills'),

  saveSkill: (payload: {
    id?: string;
    name: string;
    description?: string;
    instructions: string;
    enabled?: boolean;
  }) =>
    jsonFetch<SavedSkill>('/api/ai/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteSkill: (id: string) =>
    jsonFetch<{ deleted: boolean; id: string }>(
      `/api/ai/skills/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  journalChat: (payload: {journal_id:string; connection:string; message:string;
    snapshot_base64?:string|null; active_skill_ids?:string[];
    history: {role:string; text:string}[]; context:object}, signal:AbortSignal, status:(s:string)=>void) =>
    ndjsonFetch<AIChatResponse>('/api/ai/journal', {
      method:'POST', body:JSON.stringify(payload), signal,
    }, status),

  aiChat: (
    payload: {
      connection?: string;
      session_id?: string | null;
      history?: {role:string; text:string}[];
      message: string;
      model?: string;
      thinking_level?: string;
      active_skill_ids?: string[];
      chart_context: Record<string, any>;
      snapshot_base64?: string | null;
    },
    signal?: AbortSignal,
    onStatus?: (message: string) => void,
  ) =>
    ndjsonFetch<AIChatResponse>(
      '/api/ai/chat',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      },
      onStatus,
    ),

  aiSubmitToolResults: (
    payload: {
      session_id: string;
      results: AIToolResultItem[];
      model?: string;
      thinking_level?: string;
      active_skill_ids?: string[];
      chart_context: Record<string, any>;
    },
    signal?: AbortSignal,
    onStatus?: (message: string) => void,
  ) =>
    ndjsonFetch<AIChatResponse>(
      '/api/ai/tool-results',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      },
      onStatus,
    ),

  aiReset: (sessionId?: string | null) =>
    jsonFetch<{ reset: boolean }>('/api/ai/reset', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId ?? null }),
    }),

  getNews: (
    params: {
      symbol?: string;
      hours?: number;
      category?: string;
      pair_only?: boolean;
      q?: string;
      limit?: number;
      refresh?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params.symbol) qs.set('symbol', params.symbol);
    if (typeof params.hours === 'number') qs.set('hours', String(params.hours));
    if (params.category) qs.set('category', params.category);
    if (typeof params.pair_only === 'boolean') qs.set('pair_only', String(params.pair_only));
    if (params.q) qs.set('q', params.q);
    if (typeof params.limit === 'number') qs.set('limit', String(params.limit));
    if (params.refresh) qs.set('refresh', 'true');
    return jsonFetch<NewsFeedResponse>(`/api/news?${qs.toString()}`, { signal, cache: 'no-store' });
  },

  getNewsArticle: (params: { url?: string; id?: string }, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (params.url) qs.set('url', params.url);
    if (params.id) qs.set('id', params.id);
    return jsonFetch<NewsArticleDetail>(`/api/news/article?${qs.toString()}`, { signal });
  },

  getNewsImageUrl: (url: string, fallbackUrl?: string) => {
    const qs = new URLSearchParams({ url });
    if (fallbackUrl) qs.set('fallback_url', fallbackUrl);
    return `/api/news/image?${qs.toString()}`;
  },

  getNewsSources: () => jsonFetch<NewsSettings>('/api/news/sources', { cache: 'no-store' }),

  saveNewsSettings: (payload: {
    builtin_enabled?: Record<string, boolean>;
    panel_open?: boolean;
    default_hours?: number;
    pair_only?: boolean;
    category?: string;
  }) =>
    jsonFetch<NewsSettings>('/api/news/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addCustomNewsSource: (payload: {
    name?: string;
    url: string;
    category?: string;
    enabled?: boolean;
  }) =>
    jsonFetch<{
      source: NewsCustomSource;
      settings: NewsSettings;
      probe: { ok: boolean; count: number; error?: string | null; sample_titles?: string[] };
    }>('/api/news/sources/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleCustomNewsSource: (id: string, enabled: boolean) =>
    jsonFetch<NewsSettings>(`/api/news/sources/custom/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),

  deleteCustomNewsSource: (id: string) =>
    jsonFetch<NewsSettings>(`/api/news/sources/custom/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getUpdateStatus: () =>
    jsonFetch<UpdateStatus>('/api/update/status', { cache: 'no-store' }),

  retryUpdateDownload: () =>
    jsonFetch<UpdateStatus>('/api/update/retry', { method: 'POST' }),

  applyUpdateAndRestart: () =>
    jsonFetch<{ ok: boolean; restarting: boolean; version?: string }>('/api/update/apply', {
      method: 'POST',
    }),
};
