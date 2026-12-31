import { appendPagedRows, createPager, TRADE_PAGE_SIZE } from './journalPager';
import { createJournalReport, journalPageSlice } from './journalReport';
import { initReviewTools } from './journalTools';
import { initJournalAI, journalContext } from './journalAI';
import { readReview, reviewCards } from './journalReview';
import { buildInsightCards } from './journalInsightCards';
import { initDashboard } from './journalDashboard';
import { initPipUi } from './journalPipUi';
import { initJournalTerminal } from './journalTerminal';
import { createBreakdownView, setFieldCardVisibility } from './journalBreakdowns';
import './styles.css';
import './workspace.css';
import './controls.css';
import './assistant.css';
import './workspace';
import {
  api,
  type JournalAccountConfig,
  type JournalEntry,
  type JournalEntrySavePayload,
  type JournalOutcome,
  type JournalSide,
  type JournalSource,
  type Mt5BalanceOpType,
  type Mt5BalanceOperation,
  type Mt5Status,
} from './api';
import { flashButtonConfirm, initGlobalButtonFeedback, showAppToast } from './buttonFeedback';
import {
  formatStartEntryTriggerLabel,
  renderDayStartEntriesList,
  type SelectedDayOption,
} from './journalDayPicker';
import {
  DEFAULT_HIDDEN_BUILTIN_FIELDS,
  JOURNAL_OUTCOME_META,
  candidateToJournalPayload,
  computeTradePips,
  computeTradeRR,
  countSnapshotsInHtml,
  createBlankJournalDraft,
  createJournalStore,
  generateJournalId,
  journalPreview,
  deriveMt5AccountKey,
  endOfLocalDayMs,
  entryDurationMs,
  entryEffectivePips,
  exportJournalAsCsv,
  exportJournalAsJson,
  exportJournalAsXlsx,
  fetchMt5ImportCandidates,
  filterBalanceOpsForAccountAndRange,
  mt4Currency,
  filterEntriesForAccountAndRange,
  formatAccountLabel,
  formatEntryDisplayTitle,
  formatHoldDuration,
  formatJournalClockTime,
  formatJournalDateTime,
  formatJournalPnl,
  formatJournalPrice,
  formatJournalRelativeTime,
  fromDateTimeLocalInputValue,
  inferOutcomeFromPnl,
  isValidIsoDayString,
  loadDayStartEntryOptions,
  loadSimImportCandidates,
  parseJournalTags,
  parseOptionalNumber,
  startOfLocalDayMs,
  toDateTimeLocalInputValue,
  toLocalDateInputValue,
  toLocalDateKey,
  type DayStartEntryOption,
  type ImportableTradeCandidate,
  type JournalAccountCurvePoint,
  type JournalAnalytics,
  type JournalEquityPoint,
  type JournalGroupStat,
  collectKnownCustomFieldKeys,
  formatJournalLots,
} from './journalStore';
import {
  getNextSetupNumber,
  parseSetupInput,
  planSetupCascade,
} from './journalSetup';
import {
  applyDynamicPricePlaceholders,
  createCustomFieldsWidget,
  initBuiltinFieldsController,
  initJournalBookControls,
} from './journalFieldsHelper';
import {
  attachRichNoteEditor,
  readImageFileAsSafeDataUrl,
  type RichNoteEditorHandle,
} from './noteRichEditor';
import { requestChartSnapshot } from './chartSnapshotBridge';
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

type PageView = 'journal' | 'analytics';
type SortMode = 'traded_desc' | 'updated_desc' | 'pnl_desc' | 'pnl_asc';
type ImportTab = 'mt5' | 'live_demo' | 'replay';

const LOCAL_CUSTOM_PREFS_KEY = 'rawcharting.chart.customization.v1';

function byId<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as unknown as T;
}

