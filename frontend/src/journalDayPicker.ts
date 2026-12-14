import { appendPagedRows } from './journalPager';
import { type JournalAccountConfig, type Mt5BalanceOpType } from './api';
import {
  formatJournalClockTime,
  formatJournalLots,
  formatJournalPnl,
  formatJournalPrice,
  type DayStartEntryOption,
} from './journalStore';

export type SelectedDayOption = DayStartEntryOption & { shortLabel: string };

function selectedOption(item: DayStartEntryOption, index: number, timeZone?: string): SelectedDayOption {
  const clock = formatJournalClockTime(item.timeMs, false, timeZone);
  const amount = item.entryKind === 'balance' && item.pnl !== null
    ? ' (' + formatJournalPnl(item.pnl, true, item.accountCurrency) + ')' : '';
  const name = item.entryKind === 'balance' ? item.title
    : [item.symbol, item.side].filter(Boolean).join(' ') || item.title || 'Trade';
  return { ...item, shortLabel: '#' + (index + 1) + ' · ' + clock + ' ' + name + amount };
}

export interface RenderDayStartPickerParams {
  container: HTMLElement;
  dateStr: string;
  options: DayStartEntryOption[];
  selectedEntryId: string | null;
  loading: boolean;
  error: string | null;
  compact?: boolean;
  timeZone?: string;
  onSelect: (option: SelectedDayOption | null) => void;
}

const CASH_OP_BADGE: Record<Mt5BalanceOpType, { text: string; cls: string }> = {
  DEPOSIT: { text: 'DEPOSIT', cls: 'is-deposit' },
  WITHDRAWAL: { text: 'WITHDRAW', cls: 'is-withdraw' },
  TRANSFER_IN: { text: 'TRANSFER IN', cls: 'is-transfer-in' },
  TRANSFER_OUT: { text: 'TRANSFER OUT', cls: 'is-transfer-out' },
  CREDIT: { text: 'CREDIT', cls: 'is-credit' },
  BONUS: { text: 'BONUS', cls: 'is-credit' },
  ADJUSTMENT: { text: 'ADJUST', cls: 'is-credit' },
};

