import { createJournalReport } from './journalReport';
import { initReviewTools } from './journalTools';
import { readReview, reviewCards } from './journalReview';
import { buildInsightCards } from './journalInsightCards';
import { initDashboard } from './journalDashboard';
import { initPipUi } from './journalPipUi';
import { initJournalTerminal } from './journalTerminal';
import { createBreakdownView } from './journalBreakdowns';
import {
  type JournalAccountConfig,
  type JournalEntry,
  type Mt5Status,
} from './api';
import { flashButtonConfirm, showAppToast } from './buttonFeedback';
import { attachDraggablePanel } from './draggablePanel';
import {
  formatStartEntryTriggerLabel,
  renderDayStartEntriesList,
  type SelectedDayOption,
} from './journalDayPicker';
import {
  getZonedDateParts,
  initJournalTimezoneControl,
  resolveEffectiveTimezone,
} from './journalTimezone';
import {
  buildAnalyticsStatCard,
  renderDailyPnlChart,
  renderEquityCurveChart,
  renderHourlyBreakdown,
  renderLongShortSummary,
  renderPerformanceScoreCard,
  renderTradingCalendar,
  type CurveMode,
} from './journalAnalyticsUi';
import {
  JOURNAL_OUTCOME_META,
  JOURNAL_POS_STORAGE_KEY,
  JOURNAL_SIZE_STORAGE_KEY,
  countSnapshotsInHtml,
  deriveMt5AccountKey,
  endOfLocalDayMs,
  entryDurationMs,
  entryEffectivePips,
  exportJournalAsCsv,
  exportJournalAsXlsx,
  filterBalanceOpsForAccountAndRange,
  mt4Currency,
  filterEntriesForAccountAndRange,
  formatAccountLabel,
  formatEntryDisplayTitle,
  formatHoldDuration,
  formatJournalPnl,
  formatJournalPrice,
  formatJournalRelativeTime,
  isValidIsoDayString,
  loadDayStartEntryOptions,
  startOfLocalDayMs,
  toLocalDateInputValue,
  toLocalDateKey,
  type DayStartEntryOption,
  type JournalStore,
} from './journalStore';
import {
  initJournalBookControls,
} from './journalFieldsHelper';

export interface JournalPanelDeps {
  store: JournalStore;
  getBounds: () => HTMLElement | null;
  getMinLeft?: () => number;
  getActiveMarket?: () => { symbol: string; timeframe: string };
  onRequestClose?: () => void;
  onBringToFront?: () => void;
  onCaptureChartSnapshot?: () => unknown;
}

export interface JournalPanelHandle {
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
  syncBounds: () => void;
  flushUnsaved: (keepalive?: boolean) => void;
  closePopovers: () => void;
  destroy: () => void;
}

type ResizeDir = 'w' | 'e' | 's' | 'sw' | 'se';

const DEFAULT_PANEL_WIDTH = 480;
const DEFAULT_PANEL_HEIGHT = 760;
const MIN_PANEL_WIDTH = 360;
const MIN_PANEL_HEIGHT = 320;
const RECENT_TRADES_LIMIT = 10;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