function readLocalTheme(): 'light' | 'dark' | null {
  try {
    const raw = localStorage.getItem(LOCAL_CUSTOM_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { theme?: string };
    if (parsed?.theme === 'dark') return 'dark';
    if (parsed?.theme === 'light') return 'light';
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeLocalTheme(theme: 'light' | 'dark'): void {
  try {
    const raw = localStorage.getItem(LOCAL_CUSTOM_PREFS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    localStorage.setItem(LOCAL_CUSTOM_PREFS_KEY, JSON.stringify({ ...parsed, theme }));
  } catch {
    // ignore storage errors
  }
}

function bootstrapJournalPage(): void {
  initGlobalButtonFeedback();
  let isDirty = false;
  const store = createJournalStore(()=>isDirty);
  const pipUi = initPipUi(store, () => {
    renderEntriesSidebar();
    renderAnalyticsView();
  });

  const ui = {
    accountLabel: byId<HTMLElement>('jp-account-label'),
    tabJournal: byId<HTMLButtonElement>('jp-tab-journal'),
    tabAnalytics: byId<HTMLButtonElement>('jp-tab-analytics'),
    viewJournal: byId<HTMLElement>('jp-view-journal'),
    viewAnalytics: byId<HTMLElement>('jp-view-analytics'),
    topCount: byId<HTMLElement>('jp-top-count'),
    topWinrate: byId<HTMLElement>('jp-top-winrate'),
    topPnl: byId<HTMLElement>('jp-top-pnl'),
    topPips: byId<HTMLElement>('jp-top-pips'),
    topPf: byId<HTMLElement>('jp-top-pf'),
    topExp: byId<HTMLElement>('jp-top-exp'),
    topScore: byId<HTMLElement>('jp-top-score'),
    newBtn: byId<HTMLButtonElement>('jp-new-btn'),
    importOpenBtn: byId<HTMLButtonElement>('jp-import-open-btn'),
    exportBtn: byId<HTMLButtonElement>('jp-export-btn'),
    exportMenu: byId<HTMLDivElement>('jp-export-menu'),
    exportCsvBtn: byId<HTMLButtonElement>('jp-export-csv-btn'),
    exportXlsxBtn: byId<HTMLButtonElement>('jp-export-xlsx-btn'),
    exportJsonBtn: byId<HTMLButtonElement>('jp-export-json-btn'),
    themeBtn: byId<HTMLButtonElement>('jp-theme-btn'),
    themeSun: byId<SVGElement>('jp-theme-sun'),
    themeMoon: byId<SVGElement>('jp-theme-moon'),
    chartLink: byId<HTMLAnchorElement>('jp-chart-link'),

    journalSelect: byId<HTMLSelectElement>('jp-journal-select'),
    journalNewBtn: byId<HTMLButtonElement>('jp-journal-new-btn'),
    journalRenameBtn: byId<HTMLButtonElement>('jp-journal-rename-btn'),
    journalDeleteBtn: byId<HTMLButtonElement>('jp-journal-delete-btn'),
    journalInline: byId<HTMLDivElement>('jp-journal-inline'),
    journalNameInput: byId<HTMLInputElement>('jp-journal-name-input'),
    journalConfirmText: byId<HTMLSpanElement>('jp-journal-confirm-text'),
    journalConfirmBtn: byId<HTMLButtonElement>('jp-journal-confirm-btn'),
    journalCancelBtn: byId<HTMLButtonElement>('jp-journal-cancel-btn'),
    rangeControls: byId<HTMLDivElement>('jp-range-controls'),
    startDateInput: byId<HTMLInputElement>('jp-start-date'),
    tzWrap: byId<HTMLDivElement>('jp-tz-wrap'),
    startEntryBtn: byId<HTMLButtonElement>('jp-start-entry-btn'),
    endPresentBtn: byId<HTMLButtonElement>('jp-end-present-btn'),
    endDateInput: byId<HTMLInputElement>('jp-end-date'),
    syncNowBtn: byId<HTMLButtonElement>('jp-sync-now-btn'),
    syncNowLabel: byId<HTMLSpanElement>('jp-sync-now-label'),
    lastSyncText: byId<HTMLSpanElement>('jp-last-sync-text'),
    dayPicker: byId<HTMLDivElement>('jp-day-picker'),
    dayPickerTitle: byId<HTMLSpanElement>('jp-day-picker-title'),
    dayPickerRefreshBtn: byId<HTMLButtonElement>('jp-day-picker-refresh'),
    dayPickerCloseBtn: byId<HTMLButtonElement>('jp-day-picker-close'),
    dayPickerList: byId<HTMLDivElement>('jp-day-picker-list'),

    setupBanner: byId<HTMLDivElement>('jp-setup-banner'),
    setupTitle: byId<HTMLElement>('jp-setup-title'),
    setupStart: byId<HTMLInputElement>('jp-setup-start'),
    setupPresentBtn: byId<HTMLButtonElement>('jp-setup-present-btn'),
    setupEnd: byId<HTMLInputElement>('jp-setup-end'),
    setupDayTitle: byId<HTMLSpanElement>('jp-setup-day-title'),
    setupDayRefreshBtn: byId<HTMLButtonElement>('jp-setup-day-refresh'),
    setupDayList: byId<HTMLDivElement>('jp-setup-day-list'),
    setupConfirmBtn: byId<HTMLButtonElement>('jp-setup-confirm-btn'),
    setupSkipBtn: byId<HTMLButtonElement>('jp-setup-skip-btn'),

    searchInput: byId<HTMLInputElement>('jp-search-input'),
    filterOutcome: byId<HTMLSelectElement>('jp-filter-outcome'),
    filterSide: byId<HTMLSelectElement>('jp-filter-side'),
    filterSymbol: byId<HTMLSelectElement>('jp-filter-symbol'),
    sortSelect: byId<HTMLSelectElement>('jp-sort-select'),
    filteredCount: byId<HTMLSpanElement>('jp-filtered-count'),
    clearFiltersBtn: byId<HTMLButtonElement>('jp-clear-filters-btn'),
    entriesList: byId<HTMLDivElement>('jp-entries-list'),

    titleInput: byId<HTMLInputElement>('jp-title-input'),
    statusText: byId<HTMLSpanElement>('jp-status-text'),
    todoSummary: byId<HTMLSpanElement>('jp-todo-summary'),
    sourceBadge: byId<HTMLSpanElement>('jp-source-badge'),
    durationBadge: byId<HTMLSpanElement>('jp-duration-badge'),
    costsBadge: byId<HTMLSpanElement>('jp-costs-badge'),
    duplicateBtn: byId<HTMLButtonElement>('jp-duplicate-btn'),
    saveBtn: byId<HTMLButtonElement>('jp-save-btn'),
    deleteBtn: byId<HTMLButtonElement>('jp-delete-btn'),
    deleteConfirm: byId<HTMLDivElement>('jp-delete-confirm'),
    deleteConfirmText: byId<HTMLSpanElement>('jp-delete-confirm-text'),
    deleteConfirmYes: byId<HTMLButtonElement>('jp-delete-confirm-yes'),
    deleteConfirmNo: byId<HTMLButtonElement>('jp-delete-confirm-no'),

    symbolInput: byId<HTMLInputElement>('jp-symbol-input'),
    tfInput: byId<HTMLInputElement>('jp-tf-input'),
    setupInput: byId<HTMLInputElement>('jp-setup-input'),
    sideBuyBtn: byId<HTMLButtonElement>('jp-side-buy-btn'),
    sideSellBtn: byId<HTMLButtonElement>('jp-side-sell-btn'),
    outcomePills: byId<HTMLDivElement>('jp-outcome-pills'),
    openTimeInput: byId<HTMLInputElement>('jp-open-time-input'),
    closeTimeInput: byId<HTMLInputElement>('jp-close-time-input'),
    sessionInput: byId<HTMLSelectElement>('jp-session-input'),
    lotsInput: byId<HTMLInputElement>('jp-lots-input'),
    pipsInput: byId<HTMLInputElement>('jp-pips-input'),
    entryInput: byId<HTMLInputElement>('jp-entry-input'),
    exitInput: byId<HTMLInputElement>('jp-exit-input'),
    slInput: byId<HTMLInputElement>('jp-sl-input'),
    tpInput: byId<HTMLInputElement>('jp-tp-input'),
    pnlInput: byId<HTMLInputElement>('jp-pnl-input'),
    rrInput: byId<HTMLInputElement>('jp-rr-input'),
    calcRrBtn: byId<HTMLButtonElement>('jp-calc-rr-btn'),
    emotionInput: byId<HTMLSelectElement>('jp-emotion-input'),
    ratingStars: byId<HTMLDivElement>('jp-rating-stars'),
    tagsInput: byId<HTMLInputElement>('jp-tags-input'),
    customFieldsWrap: byId<HTMLDivElement>('jp-custom-fields-wrap'),
    symbolDatalist: byId<HTMLDataListElement>('jp-symbol-datalist'),

    toolbar: byId<HTMLDivElement>('jp-toolbar'),
    colorBtn: byId<HTMLButtonElement>('jp-color-btn'),
    colorBar: byId<HTMLSpanElement>('jp-color-bar'),
    colorPop: byId<HTMLDivElement>('jp-color-pop'),
    snapshotBtn: byId<HTMLButtonElement>('jp-snapshot-btn'),
    attachImgBtn: byId<HTMLButtonElement>('jp-attach-img-btn'),
    attachImgInput: byId<HTMLInputElement>('jp-attach-img-input'),
    editor: byId<HTMLDivElement>('jp-editor'),

    scoreCard: byId<HTMLElement>('jp-score-card'),
    analyticsCards: byId<HTMLDivElement>('jp-analytics-cards'),
    equityTitle: byId<HTMLHeadingElement>('jp-equity-title'),
    equityModes: byId<HTMLDivElement>('jp-equity-modes'),
    equitySub: byId<HTMLParagraphElement>('jp-equity-sub'),
    equityTotal: byId<HTMLSpanElement>('jp-equity-total'),
    equityChart: byId<HTMLDivElement>('jp-equity-chart'),
    dailySub: byId<HTMLParagraphElement>('jp-daily-sub'),
    dailyChart: byId<HTMLDivElement>('jp-daily-chart'),
    calMonthSummary: byId<HTMLParagraphElement>('jp-cal-month-summary'),
    calPrev: byId<HTMLButtonElement>('jp-cal-prev'),
    calNext: byId<HTMLButtonElement>('jp-cal-next'),
    calToday: byId<HTMLButtonElement>('jp-cal-today'),
    calMonthLabel: byId<HTMLSpanElement>('jp-cal-month-label'),
    calendarGrid: byId<HTMLDivElement>('jp-calendar-grid'),
    calDayDetail: byId<HTMLDivElement>('jp-cal-day-detail'),
    longshortCard: byId<HTMLElement>('jp-longshort-card'),
    hourlyChart: byId<HTMLDivElement>('jp-hourly-chart'),
    breakdownsGrid: byId<HTMLDivElement>('jp-breakdowns-grid'),
    cashflowsCard: byId<HTMLElement>('jp-cashflows-card'),

    importModal: byId<HTMLDivElement>('jp-import-modal'),
    importModalClose: byId<HTMLButtonElement>('jp-import-modal-close'),
    importModalTabs: byId<HTMLDivElement>('jp-import-modal-tabs'),
    importDays: byId<HTMLSelectElement>('jp-import-days'),
    importSym: byId<HTMLInputElement>('jp-import-sym'),
    importRefresh: byId<HTMLButtonElement>('jp-import-refresh'),
    importModalList: byId<HTMLDivElement>('jp-import-modal-list'),
  };
  const tools = initReviewTools(store, getScopedEntries, getDisplayTimeZone, () => getEffectiveAccountState().currency, () => { renderAnalyticsView(); }, text => {
    if (!activeEntryId) throw Error('Select an existing journal entry first.');
    const note = document.createElement('div');
    for (const line of text.split('\n')) {
      const p = document.createElement('p');
      p.textContent = line;
      note.append(p);
    }
    richEditor.setHtml(richEditor.getHtml() + note.innerHTML);
    setView('journal');
    markDirty();
  });
  const dashboard = initDashboard(document.getElementById('jp-view-analytics')!, false, tools);
  const renderBreakdowns = createBreakdownView(ui.breakdownsGrid, false);

  // ---------------- Theme Sync ----------------
  let activeTheme: 'light' | 'dark' = document.documentElement.classList.contains('dark') ? 'dark' : 'light';

  function applyTheme(theme: 'light' | 'dark'): void {
    activeTheme = theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme !== 'dark');
    ui.themeSun.classList.toggle('hidden', theme !== 'dark');
    ui.themeMoon.classList.toggle('hidden', theme === 'dark');
    ui.themeBtn.title = theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme';
  }

  applyTheme(activeTheme);
  void api
    .getPreferences()
    .then((prefs) => {
      if (prefs.theme === 'dark' || prefs.theme === 'light') {
        const local = readLocalTheme();
        applyTheme(local ?? prefs.theme);
      }
    })
    .catch(() => {});

  window.addEventListener('storage', (ev) => {
    if (ev.key === LOCAL_CUSTOM_PREFS_KEY) {
      const next = readLocalTheme();
      if (next) applyTheme(next);
    }
  });

  ui.themeBtn.addEventListener('click', () => {
    const next: 'light' | 'dark' = activeTheme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    writeLocalTheme(next);
    void api
      .getPreferences()
      .then((prefs) => api.savePreferences({ ...prefs, theme: next }))
      .catch(() => {});
  });

  ui.chartLink.addEventListener('click', (ev) => {
    if (window.opener && !window.opener.closed) {
      ev.preventDefault();
      window.opener.focus();
    }
  });

  // ---------------- Page & Account State ----------------
  const urlParams = new URLSearchParams(window.location.search);
  const initialRequestedId = urlParams.get('entry');
  const initialRequestedView: PageView =
    !initialRequestedId && urlParams.get('view') === 'analytics' ? 'analytics' : 'journal';
  const prefs = store.getUiPrefs();

  let currentView: PageView = 'journal';
  let activeEntryId: string | null = initialRequestedId || prefs.activeEntryId;
  let searchQuery = '';
  let filterOutcome: 'all' | JournalOutcome = 'all';
  let filterSide: 'all' | 'BUY' | 'SELL' = 'all';
  let filterSymbol = 'all';
  let sortMode: SortMode = 'traded_desc';

  let hydrating = false;
  let pendingDeleteId: string | null = null;

  let liveStatus: Mt5Status | null = null;
  const skippedSetupAccounts = new Set<string>();
  let setupEndMode: 'present' | 'custom' = 'present';

  let activeSide: JournalSide = '';
  let activeStatus: JournalOutcome = 'planned';
  let outcomeManuallySelected = false;
  let activeRating = 0;
  let activeSource: JournalSource = 'manual';
  let activeSourceTradeId = '';
  let activeAccountKey = '';
  let activeAccountCurrency = '';
  let activeDigits: number | null = null;
  let activePipRule: string | undefined;
  let loadedOpenTimeMs: number | null = null;
  let loadedCloseTimeMs: number | null = null;
  let loadedOpenInputVal = '';
  let loadedCloseInputVal = '';
  let activeGrossProfit: number | null = null;
  let activeCommission: number | null = null;
  let activeSwap: number | null = null;
  let activeFee: number | null = null;
  let activeReason = '';
  let activePositionId: number | null = null;
  let activeCreatedAt: number | undefined = undefined;
  let lastAutoRR: number | null = null;
  let lastAutoPips: number | null = null;
  let rrManuallyEdited = false;
  let pipsManuallyEdited = false;
  let didInitialSyncOnLoad = false;

  const initNowParts = getZonedDateParts(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );
  let calYear = initNowParts.year;
  let calMonth = initNowParts.month - 1;
  let selectedDateKey: string | null = null;

  let importTab: ImportTab = 'mt5';
  let importLoading = false;
  let importError = '';
  let importCandidates: ImportableTradeCandidate[] = [];

  let curveMode: CurveMode = 'pnl';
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

  ui.setupStart.value = toLocalDateInputValue(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );
  ui.setupEnd.value = toLocalDateInputValue(
    Date.now(),
    resolveEffectiveTimezone(store.getSettings().journal_timezone, null),
  );

  function getEffectiveAccountState(): {
    accountKey: string;
    config: JournalAccountConfig | null;
    connected: boolean;
    currency: string;
    balance: number | null;
  } {
    const liveKey = deriveMt5AccountKey(liveStatus);
    const settings = store.getSettings();
    const accountKey = settings.mt5_binding?.account_key || settings.last_account_key || '';
    const config = accountKey ? store.getAccountConfig(accountKey) : null;
    const connected = Boolean(liveStatus?.connected && liveKey && liveKey === accountKey);
    const currency =
      (connected ? liveStatus?.account_currency : config?.account_currency) ||
      config?.account_currency ||
      (!accountKey && mt4Currency(store.getEntries())) ||
      'USD';
    const balance =
      (connected ? liveStatus?.account_balance : config?.account_balance) ??
      config?.account_balance ??
      null;
    return { accountKey, config, connected, currency, balance };
  }

  function getDisplayTimeZone(): string {
    const { config } = getEffectiveAccountState();
    const settings = store.getSettings();
    const brokerOffsetMs = liveStatus?.server_offset_ms ?? config?.broker_offset_ms ?? null;
    return resolveEffectiveTimezone(settings.journal_timezone, brokerOffsetMs);
  }

  let editorDisplayedTz = getDisplayTimeZone();

  function getEditorOpenCloseMs(tz = getDisplayTimeZone()): {
    openTimeMs: number | null;
    closeTimeMs: number | null;
  } {
    const openVal = ui.openTimeInput.value;
    const closeVal = ui.closeTimeInput.value;
    const openTimeMs = openVal
      ? openVal === loadedOpenInputVal && loadedOpenTimeMs !== null
        ? loadedOpenTimeMs
        : fromDateTimeLocalInputValue(openVal, tz)
      : null;
    const closeTimeMs = closeVal
      ? closeVal === loadedCloseInputVal && loadedCloseTimeMs !== null
        ? loadedCloseTimeMs
        : fromDateTimeLocalInputValue(closeVal, tz)
      : null;
    return { openTimeMs, closeTimeMs };
  }

  function syncEditorDateToTimezone(): void {
    const nextTz = getDisplayTimeZone();
    if (nextTz === editorDisplayedTz) return;
    if (ui.openTimeInput.value) {
      const openUtc =
        ui.openTimeInput.value === loadedOpenInputVal && loadedOpenTimeMs !== null
          ? loadedOpenTimeMs
          : fromDateTimeLocalInputValue(ui.openTimeInput.value, editorDisplayedTz);
      ui.openTimeInput.value = toDateTimeLocalInputValue(openUtc, nextTz);
      loadedOpenInputVal = ui.openTimeInput.value;
      loadedOpenTimeMs = openUtc;
    }
    if (ui.closeTimeInput.value) {
      const closeUtc =
        ui.closeTimeInput.value === loadedCloseInputVal && loadedCloseTimeMs !== null
          ? loadedCloseTimeMs
          : fromDateTimeLocalInputValue(ui.closeTimeInput.value, editorDisplayedTz);
      ui.closeTimeInput.value = toDateTimeLocalInputValue(closeUtc, nextTz);
      loadedCloseInputVal = ui.closeTimeInput.value;
      loadedCloseTimeMs = closeUtc;
    }
    editorDisplayedTz = nextTz;
  }

  const tzControl = initJournalTimezoneControl({
    container: ui.tzWrap,
    compact: false,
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
        if (!cfg?.start_date_ms && isValidIsoDayString(ui.setupStart.value)) {
          void loadSetupDayEntries(ui.setupStart.value);
        }
      });
    },
  });

  function getScopedEntries(includePracticeForEditing = false): JournalEntry[] {
    const { accountKey, config } = getEffectiveAccountState();
    return filterEntriesForAccountAndRange(store.getEntries(), accountKey, config, includePracticeForEditing);
  }

  function getScopedBalanceOps(): Mt5BalanceOperation[] {
    const { accountKey, config } = getEffectiveAccountState();
    return filterBalanceOpsForAccountAndRange(store.getBalanceOps(accountKey), config);
  }

  const computeCurrentAnalytics = createJournalReport(store,tools,getEffectiveAccountState,getDisplayTimeZone,pipUi.group);

  function syncAccountBarUI(): void {
    if (terminal.sync()) {
      liveStatus = null;
      selectedDateKey = null;
      setBarDayPickerOpen(false);
      closeImportModal();
      if (store.getSettings().mt5_binding) void refreshStatusAndAutoSync();
    }
    const { accountKey, config, connected, currency, balance } = getEffectiveAccountState();
    const settings = store.getSettings();
    const tz = getDisplayTimeZone();
    tzControl.update({
      prefTimezone: settings.journal_timezone || 'local',
      brokerOffsetMs: liveStatus?.server_offset_ms ?? config?.broker_offset_ms ?? null,
      serverName: liveStatus?.server || config?.server || '',
    });
    syncEditorDateToTimezone();
    const syncingNow = store.isMt5Syncing();

    ui.syncNowBtn.classList.toggle('is-syncing', syncingNow);
    ui.syncNowBtn.disabled = !connected || syncingNow;
    ui.syncNowLabel.textContent = syncingNow ? 'Syncing…' : 'Sync MT5';

    if (connected && liveStatus) {
      const balText =
        typeof balance === 'number' && Number.isFinite(balance)
          ? ` · Bal ${formatJournalPnl(balance, false, currency).replace(/^\+/, '')}`
          : '';
      ui.accountLabel.textContent = `${formatAccountLabel(liveStatus)}${balText}`;
    } else if (config) {
      ui.accountLabel.textContent = `${formatAccountLabel(config)} (Offline)`;
    } else {
      ui.accountLabel.textContent = store.getSettings().mt5_binding ? 'Locked MT5 account offline' : 'Choose an MT5 terminal';
    }

    const hasConfiguredStart = typeof config?.start_date_ms === 'number';
    const disableRange = !accountKey;
    ui.startDateInput.disabled = disableRange;
    ui.startEntryBtn.disabled = disableRange || !hasConfiguredStart;
    ui.endPresentBtn.disabled = disableRange;
    ui.endDateInput.disabled = disableRange;

    const expectedStartStr =
      hasConfiguredStart && config ? toLocalDateInputValue(config.start_date_ms as number, tz) : '';
    if (document.activeElement !== ui.startDateInput && ui.startDateInput.value !== expectedStartStr) {
      ui.startDateInput.value = expectedStartStr;
    }
    if (!dayPickerOpen) {
      barPickerDateStr = expectedStartStr;
    }

    ui.startEntryBtn.textContent = formatStartEntryTriggerLabel(config, false, tz);
    ui.startEntryBtn.classList.toggle('active', Boolean(config?.start_entry_id));
    ui.startEntryBtn.title = config?.start_entry_label
      ? `Starting from ${config.start_entry_label}`
      : 'Select starting entry within the starting day';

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

    ui.lastSyncText.textContent = config?.last_synced_at
      ? `Synced ${formatJournalRelativeTime(config.last_synced_at)}`
      : '';

    const skipKey = `${store.getActiveJournalId()}::${accountKey}`;
    const needsSetup =
      connected &&
      Boolean(accountKey) &&
      !hasConfiguredStart &&
      !skippedSetupAccounts.has(skipKey);
    ui.rangeControls.classList.toggle('hidden', needsSetup);
    ui.setupBanner.classList.toggle('hidden', !needsSetup);
    if ((disableRange || needsSetup) && dayPickerOpen) {
      setBarDayPickerOpen(false);
    }
    if (needsSetup && liveStatus) {
      ui.setupTitle.textContent = `Choose Trade History Starting Date for ${formatAccountLabel(liveStatus)}`;
      if (setupVisibleAccountKey !== skipKey) {
        setupVisibleAccountKey = skipKey;
        setupSelectedEntry = null;
        ui.setupStart.value = toLocalDateInputValue(Date.now(), tz);
        void loadSetupDayEntries(ui.setupStart.value);
      }
    } else {
      setupVisibleAccountKey = '';
    }

    if (dayPickerOpen && !disableRange && !needsSetup) {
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
      ? `Select Starting Entry on ${dateStr}`
      : 'Select Starting Entry on Day';
    renderDayStartEntriesList({
      container: ui.dayPickerList,
      dateStr,
      options: dayPickerOptions,
      selectedEntryId: selectedId,
      loading: dayPickerLoading,
      error: dayPickerError,
      compact: false,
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
            renderEntriesSidebar();
            if (currentView === 'analytics') renderAnalyticsView();
            return refreshStatusAndAutoSync(true);
          });
      },
    });
  }

  async function loadBarDayEntries(dateStr: string): Promise<void> {
    const { accountKey } = getEffectiveAccountState();
    const myToken = ++dayPickerToken;
    dayPickerLoading = true;
    dayPickerError = null;
    renderBarDayPicker(true);
    const res = await loadDayStartEntryOptions({
      entries: store.getEntries(),
      accountKey,
      mt5Status: liveStatus,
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
    await refreshStatusAndAutoSync(true);
  }

  function renderSetupDayPicker(force = false): void {
    const dateStr = ui.setupStart.value;
    const tz = getDisplayTimeZone();
    const sig = `${tz}|${dateStr}|${setupSelectedEntry?.key ?? ''}|${setupDayLoading}|${setupDayError ?? ''}`;
    if (!force && sig === lastSetupRenderSig) return;
    lastSetupRenderSig = sig;

    ui.setupDayTitle.textContent = dateStr
      ? `Starting Entry within ${dateStr}`
      : 'Starting Entry within Selected Day';
    renderDayStartEntriesList({
      container: ui.setupDayList,
      dateStr,
      options: setupDayOptions,
      selectedEntryId: setupSelectedEntry?.key ?? null,
      loading: setupDayLoading,
      error: setupDayError,
      compact: false,
      timeZone: tz,
      onSelect: (opt) => {
        setupSelectedEntry = opt;
        renderSetupDayPicker(true);
      },
    });
  }

  async function loadSetupDayEntries(dateStr: string): Promise<void> {
    const { accountKey } = getEffectiveAccountState();
    const myToken = ++setupDayToken;
    setupDayLoading = true;
    setupDayError = null;
    renderSetupDayPicker(true);
    const res = await loadDayStartEntryOptions({
      entries: store.getEntries(),
      accountKey,
      mt5Status: liveStatus,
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

  const terminal = initJournalTerminal(store, async () => {
    if (isDirty && hasActiveContent() && !await saveActiveEntry()) throw Error('Save your latest changes before switching.');
  });

  async function refreshStatusAndAutoSync(forceSync = false): Promise<void> {
    const jid = store.getActiveJournalId();
    const previous = liveStatus;
    try {
      const prevKey = deriveMt5AccountKey(previous);
      const nextStatus = await terminal.poll();
      if (jid !== store.getActiveJournalId() || previous !== liveStatus) return;
      liveStatus = nextStatus;
      const nextKey = deriveMt5AccountKey(nextStatus);
      if (prevKey && nextKey !== prevKey) closeImportModal();
      syncAccountBarUI();

      if (nextStatus?.connected && nextKey) {
        const acctCfg = store.getAccountConfig(nextKey);
        const hasConfiguredStart = typeof acctCfg?.start_date_ms === 'number';
        const needsStartupSync = !didInitialSyncOnLoad && hasConfiguredStart;
        if (
          forceSync ||
          needsStartupSync ||
          nextKey !== prevKey ||
          (hasConfiguredStart && !acctCfg?.last_synced_at) ||
          (hasConfiguredStart && Date.now() - (acctCfg?.last_synced_at ?? 0) >= 15_000)
        ) {
          didInitialSyncOnLoad = true;
          const res = await store.syncActiveAccountFromMt5(nextStatus, { force: forceSync });
          if (forceSync && res.status === 'synced') {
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
          } else if (forceSync && res.status === 'error') {
            showAppToast(res.error || 'Could not sync MT5 trades', 'warn', 2600);
          }
        }
      }
      renderEntriesSidebar();
      if (currentView === 'analytics') renderAnalyticsView();
    } catch {
      if (jid !== store.getActiveJournalId() || previous !== liveStatus) return;
      liveStatus = null;
      if (forceSync) showAppToast('Could not refresh journal MT5 connection', 'warn');
      syncAccountBarUI();
    }
  }

  // ---------------- View & KPI Strip ----------------
  function setView(view: PageView): void {
    currentView = view;
    ui.tabJournal.classList.toggle('active', view === 'journal');
    ui.tabJournal.setAttribute('aria-selected', String(view === 'journal'));
    ui.tabAnalytics.classList.toggle('active', view === 'analytics');
    ui.tabAnalytics.setAttribute('aria-selected', String(view === 'analytics'));
    ui.viewJournal.classList.toggle('hidden', view !== 'journal');
    ui.viewAnalytics.classList.toggle('hidden', view !== 'analytics');
    if (view === 'analytics') {
      renderAnalyticsView();
    } else renderEntriesSidebar();
  }

  function renderTopKpis(analytics: JournalAnalytics, currency: string): void {
    const countLabel = ui.topCount.previousElementSibling;
    if (countLabel) countLabel.textContent = analytics.activeFields.setup ? 'Setups' : 'Trades';
    ui.topCount.textContent = String(analytics.totalEntries);
    ui.topWinrate.textContent =
      analytics.winRatePct !== null ? `${analytics.winRatePct.toFixed(1)}%` : '—';
    ui.topPnl.textContent =
      analytics.closedCount > 0 ? formatJournalPnl(analytics.netPnl, false, currency) : '—';
    ui.topPnl.classList.toggle('pos', analytics.closedCount > 0 && analytics.netPnl > 0);
    ui.topPnl.classList.toggle('neg', analytics.closedCount > 0 && analytics.netPnl < 0);
    const label = ui.topPips.previousElementSibling;
    if (label) label.textContent = (analytics.selectedPipGroup || 'Journal') + ' pips';
    ui.topPips.textContent =
      analytics.totalPips !== null
        ? `${analytics.totalPips > 0 ? '+' : ''}${analytics.totalPips.toFixed(2)}p`
        : '—';
    ui.topPips.classList.toggle('pos', (analytics.totalPips ?? 0) > 0);
    ui.topPips.classList.toggle('neg', (analytics.totalPips ?? 0) < 0);
    ui.topPips.closest('.jp-kpi-pill')?.classList.toggle('hidden', analytics.activeFields.pips === false);
    ui.topPf.textContent =
      analytics.profitFactor === null
        ? '—'
        : analytics.profitFactor === Infinity
          ? '∞'
          : analytics.profitFactor.toFixed(2);
    ui.topExp.textContent =
      analytics.expectancyUsd !== null
        ? formatJournalPnl(analytics.expectancyUsd, true, currency)
        : '—';
    ui.topExp.classList.toggle('pos', (analytics.expectancyUsd ?? 0) > 0);
    ui.topExp.classList.toggle('neg', (analytics.expectancyUsd ?? 0) < 0);
    ui.topScore.textContent =
      analytics.performanceScore !== null ? `${analytics.performanceScore.overall}/100` : '—';
  }

  function refreshDatalistsAndSymbolFilter(entries: JournalEntry[]): void {
    const symbols = Array.from(
      new Set(entries.map((e) => e.symbol.trim()).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b));

    const prevSym = filterSymbol;
    ui.filterSymbol.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All Symbols';
    ui.filterSymbol.appendChild(allOpt);
    for (const s of symbols) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      ui.filterSymbol.appendChild(opt);
    }
    filterSymbol = symbols.includes(prevSym) ? prevSym : 'all';
    ui.filterSymbol.value = filterSymbol;

    ui.symbolDatalist.innerHTML = '';
    for (const s of symbols) {
      const opt = document.createElement('option');
      opt.value = s;
      ui.symbolDatalist.appendChild(opt);
    }
  }

  // ---------------- Sidebar Entries List ----------------
  let searchIndex = new WeakMap<JournalEntry, string>();
  let searchSchema = '';
  let knownFields: { entries: JournalEntry[]; schema: string; keys: string[] } | undefined;
  function knownFieldKeys() {
    const entries = store.getEntries();
    const defs = store.getSettings().custom_field_defs;
    const schema = JSON.stringify(defs?.map(d => d.key));
    if (knownFields?.entries !== entries || knownFields.schema !== schema) {
      knownFields = { entries, schema, keys: collectKnownCustomFieldKeys(entries, defs) };
    }
    return knownFields.keys;
  }

  function getFilteredEntries(entries: JournalEntry[]): JournalEntry[] {
    const q = searchQuery.trim().toLowerCase();
    const settings = store.getSettings();
    const hiddenSet = new Set(settings.hidden_builtin_fields ?? []);
    const activeCustomKeys = new Set((settings.custom_field_defs ?? []).map((d) => d.key.toLowerCase()));
    const schema = JSON.stringify([...hiddenSet, [...activeCustomKeys]]);
    if (searchSchema !== schema) {
      searchSchema = schema;
      searchIndex = new WeakMap();
    }
    const out = entries.filter((e) => {
      if (filterOutcome !== 'all' && e.status !== filterOutcome) return false;
      if (filterSide !== 'all' && e.side !== filterSide) return false;
      if (filterSymbol !== 'all' && e.symbol !== filterSymbol) return false;
      if (!q) return true;
      const cached = searchIndex.get(e);
      if (cached !== undefined) return cached.includes(q);
      const customHay = Object.entries(e.custom_fields || {})
        .filter(([k]) => activeCustomKeys.has(k.toLowerCase()))
        .map(([k, v]) => `${k} ${v}`)
        .join(' ');
      const hay = [
        e.title,
        e.symbol,
        !hiddenSet.has('timeframe') ? e.timeframe : '',
        !hiddenSet.has('setup') && e.setup != null ? `setup ${e.setup} #${e.setup}` : '',
        !hiddenSet.has('emotion') ? e.emotion : '',
        !hiddenSet.has('session') ? e.session : '',
        e.reason,
        !hiddenSet.has('tags') ? e.tags.join(' ') : '',
        customHay,
        e.source_trade_id,
        journalPreview(e),
      ]
        .join(' ')
        .toLowerCase();
      searchIndex.set(e, hay);
      return hay.includes(q);
    });

    out.sort((a, b) => {
      if (sortMode === 'updated_desc') {
        return Number(b.updated_at || 0) - Number(a.updated_at || 0);
      }
      if (sortMode === 'pnl_desc') {
        return (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity);
      }
      if (sortMode === 'pnl_asc') {
        return (a.pnl ?? Infinity) - (b.pnl ?? Infinity);
      }
      const dt = Number(b.traded_at || b.created_at || 0) - Number(a.traded_at || a.created_at || 0);
      if (dt !== 0) return dt;
      return Number(b.updated_at || 0) - Number(a.updated_at || 0);
    });
    return out;
  }

  let listPage = 0, listFrame = 0;
  let lastList: {
    analytics: JournalAnalytics; page: number; key: string; selected: string | null;
    scoped: JournalEntry[]; filtered: JournalEntry[];
  } | undefined;
  const pager = createPager('Journal entries', page => {
    listPage = page;
    ui.entriesList.scrollTop = 0;
    renderEntriesSidebar();
  });
  pager.node.classList.add('jp-list-pages');
  ui.entriesList.after(pager.node);
  function renderEntriesSidebar(): void {
    if(currentView!=='journal'||listFrame)return;
    listFrame=requestAnimationFrame(()=>{
      listFrame=0;
      if(currentView==='journal')drawEntriesSidebar();
    });
  }
  function drawEntriesSidebar():void {
    const { analytics, currency } = computeCurrentAnalytics(false);
    const previous = lastList;
    const sameReport = previous?.analytics === analytics;
    const scoped = sameReport ? previous.scoped : getScopedEntries(true);
    if (!sameReport) {
      renderTopKpis(analytics, currency);
      refreshDatalistsAndSymbolFilter(scoped);
    }
    const key = JSON.stringify([store.getActiveJournalId(), searchQuery, filterOutcome, filterSide, filterSymbol, sortMode]);
    if (previous?.key !== key) {
      listPage = 0;
      ui.entriesList.scrollTop = 0;
    }
    const sameResults = sameReport && previous.key === key;
    if (sameResults && previous.page === listPage && previous.selected === activeEntryId) return;
    const filtered = sameResults ? previous.filtered : getFilteredEntries(scoped);
    const focus = previous?.selected !== activeEntryId ? activeEntryId : null;
    const { pages, page, items } = journalPageSlice(filtered, listPage, TRADE_PAGE_SIZE, focus);
    listPage = page;
    lastList = { analytics, key, page, selected: activeEntryId, scoped, filtered };
    if (sameResults && previous.page === page) {
      for (const card of ui.entriesList.querySelectorAll<HTMLElement>('.jp-entry-card')) {
        const selected = card.dataset.entryId === activeEntryId;
        if (card.classList.contains('active') === selected) continue;
        card.classList.toggle('active', selected);
        card.setAttribute('aria-selected', String(selected));
      }
      return;
    }
    if (previous?.page !== page) ui.entriesList.scrollTop = 0;
    pager.update(page, pages);
    const hasFilters = searchQuery.trim() !== '' || filterOutcome !== 'all' || filterSide !== 'all' || filterSymbol !== 'all';
    ui.clearFiltersBtn.classList.toggle('hidden', !hasFilters);
    ui.filteredCount.textContent =
      filtered.length === scoped.length
        ? `${scoped.length} ${scoped.length === 1 ? 'entry' : 'entries'}`
        : `${filtered.length} of ${scoped.length} entries`;

    ui.entriesList.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'jp-empty-list';
      empty.textContent =
        scoped.length === 0
          ? 'No trades in the selected account and date range. Pick a Start Date, click Sync MT5, or create a manual entry.'
          : 'No entries match your active filters.';
      ui.entriesList.appendChild(empty);
      return;
    }

    const displayZone=getDisplayTimeZone();
    const fragment=document.createDocumentFragment();
    for (const entry of items) {
      const card = document.createElement('button');
      card.type = 'button';
      const meta = JOURNAL_OUTCOME_META[entry.status];
      card.className = `jp-entry-card is-${meta.tone}${entry.id === activeEntryId ? ' active' : ''}`;
      card.dataset.entryId = entry.id;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', String(entry.id === activeEntryId));

      const topRow = document.createElement('div');
      topRow.className = 'jp-card-row-top';

      const leftGroup = document.createElement('div');
      leftGroup.className = 'journal-item-left';

      const outcomeBadge = document.createElement('span');
      outcomeBadge.className = `journal-outcome-pill is-${meta.tone}`;
      outcomeBadge.textContent = meta.badge;
      if (entry.source !== 'mt5' && store.getSettings().mt5_binding) {
        outcomeBadge.textContent += ' · ' + entry.source;
        outcomeBadge.title = 'Excluded from MT5 performance';
      }
      leftGroup.appendChild(outcomeBadge);

      if (entry.symbol) {
        const sym = document.createElement('span');
        sym.className = 'journal-item-symbol';
        sym.textContent = entry.symbol;
        leftGroup.appendChild(sym);
      }
      if (entry.side) {
        const side = document.createElement('span');
        side.className = `journal-side-chip is-${entry.side.toLowerCase()}`;
        side.textContent = entry.side;
        leftGroup.appendChild(side);
      }

      const pnlEl = document.createElement('span');
      pnlEl.className = `journal-item-pnl ${(entry.pnl ?? 0) > 0 ? 'pos' : (entry.pnl ?? 0) < 0 ? 'neg' : ''}`;
      pnlEl.textContent =
        entry.pnl !== null
          ? formatJournalPnl(entry.pnl, false, entry.account_currency || currency)
          : '—';

      topRow.append(leftGroup, pnlEl);

      const titleEl = document.createElement('div');
      titleEl.className = `jp-card-title${entry.title.trim() ? '' : ' untitled'}`;
      titleEl.textContent = formatEntryDisplayTitle(entry);

      const bottomRow = document.createElement('div');
      bottomRow.className = 'jp-card-row-bottom';

      const chips = document.createElement('div');
      chips.className = 'jp-card-chips';
      if (analytics.activeFields.setup && entry.setup !== null && entry.setup !== undefined) {
        const st = document.createElement('span');
        st.className = 'journal-mini-chip';
        st.textContent = `Setup ${entry.setup}`;
        chips.appendChild(st);
      }
      const pips = analytics.activeFields.pips !== false ? entryEffectivePips(entry) : null;
      if (pips !== null) {
        const p = document.createElement('span');
        p.className = `journal-mini-chip ${pips > 0 ? 'pos' : pips < 0 ? 'neg' : ''}`;
        p.textContent = `${pips > 0 ? '+' : ''}${pips}p`;
        chips.appendChild(p);
      }
      const dur = entryDurationMs(entry);
      if (dur !== null) {
        const d = document.createElement('span');
        d.className = 'journal-mini-chip';
        d.textContent = formatHoldDuration(dur);
        chips.appendChild(d);
      }
      if (analytics.activeFields.rr !== false && entry.rr !== null) {
        const r = document.createElement('span');
        r.className = 'journal-mini-chip';
        r.textContent = `${entry.rr > 0 ? '+' : ''}${entry.rr}R`;
        chips.appendChild(r);
      }
      const snaps = countSnapshotsInHtml(entry.content_html);
      if (snaps > 0) {
        const sc = document.createElement('span');
        sc.className = 'journal-mini-chip';
        sc.textContent = `📷 ${snaps}`;
        chips.appendChild(sc);
      }
      if ((entry.todos_total || 0) > 0) {
        const td = document.createElement('span');
        td.className = `notes-item-todo${(entry.todos_done || 0) === entry.todos_total ? ' all-done' : ''}`;
        td.textContent = `${entry.todos_done || 0}/${entry.todos_total}`;
        chips.appendChild(td);
      }

      const dateEl = document.createElement('span');
      dateEl.className = 'jp-card-date';
      dateEl.textContent = formatJournalDateTime(
        entry.traded_at || entry.updated_at,
        displayZone,
      );

      bottomRow.append(chips, dateEl);

      card.append(topRow, titleEl, bottomRow);
      card.addEventListener('click', () => {
        void selectEntry(entry.id);
      });
      fragment.appendChild(card);
    }
    ui.entriesList.appendChild(fragment);
  }

  // ---------------- Editor Form Management ----------------
  function syncSideButtons(): void {
    ui.sideBuyBtn.classList.toggle('active', activeSide === 'BUY');
    ui.sideSellBtn.classList.toggle('active', activeSide === 'SELL');
  }

  function syncOutcomeButtons(): void {
    for (const btn of ui.outcomePills.querySelectorAll<HTMLButtonElement>('[data-status]')) {
      btn.classList.toggle('active', btn.dataset.status === activeStatus);
    }
  }

  function syncRatingStars(): void {
    for (const btn of ui.ratingStars.querySelectorAll<HTMLButtonElement>('[data-rating]')) {
      const val = Number(btn.dataset.rating || 0);
      btn.classList.toggle('filled', val <= activeRating);
      btn.setAttribute('aria-pressed', String(val <= activeRating));
    }
  }

  function hasActiveContent(): boolean {
    if (isDirty && (activeEntryId || activeRating || ui.tagsInput.value.trim() ||
        ui.symbolInput.value.trim() || ui.tfInput.value.trim() || ui.sessionInput.value ||
        ui.emotionInput.value || ui.lotsInput.value || ui.slInput.value || ui.tpInput.value ||
        ui.exitInput.value || ui.rrInput.value || ui.pipsInput.value || activeStatus !== 'planned')) return true;
    if (ui.titleInput.value.trim().length > 0) return true;
    if (!richEditor.isEmpty()) return true;
    if (parseOptionalNumber(ui.pnlInput.value) !== null) return true;
    if (parseOptionalNumber(ui.entryInput.value) !== null) return true;
    if (Object.keys(customFieldsWidget.getFields()).length > 0) return true;
    if (activeSide !== '') return true;
    return false;
  }

  function collectPayload(overrideId?: string): JournalEntrySavePayload {
    const stats = richEditor.getTodoStats();
    const { accountKey, currency } = getEffectiveAccountState();
    const { openTimeMs, closeTimeMs } = getEditorOpenCloseMs();
    const parsedSetup = parseSetupInput(ui.setupInput.value);
    return {
      id: overrideId ?? activeEntryId ?? undefined,
      title: ui.titleInput.value.trim(),
      symbol: ui.symbolInput.value.trim(),
      pip_rule: activePipRule,
      pip_manual: pipsManuallyEdited,
      timeframe: ui.tfInput.value.trim(),
      setup: parsedSetup.valid ? parsedSetup.value : null,
      side: activeSide,
      status: activeStatus,
      session: ui.sessionInput.value,
      lots: parseOptionalNumber(ui.lotsInput.value),
      pips: parseOptionalNumber(ui.pipsInput.value),
      entry_price: parseOptionalNumber(ui.entryInput.value),
      exit_price: parseOptionalNumber(ui.exitInput.value),
      sl_price: parseOptionalNumber(ui.slInput.value),
      tp_price: parseOptionalNumber(ui.tpInput.value),
      pnl: parseOptionalNumber(ui.pnlInput.value),
      rr: parseOptionalNumber(ui.rrInput.value),
      gross_profit: activeGrossProfit,
      commission: activeCommission,
      swap: activeSwap,
      fee: activeFee,
      reason: activeReason,
      open_time: openTimeMs,
      close_time: closeTimeMs,
      digits: activeDigits,
      account_key: activeAccountKey || accountKey,
      account_currency: activeAccountCurrency || currency,
      position_id: activePositionId,
      emotion: ui.emotionInput.value,
      rating: activeRating,
      tags: parseJournalTags(ui.tagsInput.value),
      custom_fields: customFieldsWidget.getFields(),
      traded_at: closeTimeMs ?? openTimeMs ?? Date.now(),
      source: activeSource,
      source_trade_id: activeSourceTradeId,
      content_html: richEditor.getHtml(),
      todos_total: stats.total,
      todos_done: stats.done,
    };
  }

  function refreshDynamicPlaceholders(): void {
    applyDynamicPricePlaceholders({
      ruleHint: activePipRule,
      overrides: store.getSettings().pip_overrides,
      symbol: ui.symbolInput.value,
      side: activeSide,
      digits: activeDigits,
      entries: store.getEntries(),
      entryInput: ui.entryInput,
      exitInput: ui.exitInput,
      slInput: ui.slInput,
      tpInput: ui.tpInput,
      pipsInput: ui.pipsInput,
      rrInput: ui.rrInput,
    });
  }

  function maybeAutoUpdateRRAndPips(
    opts: boolean | { force?: boolean; forceRR?: boolean; forcePips?: boolean } = false,
  ): void {
    const cfg = typeof opts === 'boolean' ? { force: opts } : opts;
    const forceAll = Boolean(cfg.force);
    const forceRR = forceAll || Boolean(cfg.forceRR);
    const forcePips = forceAll || Boolean(cfg.forcePips);

    const computedRR = computeTradeRR({
      side: activeSide,
      entry_price: parseOptionalNumber(ui.entryInput.value),
      sl_price: parseOptionalNumber(ui.slInput.value),
      exit_price: parseOptionalNumber(ui.exitInput.value),
      tp_price: parseOptionalNumber(ui.tpInput.value),
    });
    const curRR = parseOptionalNumber(ui.rrInput.value);
    if (
      forceRR ||
      !rrManuallyEdited ||
      curRR === null ||
      (lastAutoRR !== null && Math.abs(curRR - lastAutoRR) < 0.015)
    ) {
      ui.rrInput.value = computedRR !== null ? String(computedRR) : '';
      lastAutoRR = computedRR;
    }

    const computedPips = computeTradePips({
      pip_rule: activePipRule,
      overrides: store.getSettings().pip_overrides,
      symbol: ui.symbolInput.value.trim(),
      side: activeSide,
      entry_price: parseOptionalNumber(ui.entryInput.value),
      exit_price: parseOptionalNumber(ui.exitInput.value),
      digits: activeDigits,
    });
    const curPips = parseOptionalNumber(ui.pipsInput.value);
    if (
      forcePips ||
      !pipsManuallyEdited ||
      curPips === null ||
      (lastAutoPips !== null && Math.abs(curPips - lastAutoPips) < 0.15)
    ) {
      ui.pipsInput.value = computedPips !== null ? String(computedPips) : '';
      lastAutoPips = computedPips;
    }

    refreshDynamicPlaceholders();
  }

  function syncStatusUI(): void {
    const stats = richEditor.getTodoStats();
    if (stats.total > 0) {
      ui.todoSummary.textContent = `✓ ${stats.done}/${stats.total}`;
      ui.todoSummary.classList.remove('hidden');
      ui.todoSummary.classList.toggle('all-done', stats.done === stats.total);
    } else {
      ui.todoSummary.classList.add('hidden');
    }

    if (activeSource !== 'manual') {
      const label =
        activeSource === 'mt5' ? 'MT5 Synced' : activeSource === 'live_demo' ? 'Live Demo' : 'Replay';
      ui.sourceBadge.textContent = activeReason ? `${label} · ${activeReason}` : label;
      ui.sourceBadge.classList.remove('hidden');
    } else {
      ui.sourceBadge.classList.add('hidden');
    }

    const { openTimeMs, closeTimeMs } = getEditorOpenCloseMs();
    if (openTimeMs && closeTimeMs && closeTimeMs >= openTimeMs) {
      ui.durationBadge.textContent = `Hold: ${formatHoldDuration(closeTimeMs - openTimeMs)}`;
      ui.durationBadge.classList.remove('hidden');
    } else {
      ui.durationBadge.classList.add('hidden');
    }

    const costCurrency = activeAccountCurrency || getEffectiveAccountState().currency;
    const costParts: string[] = [];
    if (activeGrossProfit !== null) costParts.push(`Gross ${formatJournalPnl(activeGrossProfit, false, costCurrency)}`);
    if (activeCommission !== null && Math.abs(activeCommission) > 0.001) {
      costParts.push(`Comm ${formatJournalPnl(activeCommission, false, costCurrency)}`);
    }
    if (activeSwap !== null && Math.abs(activeSwap) > 0.001) {
      costParts.push(`Swap ${formatJournalPnl(activeSwap, false, costCurrency)}`);
    }
    if (costParts.length > 0) {
      ui.costsBadge.textContent = costParts.join(' · ');
      ui.costsBadge.classList.remove('hidden');
    } else {
      ui.costsBadge.classList.add('hidden');
    }

    const activeEntry = activeEntryId ? store.getEntry(activeEntryId) : null;
    if (isDirty) {
      ui.statusText.textContent = 'Unsaved changes';
      ui.statusText.classList.add('is-dirty');
    } else if (activeEntry) {
      const rel = formatJournalRelativeTime(activeEntry.updated_at);
      ui.statusText.textContent = rel ? `Saved · ${rel}` : 'Saved';
      ui.statusText.classList.remove('is-dirty');
    } else {
      ui.statusText.textContent = 'New entry';
      ui.statusText.classList.remove('is-dirty');
    }

    ui.saveBtn.classList.toggle('is-dirty', isDirty);
    ui.deleteBtn.disabled = !activeEntryId && !hasActiveContent();
  }

  function hideDeleteConfirm(): void {
    pendingDeleteId = null;
    ui.deleteConfirm.classList.add('hidden');
  }

  let editVersion=0;
  let draftId=generateJournalId();
  let editorRecord:JournalEntry|null=null;
  let editorJournal=store.getActiveJournalId();
  let newEntryRequested=false;
  let pendingWorkspaceReload = false;
  let editorBlurTimer: number | null = null;
  const workspaceEl = document.querySelector<HTMLElement>('.jp-workspace');

  function isEditorFocused(): boolean {
    const active = document.activeElement;
    if (!active || !workspaceEl || !workspaceEl.contains(active)) return false;
    const tag = active.tagName;
    return (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      (active as HTMLElement).isContentEditable ||
      ui.editor.contains(active)
    );
  }

  function setInputIfUnfocused(input: HTMLInputElement, value: string): void {
    if (document.activeElement !== input && input.value !== value) {
      input.value = value;
    }
  }

  function patchBrokerFieldsInPlace(next: JournalEntry): void {
    editorRecord = next;
    hydrating = true;
    try {
      activeAccountKey = next.account_key || '';
      activeAccountCurrency = next.account_currency || '';
      activeDigits = next.digits ?? null;
      activePipRule = next.pip_rule;
      activeGrossProfit = next.gross_profit ?? null;
      activeCommission = next.commission ?? null;
      activeSwap = next.swap ?? null;
      activeFee = next.fee ?? null;
      activeReason = next.reason || '';
      activePositionId = next.position_id ?? null;
      activeCreatedAt = typeof next.created_at === 'number' ? next.created_at : undefined;
      activeSource = next.source || 'manual';
      activeSourceTradeId = next.source_trade_id || '';
      activeSide = next.side || '';
      activeStatus = next.status || 'planned';
      outcomeManuallySelected =
        activeStatus === 'win' || activeStatus === 'loss' || activeStatus === 'breakeven';

      setInputIfUnfocused(ui.symbolInput, next.symbol || '');

      const tz = getDisplayTimeZone();
      editorDisplayedTz = tz;
      const openTs = next.open_time || next.traded_at || Date.now();
      const closeTs =
        next.close_time ??
        (next.status !== 'open' && next.status !== 'planned' ? (next.traded_at || null) : null);
      loadedOpenTimeMs = openTs;
      loadedCloseTimeMs = closeTs;
      const openVal = toDateTimeLocalInputValue(openTs, tz);
      const closeVal = closeTs ? toDateTimeLocalInputValue(closeTs, tz) : '';
      if (document.activeElement !== ui.openTimeInput) {
        if (ui.openTimeInput.value !== openVal) ui.openTimeInput.value = openVal;
        loadedOpenInputVal = openVal;
      }
      if (document.activeElement !== ui.closeTimeInput) {
        if (ui.closeTimeInput.value !== closeVal) ui.closeTimeInput.value = closeVal;
        loadedCloseInputVal = closeVal;
      }

      setInputIfUnfocused(ui.lotsInput, next.lots !== null && next.lots !== undefined ? String(next.lots) : '');
      const pipsVal = next.pip_manual
        ? next.pips ?? null
        : computeTradePips({
            symbol: next.symbol,
            side: next.side,
            entry_price: next.entry_price,
            exit_price: next.exit_price,
            pip_rule: activePipRule,
            overrides: store.getSettings().pip_overrides,
          });
      if (!pipsManuallyEdited) {
        setInputIfUnfocused(ui.pipsInput, pipsVal !== null ? String(pipsVal) : '');
      }
      lastAutoPips = pipsVal;
      pipsManuallyEdited = !!next.pip_manual;

      setInputIfUnfocused(ui.entryInput, formatJournalPrice(next.entry_price, next.digits, next.symbol));
      setInputIfUnfocused(ui.exitInput, formatJournalPrice(next.exit_price, next.digits, next.symbol));
      setInputIfUnfocused(ui.slInput, formatJournalPrice(next.sl_price, next.digits, next.symbol));
      setInputIfUnfocused(ui.tpInput, formatJournalPrice(next.tp_price, next.digits, next.symbol));
      setInputIfUnfocused(ui.pnlInput, next.pnl !== null && next.pnl !== undefined ? String(next.pnl) : '');
      if (!rrManuallyEdited) {
        setInputIfUnfocused(ui.rrInput, next.rr !== null && next.rr !== undefined ? String(next.rr) : '');
        lastAutoRR = next.rr ?? null;
      }

      syncSideButtons();
      syncOutcomeButtons();
      syncStatusUI();
      refreshDynamicPlaceholders();
      renderEntriesSidebar();
    } finally {
      hydrating = false;
    }
  }

  workspaceEl?.addEventListener('focusout', () => {
    if (!pendingWorkspaceReload) return;
    if (editorBlurTimer !== null) window.clearTimeout(editorBlurTimer);
    editorBlurTimer = window.setTimeout(() => {
      editorBlurTimer = null;
      if (!pendingWorkspaceReload || isEditorFocused() || isDirty || newEntryRequested) return;
      pendingWorkspaceReload = false;
      const scoped = getScopedEntries(true);
      const current = activeEntryId
        ? scoped.find((e) => e.id === activeEntryId) ?? scoped[0] ?? null
        : scoped[0] ?? null;
      if (current !== editorRecord || (!current && activeEntryId)) {
        loadEntryIntoWorkspace(current);
      }
    }, 0);
  });

  function loadEntryIntoWorkspace(draft: JournalEntrySavePayload | JournalEntry | null): void {
    pendingWorkspaceReload = false;
    newEntryRequested=false;
    editorJournal=store.getActiveJournalId();
    editorRecord=draft?.id ? store.getEntry(draft.id) : null;
    draftId=draft?.id || generateJournalId();
    editVersion++;
    hideDeleteConfirm();
    hydrating = true;
    try {
      const { accountKey, currency } = getEffectiveAccountState();
      const target =
        draft ??
        createBlankJournalDraft({
          account_key: accountKey,
          account_currency: currency,
        });
      activeEntryId = 'id' in target && target.id ? target.id : null;
      activeAccountKey = target.account_key || '';
      activeAccountCurrency = target.account_currency || '';
      activeDigits = target.digits ?? null;
      activePipRule = target.pip_rule;
      activeGrossProfit = target.gross_profit ?? null;
      activeCommission = target.commission ?? null;
      activeSwap = target.swap ?? null;
      activeFee = target.fee ?? null;
      activeReason = target.reason || '';
      activePositionId = target.position_id ?? null;
      activeCreatedAt = 'created_at' in target && typeof target.created_at === 'number' ? target.created_at : undefined;

      ui.titleInput.value = target.title || '';
      ui.symbolInput.value = target.symbol || '';
      ui.tfInput.value = target.timeframe || '';
      ui.setupInput.value = target.setup !== null && target.setup !== undefined ? String(target.setup) : '';
      ui.setupInput.setCustomValidity('');
      activeSide = target.side || '';
      activeStatus = target.status || 'planned';
      outcomeManuallySelected =
        activeStatus === 'win' || activeStatus === 'loss' || activeStatus === 'breakeven';
      const tz = getDisplayTimeZone();
      editorDisplayedTz = tz;
      const openTs = target.open_time || target.traded_at || Date.now();
      const closeTs =
        target.close_time ??
        (target.status !== 'open' && target.status !== 'planned' ? (target.traded_at || null) : null);
      loadedOpenTimeMs = openTs;
      loadedCloseTimeMs = closeTs;
      ui.openTimeInput.value = toDateTimeLocalInputValue(openTs, tz);
      ui.closeTimeInput.value = closeTs ? toDateTimeLocalInputValue(closeTs, tz) : '';
      loadedOpenInputVal = ui.openTimeInput.value;
      loadedCloseInputVal = ui.closeTimeInput.value;
      ui.sessionInput.value = target.session || '';
      ui.lotsInput.value = target.lots !== null && target.lots !== undefined ? String(target.lots) : '';
      const pipsVal = target.pip_manual ? target.pips ?? null : computeTradePips({
        symbol: target.symbol, side: target.side, entry_price: target.entry_price, exit_price: target.exit_price,
        pip_rule: activePipRule, overrides: store.getSettings().pip_overrides,
      });
      ui.pipsInput.value = pipsVal !== null ? String(pipsVal) : '';
      lastAutoPips = pipsVal;

      ui.entryInput.value = formatJournalPrice(target.entry_price, target.digits, target.symbol);
      ui.exitInput.value = formatJournalPrice(target.exit_price, target.digits, target.symbol);
      ui.slInput.value = formatJournalPrice(target.sl_price, target.digits, target.symbol);
      ui.tpInput.value = formatJournalPrice(target.tp_price, target.digits, target.symbol);
      ui.pnlInput.value = target.pnl !== null && target.pnl !== undefined ? String(target.pnl) : '';
      ui.rrInput.value = target.rr !== null && target.rr !== undefined ? String(target.rr) : '';
      lastAutoRR = target.rr ?? null;
      rrManuallyEdited = false;
      pipsManuallyEdited = !!target.pip_manual;
      ui.emotionInput.value = target.emotion || '';
      activeRating = Math.max(0, Math.min(5, Math.round(target.rating || 0)));
      ui.tagsInput.value = Array.isArray(target.tags) ? target.tags.join(', ') : '';
      const curSettings = store.getSettings();
      builtinFieldsCtrl?.setHiddenIds(
        curSettings.hidden_builtin_fields ?? [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
      );
      customFieldsWidget.setFieldDefs(curSettings.custom_field_defs ?? []);
      customFieldsWidget.setKnownKeys(knownFieldKeys());
      customFieldsWidget.setFields(target.custom_fields);
      activeSource = target.source || 'manual';
      activeSourceTradeId = target.source_trade_id || '';
      richEditor.setHtml(target.content_html || '');
      isDirty = false;
      syncSideButtons();
      syncOutcomeButtons();
      syncRatingStars();
      syncStatusUI();
      refreshDynamicPlaceholders();
      renderEntriesSidebar();
    } finally {
      hydrating = false;
    }
  }

  function markDirty(): void {
    if (hydrating) return;
    editVersion++;
    isDirty = true;
    hideDeleteConfirm();
    syncStatusUI();
  }

  async function saveActiveEntry(opts: { explicit?: boolean; keepalive?: boolean } = {}): Promise<boolean> {
    const explicit = Boolean(opts.explicit);
    const keepalive = Boolean(opts.keepalive);

    if (!hasActiveContent() && !activeEntryId) {
      if (explicit) {
        showAppToast('Add a title, trade details, or notes before saving', 'warn');
        ui.titleInput.focus();
      }
      return false;
    }

    const version=editVersion, jid=editorJournal;
    if(jid!==store.getActiveJournalId())return false;
    const parsedSetup = parseSetupInput(ui.setupInput.value);
    if (!parsedSetup.valid) {
      const msg = 'Setup must be a non-negative whole number (0, 1, 2, ...).';
      ui.setupInput.setCustomValidity(msg);
      if (explicit) {
        ui.setupInput.reportValidity();
        showAppToast(msg, 'warn', 2600);
      }
      return false;
    }
    const targetId = activeEntryId || draftId;
    const payload = collectPayload(targetId);
    const existingRec = store.getEntry(targetId);
    const setupHidden = (store.getSettings().hidden_builtin_fields ?? []).includes('setup');
    const setupUnchanged = (parsedSetup.value ?? null) === (existingRec?.setup ?? null);
    const setupPlan =
      setupHidden && setupUnchanged
        ? { ok: true as const, updates: [] }
        : planSetupCascade(store.getEntries(), { ...payload, id: targetId }, parsedSetup.value);
    if (!setupPlan.ok) {
      ui.setupInput.setCustomValidity(setupPlan.message);
      if (explicit) {
        ui.setupInput.reportValidity();
        showAppToast(setupPlan.message, 'warn', 3200);
      }
      return false;
    }
    ui.setupInput.setCustomValidity('');
    const cascadeCount = setupPlan.updates.length;
    let saved:JournalEntry;
    try {
      saved = await store.saveEntry(payload, keepalive);
    } catch (error) {
      reportSaveFailure(error);
      return false;
    }
    if (jid!==store.getActiveJournalId()) return false;
    const sameVersion = version === editVersion;
    if (draftId === saved.id) {
      activeEntryId = saved.id;
      newEntryRequested=false;
      activeCreatedAt = saved.created_at;
      editorRecord=store.getEntry(saved.id);
      if (sameVersion) {
        isDirty = false;
        if (payload.status==='open' && saved.status!=='open') loadEntryIntoWorkspace(saved);
      }
      store.setUiPrefs({ activeEntryId: saved.id });
    } else if (!sameVersion) {
      return false;
    }
    customFieldsWidget.setKnownKeys(knownFieldKeys());
    syncStatusUI();
    renderEntriesSidebar();
    if (currentView === 'analytics') renderAnalyticsView();

    if (!sameVersion) return false;
    if (explicit) {
      flashButtonConfirm(ui.saveBtn);
      showAppToast(
        cascadeCount > 0
          ? `Entry saved · updated ${cascadeCount} setup${cascadeCount === 1 ? '' : 's'} above`
          : 'Journal entry saved',
        'success',
        1600,
      );
    }
    return true;
  }

  async function selectEntry(id: string): Promise<void> {
    if (id === activeEntryId) return;
    if (isDirty && hasActiveContent()) {
      if (!await saveActiveEntry()) return;
    }
    const target = store.getEntry(id);
    store.setUiPrefs({ activeEntryId: target?.id ?? null });
    loadEntryIntoWorkspace(target);
  }

  async function startNewEntry(): Promise<void> {
    setView('journal');
    if (isDirty && hasActiveContent()) {
      if (!await saveActiveEntry()) return;
    }
    const { accountKey, currency } = getEffectiveAccountState();
    const setupActive = !(store.getSettings().hidden_builtin_fields ?? []).includes('setup');
    const defaultSetup = setupActive ? getNextSetupNumber(store.getEntries()) : null;
    store.setUiPrefs({ activeEntryId: null });
    loadEntryIntoWorkspace(
      createBlankJournalDraft({ account_key: accountKey, account_currency: currency, setup: defaultSetup }),
    );
    newEntryRequested=true;
    ui.titleInput.focus();
  }

  function reportSaveFailure(error:unknown):void {
    showAppToast(error instanceof Error ? error.message : 'Could not save entry', 'warn');
  }
  async function duplicateActiveEntry(): Promise<void> {
    const payload = collectPayload(undefined);
    delete payload.id;
    payload.title = payload.title ? `${payload.title} (Copy)` : '';
    payload.source = 'manual';
    payload.source_trade_id = '';
    const nowMs = Date.now();
    payload.open_time = nowMs;
    payload.close_time = nowMs;
    payload.traded_at = nowMs;
    if (!(store.getSettings().hidden_builtin_fields ?? []).includes('setup')) {
      payload.setup = getNextSetupNumber(store.getEntries());
    }
    const version=editVersion;
    const saved = await store.saveEntry(payload);
    if (editVersion!==version || editorJournal!==store.getActiveJournalId()) return;
    store.setUiPrefs({ activeEntryId: saved.id });
    loadEntryIntoWorkspace(saved);
    showAppToast('Entry duplicated', 'success', 1300);
  }

  function requestDeleteEntry(): void {
    if (!activeEntryId) {
      if (!hasActiveContent()) {
        loadEntryIntoWorkspace(null);
        return;
      }
      pendingDeleteId = '__draft__';
      ui.deleteConfirmText.textContent = 'Discard this unsaved entry?';
      ui.deleteConfirm.classList.remove('hidden');
      return;
    }
    const entry = store.getEntry(activeEntryId);
    if (!entry) return;
    pendingDeleteId = activeEntryId;
    const label = formatEntryDisplayTitle(entry);
    const shortLabel = label.length > 36 ? `${label.slice(0, 36)}…` : label;
    ui.deleteConfirmText.textContent = `Delete "${shortLabel}"?`;
    ui.deleteConfirm.classList.remove('hidden');
  }

  async function executeDeleteEntry(targetId: string): Promise<void> {
    hideDeleteConfirm();
    let deleteTarget = targetId;
    if (deleteTarget === '__draft__') {
      const persistedId = activeEntryId || (draftId && store.getEntry(draftId)?.id) || null;
      if (!persistedId) {
        loadEntryIntoWorkspace(null);
        showAppToast('Draft discarded', 'neutral', 1300);
        return;
      }
      deleteTarget = persistedId;
    }
    const version=editVersion;
    await store.deleteEntry(deleteTarget);
    if (editVersion!==version || editorJournal!==store.getActiveJournalId()) return;
    const next = getScopedEntries(true)[0] || null;
    store.setUiPrefs({ activeEntryId: next?.id ?? null });
    loadEntryIntoWorkspace(next);
    if (currentView === 'analytics') renderAnalyticsView();
    showAppToast('Journal entry deleted', 'neutral', 1300);
  }

  // ---------------- Analytics & Calendar View ----------------
  function renderEquityChart(analytics: JournalAnalytics, currency: string): void {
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
      onSelectEntry: (entryId) => {
        setView('journal');
        void selectEntry(entryId);
      },
    });
  }

  function renderCalendar(analytics: JournalAnalytics, currency: string): void {
    renderTradingCalendar({
      gridEl: ui.calendarGrid,
      monthLabelEl: ui.calMonthLabel,
      summaryEl: ui.calMonthSummary,
      detailEl: ui.calDayDetail,
      analytics,
      currency,
      year: calYear,
      month: calMonth,
      selectedDateKey,
      timeZone: getDisplayTimeZone(),
      onSelectDate: (nextKey) => {
        selectedDateKey = nextKey;
        renderCalendar(analytics, currency);
      },
      onSelectEntry: (entryId) => {
        setView('journal');
        void selectEntry(entryId);
      },
    });
  }

  function renderCashflowsCard(analytics: JournalAnalytics, currency: string): void {
    ui.cashflowsCard.innerHTML = '';

    const hdr = document.createElement('div');
    hdr.className = 'jp-card-hdr';
    const titleWrap = document.createElement('div');
    const titleEl = document.createElement('h2');
    titleEl.className = 'jp-card-title';
    titleEl.textContent = 'Deposits, Withdrawals & Transfers';
    const subEl = document.createElement('p');
    subEl.className = 'jp-card-sub';
    subEl.textContent =
      analytics.balanceOpsCount > 0
        ? `Included in Balance Curve, Starting/Ending Balance, and Time-Weighted Return (excluded from Win Rate & Trade P&L)`
        : 'No deposits, transfers, or withdrawals found in the selected range';
    titleWrap.append(titleEl, subEl);

    const summaryEl = document.createElement('div');
    summaryEl.className = 'jp-cashflows-summary';
    const addBadge = (lbl: string, val: string, tone: '' | 'pos' | 'neg' = '') => {
      const chip = document.createElement('span');
      chip.className = `jp-cf-summary-chip${tone ? ` ${tone}` : ''}`;
      chip.textContent = `${lbl}: ${val}`;
      summaryEl.appendChild(chip);
    };
    addBadge(
      'In',
      `+${formatJournalPnl(analytics.totalDeposits, false, currency).replace(/^[+-]/, '')}`,
      analytics.totalDeposits > 0 ? 'pos' : '',
    );
    addBadge(
      'Out',
      analytics.totalWithdrawals > 0
        ? `-${formatJournalPnl(analytics.totalWithdrawals, false, currency).replace(/^[+-]/, '')}`
        : formatJournalPnl(0, false, currency).replace(/^\+/, ''),
      analytics.totalWithdrawals > 0 ? 'neg' : '',
    );
    if (Math.abs(analytics.totalAdjustments) > 0.001) {
      addBadge(
        'Adj',
        formatJournalPnl(analytics.totalAdjustments, false, currency),
        analytics.totalAdjustments > 0 ? 'pos' : 'neg',
      );
    }
    addBadge(
      'Net Cashflow',
      formatJournalPnl(analytics.netCashflow, false, currency),
      analytics.netCashflow > 0 ? 'pos' : analytics.netCashflow < 0 ? 'neg' : '',
    );

    hdr.append(titleWrap, summaryEl);
    ui.cashflowsCard.appendChild(hdr);

    const events = [...analytics.cashflowEvents].sort((a, b) => b.time_ms - a.time_ms);
    if (events.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'jp-chart-empty';
      empty.textContent =
        'No MT5 balance operations recorded in this window. Sync MT5 to load deposits, transfers, and withdrawals.';
      ui.cashflowsCard.appendChild(empty);
      return;
    }

    const opBadgeMap: Record<Mt5BalanceOpType, string> = {
      DEPOSIT: 'is-deposit',
      WITHDRAWAL: 'is-withdraw',
      TRANSFER_IN: 'is-transfer-in',
      TRANSFER_OUT: 'is-transfer-out',
      CREDIT: 'is-credit',
      BONUS: 'is-credit',
      ADJUSTMENT: 'is-credit',
    };

    const list = document.createElement('div');
    list.className = 'jp-cf-list';
    const zone = getDisplayTimeZone();
    appendPagedRows(list, 'Cash flows', events.length, index => {
      const op = events[index];
      const row = document.createElement('div');
      row.className = 'jp-cf-row';

      const timeEl = document.createElement('span');
      timeEl.className = 'jp-cf-time';
      timeEl.textContent = formatJournalDateTime(op.time_ms, zone);

      const typePill = document.createElement('span');
      typePill.className = `journal-cash-chip ${opBadgeMap[op.op_type] || 'is-credit'}`;
      typePill.textContent = op.label;

      const commentEl = document.createElement('span');
      commentEl.className = 'jp-cf-comment';
      commentEl.textContent = op.comment || `Deal #${op.deal_ticket || op.id}`;

      const amtEl = document.createElement('strong');
      amtEl.className = `jp-cf-amt ${op.amount >= 0 ? 'pos' : 'neg'}`;
      amtEl.textContent = formatJournalPnl(op.amount, false, currency);

      row.append(timeEl, typePill, commentEl, amtEl);
      return row;
    });
    ui.cashflowsCard.appendChild(list);
  }

  let analyticsFrame=0;
  function renderAnalyticsView(): void {
    if(currentView!=='analytics'||analyticsFrame)return;
    analyticsFrame=requestAnimationFrame(()=>{
      analyticsFrame=0;
      if(currentView==='analytics')drawAnalyticsView();
    });
  }
  const renderedReports=new WeakMap<JournalAnalytics,string>();
  function drawAnalyticsView(): void {
    const { analytics, currency, scoped } = computeCurrentAnalytics();
    const goals=readReview(store.getActiveJournalId()).goals;
    const stamp=JSON.stringify([goals,calYear,calMonth]);
    if (renderedReports.get(analytics)===stamp) {
      if (curveMode==='floating') renderEquityChart(analytics,currency);
      dashboard.render(store.getActiveJournalId());
      return;
    }
    const af = analytics.activeFields;
    const showPips = af.pips !== false;
    const showRR = af.rr !== false;
    const showLots = af.lots !== false;
    const showRating = af.rating !== false;

    renderPerformanceScoreCard({ container: ui.scoreCard, analytics });

    const unitWord = af.setup ? 'setup' : 'trade';
    const unitPlural = (n: number) => `${n} ${unitWord}${n === 1 ? '' : 's'}`;
    const statCards: HTMLElement[] = [
      buildAnalyticsStatCard(
        'net',
        'Trading Net P&L',
        analytics.closedCount > 0 ? formatJournalPnl(analytics.netPnl, false, currency) : '—',
        `${analytics.returnPct !== null ? `TWR Return ${analytics.returnPct > 0 ? '+' : ''}${analytics.returnPct.toFixed(2)}% · ` : ''}${analytics.closedCount} closed${af.setup ? ' setups' : ''} · ${analytics.openCount} open`,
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
        'Profit Factor & Payoff',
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
          ? `Expectancy R: ${analytics.expectancyR !== null ? `${analytics.expectancyR > 0 ? '+' : ''}${analytics.expectancyR.toFixed(2)}R` : '—'} · Avg R: ${analytics.avgRR !== null ? `${analytics.avgRR > 0 ? '+' : ''}${analytics.avgRR.toFixed(2)}R` : '—'}`
          : `${unitPlural(analytics.closedCount)} closed`,
        (analytics.expectancyUsd ?? 0) > 0 ? 'pos' : (analytics.expectancyUsd ?? 0) < 0 ? 'neg' : '',
      ),
    ];

    if (showPips) {
      statCards.push(
        buildAnalyticsStatCard(
          'pips',
          (analytics.selectedPipGroup || 'Journal') + ' Pips',
          analytics.totalPips !== null
            ? `${analytics.totalPips > 0 ? '+' : ''}${analytics.totalPips.toFixed(2)}p`
            : '—',
          `Avg ${analytics.avgPips !== null ? `${analytics.avgPips > 0 ? '+' : ''}${analytics.avgPips}p` : '—'} · Win ${analytics.avgWinPips ?? '—'}p / Loss ${analytics.avgLossPips ?? '—'}p`,
          (analytics.totalPips ?? 0) > 0 ? 'pos' : (analytics.totalPips ?? 0) < 0 ? 'neg' : '',
        ),
      );
    }

    statCards.push(
      buildAnalyticsStatCard(
        'hold',
        'Avg Hold Time',
        formatHoldDuration(analytics.avgHoldMs),
        `Wins: ${formatHoldDuration(analytics.avgWinHoldMs)} · Losses: ${formatHoldDuration(analytics.avgLossHoldMs)}`,
      ),
      buildAnalyticsStatCard(
        'averages',
        'Avg Win / Avg Loss',
        `${analytics.avgWin !== null ? formatJournalPnl(analytics.avgWin, true, currency) : '—'} / ${analytics.avgLoss !== null ? formatJournalPnl(analytics.avgLoss, true, currency) : '—'}`,
        analytics.bestTrade
          ? `Best: ${formatJournalPnl(analytics.bestTrade.pnl, true, currency)} · Worst: ${formatJournalPnl(analytics.worstTrade?.pnl, true, currency)}`
          : '—',
      ),
      buildAnalyticsStatCard(
        'drawdown',
        'Max Drawdown & Recovery',
        analytics.maxDrawdown > 0 ? formatJournalPnl(-analytics.maxDrawdown, false, currency) : '$0.00',
        `${analytics.maxDrawdownPct !== null ? `TWR DD -${analytics.maxDrawdownPct.toFixed(2)}% · ` : ''}Recovery: ${analytics.recoveryFactor === null ? '—' : analytics.recoveryFactor === Infinity ? '∞' : analytics.recoveryFactor.toFixed(2)}`,
        analytics.maxDrawdown > 0 ? 'neg' : '',
      ),
      buildAnalyticsStatCard(
        'deposits',
        'Deposits & Transfers In',
        analytics.totalDeposits > 0
          ? `+${formatJournalPnl(analytics.totalDeposits, false, currency).replace(/^[+-]/, '')}`
          : formatJournalPnl(0, false, currency).replace(/^\+/, ''),
        `${analytics.depositCount} deposit/transfer${analytics.depositCount === 1 ? '' : 's'}${analytics.startingBalance !== null ? ` · Start Bal ${formatJournalPnl(analytics.startingBalance, true, currency).replace(/^\+/, '')}` : ''}`,
        analytics.totalDeposits > 0 ? 'pos' : '',
      ),
      buildAnalyticsStatCard(
        'withdrawals',
        'Withdrawals & Net Cashflow',
        analytics.netCashflow !== 0
          ? formatJournalPnl(analytics.netCashflow, false, currency)
          : formatJournalPnl(0, false, currency).replace(/^\+/, ''),
        `Withdrawn/Out: ${analytics.totalWithdrawals > 0 ? `-${formatJournalPnl(analytics.totalWithdrawals, true, currency).replace(/^[+-]/, '')}` : '$0'} (${analytics.withdrawalCount})${analytics.endingBalance !== null ? ` · Bal ${formatJournalPnl(analytics.endingBalance, true, currency).replace(/^\+/, '')}` : ''}`,
        analytics.netCashflow > 0 ? 'pos' : analytics.netCashflow < 0 ? 'neg' : '',
      ),
      buildAnalyticsStatCard(
        'ratios',
        'Sharpe / Sortino / SQN',
        `${analytics.sharpeRatio !== null ? analytics.sharpeRatio.toFixed(2) : '—'} / ${analytics.sortinoRatio !== null ? analytics.sortinoRatio.toFixed(2) : '—'}`,
        `Van Tharp SQN: ${analytics.sqn !== null ? analytics.sqn.toFixed(2) : '—'}`,
      ),
      buildAnalyticsStatCard(
        'streaks',
        'Streaks & Green Days',
        analytics.greenDayPct !== null ? `${analytics.greenDayPct.toFixed(0)}% Green Days` : '—',
        `Max Win Streak: ${analytics.maxWinStreak} · Max Loss Streak: ${analytics.maxLossStreak}${analytics.currentStreak.count > 0 ? ` · Now ${analytics.currentStreak.count}${analytics.currentStreak.type === 'win' ? 'W' : 'L'}` : ''}`,
      ),
      buildAnalyticsStatCard(
        'costs',
        showLots ? 'Volume & Trading Costs' : 'Trading Costs',
        showLots
          ? `${analytics.totalLots.toFixed(2)} Lots`
          : formatJournalPnl(analytics.totalCommission + analytics.totalSwap, false, currency),
        showLots
          ? `Avg ${analytics.avgLots !== null ? analytics.avgLots.toFixed(2) : '—'} lot · Comm ${formatJournalPnl(analytics.totalCommission, false, currency)} · Swap ${formatJournalPnl(analytics.totalSwap, false, currency)}`
          : `Comm ${formatJournalPnl(analytics.totalCommission, false, currency)} · Swap ${formatJournalPnl(analytics.totalSwap, false, currency)}`,
      ),
      buildAnalyticsStatCard(
        'review',
        'Discipline & Review',
        showRating
          ? analytics.avgRating !== null
            ? `${analytics.avgRating.toFixed(1)} ★`
            : '—'
          : analytics.journaledRatePct !== null
            ? `${analytics.journaledRatePct.toFixed(0)}% Journaled`
            : '—',
        showRating
          ? `Journaled: ${analytics.journaledRatePct !== null ? `${analytics.journaledRatePct.toFixed(0)}%` : '—'}${analytics.checklistAdherencePct !== null ? ` · Checklist ${analytics.checklistAdherencePct.toFixed(0)}%` : ''}`
          : analytics.checklistAdherencePct !== null
            ? `Checklist ${analytics.checklistAdherencePct.toFixed(0)}%`
            : `${analytics.totalEntries} total entries`,
      ),
    );

    ui.analyticsCards.innerHTML = '';
    ui.analyticsCards.append(...statCards, ...buildInsightCards(analytics, currency),
      ...reviewCards(scoped, analytics, currency, goals));

    renderEquityChart(analytics, currency);
    renderDailyPnlChart({
      chartEl: ui.dailyChart,
      subEl: ui.dailySub,
      analytics,
      currency,
      maxBars: 45,
    });
    renderCalendar(analytics, currency);
    renderLongShortSummary({ container: ui.longshortCard, analytics, currency });
    renderHourlyBreakdown({ container: ui.hourlyChart, analytics, currency });
    renderCashflowsCard(analytics, currency);

    pipUi.render(analytics);
    renderBreakdowns(analytics, currency, store.getActiveJournalId());
    renderedReports.set(analytics,stamp);
    dashboard.render(store.getActiveJournalId());
  }

  // ---------------- Import Modal ----------------
  function renderImportModalList(): void {
    ui.importModalList.innerHTML = '';
    if (importLoading) {
      const m = document.createElement('div');
      m.className = 'jp-chart-empty';
      m.textContent = 'Loading trades...';
      ui.importModalList.appendChild(m);
      return;
    }
    if (importError) {
      const m = document.createElement('div');
      m.className = 'jp-chart-empty error';
      m.textContent = importError;
      ui.importModalList.appendChild(m);
      return;
    }
    if (importCandidates.length === 0) {
      const m = document.createElement('div');
      m.className = 'jp-chart-empty';
      m.textContent =
        importTab === 'mt5'
          ? 'No MT5 trades found in this period.'
          : importTab === 'live_demo'
            ? 'No Live Demo trades found.'
            : 'No Candle Replay trades found.';
      ui.importModalList.appendChild(m);
      return;
    }

    const existing = new Map<string, JournalEntry>();
    for (const entry of store.getEntries()) {
      if (!existing.has(entry.source_trade_id)) existing.set(entry.source_trade_id, entry);
    }
    const candidates = importCandidates;
    const zone = getDisplayTimeZone();
    ui.importModalList.scrollTop = 0;
    appendPagedRows(ui.importModalList, 'Import trades', candidates.length, index => {
      const c = candidates[index];
      const already = existing.get(c.sourceTradeId);
      const row = document.createElement('div');
      row.className = 'jp-import-row';

      const colMain = document.createElement('div');
      colMain.className = 'jp-import-row-main';
      const sym = document.createElement('strong');
      sym.textContent = c.symbol;
      const side = document.createElement('span');
      side.className = `journal-side-chip is-${c.side.toLowerCase()}`;
      side.textContent = c.side;
      const lots = document.createElement('span');
      lots.className = 'jp-import-meta';
      lots.textContent = `${formatJournalLots(c.lots)} lot · Entry ${formatJournalPrice(c.entryPrice, c.digits, c.symbol)}${c.exitPrice !== null ? ` → ${formatJournalPrice(c.exitPrice, c.digits, c.symbol)}` : ''}`;
      colMain.append(sym, side, lots);

      const colMeta = document.createElement('div');
      colMeta.className = 'jp-import-row-sub';
      colMeta.textContent = `${formatJournalDateTime(c.tradedAt, zone)} · ${c.reason}${c.comment ? ` · ${c.comment}` : ''}`;

      const left = document.createElement('div');
      left.className = 'jp-import-row-left';
      left.append(colMain, colMeta);

      const right = document.createElement('div');
      right.className = 'jp-import-row-right';
      const pnl = document.createElement('span');
      pnl.className = `journal-item-pnl ${(c.pnl ?? 0) > 0 ? 'pos' : (c.pnl ?? 0) < 0 ? 'neg' : ''}`;
      pnl.textContent = formatJournalPnl(c.pnl);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `notes-action-btn ${already ? '' : 'primary'}`;
      btn.textContent = already ? 'Open Entry' : 'Import';
      btn.addEventListener('click', () => {
        if (already) {
          closeImportModal();
          setView('journal');
          void selectEntry(already.id);
          return;
        }
        void importCandidate(c).catch(reportSaveFailure);
      });

      right.append(pnl, btn);
      row.append(left, right);
      return row;
    });
  }

  let importRevision = 0;
  async function refreshImportModal(): Promise<void> {
    const revision = ++importRevision;
    importError = '';
    if (importTab === 'live_demo' || importTab === 'replay') {
      importLoading = false;
      const symFilter = ui.importSym.value.trim().toUpperCase();
      const raw = loadSimImportCandidates(importTab);
      importCandidates = symFilter ? raw.filter((c) => c.symbol.toUpperCase().includes(symFilter)) : raw;
      renderImportModalList();
      return;
    }

    importLoading = true;
    renderImportModalList();
    try {
      const days = Number(ui.importDays.value || 30);
      const symFilter = ui.importSym.value.trim() || '*';
      const status = liveStatus;
      if (!status?.connected) throw new Error('Connect a journal MT5 terminal first.');
      const candidates = await fetchMt5ImportCandidates(days, symFilter, status);
      if (revision !== importRevision) return;
      if (status.journal_terminal !== liveStatus?.journal_terminal || deriveMt5AccountKey(status) !== deriveMt5AccountKey(liveStatus)) {
        throw new Error('MT5 account changed. Refresh the trade list.');
      }
      importCandidates = candidates;
    } catch (err: any) {
      if (revision !== importRevision) return;
      importCandidates = [];
      importError = err?.message || 'Connect MT5 to load live or historical broker trades.';
    } finally {
      if (revision === importRevision) {
        importLoading = false;
        renderImportModalList();
      }
    }
  }

  function openImportModal(): void {
    ui.importModal.classList.remove('hidden');
    void refreshImportModal();
  }

  function closeImportModal(): void {
    importRevision++;
    importCandidates = [];
    ui.importModalList.replaceChildren();
    ui.importModal.classList.add('hidden');
  }

  async function importCandidate(c: ImportableTradeCandidate): Promise<void> {
    const jid = store.getActiveJournalId();
    if (isDirty && hasActiveContent()) {
      if (!await saveActiveEntry()) return;
    }
    if (jid !== store.getActiveJournalId() || (c.source === 'mt5' && !liveStatus?.connected)) return;
    const { accountKey, currency } = getEffectiveAccountState();
    const version=editVersion;
    const importPayload = candidateToJournalPayload(c, {
      accountKey: c.source === 'mt5' ? accountKey : '',
      accountCurrency: currency,
    });
    if (!(store.getSettings().hidden_builtin_fields ?? []).includes('setup')) {
      importPayload.setup = getNextSetupNumber(store.getEntries());
    }
    const saved = await store.saveEntry(importPayload);
    if (jid!==store.getActiveJournalId() || version!==editVersion) return;
    closeImportModal();
    setView('journal');
    store.setUiPrefs({ activeEntryId: saved.id });
    loadEntryIntoWorkspace(saved);
    showAppToast(`Imported ${c.symbol} ${c.side}`, 'success', 1500);
  }

  // ---------------- Rich Editor & Event Wiring ----------------
  const richEditor: RichNoteEditorHandle = attachRichNoteEditor({
    editor: ui.editor,
    toolbar: ui.toolbar,
    colorBtn: ui.colorBtn,
    colorBar: ui.colorBar,
    colorPop: ui.colorPop,
    snapshotBtn: ui.snapshotBtn,
    getTitle: () => ui.titleInput.value.trim() || ui.symbolInput.value.trim() || 'Trade Journal',
    isActive: () => currentView === 'journal',
    onCaptureChartSnapshot: () => requestChartSnapshot(),
    uploadSnapshot: (dataUrl) => api.uploadJournalSnapshot(dataUrl),
    onSaveShortcut: () => {
      void saveActiveEntry({ explicit: true });
    },
    onContentChanged: (reason) => {
      markDirty();
      if ((reason === 'snapshot' || reason === 'todo') && (activeEntryId || hasActiveContent())) {
        void saveActiveEntry({ explicit: false });
      }
    },
  });

  ui.tabJournal.addEventListener('click', () => setView('journal'));
  ui.tabAnalytics.addEventListener('click', () => setView('analytics'));
  ui.newBtn.addEventListener('click', () => void startNewEntry());
  ui.importOpenBtn.addEventListener('click', openImportModal);
  ui.importModalClose.addEventListener('click', closeImportModal);
  ui.importModal.addEventListener('click', (ev) => {
    if (ev.target === ui.importModal) closeImportModal();
  });

  ui.syncNowBtn.addEventListener('click', () => {
    void refreshStatusAndAutoSync(true);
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

  document.addEventListener('pointerdown', (ev) => {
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
  });

  ui.equityModes.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-curve-mode]');
    if (!btn) return;
    const next = btn.dataset.curveMode as CurveMode;
    if (next === 'pnl' || next === 'balance' || next === 'twr' || next === 'floating') {
      curveMode = next;
      const { analytics, currency } = computeCurrentAnalytics();
      renderEquityChart(analytics, currency);
    }
  });

  ui.endPresentBtn.addEventListener('click', () => {
    const { accountKey, config } = getEffectiveAccountState();
    if (!accountKey) return;
    if (config?.end_mode === 'custom') {
      void store
        .saveAccountConfig(accountKey, { end_mode: 'present', end_date_ms: null }, true)
        .then(() => refreshStatusAndAutoSync(true));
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
        .then(() => refreshStatusAndAutoSync(true));
    }
  });

  ui.endDateInput.addEventListener('change', () => {
    const { accountKey } = getEffectiveAccountState();
    if (!accountKey || !ui.endDateInput.value) return;
    const endMs = endOfLocalDayMs(ui.endDateInput.value, getDisplayTimeZone());
    void store
      .saveAccountConfig(accountKey, { end_mode: 'custom', end_date_ms: endMs }, true)
      .then(() => refreshStatusAndAutoSync(true));
  });

  ui.setupStart.addEventListener('change', () => {
    const dateStr = ui.setupStart.value;
    if (!isValidIsoDayString(dateStr)) return;
    setupSelectedEntry = null;
    void loadSetupDayEntries(dateStr);
  });

  ui.setupDayRefreshBtn.addEventListener('click', () => {
    if (isValidIsoDayString(ui.setupStart.value)) {
      void loadSetupDayEntries(ui.setupStart.value);
    }
  });

  ui.setupPresentBtn.addEventListener('click', () => {
    setupEndMode = setupEndMode === 'present' ? 'custom' : 'present';
    ui.setupPresentBtn.classList.toggle('active', setupEndMode === 'present');
    ui.setupPresentBtn.textContent = setupEndMode === 'present' ? 'To: Present' : 'To: Custom';
    ui.setupEnd.classList.toggle('hidden', setupEndMode === 'present');
  });

  ui.setupConfirmBtn.addEventListener('click', () => {
    const { accountKey } = getEffectiveAccountState();
    if (!accountKey) return;
    const tz = getDisplayTimeZone();
    const startVal = ui.setupStart.value || toLocalDateInputValue(Date.now() - 30 * 86_400_000, tz);
    const startMs = startOfLocalDayMs(startVal, tz);
    const endMs =
      setupEndMode === 'custom' && ui.setupEnd.value ? endOfLocalDayMs(ui.setupEnd.value, tz) : null;
    skippedSetupAccounts.delete(`${store.getActiveJournalId()}::${accountKey}`);
    void store
      .saveAccountConfig(
        accountKey,
        {
          broker_name: liveStatus?.broker_name || 'MT5',
          account_login: liveStatus?.account_login ?? null,
          server: liveStatus?.server ?? '',
          account_currency: liveStatus?.account_currency || 'USD',
          account_balance: liveStatus?.account_balance ?? null,
          account_equity: liveStatus?.account_equity ?? null,
          start_date_ms: startMs,
          start_entry_id: setupSelectedEntry ? setupSelectedEntry.key : null,
          start_entry_time_ms: setupSelectedEntry ? setupSelectedEntry.timeMs : null,
          start_entry_label: setupSelectedEntry ? setupSelectedEntry.shortLabel : null,
          end_mode: setupEndMode,
          end_date_ms: endMs,
        },
        true,
      )
      .then(() => refreshStatusAndAutoSync(true));
  });

  ui.setupSkipBtn.addEventListener('click', () => {
    const { accountKey } = getEffectiveAccountState();
    if (accountKey) skippedSetupAccounts.add(`${store.getActiveJournalId()}::${accountKey}`);
    syncAccountBarUI();
  });

  ui.importModalTabs.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-import-tab]');
    if (!btn) return;
    importTab = (btn.dataset.importTab as ImportTab) || 'mt5';
    for (const t of ui.importModalTabs.querySelectorAll<HTMLButtonElement>('[data-import-tab]')) {
      t.classList.toggle('active', t.dataset.importTab === importTab);
    }
    ui.importDays.classList.toggle('hidden', importTab !== 'mt5');
    void refreshImportModal();
  });
  ui.importDays.addEventListener('change', () => void refreshImportModal());
  ui.importRefresh.addEventListener('click', () => void refreshImportModal());
  ui.importSym.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') void refreshImportModal();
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
  document.addEventListener('click', (ev) => {
    if (!ui.exportMenu.classList.contains('hidden')) {
      const target = ev.target as Node | null;
      if (target && !ui.exportMenu.contains(target) && !ui.exportBtn.contains(target)) {
        closeExportMenu();
      }
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !ui.exportMenu.classList.contains('hidden')) {
      closeExportMenu();
    }
  });
  const resolveExportScope = () => {
    const { config } = getEffectiveAccountState();
    const scoped = getScopedEntries();
    const scopedOps = getScopedBalanceOps();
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
    const parts = [
      `${res.tradeCount} trade${res.tradeCount === 1 ? '' : 's'}`,
      ...(res.cashflowCount > 0
        ? [`${res.cashflowCount} transaction${res.cashflowCount === 1 ? '' : 's'}`]
        : []),
    ];
    showAppToast(`Exported ${parts.join(' & ')} CSV`, 'success', 1800);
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
        `Exported ${parts.join(' & ')} Excel (.xlsx)${warnSuffix}`,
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
  ui.exportJsonBtn.addEventListener('click', () => {
    closeExportMenu();
    exportJournalAsJson(getScopedEntries(), getDisplayTimeZone());
    showAppToast('Exported Trade Journal JSON', 'success', 1400);
  });

  let searchTimer=0;
  ui.searchInput.addEventListener('input', () => {
    searchQuery = ui.searchInput.value;
    clearTimeout(searchTimer);
    searchTimer=window.setTimeout(renderEntriesSidebar,100);
  });
  ui.filterOutcome.addEventListener('change', () => {
    filterOutcome = (ui.filterOutcome.value as 'all' | JournalOutcome) || 'all';
    renderEntriesSidebar();
  });
  ui.filterSide.addEventListener('change', () => {
    filterSide = (ui.filterSide.value as 'all' | 'BUY' | 'SELL') || 'all';
    renderEntriesSidebar();
  });
  ui.filterSymbol.addEventListener('change', () => {
    filterSymbol = ui.filterSymbol.value || 'all';
    renderEntriesSidebar();
  });
  ui.sortSelect.addEventListener('change', () => {
    sortMode = (ui.sortSelect.value as SortMode) || 'traded_desc';
    renderEntriesSidebar();
  });
  ui.clearFiltersBtn.addEventListener('click', () => {
    searchQuery = '';
    filterOutcome = 'all';
    filterSide = 'all';
    filterSymbol = 'all';
    ui.searchInput.value = '';
    ui.filterOutcome.value = 'all';
    ui.filterSide.value = 'all';
    ui.filterSymbol.value = 'all';
    renderEntriesSidebar();
  });

  ui.sideBuyBtn.addEventListener('click', () => {
    activeSide = activeSide === 'BUY' ? '' : 'BUY';
    syncSideButtons();
    syncSetupValidityHint();
    maybeAutoUpdateRRAndPips({ forceRR: !rrManuallyEdited, forcePips: !pipsManuallyEdited });
    markDirty();
  });
  ui.sideSellBtn.addEventListener('click', () => {
    activeSide = activeSide === 'SELL' ? '' : 'SELL';
    syncSideButtons();
    syncSetupValidityHint();
    maybeAutoUpdateRRAndPips({ forceRR: !rrManuallyEdited, forcePips: !pipsManuallyEdited });
    markDirty();
  });

  ui.outcomePills.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-status]');
    if (!btn) return;
    activeStatus = (btn.dataset.status as JournalOutcome) || 'planned';
    outcomeManuallySelected = true;
    syncOutcomeButtons();
    markDirty();
  });

  ui.ratingStars.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-rating]');
    if (!btn) return;
    const next = Number(btn.dataset.rating || 0);
    activeRating = activeRating === next ? 0 : next;
    syncRatingStars();
    markDirty();
  });

  ui.calcRrBtn.addEventListener('click', () => {
    rrManuallyEdited = false;
    maybeAutoUpdateRRAndPips({ forceRR: true });
    if (!ui.rrInput.value.trim()) {
      showAppToast(
        'Enter BUY/SELL side, Entry, SL (on risk side of Entry), and Exit or TP to calculate R:R',
        'warn',
        2400,
      );
    }
    markDirty();
  });

  const metricsCardEl = document.querySelector<HTMLElement>('.jp-metrics-card');
  const builtinFieldsCtrl = metricsCardEl
    ? initBuiltinFieldsController({
        metricsCard: metricsCardEl,
        onSaveHidden: (hiddenIds) => {
          customFieldsWidget.refresh();
          void store.saveFieldSettings({ hidden_builtin_fields: hiddenIds });
        },
      })
    : null;

  function syncFieldSettingsUI(): void {
    const settings = store.getSettings();
    builtinFieldsCtrl?.setHiddenIds(
      settings.hidden_builtin_fields ?? [...DEFAULT_HIDDEN_BUILTIN_FIELDS],
    );
    customFieldsWidget.setFieldDefs(settings.custom_field_defs ?? []);
  }

  function syncSetupValidityHint(): void {
    if ((store.getSettings().hidden_builtin_fields ?? []).includes('setup')) {
      ui.setupInput.setCustomValidity('');
      return;
    }
    const parsed = parseSetupInput(ui.setupInput.value);
    if (!parsed.valid) {
      ui.setupInput.setCustomValidity('Setup must be a non-negative whole number (0, 1, 2, ...).');
      return;
    }
    const targetId = activeEntryId || draftId;
    const { openTimeMs, closeTimeMs } = getEditorOpenCloseMs();
    const plan = planSetupCascade(
      store.getEntries(),
      {
        id: targetId,
        symbol: ui.symbolInput.value.trim(),
        side: activeSide,
        open_time: openTimeMs,
        close_time: closeTimeMs,
        traded_at: closeTimeMs ?? openTimeMs ?? Date.now(),
        source_trade_id: activeSourceTradeId,
      },
      parsed.value,
    );
    ui.setupInput.setCustomValidity(plan.ok ? '' : plan.message);
  }

  function enableSetupAndNotify(restoreAll = false): void {
    const activate = async () => {
      if (isDirty && hasActiveContent()) {
        await saveActiveEntry();
      }
      if (restoreAll) {
        await store.saveFieldSettings({ hidden_builtin_fields: ['setup'] });
      }
      const count = await store.enableSetupField();
      customFieldsWidget.refresh();
      syncFieldSettingsUI();
      const active = activeEntryId ? store.getEntry(activeEntryId) : null;
      if (active && !isDirty) {
        ui.setupInput.value = active.setup !== null && active.setup !== undefined ? String(active.setup) : '';
      } else if (!activeEntryId && !ui.setupInput.value.trim()) {
        ui.setupInput.value = String(getNextSetupNumber(store.getEntries()));
      }
      showAppToast(
        count > 0
          ? `Setup enabled · auto-numbered ${count} ${count === 1 ? 'entry' : 'entries'}`
          : 'Setup field enabled',
        'success',
        1800,
      );
    };
    void activate().catch(reportSaveFailure);
  }

  const customFieldsWidget = createCustomFieldsWidget(ui.customFieldsWrap, {
    onChange: markDirty,
    onCardVisibility: (key, page, panel) => setFieldCardVisibility(store.getActiveJournalId(), key, page, panel),
    onSaveDefs: (defs) => {
      void store.saveFieldSettings({ custom_field_defs: defs });
    },
    getHiddenBuiltins: () => builtinFieldsCtrl?.getHiddenInfos() ?? [],
    onRestoreBuiltin: (id) => {
      if (id === 'setup') {
        enableSetupAndNotify();
        return;
      }
      builtinFieldsCtrl?.showField(id);
    },
    onRestoreAllBuiltins: () => {
      const setupHidden = (store.getSettings().hidden_builtin_fields ?? []).includes('setup');
      if (setupHidden) {
        enableSetupAndNotify(true);
        return;
      }
      builtinFieldsCtrl?.showAll();
    },
  });

  const dirtyFields: HTMLElement[] = [
    ui.titleInput,
    ui.symbolInput,
    ui.tfInput,
    ui.setupInput,
    ui.openTimeInput,
    ui.closeTimeInput,
    ui.sessionInput,
    ui.lotsInput,
    ui.pipsInput,
    ui.entryInput,
    ui.exitInput,
    ui.slInput,
    ui.tpInput,
    ui.pnlInput,
    ui.rrInput,
    ui.emotionInput,
    ui.tagsInput,
  ];
  for (const field of dirtyFields) {
    const evt = field.tagName === 'SELECT' ? 'change' : 'input';
    field.addEventListener(evt, () => {
      if (field === ui.rrInput) {
        rrManuallyEdited = ui.rrInput.value.trim().length > 0;
      } else if (field === ui.pipsInput) {
        pipsManuallyEdited = ui.pipsInput.value.trim().length > 0;
      } else if (field === ui.slInput) {
        rrManuallyEdited = false;
        maybeAutoUpdateRRAndPips({ forceRR: true });
      } else if (field === ui.setupInput) {
        syncSetupValidityHint();
      } else if (field === ui.symbolInput) {
        const recent = store.getEntries().find(e => e.symbol === ui.symbolInput.value.trim());
        activeDigits = recent?.digits ?? null;
        activePipRule = recent?.pip_rule;
        pipsManuallyEdited = false;
        maybeAutoUpdateRRAndPips({ forcePips: true });
        syncSetupValidityHint();
      } else if (
        field === ui.entryInput ||
        field === ui.exitInput ||
        field === ui.tpInput
      ) {
        maybeAutoUpdateRRAndPips();
      } else if (field === ui.pnlInput && !outcomeManuallySelected) {
        const parsedPnl = parseOptionalNumber(ui.pnlInput.value);
        if (parsedPnl !== null) {
          activeStatus = inferOutcomeFromPnl(parsedPnl, false);
          syncOutcomeButtons();
        }
      }
      markDirty();
    });
  }

  ui.attachImgBtn.addEventListener('click', () => {
    ui.attachImgInput.click();
  });
  ui.attachImgInput.addEventListener('change', () => {
    const file = ui.attachImgInput.files?.[0];
    ui.attachImgInput.value = '';
    if (!file) return;
    void readImageFileAsSafeDataUrl(file).then((dataUrl) => {
      if (!dataUrl) {
        showAppToast('Could not read image file', 'warn');
        return;
      }
      return richEditor
        .insertImageDataUrl(dataUrl, {
          symbol: ui.symbolInput.value.trim() || 'Screenshot',
          timeframe: ui.tfInput.value.trim(),
          capturedAt: Date.now(),
        })
        .then((inserted) => {
          if (inserted) {
            showAppToast('Image attached to journal entry', 'success', 1300);
          }
        });
    });
  });

  ui.duplicateBtn.addEventListener('click', () => void duplicateActiveEntry().catch(reportSaveFailure));
  ui.saveBtn.addEventListener('click', () => void saveActiveEntry({ explicit: true }));
  ui.deleteBtn.addEventListener('click', requestDeleteEntry);
  ui.deleteConfirmYes.addEventListener('click', () => {
    if (pendingDeleteId) void executeDeleteEntry(pendingDeleteId);
  });
  ui.deleteConfirmNo.addEventListener('click', hideDeleteConfirm);

  ui.calPrev.addEventListener('click', () => {
    calMonth -= 1;
    if (calMonth < 0) {
      calMonth = 11;
      calYear -= 1;
    }
    selectedDateKey = null;
    const { analytics, currency } = computeCurrentAnalytics();
    renderCalendar(analytics, currency);
  });
  ui.calNext.addEventListener('click', () => {
    calMonth += 1;
    if (calMonth > 11) {
      calMonth = 0;
      calYear += 1;
    }
    selectedDateKey = null;
    const { analytics, currency } = computeCurrentAnalytics();
    renderCalendar(analytics, currency);
  });
  ui.calToday.addEventListener('click', () => {
    const tz = getDisplayTimeZone();
    const nowMs = Date.now();
    const parts = getZonedDateParts(nowMs, tz);
    calYear = parts.year;
    calMonth = parts.month - 1;
    selectedDateKey = toLocalDateKey(nowMs, tz);
    const { analytics, currency } = computeCurrentAnalytics();
    renderCalendar(analytics, currency);
  });

  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      void saveActiveEntry({ explicit: true });
    } else if (ev.key === 'Escape') {
      richEditor.closeColorPopover();
      hideDeleteConfirm();
      closeImportModal();
      setBarDayPickerOpen(false);
      bookControls.closeInline();
      ui.exportMenu.classList.add('hidden');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && isDirty && hasActiveContent()) {
      void saveActiveEntry({ explicit: false, keepalive: true });
    } else if (document.visibilityState === 'visible') {
      void store.loadJournalsFromServer().then(() => {
        bookControls.sync();
        void store.syncFromServer();
        void store.loadSettingsFromServer();
        void refreshStatusAndAutoSync(false);
      });
    }
  });
  window.addEventListener('pagehide', () => {
    if (isDirty && hasActiveContent()) {
      void saveActiveEntry({ explicit: false, keepalive: true });
    }
  });

  const statusPollTimer = window.setInterval(() => {
    if (document.visibilityState !== 'hidden') {
      void refreshStatusAndAutoSync(false);
    }
  }, 10_000);
  window.addEventListener('beforeunload', () => window.clearInterval(statusPollTimer));

  const bookControls = initJournalBookControls({
    store,
    select: ui.journalSelect,
    newBtn: ui.journalNewBtn,
    renameBtn: ui.journalRenameBtn,
    deleteBtn: ui.journalDeleteBtn,
    inlineBar: ui.journalInline,
    nameInput: ui.journalNameInput,
    confirmText: ui.journalConfirmText,
    confirmBtn: ui.journalConfirmBtn,
    cancelBtn: ui.journalCancelBtn,
    beforeSwitchOrMutate: async () => {
      if (isDirty && hasActiveContent()) {
        if (!await saveActiveEntry()) throw Error('Save your latest changes before switching.');
      }
    },
    onAfterJournalChange: () => {
      setBarDayPickerOpen(false);
      closeImportModal();
      hideDeleteConfirm();
      searchQuery = '';
      ui.searchInput.value = '';
      filterOutcome = 'all';
      ui.filterOutcome.value = 'all';
      filterSide = 'all';
      ui.filterSide.value = 'all';
      filterSymbol = 'all';
      selectedDateKey = null;
      activeEntryId = store.getUiPrefs().activeEntryId;
      isDirty = false;
      const scoped = getScopedEntries(true);
      const current = activeEntryId
        ? scoped.find((e) => e.id === activeEntryId) ?? scoped[0] ?? null
        : scoped[0] ?? null;
      syncAccountBarUI();
      loadEntryIntoWorkspace(current);
      if (currentView === 'analytics') {
        renderAnalyticsView();
      }
      void refreshStatusAndAutoSync(false);
    },
    onNotify: (msg, tone) => showAppToast(msg, tone ?? 'success', 1800),
  });

  // ---------------- Store Sync ----------------
  store.subscribe((_entries, reason) => {
    if (reason === 'sync_status') {
      syncAccountBarUI();
      return;
    }
    bookControls.sync();
    syncAccountBarUI();
    syncFieldSettingsUI();
    if (reason === 'journals' && editorJournal===store.getActiveJournalId()) {
      // Registry refreshes and renames must not replace the in-progress editor.
      renderEntriesSidebar();
      if (currentView==='analytics')renderAnalyticsView();
    } else if (editorJournal!==store.getActiveJournalId()) {
      const scoped = getScopedEntries(true);
      activeEntryId = store.getUiPrefs().activeEntryId;
      isDirty = false;
      const current = activeEntryId
        ? scoped.find((e) => e.id === activeEntryId) ?? scoped[0] ?? null
        : scoped[0] ?? null;
      loadEntryIntoWorkspace(current);
      customFieldsWidget.setKnownKeys(knownFieldKeys());
      if (currentView === 'analytics') {
        renderAnalyticsView();
      }
    } else if (reason === 'sync' || reason === 'external' || reason === 'mt5_sync') {
      const scoped = getScopedEntries(true);
      if (!isDirty && !newEntryRequested) {
        const current = activeEntryId
          ? scoped.find((e) => e.id === activeEntryId) ?? scoped[0] ?? null
          : scoped[0] ?? null;
        if (current !== editorRecord || (!current && activeEntryId)) {
          if (
            reason === 'mt5_sync' &&
            current &&
            editorRecord &&
            current.id === editorRecord.id &&
            current.id === activeEntryId &&
            current.source === 'mt5'
          ) {
            patchBrokerFieldsInPlace(current);
          } else if (isEditorFocused()) {
            pendingWorkspaceReload = true;
            renderEntriesSidebar();
          } else {
            loadEntryIntoWorkspace(current);
          }
        } else {
          renderEntriesSidebar();
        }
      } else {
        renderEntriesSidebar();
      }
      customFieldsWidget.setKnownKeys(knownFieldKeys());
      if (currentView === 'analytics') {
        renderAnalyticsView();
      }
    } else if (reason === 'settings') {
      if (!pipsManuallyEdited) {
        const next = computeTradePips({
          symbol: ui.symbolInput.value, side: activeSide,
          entry_price: parseOptionalNumber(ui.entryInput.value), exit_price: parseOptionalNumber(ui.exitInput.value),
          pip_rule: activePipRule, overrides: store.getSettings().pip_overrides,
        });
        if (document.activeElement !== ui.pipsInput) ui.pipsInput.value = next == null ? '' : String(next);
        lastAutoPips = next;
      }
      refreshDynamicPlaceholders();
      renderEntriesSidebar();
      if (currentView === 'analytics') {
        renderAnalyticsView();
      }
    } else {
      customFieldsWidget.setKnownKeys(knownFieldKeys());
      renderEntriesSidebar();
      syncStatusUI();
    }
  });

  syncAccountBarUI();
  initJournalAI(store, () => activeEntryId ? store.getEntry(activeEntryId) : null, () => {
    const { scoped, analytics, currency } = computeCurrentAnalytics(false);
    return journalContext(store, scoped, analytics, currency, getDisplayTimeZone());
  });
  const initialScoped = getScopedEntries(true);
  const initialEntry = activeEntryId
    ? initialScoped.find((e) => e.id === activeEntryId) ?? initialScoped[0] ?? null
    : initialScoped[0] ?? null;
  loadEntryIntoWorkspace(initialEntry);
  if (initialRequestedView === 'analytics') {
    setView('analytics');
  }
  void store.loadJournalsFromServer().then(() => {
    bookControls.sync();
    void store.syncFromServer();
    return store.loadSettingsFromServer();
  }).then(() => {
    syncAccountBarUI();
    syncFieldSettingsUI();
    void refreshStatusAndAutoSync(false);
  });
}

bootstrapJournalPage();