/** Format button label summarizing the active starting-entry filter within the starting day. */
export function formatStartEntryTriggerLabel(
  config: JournalAccountConfig | null | undefined,
  compact = false,
  timeZone?: string,
): string {
  if (config?.start_entry_id) {
    let label = (config.start_entry_label || '').trim();
    if (
      label &&
      typeof config.start_entry_time_ms === 'number' &&
      Number.isFinite(config.start_entry_time_ms)
    ) {
      const liveClock = formatJournalClockTime(config.start_entry_time_ms, false, timeZone);
      label = label.replace(/^(#\d+\s*·\s*)\d{2}:\d{2}(\s+)/, `$1${liveClock}$2`);
    }
    if (label) {
      return compact ? `${label} ▾` : `Start Entry: ${label} ▾`;
    }
    return compact ? 'Entry: Selected ▾' : 'Start Entry: Selected ▾';
  }
  return compact ? 'Entry: All day ▾' : 'Start Entry: All day ▾';
}

/** Render a selectable chronological list of all trades and deposits/transfers/withdrawals on a chosen starting day. */
export function renderDayStartEntriesList(params: RenderDayStartPickerParams): void {
  const { container, dateStr, options, selectedEntryId, loading, error, compact, timeZone, onSelect } = params;
  container.replaceChildren();
  container.scrollTop = 0;

  if (!dateStr) {
    const empty = document.createElement('div');
    empty.className = 'journal-day-empty';
    empty.textContent = 'Select a starting day to view entries from that day.';
    container.appendChild(empty);
    return;
  }

  if (loading) {
    const loadingEl = document.createElement('div');
    loadingEl.className = 'journal-day-empty';
    loadingEl.textContent = `Loading entries on ${dateStr}…`;
    container.appendChild(loadingEl);
    return;
  }

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `journal-day-opt journal-day-opt-all${!selectedEntryId ? ' active' : ''}`;

  const allLeft = document.createElement('span');
  allLeft.className = 'journal-day-opt-main';
  const allTitle = document.createElement('strong');
  allTitle.textContent = 'Beginning of day (all entries from 00:00)';
  const allMeta = document.createElement('span');
  allMeta.className = 'journal-day-opt-meta';
  allMeta.textContent =
    options.length > 0
      ? `${options.length} ${options.length === 1 ? 'item' : 'items'}`
      : '';
  allLeft.append(allTitle);
  if (allMeta.textContent) allLeft.append(allMeta);
  allBtn.append(allLeft);

  if (!selectedEntryId) {
    const tick = document.createElement('span');
    tick.className = 'journal-day-opt-tick';
    tick.textContent = '✓';
    allBtn.appendChild(tick);
  }
  allBtn.addEventListener('click', () => onSelect(null));
  container.appendChild(allBtn);

  if (error) {
    const errEl = document.createElement('div');
    errEl.className = 'journal-day-warn';
    errEl.textContent = error;
    container.appendChild(errEl);
  }

  if (options.length === 0) {
    const noneEl = document.createElement('div');
    noneEl.className = 'journal-day-empty';
    noneEl.textContent = `No trades or cashflows on ${dateStr} — includes everything from 00:00.`;
    container.appendChild(noneEl);
    return;
  }

  const focus = selectedEntryId
    ? options.findIndex(opt => opt.key === selectedEntryId || opt.entryId === selectedEntryId) : 0;
  appendPagedRows(container, 'Starting entry', options.length, i => {
    const opt = options[i];
    const isSelected =
      Boolean(selectedEntryId) &&
      (selectedEntryId === opt.key || (Boolean(opt.entryId) && selectedEntryId === opt.entryId));

    const row = document.createElement('button');
    row.type = 'button';
    row.className = `journal-day-opt${opt.entryKind === 'balance' ? ' is-cashflow' : ''}${isSelected ? ' active' : ''}`;
    row.title = `Start from #${i + 1} (${formatJournalClockTime(opt.timeMs, true, timeZone)})`;

    const left = document.createElement('div');
    left.className = 'journal-day-opt-left';

    const idx = document.createElement('span');
    idx.className = 'journal-day-opt-idx';
    idx.textContent = `#${i + 1}`;

    const timeEl = document.createElement('span');
    timeEl.className = 'journal-day-opt-time';
    timeEl.textContent = formatJournalClockTime(opt.timeMs, !compact, timeZone);

    left.append(idx, timeEl);

    if (opt.entryKind === 'balance') {
      const meta = CASH_OP_BADGE[opt.balanceOpType || 'ADJUSTMENT'] ?? CASH_OP_BADGE.ADJUSTMENT;
      const cashBadge = document.createElement('span');
      cashBadge.className = `journal-cash-chip ${meta.cls}`;
      cashBadge.textContent = meta.text;
      left.appendChild(cashBadge);

      const desc =
        opt.comment && opt.comment.toLowerCase() !== opt.title.toLowerCase()
          ? opt.comment
          : opt.title;
      const descEl = document.createElement('strong');
      descEl.className = 'journal-day-opt-sym';
      descEl.textContent = desc;
      left.appendChild(descEl);
    } else {
      if (opt.side) {
        const sideBadge = document.createElement('span');
        sideBadge.className = `journal-side-chip is-${opt.side.toLowerCase()}`;
        sideBadge.textContent = opt.side;
        left.appendChild(sideBadge);
      }

      const symEl = document.createElement('strong');
      symEl.className = 'journal-day-opt-sym';
      symEl.textContent = opt.symbol || opt.title || 'Trade';
      left.appendChild(symEl);

      if (opt.lots !== null && Number.isFinite(opt.lots)) {
        const lotsEl = document.createElement('span');
        lotsEl.className = 'journal-day-opt-meta';
        lotsEl.textContent = `${formatJournalLots(opt.lots)}L`;
        left.appendChild(lotsEl);
      }

      if (!compact && opt.entryPrice !== null) {
        const pxEl = document.createElement('span');
        pxEl.className = 'journal-day-opt-meta';
        pxEl.textContent =
          opt.exitPrice !== null
            ? `${formatJournalPrice(opt.entryPrice, opt.digits, opt.symbol)} → ${formatJournalPrice(opt.exitPrice, opt.digits, opt.symbol)}`
            : `@ ${formatJournalPrice(opt.entryPrice, opt.digits, opt.symbol)}`;
        left.appendChild(pxEl);
      }

      const detailTxt = opt.comment || opt.reason;
      if (!compact && detailTxt) {
        const detEl = document.createElement('span');
        detEl.className = 'journal-day-opt-meta';
        detEl.textContent = detailTxt;
        left.appendChild(detEl);
      }
    }

    const right = document.createElement('div');
    right.className = 'journal-day-opt-right';

    const pnlEl = document.createElement('span');
    if (opt.status === 'open' && opt.entryKind === 'trade') {
      pnlEl.className = 'journal-day-opt-pnl is-open';
      pnlEl.textContent =
        opt.pnl !== null
          ? `OPEN (${formatJournalPnl(opt.pnl, true, opt.accountCurrency)})`
          : 'OPEN';
    } else if (opt.pnl !== null) {
      pnlEl.className = `journal-day-opt-pnl ${opt.pnl > 0 ? 'pos' : opt.pnl < 0 ? 'neg' : ''}`;
      pnlEl.textContent = formatJournalPnl(opt.pnl, true, opt.accountCurrency);
    } else {
      pnlEl.className = 'journal-day-opt-pnl';
      pnlEl.textContent = opt.status.toUpperCase();
    }

    right.appendChild(pnlEl);
    if (isSelected) {
      const tick = document.createElement('span');
      tick.className = 'journal-day-opt-tick';
      tick.textContent = '✓';
      right.appendChild(tick);
    }
    row.append(left, right);
    row.addEventListener('click', () => onSelect(selectedOption(opt, i, timeZone)));
    return row;
  }, focus);
}