export function initJournalPanel(deps: JournalPanelDeps): JournalPanelHandle {
  const { store } = deps;
  const pipUi = initPipUi(store, renderDashboard);

  const ui = {
    panel: byId<HTMLElement>('journal-panel'),
    dragHeader: byId<HTMLDivElement>('journal-drag-header'),
    countBadge: byId<HTMLSpanElement>('journal-count-badge'),
    fullscreenBtn: byId<HTMLButtonElement>('journal-fullscreen-btn'),
    collapseBtn: byId<HTMLButtonElement>('journal-collapse-btn'),
    closeBtn: byId<HTMLButtonElement>('journal-close-btn'),

    // Account, Journal Book & Sync bar
    bookSelect: byId<HTMLSelectElement>('journal-book-select'),
    bookNewBtn: byId<HTMLButtonElement>('journal-book-new-btn'),
    bookRenameBtn: byId<HTMLButtonElement>('journal-book-rename-btn'),
    bookDeleteBtn: byId<HTMLButtonElement>('journal-book-delete-btn'),
    bookInline: byId<HTMLDivElement>('journal-book-inline'),
    bookNameInput: byId<HTMLInputElement>('journal-book-name-input'),
    bookConfirmText: byId<HTMLSpanElement>('journal-book-confirm-text'),
    bookConfirmBtn: byId<HTMLButtonElement>('journal-book-confirm-btn'),
    bookCancelBtn: byId<HTMLButtonElement>('journal-book-cancel-btn'),
    accountBadge: byId<HTMLSpanElement>('journal-account-badge'),
    exportBtn: byId<HTMLButtonElement>('journal-export-btn'),
    exportMenu: byId<HTMLDivElement>('journal-export-menu'),
    exportCsvBtn: byId<HTMLButtonElement>('journal-export-csv-btn'),
    exportXlsxBtn: byId<HTMLButtonElement>('journal-export-xlsx-btn'),
    syncBtn: byId<HTMLButtonElement>('journal-sync-btn'),
    syncLabel: byId<HTMLSpanElement>('journal-sync-label'),
    dateRow: byId<HTMLDivElement>('journal-date-row'),
    startDateInput: byId<HTMLInputElement>('journal-start-date'),
    tzWrap: byId<HTMLDivElement>('journal-tz-wrap'),
    startEntryBtn: byId<HTMLButtonElement>('journal-start-entry-btn'),
    endPresentBtn: byId<HTMLButtonElement>('journal-end-present-btn'),
    endDateInput: byId<HTMLInputElement>('journal-end-date'),
    dayPicker: byId<HTMLDivElement>('journal-day-picker'),
    dayPickerTitle: byId<HTMLSpanElement>('journal-day-picker-title'),
    dayPickerRefreshBtn: byId<HTMLButtonElement>('journal-day-picker-refresh'),
    dayPickerCloseBtn: byId<HTMLButtonElement>('journal-day-picker-close'),
    dayPickerList: byId<HTMLDivElement>('journal-day-picker-list'),

    // Setup prompt card
    setupCard: byId<HTMLDivElement>('journal-setup-card'),
    setupTitle: byId<HTMLDivElement>('journal-setup-title'),
    setupStartInput: byId<HTMLInputElement>('journal-setup-start'),
    setupPresentBtn: byId<HTMLButtonElement>('journal-setup-present-btn'),
    setupEndInput: byId<HTMLInputElement>('journal-setup-end'),
    setupDayTitle: byId<HTMLSpanElement>('journal-setup-day-title'),
    setupDayRefreshBtn: byId<HTMLButtonElement>('journal-setup-day-refresh'),
    setupDayList: byId<HTMLDivElement>('journal-setup-day-list'),
    setupConfirmBtn: byId<HTMLButtonElement>('journal-setup-confirm-btn'),
    setupSkipBtn: byId<HTMLButtonElement>('journal-setup-skip-btn'),

    // Analytics, Calendar & Past 10 Latest Trades Dashboard
    statsGrid: byId<HTMLDivElement>('journal-panel-stats-grid'),
    scoreCard: byId<HTMLElement>('journal-panel-score'),
    equityTitle: byId<HTMLHeadingElement>('journal-panel-equity-title'),
    equitySub: byId<HTMLParagraphElement>('journal-panel-equity-sub'),
    equityModes: byId<HTMLDivElement>('journal-panel-equity-modes'),
    equityTotal: byId<HTMLSpanElement>('journal-panel-equity-total'),
    equityChart: byId<HTMLDivElement>('journal-panel-equity-chart'),
    dailySub: byId<HTMLParagraphElement>('journal-panel-daily-sub'),
    dailyChart: byId<HTMLDivElement>('journal-panel-daily-chart'),
    calSummary: byId<HTMLParagraphElement>('journal-panel-cal-summary'),
    calPrevBtn: byId<HTMLButtonElement>('journal-panel-cal-prev'),
    calMonthLabel: byId<HTMLSpanElement>('journal-panel-cal-month-label'),
    calNextBtn: byId<HTMLButtonElement>('journal-panel-cal-next'),
    calTodayBtn: byId<HTMLButtonElement>('journal-panel-cal-today'),
    calGrid: byId<HTMLDivElement>('journal-panel-cal-grid'),
    calDetail: byId<HTMLDivElement>('journal-panel-cal-detail'),
    recentSub: byId<HTMLParagraphElement>('journal-panel-recent-sub'),
    allTradesBtn: byId<HTMLButtonElement>('journal-panel-all-trades-btn'),
    recentList: byId<HTMLDivElement>('journal-panel-recent-list'),
    longshortCard: byId<HTMLElement>('journal-panel-longshort'),
    hourlyChart: byId<HTMLDivElement>('journal-panel-hourly'),
    breakdownsWrap: byId<HTMLDivElement>('journal-panel-breakdowns'),
  };
  const tools = initReviewTools(store, getScopedEntries, getDisplayTimeZone, () => getEffectiveAccountState().currency, renderDashboard);
  const dashboard = initDashboard(document.getElementById('journal-panel-dashboard')!, true, tools);
  const renderBreakdowns = createBreakdownView(ui.breakdownsWrap, true);

  let isPanelOpen = !ui.panel.classList.contains('hidden');
  let isCollapsed = false;

  // Analytics & calendar state
  let curveMode: CurveMode = 'pnl';
  const initNowParts = getZonedDateParts(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );
  let calYear = initNowParts.year;
  let calMonth = initNowParts.month - 1;
  let selectedDateKey: string | null = null;

  let pinnedStatus: Mt5Status | null = null;
  const terminal = initJournalTerminal(store);

  // Account & sync state
  const skippedSetupAccounts = new Set<string>();
  let setupEndMode: 'present' | 'custom' = 'present';
  let lastAutoSyncTriggerAt = 0;
  let didInitialSyncOnLoad = false;

  // Starting-day entry picker state
  let dayPickerOpen = false;
  let barPickerDateStr = '';
  let dayPickerOptions: DayStartEntryOption[] = [];
  let dayPickerLoading = false;
  let dayPickerError: string | null = null;
  let dayPickerToken = 0;
  let lastBarRenderSig = '';

  let setupVisibleAccountKey = '';
  let setupDayOptions: DayStartEntryOption[] = [];
  let setupDayLoading = false;
  let setupDayError: string | null = null;
  let setupDayToken = 0;
  let setupSelectedEntry: SelectedDayOption | null = null;
  let lastSetupRenderSig = '';

  ui.setupStartInput.value = toLocalDateInputValue(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );
  ui.setupEndInput.value = toLocalDateInputValue(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );

  // ---------------- Drag & Multi-Direction Resize ----------------
  const draggable = attachDraggablePanel({
    element: ui.panel,
    handle: ui.dragHeader,
    resetHandle: ui.dragHeader,
    getBounds: deps.getBounds,
    getMinLeft: deps.getMinLeft,
    allowSurfaceDrag: false,
    storageKey: JOURNAL_POS_STORAGE_KEY,
    edgePadding: 8,
  });

  function getMaxToolboxBounds(): { maxW: number; maxH: number } {
    const bounds = deps.getBounds();
    const bw = bounds?.clientWidth || window.innerWidth;
    const bh = bounds?.clientHeight || window.innerHeight;
    return {
      maxW: Math.max(MIN_PANEL_WIDTH, bw - 20),
      maxH: Math.max(MIN_PANEL_HEIGHT, bh - 20),
    };
  }

  function applyToolboxSize(width: number, height: number): { width: number; height: number } {
    const { maxW, maxH } = getMaxToolboxBounds();
    const w = Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(maxW, width)));
    const h = Math.round(Math.max(MIN_PANEL_HEIGHT, Math.min(maxH, height)));
    ui.panel.style.width = `${w}px`;
    ui.panel.style.height = `${h}px`;
    return { width: w, height: h };
  }

  function saveToolboxSize(width: number, height: number): void {
    try {
      localStorage.setItem(JOURNAL_SIZE_STORAGE_KEY, JSON.stringify({ width, height }));
    } catch {
      // ignore storage errors
    }
  }

  try {
    const rawSize = localStorage.getItem(JOURNAL_SIZE_STORAGE_KEY);
    if (rawSize) {
      const parsed = JSON.parse(rawSize) as { width?: number; height?: number };
      if (typeof parsed?.width === 'number' && typeof parsed?.height === 'number') {
        applyToolboxSize(parsed.width, parsed.height);
      }
    }
  } catch {
    // ignore storage errors
  }

  function setToolboxCollapsed(collapsed: boolean): void {
    isCollapsed = collapsed;
    if (!collapsed) renderDashboard();
    ui.panel.classList.toggle('is-collapsed', collapsed);
    ui.collapseBtn.textContent = collapsed ? '+' : '−';
    ui.collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    ui.collapseBtn.title = collapsed ? 'Expand Trade Journal' : 'Collapse Trade Journal';
    draggable.syncPosition();
  }

  ui.collapseBtn.addEventListener('click', () => {
    setToolboxCollapsed(!isCollapsed);
  });

  const resizeHandles = ui.panel.querySelectorAll<HTMLElement>('.notes-resize-handle[data-resize]');
  for (const handle of resizeHandles) {
    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || isCollapsed) return;
      ev.preventDefault();
      ev.stopPropagation();
      deps.onBringToFront?.();

      const activePointerId = ev.pointerId;
      const dir = (handle.dataset.resize || 'se') as ResizeDir;
      const boundsEl = deps.getBounds();
      const boundsRect = boundsEl?.getBoundingClientRect();
      const panelRect = ui.panel.getBoundingClientRect();

      const startX = ev.clientX;
      const startY = ev.clientY;
      const startW = panelRect.width || DEFAULT_PANEL_WIDTH;
      const startH = panelRect.height || DEFAULT_PANEL_HEIGHT;
      const startLeft = boundsRect ? panelRect.left - boundsRect.left : 0;
      const startTop = boundsRect ? panelRect.top - boundsRect.top : 0;
      const rightEdge = startLeft + startW;
      const minLeft = Math.max(8, deps.getMinLeft?.() ?? 8);
      const hasCustomPos = draggable.isMoved();

      draggable.setSyncSuspended(true);
      document.body.classList.add('notes-resizing-toolbox');
      try {
        handle.setPointerCapture(activePointerId);
      } catch {
        // ignore pointer capture failures
      }

      const onMove = (moveEv: PointerEvent) => {
        if (moveEv.pointerId !== activePointerId) return;
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;
        const { maxW, maxH } = getMaxToolboxBounds();

        let nextW = startW;
        let nextH = startH;

        if (dir === 'e' || dir === 'se') {
          const availW = boundsRect ? Math.max(MIN_PANEL_WIDTH, boundsRect.width - startLeft - 8) : maxW;
          nextW = Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(availW, startW + dx)));
        } else if (dir === 'w' || dir === 'sw') {
          const maxLeftW = Math.max(MIN_PANEL_WIDTH, rightEdge - minLeft);
          nextW = Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(maxLeftW, startW - dx)));
        }

        if (dir === 's' || dir === 'se' || dir === 'sw') {
          const availH = boundsRect ? Math.max(MIN_PANEL_HEIGHT, boundsRect.height - startTop - 8) : maxH;
          nextH = Math.round(Math.max(MIN_PANEL_HEIGHT, Math.min(availH, startH + dy)));
        }

        ui.panel.style.width = `${nextW}px`;
        ui.panel.style.height = `${nextH}px`;

        if ((dir === 'w' || dir === 'sw') && hasCustomPos && boundsRect) {
          draggable.setPosition(Math.round(rightEdge - nextW), Math.round(startTop), { persist: false });
        }
      };

      const finishResize = (endEv: PointerEvent) => {
        if (endEv.pointerId !== activePointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finishResize);
        window.removeEventListener('pointercancel', finishResize);
        try {
          if (handle.hasPointerCapture(activePointerId)) {
            handle.releasePointerCapture(activePointerId);
          }
        } catch {
          // ignore capture release errors
        }
        document.body.classList.remove('notes-resizing-toolbox');

        const finalRect = ui.panel.getBoundingClientRect();
        const saved = applyToolboxSize(finalRect.width, finalRect.height);
        saveToolboxSize(saved.width, saved.height);
        draggable.setSyncSuspended(false);
        if (hasCustomPos && boundsRect && (dir === 'w' || dir === 'sw')) {
          draggable.setPosition(
            Math.round(finalRect.left - boundsRect.left),
            Math.round(finalRect.top - boundsRect.top),
            { persist: true },
          );
        } else {
          draggable.syncPosition();
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finishResize);
      window.addEventListener('pointercancel', finishResize);
    });

    handle.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      ui.panel.style.width = '';
      ui.panel.style.height = '';
      try {
        localStorage.removeItem(JOURNAL_SIZE_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
      draggable.syncPosition();
    });
  }

  ui.panel.addEventListener(
    'pointerdown',
    () => {
      deps.onBringToFront?.();
    },
    { capture: true },
  );

  // ---------------- Active Account & Date Range Helpers ----------------
  function getEffectiveAccountState(): {
    accountKey: string;
    config: JournalAccountConfig | null;
    connected: boolean;
    status: Mt5Status | null;
    currency: string;
    balance: number | null;
  } {
    const st = pinnedStatus;
    const liveKey = deriveMt5AccountKey(st);
    const settings = store.getSettings();
    const effectiveKey = settings.mt5_binding?.account_key || settings.last_account_key || '';
    const cfg = effectiveKey ? store.getAccountConfig(effectiveKey) : null;
    const connected = Boolean(st?.connected && liveKey && liveKey === effectiveKey);
    const currency =
      (connected ? st?.account_currency : cfg?.account_currency) ||
      cfg?.account_currency ||
      (!effectiveKey && mt4Currency(store.getEntries())) ||
      'USD';
    const balance =
      (connected ? st?.account_balance : cfg?.account_balance) ??
      cfg?.account_balance ??
      null;
    return {
      accountKey: effectiveKey,
      config: cfg,
      connected,
      status: st,
      currency,
      balance,
    };
  }

  function getScopedEntries(): JournalEntry[] {
    const { accountKey, config } = getEffectiveAccountState();
    return filterEntriesForAccountAndRange(store.getEntries(), accountKey, config);
  }

  function getDisplayTimeZone(): string {
    const { config, status } = getEffectiveAccountState();
    const settings = store.getSettings();
    const brokerOffsetMs = status?.server_offset_ms ?? config?.broker_offset_ms ?? null;
    return resolveEffectiveTimezone(settings.journal_timezone, brokerOffsetMs);
  }

  const tzControl = initJournalTimezoneControl({
    container: ui.tzWrap,
    compact: true,
    onChange: (nextPref) => {
      selectedDateKey = null;
      lastBarRenderSig = '';
      lastSetupRenderSig = '';
      void store.saveFieldSettings({ journal_timezone: nextPref }).then(() => {
        if (dayPickerOpen && isValidIsoDayString(barPickerDateStr || ui.startDateInput.value)) {
          void loadBarDayEntries(barPickerDateStr || ui.startDateInput.value);
        }
        const { accountKey } = getEffectiveAccountState();
        const cfg = accountKey ? store.getAccountConfig(accountKey) : null;
        if (!cfg?.start_date_ms && isValidIsoDayString(ui.setupStartInput.value)) {
          void loadSetupDayEntries(ui.setupStartInput.value);
        }
      });
    },
  });

  function openFullJournalTab(opts?: { entryId?: string; view?: 'journal' | 'analytics' }): void {
    let url = '/journal.html';
    if (opts?.entryId) {
      url = `/journal.html?entry=${encodeURIComponent(opts.entryId)}`;
    } else if (opts?.view === 'analytics') {
      url = '/journal.html?view=analytics';
    }
    const tab = window.open(url, '_blank');
    tab?.focus();
  }

  function syncAccountAndRangeUI(): void {
    if (terminal.sync()) {
      pinnedStatus = null;
      selectedDateKey = null;
      setBarDayPickerOpen(false);
      if (isPanelOpen && store.getSettings().mt5_binding) void triggerAutoSync();
    }
    const { accountKey, config, connected, status } = getEffectiveAccountState();
    const settings = store.getSettings();
    const tz = getDisplayTimeZone();
    tzControl.update({
      prefTimezone: settings.journal_timezone || 'local',
      brokerOffsetMs: status?.server_offset_ms ?? config?.broker_offset_ms ?? null,
      serverName: status?.server || config?.server || '',
    });
    const syncingNow = store.isMt5Syncing();
    ui.syncBtn.classList.toggle('is-syncing', syncingNow);
    ui.syncBtn.disabled = !connected || syncingNow;
    ui.syncLabel.textContent = syncingNow ? 'Syncing…' : 'Sync';

    if (connected && status) {
      ui.accountBadge.textContent = formatAccountLabel(status);
      ui.accountBadge.classList.add('connected');
      ui.accountBadge.title = `Connected: ${formatAccountLabel(status)}${status.server ? ` (${status.server})` : ''}`;
    } else if (config) {
      ui.accountBadge.textContent = `${formatAccountLabel(config)} (Offline)`;
      ui.accountBadge.classList.remove('connected');
    } else {
      ui.accountBadge.textContent = store.getSettings().mt5_binding ? 'Locked MT5 account offline' : 'Choose an MT5 terminal';
      ui.accountBadge.classList.remove('connected');
    }

    const hasAccount = Boolean(accountKey);
    const hasConfiguredStart = typeof config?.start_date_ms === 'number';
    ui.startDateInput.disabled = !hasAccount;
    ui.startEntryBtn.disabled = !hasAccount || !hasConfiguredStart;
    ui.endPresentBtn.disabled = !hasAccount;
    ui.endDateInput.disabled = !hasAccount;

    const expectedStartStr =
      hasConfiguredStart && config ? toLocalDateInputValue(config.start_date_ms as number, tz) : '';
    if (document.activeElement !== ui.startDateInput && ui.startDateInput.value !== expectedStartStr) {
      ui.startDateInput.value = expectedStartStr;
    }
    if (!dayPickerOpen) {
      barPickerDateStr = expectedStartStr;
    }

    ui.startEntryBtn.textContent = formatStartEntryTriggerLabel(config, true, tz);
    ui.startEntryBtn.classList.toggle('active', Boolean(config?.start_entry_id));
    ui.startEntryBtn.title = config?.start_entry_label
      ? `Starting from ${config.start_entry_label}`
      : 'Choose starting entry within the starting day';

    const isCustomEnd = config?.end_mode === 'custom' && typeof config.end_date_ms === 'number';
    ui.endPresentBtn.classList.toggle('active', !isCustomEnd);
    ui.endPresentBtn.textContent = isCustomEnd ? 'Custom ▾' : 'Present';
    ui.endDateInput.classList.toggle('hidden', !isCustomEnd);
    if (isCustomEnd && config && typeof config.end_date_ms === 'number') {
      const expectedEndStr = toLocalDateInputValue(config.end_date_ms, tz);
      if (document.activeElement !== ui.endDateInput && ui.endDateInput.value !== expectedEndStr) {
        ui.endDateInput.value = expectedEndStr;
      }
    }

    const skipKey = `${store.getActiveJournalId()}::${accountKey}`;
    const needsSetup =
      connected &&
      Boolean(accountKey) &&
      !hasConfiguredStart &&
      !skippedSetupAccounts.has(skipKey);
    ui.dateRow.classList.toggle('hidden', needsSetup);
    ui.setupCard.classList.toggle('hidden', !needsSetup);
    if (needsSetup && dayPickerOpen) {
      setBarDayPickerOpen(false);
    }
    if (needsSetup && status) {
      ui.setupTitle.textContent = `Sync Trades for ${formatAccountLabel(status)}`;
      if (setupVisibleAccountKey !== skipKey) {
        setupVisibleAccountKey = skipKey;
        setupSelectedEntry = null;
        ui.setupStartInput.value = toLocalDateInputValue(Date.now(), tz);
        void loadSetupDayEntries(ui.setupStartInput.value);
      }
    } else {
      setupVisibleAccountKey = '';
    }

    if (dayPickerOpen && !needsSetup) {
      renderBarDayPicker();
    }
  }

  function setBarDayPickerOpen(open: boolean): void {
    dayPickerOpen = open;
    ui.dayPicker.classList.toggle('hidden', !open);
    ui.startEntryBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      const targetDate = barPickerDateStr || ui.startDateInput.value || toLocalDateInputValue(Date.now(), getDisplayTimeZone());
      barPickerDateStr = targetDate;
      void loadBarDayEntries(targetDate);
    }
  }

  function renderBarDayPicker(force = false): void {
    const { accountKey, config } = getEffectiveAccountState();
    const tz = getDisplayTimeZone();
    const dateStr = barPickerDateStr || ui.startDateInput.value;
    const selectedId = config?.start_entry_id ?? null;
    const sig = `${tz}|${dateStr}|${selectedId ?? ''}|${dayPickerLoading}|${dayPickerError ?? ''}`;
    if (!force && sig === lastBarRenderSig) return;
    lastBarRenderSig = sig;

    ui.dayPickerTitle.textContent = dateStr
      ? `Entries on ${dateStr}`
      : 'Starting Entry on Day';
    renderDayStartEntriesList({
      container: ui.dayPickerList,
      dateStr,
      options: dayPickerOptions,
      selectedEntryId: selectedId,
      loading: dayPickerLoading,
      error: dayPickerError,
      compact: true,
      timeZone: tz,
      onSelect: (opt) => {
        if (!accountKey || !isValidIsoDayString(dateStr)) return;
        const activeTz = getDisplayTimeZone();
        const startMs = startOfLocalDayMs(dateStr, activeTz);
        const endPatch =
          config?.end_mode === 'custom' &&
          typeof config.end_date_ms === 'number' &&
          startMs > config.end_date_ms
            ? { end_date_ms: endOfLocalDayMs(dateStr, activeTz) }
            : {};
        setBarDayPickerOpen(false);
        void store
          .saveAccountConfig(
            accountKey,
            {
              start_date_ms: startMs,
              start_entry_id: opt ? opt.key : null,
              start_entry_time_ms: opt ? opt.timeMs : null,
              start_entry_label: opt ? opt.shortLabel : null,
              ...endPatch,
            },
            true,
          )
          .then(() => {
            renderDashboard();
            return triggerAutoSync(true);
          });
      },
    });
  }

  async function loadBarDayEntries(dateStr: string): Promise<void> {
    const { accountKey, status } = getEffectiveAccountState();
    const myToken = ++dayPickerToken;
    dayPickerLoading = true;
    dayPickerError = null;
    renderBarDayPicker(true);
    const res = await loadDayStartEntryOptions({
      entries: store.getEntries(),
      accountKey,
      mt5Status: status,
      dateStr,
      timeZone: getDisplayTimeZone(),
    });
    if (myToken !== dayPickerToken) return;
    lastBarRenderSig = '';
    dayPickerOptions = res.options;
    dayPickerError = res.error;
    dayPickerLoading = false;
    renderBarDayPicker(true);
  }

  async function switchBarStartDay(dateStr: string, keepPickerOpen: boolean): Promise<void> {
    const { accountKey, config } = getEffectiveAccountState();
    if (!accountKey || !isValidIsoDayString(dateStr)) return;
    const tz = getDisplayTimeZone();
    const startMs = startOfLocalDayMs(dateStr, tz);
    const sameDay = config?.start_date_ms === startMs;
    barPickerDateStr = dateStr;
    ui.startDateInput.value = dateStr;
    const endPatch =
      config?.end_mode === 'custom' &&
      typeof config.end_date_ms === 'number' &&
      startMs > config.end_date_ms
        ? { end_date_ms: endOfLocalDayMs(dateStr, tz) }
        : {};

    if (keepPickerOpen) {
      dayPickerOpen = true;
      ui.dayPicker.classList.remove('hidden');
      ui.startEntryBtn.setAttribute('aria-expanded', 'true');
      void loadBarDayEntries(dateStr);
    }

    await store.saveAccountConfig(
      accountKey,
      {
        start_date_ms: startMs,
        ...endPatch,
        ...(sameDay
          ? {}
          : {
              start_entry_id: null,
              start_entry_time_ms: null,
              start_entry_label: null,
            }),
      },
      true,
    );
    await triggerAutoSync(true);
  }

  function renderSetupDayPicker(force = false): void {
    const dateStr = ui.setupStartInput.value;
    const sig = `${dateStr}|${setupSelectedEntry?.key ?? ''}|${setupDayLoading}|${setupDayError ?? ''}`;
    if (!force && sig === lastSetupRenderSig) return;
    lastSetupRenderSig = sig;

    ui.setupDayTitle.textContent = dateStr
      ? `Starting Entry on ${dateStr}`
      : 'Starting Entry on Day';
    renderDayStartEntriesList({
      container: ui.setupDayList,
      dateStr,
      options: setupDayOptions,
      selectedEntryId: setupSelectedEntry?.key ?? null,
      loading: setupDayLoading,
      error: setupDayError,
      compact: true,
      timeZone: getDisplayTimeZone(),
      onSelect: (opt) => {
        setupSelectedEntry = opt;
        renderSetupDayPicker(true);
      },
    });
  }

  async function loadSetupDayEntries(dateStr: string): Promise<void> {
    const { accountKey, status } = getEffectiveAccountState();
    const myToken = ++setupDayToken;
    setupDayLoading = true;
    setupDayError = null;
    renderSetupDayPicker(true);
    const res = await loadDayStartEntryOptions({
      entries: store.getEntries(),
      accountKey,
      mt5Status: status,
      dateStr,
      timeZone: getDisplayTimeZone(),
    });
    if (myToken !== setupDayToken) return;
    lastSetupRenderSig = '';
    setupDayOptions = res.options;
    setupDayError = res.error;
    setupDayLoading = false;
    renderSetupDayPicker(true);
  }

  // ---------------- Analytics, Calendar & Latest 10 Trades Rendering ----------------
  const computeCurrentAnalytics = createJournalReport(store,tools,getEffectiveAccountState,getDisplayTimeZone,pipUi.group);

  function renderPanelCalendarSection(
    analytics: ReturnType<typeof computeCurrentAnalytics>['analytics'],
    currency: string,
  ): void {
    renderTradingCalendar({
      gridEl: ui.calGrid,
      monthLabelEl: ui.calMonthLabel,
      summaryEl: ui.calSummary,
      detailEl: ui.calDetail,
      analytics,
      currency,
      year: calYear,
      month: calMonth,
      selectedDateKey,
      timeZone: getDisplayTimeZone(),
      onSelectDate: (nextKey) => {
        selectedDateKey = nextKey;
        renderPanelCalendarSection(analytics, currency);
      },
      onSelectEntry: (entryId) => openFullJournalTab({ entryId }),
    });
  }

  function renderRecentTradesSection(
    scoped: JournalEntry[],
    fallbackCurrency: string,
    activeFields: Record<string, boolean>,
  ): void {
    ui.recentList.innerHTML = '';
    ui.allTradesBtn.textContent =
      scoped.length > RECENT_TRADES_LIMIT ? `All (${scoped.length}) ↗` : 'Full Journal ↗';

    if (scoped.length === 0) {
      ui.recentSub.textContent = 'No trades in selected duration yet';
      const empty = document.createElement('div');
      empty.className = 'notes-list-empty';
      empty.textContent = 'No trades in this date range yet. Click Sync or adjust From/To dates.';
      ui.recentList.appendChild(empty);
      return;
    }

    const latest = scoped.slice(0, RECENT_TRADES_LIMIT);
    ui.recentSub.textContent =
      scoped.length <= RECENT_TRADES_LIMIT
        ? `Showing all ${latest.length} trade${latest.length === 1 ? '' : 's'} · click a trade to inspect`
        : `Showing latest ${latest.length} of ${scoped.length} trades · click a trade to inspect`;

    for (const entry of latest) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'journal-panel-recent-item';
      btn.title = 'Click to view or edit full trade notes in new tab';

      const topLine = document.createElement('div');
      topLine.className = 'notes-item-top';

      const leftTop = document.createElement('div');
      leftTop.className = 'journal-item-left';

      const outcomeMeta = JOURNAL_OUTCOME_META[entry.status];
      const badge = document.createElement('span');
      badge.className = `journal-outcome-pill is-${outcomeMeta.tone}`;
      badge.textContent = outcomeMeta.badge;
      leftTop.appendChild(badge);

      if (entry.symbol) {
        const symEl = document.createElement('span');
        symEl.className = 'journal-item-symbol';
        symEl.textContent = entry.symbol;
        leftTop.appendChild(symEl);
      }

      if (entry.side) {
        const sideEl = document.createElement('span');
        sideEl.className = `journal-side-chip is-${entry.side.toLowerCase()}`;
        sideEl.textContent = entry.side;
        leftTop.appendChild(sideEl);
      }

      const metaRight = document.createElement('span');
      metaRight.className = 'notes-item-meta';

      if (entry.pnl !== null) {
        const pnlEl = document.createElement('span');
        pnlEl.className = `journal-item-pnl ${entry.pnl > 0 ? 'pos' : entry.pnl < 0 ? 'neg' : ''}`;
        pnlEl.textContent = formatJournalPnl(entry.pnl, true, entry.account_currency || fallbackCurrency);
        metaRight.appendChild(pnlEl);
      }

      const timeEl = document.createElement('span');
      timeEl.className = 'notes-item-time';
      timeEl.textContent = formatJournalRelativeTime(entry.traded_at || entry.updated_at);
      metaRight.appendChild(timeEl);

      topLine.append(leftTop, metaRight);

      const subLine = document.createElement('div');
      subLine.className = 'journal-item-sub';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'notes-item-title';
      titleSpan.textContent = formatEntryDisplayTitle(entry);
      if (!entry.title.trim()) titleSpan.classList.add('untitled');
      subLine.appendChild(titleSpan);

      const subBadges = document.createElement('span');
      subBadges.className = 'journal-item-sub-badges';

      if (activeFields.setup && entry.setup !== null && entry.setup !== undefined) {
        const sSpan = document.createElement('span');
        sSpan.className = 'journal-mini-chip';
        sSpan.textContent = `Setup ${entry.setup}`;
        subBadges.appendChild(sSpan);
      }
      const pips = activeFields.pips !== false ? entryEffectivePips(entry) : null;
      if (pips !== null) {
        const pSpan = document.createElement('span');
        pSpan.className = `journal-mini-chip ${pips > 0 ? 'pos' : pips < 0 ? 'neg' : ''}`;
        pSpan.textContent = `${pips > 0 ? '+' : ''}${pips}p`;
        subBadges.appendChild(pSpan);
      }
      const durMs = entryDurationMs(entry);
      if (durMs !== null) {
        const dSpan = document.createElement('span');
        dSpan.className = 'journal-mini-chip';
        dSpan.textContent = formatHoldDuration(durMs);
        subBadges.appendChild(dSpan);
      }
      if (activeFields.rr !== false && entry.rr !== null) {
        const rrSpan = document.createElement('span');
        rrSpan.className = 'journal-mini-chip';
        rrSpan.textContent = `${entry.rr > 0 ? '+' : ''}${entry.rr}R`;
        subBadges.appendChild(rrSpan);
      }
      const snapCount = countSnapshotsInHtml(entry.content_html);
      if (snapCount > 0) {
        const snapSpan = document.createElement('span');
        snapSpan.className = 'journal-mini-chip';
        snapSpan.textContent = `📷 ${snapCount}`;
        subBadges.appendChild(snapSpan);
      }

      if (subBadges.childNodes.length > 0) {
        subLine.appendChild(subBadges);
      }

      btn.append(topLine, subLine);

      if (
        entry.entry_price !== null ||
        entry.exit_price !== null ||
        entry.sl_price !== null ||
        entry.tp_price !== null
      ) {
        const priceBits: string[] = [];
        if (entry.entry_price !== null) priceBits.push(`In ${formatJournalPrice(entry.entry_price, entry.digits, entry.symbol)}`);
        if (entry.exit_price !== null) priceBits.push(`Out ${formatJournalPrice(entry.exit_price, entry.digits, entry.symbol)}`);
        if (entry.sl_price !== null) priceBits.push(`SL ${formatJournalPrice(entry.sl_price, entry.digits, entry.symbol)}`);
        if (entry.tp_price !== null) priceBits.push(`TP ${formatJournalPrice(entry.tp_price, entry.digits, entry.symbol)}`);
        const priceLine = document.createElement('div');
        priceLine.className = 'journal-panel-recent-prices';
        priceLine.textContent = priceBits.join(' · ');
        btn.appendChild(priceLine);
      }

      btn.addEventListener('click', () => {
        openFullJournalTab({ entryId: entry.id });
      });
      ui.recentList.appendChild(btn);
    }
  }

  let dashboardFrame = 0;
  function renderDashboard(): void {
    if (!isPanelOpen || isCollapsed || dashboardFrame) return;
    dashboardFrame = requestAnimationFrame(() => {
      dashboardFrame = 0;
      if (isPanelOpen && !isCollapsed) drawDashboard();
    });
  }
  function drawDashboard(): void {
    const { scoped, analytics, currency } = computeCurrentAnalytics();
    const af = analytics.activeFields;
    const showPips = af.pips !== false;
    const showRR = af.rr !== false;
    ui.countBadge.textContent = String(scoped.length);

    const kpiCards: HTMLElement[] = [
      buildAnalyticsStatCard(
        'net',
        'Trading Net P&L',
        analytics.closedCount > 0 ? formatJournalPnl(analytics.netPnl, false, currency) : '—',
        `${analytics.returnPct !== null ? `TWR ${analytics.returnPct > 0 ? '+' : ''}${analytics.returnPct.toFixed(2)}% · ` : ''}${analytics.closedCount} closed${af.setup ? ' setups' : ''}${analytics.openCount > 0 ? ` · ${analytics.openCount} open` : ''}`,
        analytics.netPnl > 0 ? 'pos' : analytics.netPnl < 0 ? 'neg' : '',
      ),
      buildAnalyticsStatCard(
        'win',
        'Win Rate',
        analytics.winRatePct !== null ? `${analytics.winRatePct.toFixed(1)}%` : '—',
        `${analytics.winCount}W / ${analytics.lossCount}L / ${analytics.breakevenCount}BE`,
      ),
      buildAnalyticsStatCard(
        'factor',
        'Profit Factor',
        analytics.profitFactor === null
          ? '—'
          : analytics.profitFactor === Infinity
            ? '∞'
            : analytics.profitFactor.toFixed(2),
        `Payoff ${analytics.payoffRatio !== null ? `${analytics.payoffRatio.toFixed(2)}x` : '—'} · Gross +${formatJournalPnl(analytics.grossProfit, true, currency).replace('+', '')}`,
      ),
      buildAnalyticsStatCard(
        'expectancy',
        showRR ? 'Expectancy ($ & R)' : 'Expectancy ($)',
        analytics.expectancyUsd !== null ? formatJournalPnl(analytics.expectancyUsd, false, currency) : '—',
        showRR
          ? `Exp R: ${analytics.expectancyR !== null ? `${analytics.expectancyR > 0 ? '+' : ''}${analytics.expectancyR.toFixed(2)}R` : '—'} · Avg ${analytics.avgRR !== null ? `${analytics.avgRR > 0 ? '+' : ''}${analytics.avgRR.toFixed(2)}R` : '—'}`
          : `${analytics.closedCount} closed ${af.setup ? 'setup' : 'trade'}${analytics.closedCount === 1 ? '' : 's'}`,
        (analytics.expectancyUsd ?? 0) > 0 ? 'pos' : (analytics.expectancyUsd ?? 0) < 0 ? 'neg' : '',
      ),
    ];

    if (showPips) {
      kpiCards.push(
        buildAnalyticsStatCard(
          'pips',
          (analytics.selectedPipGroup || 'Journal') + ' Pips',
          analytics.totalPips !== null
            ? `${analytics.totalPips > 0 ? '+' : ''}${analytics.totalPips.toFixed(2)}p`
            : '—',
          `Avg ${analytics.avgPips !== null ? `${analytics.avgPips > 0 ? '+' : ''}${analytics.avgPips}p` : '—'} · W ${analytics.avgWinPips ?? '—'}p / L ${analytics.avgLossPips ?? '—'}p`,
          (analytics.totalPips ?? 0) > 0 ? 'pos' : (analytics.totalPips ?? 0) < 0 ? 'neg' : '',
        ),
      );
    }

    kpiCards.push(
      buildAnalyticsStatCard(
        'drawdown',
        'Max Drawdown',
        analytics.maxDrawdown > 0 ? formatJournalPnl(-analytics.maxDrawdown, false, currency) : '$0.00',
        `${analytics.maxDrawdownPct !== null ? `TWR DD -${analytics.maxDrawdownPct.toFixed(2)}% · ` : ''}Recov: ${analytics.recoveryFactor === null ? '—' : analytics.recoveryFactor === Infinity ? '∞' : analytics.recoveryFactor.toFixed(2)}`,
        analytics.maxDrawdown > 0 ? 'neg' : '',
      ),
      buildAnalyticsStatCard(
        'hold',
        'Hold & Streaks',
        formatHoldDuration(analytics.avgHoldMs),
        `${analytics.greenDayPct !== null ? `${analytics.greenDayPct.toFixed(0)}% green · ` : ''}${analytics.maxWinStreak}W / ${analytics.maxLossStreak}L streak${analytics.currentStreak.count > 0 ? ` · Now ${analytics.currentStreak.count}${analytics.currentStreak.type === 'win' ? 'W' : 'L'}` : ''}`,
      ),
      buildAnalyticsStatCard(
        'balance',
        'Balance & Cashflow',
        analytics.endingBalance !== null
          ? formatJournalPnl(analytics.endingBalance, false, currency).replace(/^\+/, '')
          : formatJournalPnl(analytics.netCashflow, false, currency),
        `${analytics.startingBalance !== null ? `Start ${formatJournalPnl(analytics.startingBalance, true, currency).replace(/^\+/, '')} · ` : ''}Net CF ${formatJournalPnl(analytics.netCashflow, true, currency)}`,
        analytics.netCashflow > 0 ? 'pos' : analytics.netCashflow < 0 ? 'neg' : '',
      ),
    );

    ui.statsGrid.innerHTML = '';
    ui.statsGrid.append(...kpiCards, ...buildInsightCards(analytics, currency),
      ...reviewCards(scoped, analytics, currency, readReview(store.getActiveJournalId()).goals));

    renderPerformanceScoreCard({ container: ui.scoreCard, analytics });

    renderEquityCurveChart({
      store,
      tradeFilterActive: tools.active(),
      chartEl: ui.equityChart,
      titleEl: ui.equityTitle,
      subEl: ui.equitySub,
      totalEl: ui.equityTotal,
      modesEl: ui.equityModes,
      analytics,
      currency,
      curveMode,
      timeZone: getDisplayTimeZone(),
      onSelectEntry: (entryId) => openFullJournalTab({ entryId }),
    });

    renderDailyPnlChart({
      chartEl: ui.dailyChart,
      subEl: ui.dailySub,
      analytics,
      currency,
      maxBars: 30,
    });

    renderPanelCalendarSection(analytics, currency);
    renderRecentTradesSection(scoped, currency, af);
    renderLongShortSummary({ container: ui.longshortCard, analytics, currency });
    renderHourlyBreakdown({ container: ui.hourlyChart, analytics, currency });

    pipUi.render(analytics);
    renderBreakdowns(analytics, currency, store.getActiveJournalId());
    dashboard.render(store.getActiveJournalId());
  }

  async function triggerAutoSync(force = false): Promise<void> {
    const jid = store.getActiveJournalId();
    const previous = pinnedStatus;
    const st = await terminal.poll().catch(() => null);
    if (jid !== store.getActiveJournalId() || previous !== pinnedStatus) return;
    pinnedStatus = st;
    syncAccountAndRangeUI();
    renderDashboard();
    if (!st?.connected) {
      if (force) showAppToast('Open the locked MT5 terminal and sign in to its original account.', 'warn');
      return;
    }
    const isInitial = !didInitialSyncOnLoad;
    if (!force && !isInitial && Date.now() - lastAutoSyncTriggerAt < 5_000) return;
    didInitialSyncOnLoad = true;
    lastAutoSyncTriggerAt = Date.now();
    const res = await store.syncActiveAccountFromMt5(st, { force });
    syncAccountAndRangeUI();
    renderDashboard();
    if (force && res.status === 'synced') {
      const added = res.created ?? 0;
      const updated = res.updated ?? 0;
      showAppToast(
        added > 0
          ? `Synced ${added} new trade${added === 1 ? '' : 's'} from MT5`
          : updated > 0
            ? `Updated ${updated} MT5 trade${updated === 1 ? '' : 's'}`
            : 'Trade Journal is up to date',
        'success',
        1600,
      );
    } else if (force && res.status === 'error') {
      showAppToast(res.error || 'Could not sync MT5 trades', 'warn', 2600);
    }
  }

  // ---------------- Event Wiring ----------------
  ui.fullscreenBtn.addEventListener('click', () => {
    openFullJournalTab({ view: 'analytics' });
  });

  ui.allTradesBtn.addEventListener('click', () => {
    openFullJournalTab({ view: 'journal' });
  });

  ui.closeBtn.addEventListener('click', () => {
    deps.onRequestClose?.();
  });

  const closeExportMenu = () => {
    ui.exportMenu.classList.add('hidden');
    ui.exportBtn.setAttribute('aria-expanded', 'false');
  };
  ui.exportBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const opening = ui.exportMenu.classList.contains('hidden');
    ui.exportMenu.classList.toggle('hidden', !opening);
    ui.exportBtn.setAttribute('aria-expanded', String(opening));
  });
  const onExportDocClick = (ev: MouseEvent) => {
    if (!ui.exportMenu.classList.contains('hidden')) {
      const target = ev.target as Node | null;
      if (target && !ui.exportMenu.contains(target) && !ui.exportBtn.contains(target)) {
        closeExportMenu();
      }
    }
  };
  const onExportKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && !ui.exportMenu.classList.contains('hidden')) {
      closeExportMenu();
    }
  };
  document.addEventListener('click', onExportDocClick);
  document.addEventListener('keydown', onExportKeyDown);

  const resolveExportScope = () => {
    const { accountKey, config } = getEffectiveAccountState();
    const scoped = getScopedEntries();
    const scopedOps = filterBalanceOpsForAccountAndRange(
      store.getBalanceOps(accountKey),
      config,
    );
    const settings = store.getSettings();
    const tz = getDisplayTimeZone();
    const startLabel =
      typeof config?.start_date_ms === 'number'
        ? toLocalDateInputValue(config.start_date_ms, tz)
        : 'all';
    const endLabel =
      config?.end_mode === 'custom' && typeof config.end_date_ms === 'number'
        ? toLocalDateInputValue(config.end_date_ms, tz)
        : 'present';
    return {
      scoped,
      scopedOps,
      opts: {
        balanceOps: scopedOps,
        startLabel,
        endLabel,
        hiddenFields: settings.hidden_builtin_fields,
        customFieldDefs: settings.custom_field_defs ?? [],
        timeZone: tz,
      },
    };
  };

  ui.exportCsvBtn.addEventListener('click', () => {
    closeExportMenu();
    const { scoped, scopedOps, opts } = resolveExportScope();
    if (scoped.length === 0 && scopedOps.length === 0) {
      showAppToast('No trade or transaction data in the selected duration', 'warn', 1800);
      return;
    }
    const res = exportJournalAsCsv(scoped, opts);
    flashButtonConfirm(ui.exportBtn);
    const parts = [
      `${res.tradeCount} trade${res.tradeCount === 1 ? '' : 's'}`,
      ...(res.cashflowCount > 0
        ? [`${res.cashflowCount} transaction${res.cashflowCount === 1 ? '' : 's'}`]
        : []),
    ];
    showAppToast(`Exported ${parts.join(' & ')} (${res.filename})`, 'success', 1800);
  });

  let exportingXlsx = false;
  ui.exportXlsxBtn.addEventListener('click', async () => {
    closeExportMenu();
    if (exportingXlsx) return;
    const { scoped, scopedOps, opts } = resolveExportScope();
    if (scoped.length === 0 && scopedOps.length === 0) {
      showAppToast('No trade or transaction data in the selected duration', 'warn', 1800);
      return;
    }
    exportingXlsx = true;
    const prevLabel = ui.exportBtn.textContent || 'Export ▾';
    ui.exportBtn.disabled = true;
    ui.exportBtn.textContent = 'Exporting…';
    try {
      const res = await exportJournalAsXlsx(scoped, {
        ...opts,
        sheetName: store.getActiveJournal()?.name || 'Journal',
        onProgress: (label) => {
          ui.exportBtn.textContent = label;
        },
      });
      flashButtonConfirm(ui.exportBtn);
      const parts = [
        `${res.tradeCount} trade${res.tradeCount === 1 ? '' : 's'}`,
        ...(res.imageCount > 0 ? [`${res.imageCount} pic${res.imageCount === 1 ? '' : 's'}`] : []),
        ...(res.cashflowCount > 0
          ? [`${res.cashflowCount} transaction${res.cashflowCount === 1 ? '' : 's'}`]
          : []),
      ];
      const warnSuffix =
        res.skippedImageCount > 0 ? ` (${res.skippedImageCount} skipped)` : '';
      showAppToast(
        `Exported ${parts.join(' & ')} (${res.filename})${warnSuffix}`,
        res.skippedImageCount > 0 ? 'warn' : 'success',
        2200,
      );
    } catch (err) {
      showAppToast(
        err instanceof Error ? err.message : 'Could not export Excel (.xlsx)',
        'warn',
        2600,
      );
    } finally {
      exportingXlsx = false;
      ui.exportBtn.disabled = false;
      ui.exportBtn.textContent = prevLabel;
    }
  });

  ui.syncBtn.addEventListener('click', () => {
    void triggerAutoSync(true);
  });

  ui.startDateInput.addEventListener('change', () => {
    const { config } = getEffectiveAccountState();
    const val = ui.startDateInput.value;
    if (!isValidIsoDayString(val)) {
      if (typeof config?.start_date_ms === 'number') {
        ui.startDateInput.value = toLocalDateInputValue(config.start_date_ms, getDisplayTimeZone());
      }
      return;
    }
    void switchBarStartDay(val, true);
  });

  ui.startEntryBtn.addEventListener('click', () => {
    const { accountKey } = getEffectiveAccountState();
    if (!accountKey || !isValidIsoDayString(barPickerDateStr || ui.startDateInput.value)) return;
    setBarDayPickerOpen(!dayPickerOpen);
  });

  ui.dayPickerRefreshBtn.addEventListener('click', () => {
    const dateStr = barPickerDateStr || ui.startDateInput.value;
    if (isValidIsoDayString(dateStr)) {
      void loadBarDayEntries(dateStr);
    }
  });

  ui.dayPickerCloseBtn.addEventListener('click', () => {
    setBarDayPickerOpen(false);
  });

  const onDocPointerDown = (ev: PointerEvent) => {
    if (!dayPickerOpen) return;
    const t = ev.target as Node | null;
    if (
      t &&
      !ui.dayPicker.contains(t) &&
      !ui.startEntryBtn.contains(t) &&
      !ui.startDateInput.contains(t)
    ) {
      setBarDayPickerOpen(false);
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown);

  ui.endPresentBtn.addEventListener('click', () => {
    const { accountKey, config } = getEffectiveAccountState();
    if (!accountKey) return;
    if (config?.end_mode === 'custom') {
      void store
        .saveAccountConfig(accountKey, { end_mode: 'present', end_date_ms: null }, true)
        .then(() => triggerAutoSync(true));
    } else {
      const tz = getDisplayTimeZone();
      const todayStr = toLocalDateInputValue(Date.now(), tz);
      ui.endDateInput.value = todayStr;
      void store
        .saveAccountConfig(
          accountKey,
          { end_mode: 'custom', end_date_ms: endOfLocalDayMs(todayStr, tz) },
          true,
        )
        .then(() => triggerAutoSync(true));
    }
  });

  ui.endDateInput.addEventListener('change', () => {
    const { accountKey } = getEffectiveAccountState();
    if (!accountKey || !ui.endDateInput.value) return;
    const endMs = endOfLocalDayMs(ui.endDateInput.value, getDisplayTimeZone());
    void store
      .saveAccountConfig(accountKey, { end_mode: 'custom', end_date_ms: endMs }, true)
      .then(() => triggerAutoSync(true));
  });

  ui.setupStartInput.addEventListener('change', () => {
    const dateStr = ui.setupStartInput.value;
    if (!isValidIsoDayString(dateStr)) return;
    setupSelectedEntry = null;
    void loadSetupDayEntries(dateStr);
  });

  ui.setupDayRefreshBtn.addEventListener('click', () => {
    if (isValidIsoDayString(ui.setupStartInput.value)) {
      void loadSetupDayEntries(ui.setupStartInput.value);
    }
  });

  ui.setupPresentBtn.addEventListener('click', () => {
    setupEndMode = setupEndMode === 'present' ? 'custom' : 'present';
    ui.setupPresentBtn.classList.toggle('active', setupEndMode === 'present');
    ui.setupPresentBtn.textContent = setupEndMode === 'present' ? 'Present' : 'Custom ▾';
    ui.setupEndInput.classList.toggle('hidden', setupEndMode === 'present');
  });

  ui.setupConfirmBtn.addEventListener('click', () => {
    const { accountKey, status } = getEffectiveAccountState();
    if (!accountKey) return;
    const tz = getDisplayTimeZone();
    const startVal = ui.setupStartInput.value || toLocalDateInputValue(Date.now() - 30 * 86_400_000, tz);
    const startMs = startOfLocalDayMs(startVal, tz);
    const endMs =
      setupEndMode === 'custom' && ui.setupEndInput.value
        ? endOfLocalDayMs(ui.setupEndInput.value, tz)
        : null;
    skippedSetupAccounts.delete(`${store.getActiveJournalId()}::${accountKey}`);
    void store
      .saveAccountConfig(
        accountKey,
        {
          broker_name: status?.broker_name || 'MT5',
          account_login: status?.account_login ?? null,
          server: status?.server ?? '',
          account_currency: status?.account_currency || 'USD',
          account_balance: status?.account_balance ?? null,
          account_equity: status?.account_equity ?? null,
          start_date_ms: startMs,
          start_entry_id: setupSelectedEntry ? setupSelectedEntry.key : null,
          start_entry_time_ms: setupSelectedEntry ? setupSelectedEntry.timeMs : null,
          start_entry_label: setupSelectedEntry ? setupSelectedEntry.shortLabel : null,
          end_mode: setupEndMode,
          end_date_ms: endMs,
        },
        true,
      )
      .then(() => triggerAutoSync(true));
  });

  ui.setupSkipBtn.addEventListener('click', () => {
    const { accountKey } = getEffectiveAccountState();
    if (accountKey) skippedSetupAccounts.add(`${store.getActiveJournalId()}::${accountKey}`);
    syncAccountAndRangeUI();
  });

  ui.equityModes.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-curve-mode]');
    if (!btn) return;
    const next = btn.dataset.curveMode as CurveMode;
    if (next === 'pnl' || next === 'balance' || next === 'twr' || next === 'floating') {
      curveMode = next;
      const { analytics, currency } = computeCurrentAnalytics();
      renderEquityCurveChart({
        store,
        tradeFilterActive: tools.active(),
        chartEl: ui.equityChart,
        titleEl: ui.equityTitle,
        subEl: ui.equitySub,
        totalEl: ui.equityTotal,
        modesEl: ui.equityModes,
        analytics,
        currency,
        curveMode,
        timeZone: getDisplayTimeZone(),
        onSelectEntry: (entryId) => openFullJournalTab({ entryId }),
      });
    }
  });

  ui.calPrevBtn.addEventListener('click', () => {
    calMonth -= 1;
    if (calMonth < 0) {
      calMonth = 11;
      calYear -= 1;
    }
    selectedDateKey = null;
    const { analytics, currency } = computeCurrentAnalytics();
    renderPanelCalendarSection(analytics, currency);
  });

  ui.calNextBtn.addEventListener('click', () => {
    calMonth += 1;
    if (calMonth > 11) {
      calMonth = 0;
      calYear += 1;
    }
    selectedDateKey = null;
    const { analytics, currency } = computeCurrentAnalytics();
    renderPanelCalendarSection(analytics, currency);
  });

  ui.calTodayBtn.addEventListener('click', () => {
    const tz = getDisplayTimeZone();
    const nowMs = Date.now();
    const parts = getZonedDateParts(nowMs, tz);
    calYear = parts.year;
    calMonth = parts.month - 1;
    selectedDateKey = toLocalDateKey(nowMs, tz);
    const { analytics, currency } = computeCurrentAnalytics();
    renderPanelCalendarSection(analytics, currency);
  });

  ui.panel.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && (dayPickerOpen || bookControls.isInlineOpen())) {
      ev.preventDefault();
      setBarDayPickerOpen(false);
      bookControls.closeInline();
    }
  });

  const bookControls = initJournalBookControls({
    store,
    select: ui.bookSelect,
    newBtn: ui.bookNewBtn,
    renameBtn: ui.bookRenameBtn,
    deleteBtn: ui.bookDeleteBtn,
    inlineBar: ui.bookInline,
    nameInput: ui.bookNameInput,
    confirmText: ui.bookConfirmText,
    confirmBtn: ui.bookConfirmBtn,
    cancelBtn: ui.bookCancelBtn,
    onAfterJournalChange: () => {
      setBarDayPickerOpen(false);
      selectedDateKey = null;
      syncAccountAndRangeUI();
      renderDashboard();
      const { connected, config } = getEffectiveAccountState();
      if (connected && typeof config?.start_date_ms === 'number') {
        void triggerAutoSync(true);
      }
    },
    onNotify: (msg, tone) => showAppToast(msg, tone ?? 'success', 1800),
  });

  // ---------------- Store Subscription & Initial Hydration ----------------
  const unsubStore = store.subscribe(() => {
    if (!isPanelOpen) return;
    bookControls.sync();
    syncAccountAndRangeUI();
    renderDashboard();
  });

  const autoSyncTimer = window.setInterval(() => {
    if (!isPanelOpen || document.visibilityState === 'hidden') return;
    if (store.getSettings().mt5_binding) {
      void triggerAutoSync(false);
    }
  }, 15_000);

  function setOpenState(open: boolean): void {
    isPanelOpen = open;
    ui.panel.classList.toggle('hidden', !open);
    if (!open) {
      setBarDayPickerOpen(false);
      bookControls.closeInline();
    } else {
      deps.onBringToFront?.();
      void terminal.refresh();
      syncAccountAndRangeUI();
      renderDashboard();
      draggable.syncPosition();
      void store
        .loadJournalsFromServer()
        .then(() => {
          bookControls.sync();
          void store.syncFromServer();
          return store.loadSettingsFromServer();
        })
        .then(() => {
          syncAccountAndRangeUI();
          renderDashboard();
          void triggerAutoSync(false);
        });
    }
  }

  return {
    setOpen: setOpenState,
    isOpen: () => isPanelOpen,
    syncBounds: () => {
      if (!isPanelOpen) return;
      if (ui.panel.style.width && ui.panel.style.height) {
        const curW = parseFloat(ui.panel.style.width);
        const curH = parseFloat(ui.panel.style.height);
        if (Number.isFinite(curW) && Number.isFinite(curH)) {
          applyToolboxSize(curW, curH);
        }
      }
      draggable.syncPosition();
    },
    flushUnsaved: () => {
      // No trade editor state to flush in read-only overview panel.
    },
    closePopovers: () => {
      closeExportMenu();
      setBarDayPickerOpen(false);
      bookControls.closeInline();
    },
    destroy: () => {
      if (dashboardFrame) cancelAnimationFrame(dashboardFrame);
      dashboard.destroy();
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('click', onExportDocClick);
      document.removeEventListener('keydown', onExportKeyDown);
      window.clearInterval(autoSyncTimer);
      unsubStore();
      draggable.destroy();
    },
  };
}
