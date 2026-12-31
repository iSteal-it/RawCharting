import {
  type JournalCustomFieldDef,
  type JournalCustomFieldType,
  type JournalEntry,
  type JournalOutcome,
  type JournalSide,
} from './api';
import {
  computeJournalPricePlaceholders,
  parseOptionalNumber,
  sanitizeCustomFieldDefs,
  sanitizeJournalCustomFields,
  type JournalStore,
} from './journalStore';
import { pipRule, type PipOverrides } from './journalPips';

export function findRecentPriceForSymbol(
  entries: ReadonlyArray<Pick<JournalEntry, 'symbol' | 'entry_price' | 'exit_price'>>,
  symbol: string,
): number | null {
  const norm = symbol.trim();
  if (!norm) return null;
  for (const e of entries) {
    if (e.symbol !== norm) continue;
    if (typeof e.entry_price === 'number' && Number.isFinite(e.entry_price) && e.entry_price > 0) {
      return e.entry_price;
    }
    if (typeof e.exit_price === 'number' && Number.isFinite(e.exit_price) && e.exit_price > 0) {
      return e.exit_price;
    }
  }
  return null;
}

export function applyDynamicPricePlaceholders(opts: {
  overrides?: PipOverrides;
  ruleHint?: string;
  symbol: string;
  side: JournalSide;
  digits: number | null;
  entries: ReadonlyArray<Pick<JournalEntry, 'symbol' | 'entry_price' | 'exit_price'>>;
  entryInput: HTMLInputElement;
  exitInput: HTMLInputElement;
  slInput: HTMLInputElement;
  tpInput: HTMLInputElement;
  pipsInput: HTMLInputElement;
  rrInput: HTMLInputElement;
}): void {
  const entryVal = parseOptionalNumber(opts.entryInput.value);
  const exitVal = parseOptionalNumber(opts.exitInput.value);
  const slVal = parseOptionalNumber(opts.slInput.value);
  const recentSymbolPrice = findRecentPriceForSymbol(opts.entries, opts.symbol);

  const rule = pipRule(opts.symbol, opts.overrides, opts.ruleHint);
  const hints = computeJournalPricePlaceholders({
    pipSize: rule?.size,
    symbol: opts.symbol,
    side: opts.side,
    digits: opts.digits,
    entryPrice: entryVal,
    exitPrice: exitVal,
    recentSymbolPrice,
  });

  opts.entryInput.placeholder = hints.entry;
  opts.exitInput.placeholder = hints.exit;
  opts.slInput.placeholder = hints.sl;
  opts.tpInput.placeholder = hints.tp;

  const slPastEntry =
    entryVal !== null &&
    slVal !== null &&
    ((opts.side === 'BUY' && slVal >= entryVal) || (opts.side === 'SELL' && slVal <= entryVal));

  opts.rrInput.placeholder = slPastEntry ? 'BE/trailed' : hints.rr;
  opts.slInput.title = `Stop Loss (e.g. ${hints.sl}) — edit anytime if you moved SL during the trade to recalculate R:R`;
  opts.tpInput.title = `Take Profit (e.g. ${hints.tp})`;
  opts.pipsInput.placeholder = rule ? 'Auto' : '—';
  opts.pipsInput.title = rule ? `${rule.group} · 1 journal pip = ${rule.size}` : 'Set a size in Pip settings';
  opts.rrInput.title =
    'Realized R:R based on SL and Close (Exit) price (uses TP when trade has no Exit price)';
}

export interface BuiltinFieldInfo {
  id: string;
  label: string;
  hint?: string;
}

const PREBUILT_FIELD_TYPE_HINTS: Record<string, string> = {
  timeframe: 'Text',
  setup: '#',
  session: 'Dropdown',
  lots: '#',
  pips: '#',
  rr: '#',
  emotion: 'Dropdown',
  rating: '1-5 ★',
  tags: 'Tags',
};

export interface BuiltinFieldsController {
  setHiddenIds(ids: ReadonlyArray<string>): void;
  getHiddenInfos(): BuiltinFieldInfo[];
  showField(id: string): void;
  showAll(): void;
}

/**
 * Attach subtle remove buttons (`×`) to all removable built-in `.jp-field[data-field-id]` controls
 * and manage per-journal visibility alongside empty row collapsing.
 */
export function initBuiltinFieldsController(opts: {
  metricsCard: HTMLElement;
  onSaveHidden: (hiddenIds: string[]) => void;
}): BuiltinFieldsController {
  const fieldEls = Array.from(
    opts.metricsCard.querySelectorAll<HTMLElement>('.jp-field[data-field-id]'),
  );
  const catalog: BuiltinFieldInfo[] = [];
  let hiddenSet = new Set<string>();

  function syncDom(): void {
    for (const el of fieldEls) {
      const id = (el.dataset.fieldId || '').trim().toLowerCase();
      el.classList.toggle('hidden', hiddenSet.has(id));
    }
    const rows = opts.metricsCard.querySelectorAll<HTMLElement>('.jp-metrics-row');
    for (const row of rows) {
      const visibleChildren = Array.from(row.children).some(
        (child) => child instanceof HTMLElement && !child.classList.contains('hidden'),
      );
      row.classList.toggle('hidden', !visibleChildren);
    }
  }

  for (const el of fieldEls) {
    const id = (el.dataset.fieldId || '').trim().toLowerCase();
    if (!id) continue;
    const rawLabel = (el.dataset.fieldLabel || el.querySelector('span')?.textContent || id).trim();
    catalog.push({ id, label: rawLabel, hint: PREBUILT_FIELD_TYPE_HINTS[id] });

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'jp-field-remove-btn';
    rmBtn.textContent = '×';
    rmBtn.title = `Remove "${rawLabel}" field`;
    rmBtn.setAttribute('aria-label', `Remove ${rawLabel} field`);
    rmBtn.addEventListener('pointerdown', (ev) => {
      // Prevent parent <label> from focusing input or opening <select>
      ev.preventDefault();
      ev.stopPropagation();
    });
    rmBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      hiddenSet.add(id);
      syncDom();
      opts.onSaveHidden(Array.from(hiddenSet));
    });

    const rrRow = el.querySelector<HTMLElement>('.jp-rr-label-row');
    if (rrRow) {
      let actions = rrRow.querySelector<HTMLElement>('.jp-rr-label-actions');
      if (!actions) {
        const calcBtn = rrRow.querySelector('#jp-calc-rr-btn');
        actions = document.createElement('span');
        actions.className = 'jp-rr-label-actions';
        if (calcBtn) {
          rrRow.appendChild(actions);
          actions.appendChild(calcBtn);
        } else {
          rrRow.appendChild(actions);
        }
      }
      actions.appendChild(rmBtn);
    } else {
      const headerSpan = el.querySelector<HTMLElement>(':scope > span');
      if (headerSpan) {
        headerSpan.classList.add('jp-field-head-row');
        headerSpan.appendChild(rmBtn);
      }
    }
  }

  return {
    setHiddenIds(ids) {
      hiddenSet = new Set(ids.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
      syncDom();
    },
    getHiddenInfos() {
      return catalog.filter((info) => hiddenSet.has(info.id));
    },
    showField(id) {
      const clean = id.trim().toLowerCase();
      if (!hiddenSet.delete(clean)) return;
      syncDom();
      opts.onSaveHidden(Array.from(hiddenSet));
    },
    showAll() {
      if (hiddenSet.size === 0) return;
      hiddenSet.clear();
      syncDom();
      opts.onSaveHidden([]);
    },
  };
}

export interface CustomFieldsWidget {
  setFields(fields?: Record<string, string>): void;
  getFields(): Record<string, string>;
  setKnownKeys(keys: ReadonlyArray<string>): void;
  setFieldDefs(defs: ReadonlyArray<JournalCustomFieldDef>): void;
  refresh(): void;
}

const FIELD_TYPE_BADGE: Record<JournalCustomFieldType, string> = {
  text: '',
  number: '#',
  select: 'Dropdown',
  boolean: 'True/False',
  date: 'Date',
  rating: '1-5 ★',
};

function parseDropdownOptionsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\n]/)) {
    const clean = part.trim().slice(0, 80);
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(clean);
    if (out.length >= 50) break;
  }
  return out;
}

function findMatchingKey(fields: Record<string, string>, key: string): string | null {
  if (Object.prototype.hasOwnProperty.call(fields, key)) return key;
  const low = key.toLowerCase();
  for (const k of Object.keys(fields)) {
    if (k.toLowerCase() === low) return k;
  }
  return null;
}

function filterNonEmptyCustomFields(fields: Record<string, string>): Record<string, string> {
  const sanitized = sanitizeJournalCustomFields(fields);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sanitized)) {
    if (String(v ?? '').trim().length > 0) {
      out[k] = v;
    }
  }
  return out;
}

const behaviorPresets = [
  { key: 'Plan adherence', options: ['Followed plan', 'Partial', 'Off plan', 'No plan'] },
  { key: 'Primary mistake', options: ['None', 'Chased entry', 'Entered early', 'Oversized', 'Moved stop', 'Exited early', 'Revenge trade', 'Other'] },
  { key: 'Market condition', options: ['Trending', 'Ranging', 'Breakout', 'Choppy', 'News driven'] },
  { key: 'Entry trigger', options: ['Breakout', 'Retest', 'Pullback', 'Reversal', 'Momentum', 'Other'] },
];

export function createCustomFieldsWidget(
  container: HTMLElement,
  opts: {
    compact?: boolean;
    onChange: () => void;
    onCardVisibility: (key: string, page: boolean, panel: boolean) => void;
    onSaveDefs?: (defs: JournalCustomFieldDef[]) => void;
    getHiddenBuiltins?: () => BuiltinFieldInfo[];
    onRestoreBuiltin?: (id: string) => void;
    onRestoreAllBuiltins?: () => void;
  },
): CustomFieldsWidget {
  let currentFields: Record<string, string> = {};
  let fieldDefs: JournalCustomFieldDef[] = [];
  let knownKeys: string[] = [];
  let lastDefsSig = '';
  let lastKnownKeysSig = '';
  let pendingRender = false;
  let blurRenderTimer: number | null = null;
  let adderOpen = false;
  let draftKey = '';
  let draftType: JournalCustomFieldType = 'text';
  let draftOptions = '';
  let showPage = true;
  let showPanel = true;
  let editingOptionsKey: string | null = null;
  let focusKeyAfterRender: string | null = null;

  container.classList.add(opts.compact ? 'journal-custom-section' : 'jp-custom-fields-section');

  function isFocusedInside(): boolean {
    return typeof document !== 'undefined' && container.contains(document.activeElement);
  }

  function requestRender(): void {
    if (isFocusedInside()) {
      pendingRender = true;
      return;
    }
    render();
  }

  container.addEventListener('focusout', () => {
    if (!pendingRender) return;
    if (blurRenderTimer !== null) window.clearTimeout(blurRenderTimer);
    blurRenderTimer = window.setTimeout(() => {
      blurRenderTimer = null;
      if (pendingRender && !isFocusedInside()) {
        render();
      }
    }, 0);
  });

  function setEntryFieldValue(key: string, value: string): void {
    const existing = findMatchingKey(currentFields, key);
    if (existing && existing !== key) {
      delete currentFields[existing];
    }
    const clean = value.slice(0, 240);
    if (clean.trim().length > 0) {
      currentFields[key] = clean;
    } else {
      delete currentFields[key];
    }
    opts.onChange();
  }

  function render(): void {
    pendingRender = false;
    lastDefsSig = JSON.stringify(fieldDefs);
    lastKnownKeysSig = JSON.stringify(knownKeys);
    container.innerHTML = '';

    // Merge journal schema defs first, then any ad-hoc keys already saved on this entry
    const displayDefs: Array<JournalCustomFieldDef & { inSchema: boolean }> = fieldDefs.map((d) => ({
      ...d,
      inSchema: true,
    }));
    const schemaLow = new Set(fieldDefs.map((d) => d.key.toLowerCase()));
    for (const [k, v] of Object.entries(currentFields)) {
      if (!schemaLow.has(k.toLowerCase()) && String(v ?? '').trim().length > 0) {
        displayDefs.push({ key: k, type: 'text', inSchema: false });
      }
    }

    const hiddenBuiltins = opts.getHiddenBuiltins?.() ?? [];
    const activeLower = new Set(displayDefs.map((d) => d.key.toLowerCase()));
    const legacySuggestions = knownKeys
      .filter((k) => !activeLower.has(k.toLowerCase()))
      .slice(0, 10);

    const header = document.createElement('div');
    header.className = 'jp-custom-fields-header';

    const title = document.createElement('span');
    title.className = 'jp-custom-fields-title';
    title.textContent =
      displayDefs.length > 0 ? `Custom Fields (${displayDefs.length})` : 'Custom Fields';
    header.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'jp-custom-fields-actions';

    const addToggleBtn = document.createElement('button');
    addToggleBtn.type = 'button';
    addToggleBtn.className = 'jp-calc-rr-btn';
    addToggleBtn.textContent = adderOpen ? 'Close' : '+ Add Field';
    addToggleBtn.title =
      'Add prebuilt system fields or create a custom Text, Number, Dropdown, True/False, Date, or Rating field';
    addToggleBtn.addEventListener('click', () => {
      adderOpen = !adderOpen;
      render();
      if (adderOpen) {
        container.querySelector<HTMLInputElement>('.jp-custom-adder-key')?.focus();
      }
    });
    actions.appendChild(addToggleBtn);
    header.appendChild(actions);
    container.appendChild(header);

    if (adderOpen) {
      const adder = document.createElement('div');
      adder.className = 'jp-custom-adder jp-custom-adder-col';

      if (hiddenBuiltins.length > 0) {
        const prebuiltSec = document.createElement('div');
        prebuiltSec.className = 'jp-prebuilt-section';

        const pbLabel = document.createElement('span');
        pbLabel.className = 'jp-custom-fields-title jp-prebuilt-label';
        pbLabel.textContent = 'Prebuilt System Fields (click to add):';
        prebuiltSec.appendChild(pbLabel);

        const pbRow = document.createElement('div');
        pbRow.className = 'jp-custom-quick-row';

        for (const hb of hiddenBuiltins) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'jp-custom-quick-chip jp-prebuilt-chip';
          chip.title = `Add prebuilt "${hb.label}" field`;

          const lblSpan = document.createElement('span');
          lblSpan.textContent = `+ ${hb.label}`;
          chip.appendChild(lblSpan);

          if (hb.hint) {
            const hintSpan = document.createElement('span');
            hintSpan.className = 'jp-prebuilt-chip-hint';
            hintSpan.textContent = hb.hint;
            chip.appendChild(hintSpan);
          }

          chip.addEventListener('click', () => {
            opts.onRestoreBuiltin?.(hb.id);
          });
          pbRow.appendChild(chip);
        }

        if (hiddenBuiltins.length > 1 && opts.onRestoreAllBuiltins) {
          const allBtn = document.createElement('button');
          allBtn.type = 'button';
          allBtn.className = 'jp-custom-quick-chip jp-restore-all-chip';
          allBtn.textContent = 'Add All Prebuilt';
          allBtn.addEventListener('click', () => {
            opts.onRestoreAllBuiltins?.();
          });
          pbRow.appendChild(allBtn);
        }

        prebuiltSec.appendChild(pbRow);
        adder.appendChild(prebuiltSec);
      }

      if (legacySuggestions.length > 0) {
        const pastSec = document.createElement('div');
        pastSec.className = 'jp-prebuilt-section';

        const pastLabel = document.createElement('span');
        pastLabel.className = 'jp-custom-fields-title jp-prebuilt-label';
        pastLabel.textContent = 'Previous Custom Fields:';
        pastSec.appendChild(pastLabel);

        const quickRow = document.createElement('div');
        quickRow.className = 'jp-custom-quick-row';
        for (const sk of legacySuggestions) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'jp-custom-quick-chip';
          chip.textContent = `+ ${sk}`;
          chip.title = `Add custom field "${sk}" to journal`;
          chip.addEventListener('click', () => {
            if (!fieldDefs.some((d) => d.key.toLowerCase() === sk.toLowerCase())) {
              fieldDefs = sanitizeCustomFieldDefs([...fieldDefs, { key: sk, type: 'text' }]);
              opts.onSaveDefs?.(fieldDefs);
            }
            focusKeyAfterRender = sk;
            render();
          });
          quickRow.appendChild(chip);
        }
        pastSec.appendChild(quickRow);
        adder.appendChild(pastSec);
      }

      const presets = behaviorPresets.filter(p => !activeLower.has(p.key.toLowerCase()));
      if (presets.length) {
        const section = document.createElement('div');
        section.className = 'jp-prebuilt-section';
        section.innerHTML = '<span class="jp-custom-fields-title jp-prebuilt-label">Behavior presets · Edit the options before adding</span>';
        const row = document.createElement('div');
        row.className = 'jp-custom-quick-row';
        for (const preset of presets) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'jp-custom-quick-chip';
          chip.textContent = preset.key;
          chip.title = preset.options.join(', ');
          chip.onclick = () => {
            draftKey = preset.key;
            draftType = 'select';
            draftOptions = preset.options.join(', ');
            render();
            container.querySelector<HTMLInputElement>('.jp-custom-adder-options')?.focus();
          };
          row.append(chip);
        }
        section.append(row);
        adder.append(section);
      }

      if (presets.length || hiddenBuiltins.length || legacySuggestions.length) {
        const createLbl = document.createElement('span');
        createLbl.className = 'jp-custom-fields-title jp-prebuilt-label jp-custom-adder-divider';
        createLbl.textContent = 'Create Custom Field:';
        adder.appendChild(createLbl);
      }

      const mainRow = document.createElement('div');
      mainRow.className = 'jp-custom-adder-row';

      const keyInput = document.createElement('input');
      keyInput.type = 'text';
      keyInput.className = 'jp-custom-adder-key';
      keyInput.placeholder = 'Field name (e.g. HTF Bias, Rules Followed)...';
      keyInput.maxLength = 64;
      keyInput.autocomplete = 'off';
      keyInput.value = draftKey;
      keyInput.addEventListener('input', () => {
        draftKey = keyInput.value;
      });

      const typeSelect = document.createElement('select');
      typeSelect.className = 'jp-custom-adder-type';
      typeSelect.setAttribute('aria-label', 'Field type');
      const typeChoices: Array<[JournalCustomFieldType, string]> = [
        ['text', 'Text'],
        ['number', 'Number'],
        ['select', 'Dropdown'],
        ['boolean', 'True / False'],
        ['date', 'Date'],
        ['rating', 'Rating (1-5 ★)'],
      ];
      for (const [val, label] of typeChoices) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        typeSelect.appendChild(opt);
      }
      typeSelect.value = draftType;

      const optionsRow = document.createElement('div');
      optionsRow.className = `jp-custom-adder-row${draftType === 'select' ? '' : ' hidden'}`;

      const optionsInput = document.createElement('input');
      optionsInput.type = 'text';
      optionsInput.className = 'jp-custom-adder-options';
      optionsInput.placeholder = 'Dropdown options comma-separated (e.g. A+, B, C or Bullish, Bearish)';
      optionsInput.maxLength = 400;
      optionsInput.autocomplete = 'off';
      optionsInput.value = draftOptions;
      optionsInput.addEventListener('input', () => {
        draftOptions = optionsInput.value;
      });
      optionsRow.appendChild(optionsInput);

      typeSelect.addEventListener('change', () => {
        draftType = (typeSelect.value as JournalCustomFieldType) || 'text';
        optionsRow.classList.toggle('hidden', draftType !== 'select');
        if (draftType === 'select') {
          optionsInput.focus();
        }
      });

      const visibility = document.createElement('div');
      visibility.className = 'jp-field-visibility';
      visibility.innerHTML = '<strong>Show breakdown card in</strong><label><input type="checkbox">Full analytics</label><label><input type="checkbox">Floating journal</label>';
      const [page, panel] = visibility.querySelectorAll('input');
      page.checked = showPage;
      panel.checked = showPanel;
      page.onchange = () => { showPage = page.checked; };
      panel.onchange = () => { showPanel = panel.checked; };

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'jp-calc-rr-btn jp-custom-adder-submit';
      confirmBtn.textContent = 'Add Field';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'jp-calc-rr-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        adderOpen = false;
        draftKey = '';
        draftOptions = '';
        draftType = 'text';
        showPage = showPanel = true;
        render();
      });

      const commitNewField = () => {
        const cleanKey = keyInput.value.trim().slice(0, 64);
        if (!cleanKey) {
          keyInput.focus();
          return;
        }
        const ftype = (typeSelect.value as JournalCustomFieldType) || 'text';
        const parsedOptions = ftype === 'select' ? parseDropdownOptionsInput(optionsInput.value) : undefined;
        if (ftype === 'select' && (!parsedOptions || parsedOptions.length === 0)) {
          optionsRow.classList.remove('hidden');
          optionsInput.focus();
          return;
        }

        const lower = cleanKey.toLowerCase();
        const existingIdx = fieldDefs.findIndex((d) => d.key.toLowerCase() === lower);
        const targetKey = existingIdx >= 0 ? fieldDefs[existingIdx].key : cleanKey;
        const nextDef: JournalCustomFieldDef =
          ftype === 'select'
            ? { key: targetKey, type: ftype, options: parsedOptions }
            : { key: targetKey, type: ftype };

        if (existingIdx >= 0) {
          fieldDefs = fieldDefs.map((d, i) => (i === existingIdx ? nextDef : d));
        } else {
          fieldDefs = sanitizeCustomFieldDefs([...fieldDefs, nextDef]);
        }
        opts.onCardVisibility(targetKey, showPage, showPanel);
        showPage = showPanel = true;
        opts.onSaveDefs?.(fieldDefs);

        adderOpen = false;
        draftKey = '';
        draftType = 'text';
        draftOptions = '';
        focusKeyAfterRender = targetKey;
        render();
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitNewField();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          adderOpen = false;
          render();
        }
      };

      keyInput.addEventListener('keydown', handleKeyDown);
      optionsInput.addEventListener('keydown', handleKeyDown);
      confirmBtn.addEventListener('click', commitNewField);

      mainRow.append(keyInput, typeSelect);
      visibility.append(cancelBtn, confirmBtn);
      adder.append(mainRow, optionsRow, visibility);
      container.appendChild(adder);
    }

    if (displayDefs.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'jp-custom-fields-grid';

      for (const def of displayDefs) {
        const k = def.key;
        const matchedKey = findMatchingKey(currentFields, k);
        const v = matchedKey ? currentFields[matchedKey] ?? '' : '';

        const card = document.createElement('div');
        card.className = 'jp-custom-field-card';

        const head = document.createElement('div');
        head.className = 'jp-custom-field-head';

        const leftHead = document.createElement('div');
        leftHead.className = 'jp-custom-field-label-wrap';

        const keyLbl = document.createElement('span');
        keyLbl.className = 'jp-custom-field-key';
        keyLbl.textContent = k;
        keyLbl.title = k;
        leftHead.appendChild(keyLbl);

        const typeBadge = FIELD_TYPE_BADGE[def.type];
        if (typeBadge) {
          const badge = document.createElement('span');
          badge.className = 'jp-custom-type-badge';
          badge.textContent = typeBadge;
          leftHead.appendChild(badge);
        }

        const rightBtns = document.createElement('div');
        rightBtns.className = 'jp-custom-field-btns';

        if (def.type === 'select' && def.inSchema) {
          const editOptBtn = document.createElement('button');
          editOptBtn.type = 'button';
          editOptBtn.className = 'jp-custom-field-edit';
          editOptBtn.textContent = '✎';
          editOptBtn.title = `Edit options for "${k}"`;
          editOptBtn.addEventListener('click', () => {
            editingOptionsKey = editingOptionsKey === k ? null : k;
            render();
          });
          rightBtns.appendChild(editOptBtn);
        }

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'jp-custom-field-remove';
        rmBtn.textContent = '×';
        rmBtn.title = def.inSchema ? `Remove "${k}" field from journal` : `Remove "${k}" from this entry`;
        rmBtn.addEventListener('click', () => {
          const hadVal = Boolean(matchedKey && currentFields[matchedKey]?.trim());
          if (matchedKey) {
            delete currentFields[matchedKey];
          }
          if (def.inSchema) {
            fieldDefs = fieldDefs.filter((d) => d.key.toLowerCase() !== k.toLowerCase());
            opts.onSaveDefs?.(fieldDefs);
          }
          if (hadVal) {
            opts.onChange();
          }
          if (editingOptionsKey === k) {
            editingOptionsKey = null;
          }
          render();
        });
        rightBtns.appendChild(rmBtn);

        head.append(leftHead, rightBtns);
        card.appendChild(head);

        if (def.type === 'select' && editingOptionsKey === k) {
          const optEditRow = document.createElement('div');
          optEditRow.className = 'jp-custom-opt-edit-row';
          const optInp = document.createElement('input');
          optInp.type = 'text';
          optInp.className = 'jp-custom-field-val';
          optInp.placeholder = 'Options comma-separated...';
          optInp.value = (def.options ?? []).join(', ');
          const saveOptBtn = document.createElement('button');
          saveOptBtn.type = 'button';
          saveOptBtn.className = 'jp-calc-rr-btn';
          saveOptBtn.textContent = 'Save';
          const commitOpts = () => {
            const nextOpts = parseDropdownOptionsInput(optInp.value);
            fieldDefs = fieldDefs.map((d) =>
              d.key.toLowerCase() === k.toLowerCase() ? { ...d, options: nextOpts } : d,
            );
            editingOptionsKey = null;
            opts.onSaveDefs?.(fieldDefs);
            render();
          };
          optInp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitOpts();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              editingOptionsKey = null;
              render();
            }
          });
          saveOptBtn.addEventListener('click', commitOpts);
          optEditRow.append(optInp, saveOptBtn);
          card.appendChild(optEditRow);
        }

        if (def.type === 'select') {
          const sel = document.createElement('select');
          sel.className = 'jp-custom-field-val';
          sel.dataset.customFieldKey = k;
          const emptyOpt = document.createElement('option');
          emptyOpt.value = '';
          emptyOpt.textContent = '—';
          sel.appendChild(emptyOpt);

          const optionValues = def.options ?? [];
          for (const optText of optionValues) {
            const optEl = document.createElement('option');
            optEl.value = optText;
            optEl.textContent = optText;
            sel.appendChild(optEl);
          }
          if (v && !optionValues.some((o) => o === v)) {
            const customOpt = document.createElement('option');
            customOpt.value = v;
            customOpt.textContent = v;
            sel.appendChild(customOpt);
          }
          sel.value = v;
          sel.addEventListener('change', () => {
            setEntryFieldValue(k, sel.value);
          });
          card.appendChild(sel);
        } else if (def.type === 'boolean') {
          const boolWrap = document.createElement('div');
          boolWrap.className = 'journal-side-toggle jp-cf-bool-toggle';
          boolWrap.setAttribute('role', 'group');
          boolWrap.setAttribute('aria-label', k);

          const norm = v.trim().toLowerCase();
          const trueBtn = document.createElement('button');
          trueBtn.type = 'button';
          trueBtn.className = `journal-side-btn jp-cf-bool-btn is-true${norm === 'true' ? ' active' : ''}`;
          trueBtn.textContent = 'True';

          const falseBtn = document.createElement('button');
          falseBtn.type = 'button';
          falseBtn.className = `journal-side-btn jp-cf-bool-btn is-false${norm === 'false' ? ' active' : ''}`;
          falseBtn.textContent = 'False';

          const syncBool = (nextVal: string) => {
            const n = nextVal.toLowerCase();
            trueBtn.classList.toggle('active', n === 'true');
            falseBtn.classList.toggle('active', n === 'false');
          };

          trueBtn.addEventListener('click', () => {
            const cur = (findMatchingKey(currentFields, k) ? currentFields[findMatchingKey(currentFields, k)!] : '').toLowerCase();
            const next = cur === 'true' ? '' : 'true';
            setEntryFieldValue(k, next);
            syncBool(next);
          });
          falseBtn.addEventListener('click', () => {
            const cur = (findMatchingKey(currentFields, k) ? currentFields[findMatchingKey(currentFields, k)!] : '').toLowerCase();
            const next = cur === 'false' ? '' : 'false';
            setEntryFieldValue(k, next);
            syncBool(next);
          });

          boolWrap.append(trueBtn, falseBtn);
          card.appendChild(boolWrap);
        } else if (def.type === 'rating') {
          const starsWrap = document.createElement('div');
          starsWrap.className = 'journal-rating-stars jp-cf-rating-stars';
          starsWrap.setAttribute('role', 'group');
          starsWrap.setAttribute('aria-label', k);

          let curNum = Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
          const syncStars = () => {
            for (const btn of starsWrap.querySelectorAll<HTMLButtonElement>('[data-cf-star]')) {
              const sVal = Number(btn.dataset.cfStar || 0);
              btn.classList.toggle('filled', sVal <= curNum);
              btn.setAttribute('aria-pressed', String(sVal <= curNum));
            }
          };

          for (let s = 1; s <= 5; s += 1) {
            const starBtn = document.createElement('button');
            starBtn.type = 'button';
            starBtn.className = 'journal-star-btn';
            starBtn.dataset.cfStar = String(s);
            starBtn.textContent = '★';
            starBtn.setAttribute('aria-label', `${s} star${s === 1 ? '' : 's'}`);
            starBtn.addEventListener('click', () => {
              curNum = curNum === s ? 0 : s;
              setEntryFieldValue(k, curNum > 0 ? String(curNum) : '');
              syncStars();
            });
            starsWrap.appendChild(starBtn);
          }
          syncStars();
          card.appendChild(starsWrap);
        } else {
          const valInput = document.createElement('input');
          valInput.type = def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text';
          if (def.type === 'number') valInput.step = 'any';
          valInput.className = 'jp-custom-field-val';
          valInput.value = v;
          valInput.placeholder = def.type === 'number' ? '0' : `Enter ${k}...`;
          valInput.maxLength = 240;
          valInput.autocomplete = 'off';
          valInput.dataset.customFieldKey = k;
          valInput.addEventListener('input', () => {
            setEntryFieldValue(k, valInput.value);
          });
          card.appendChild(valInput);
        }

        grid.appendChild(card);
      }

      container.appendChild(grid);
    }

    if (focusKeyAfterRender) {
      const targetKey = focusKeyAfterRender;
      focusKeyAfterRender = null;
      const inputs = container.querySelectorAll<HTMLElement>('[data-custom-field-key]');
      for (const inp of inputs) {
        if (inp.dataset.customFieldKey === targetKey) {
          inp.focus();
          break;
        }
      }
    }
  }

  return {
    setFields(fields) {
      currentFields = filterNonEmptyCustomFields(fields ?? {});
      adderOpen = false;
      editingOptionsKey = null;
      focusKeyAfterRender = null;
      render();
    },
    getFields() {
      return filterNonEmptyCustomFields(currentFields);
    },
    setKnownKeys(keys) {
      const nextKeys = Array.from(keys);
      const nextSig = JSON.stringify(nextKeys);
      if (nextSig === lastKnownKeysSig) return;
      knownKeys = nextKeys;
      lastKnownKeysSig = nextSig;
      if (!adderOpen) return;
      requestRender();
    },
    setFieldDefs(defs) {
      const nextDefs = sanitizeCustomFieldDefs(defs);
      const nextSig = JSON.stringify(nextDefs);
      if (nextSig === lastDefsSig) return;
      fieldDefs = nextDefs;
      lastDefsSig = nextSig;
      requestRender();
    },
    refresh() {
      render();
    },
  };
}

export interface JournalBookControlsHandle {
  sync: () => void;
  closeInline: () => void;
  isInlineOpen: () => boolean;
}

export function initJournalBookControls(opts: {
  store: JournalStore;
  select: HTMLSelectElement;
  newBtn: HTMLButtonElement;
  renameBtn: HTMLButtonElement;
  deleteBtn: HTMLButtonElement;
  inlineBar: HTMLElement;
  nameInput: HTMLInputElement;
  confirmText: HTMLElement;
  confirmBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
  beforeSwitchOrMutate?: () => Promise<void>;
  onAfterJournalChange?: () => void;
  onNotify?: (msg: string, tone?: 'success' | 'warn') => void;
}): JournalBookControlsHandle {
  type Mode = 'closed' | 'create' | 'rename' | 'delete';
  let mode: Mode = 'closed';
  let busy = false;
  let lastSelectSig = '';

  function renderInline(): void {
    const active = opts.store.getActiveJournal();
    const books = opts.store.getJournals();
    if (mode === 'closed') {
      opts.inlineBar.classList.add('hidden');
      opts.newBtn.classList.remove('active');
      opts.renameBtn.classList.remove('active');
      opts.deleteBtn.classList.remove('active');
      return;
    }

    opts.inlineBar.classList.remove('hidden');
    opts.newBtn.classList.toggle('active', mode === 'create');
    opts.renameBtn.classList.toggle('active', mode === 'rename');
    opts.deleteBtn.classList.toggle('active', mode === 'delete');
    opts.confirmBtn.disabled = busy;
    opts.cancelBtn.disabled = busy;

    if (mode === 'delete') {
      opts.nameInput.classList.add('hidden');
      opts.confirmText.classList.remove('hidden');
      const count = active?.entry_count ?? opts.store.getEntries().length;
      const name = active?.name || 'this journal';
      opts.confirmText.textContent = `Delete "${name}" (${count} ${count === 1 ? 'entry' : 'entries'})?`;
      opts.confirmBtn.textContent = busy ? 'Deleting…' : 'Delete';
      opts.confirmBtn.classList.remove('primary');
      opts.confirmBtn.classList.add('danger-solid');
    } else {
      opts.confirmText.classList.add('hidden');
      opts.nameInput.classList.remove('hidden');
      opts.nameInput.disabled = busy;
      opts.confirmBtn.classList.remove('danger-solid');
      opts.confirmBtn.classList.add('primary');
      if (mode === 'create') {
        opts.nameInput.placeholder = `Journal ${books.length + 1} (e.g. Challenge, Gold Scalps)...`;
        opts.confirmBtn.textContent = busy ? 'Creating…' : 'Create';
      } else {
        opts.nameInput.placeholder = 'Journal name...';
        opts.confirmBtn.textContent = busy ? 'Saving…' : 'Save';
      }
    }
  }

  function openMode(next: Exclude<Mode, 'closed'>): void {
    if (busy) return;
    if (mode === next) {
      mode = 'closed';
      renderInline();
      return;
    }
    const books = opts.store.getJournals();
    if (next === 'delete' && books.length <= 1) {
      opts.onNotify?.('Create another journal before deleting this one', 'warn');
      return;
    }
    mode = next;
    if (next === 'create') {
      opts.nameInput.value = '';
    } else if (next === 'rename') {
      opts.nameInput.value = opts.store.getActiveJournal()?.name || '';
    }
    renderInline();
    if (next !== 'delete') {
      window.setTimeout(() => {
        opts.nameInput.focus();
        if (next === 'rename') opts.nameInput.select();
      }, 0);
    }
  }

  function sync(): void {
    const books = opts.store.getJournals();
    const activeId = opts.store.getActiveJournalId();
    const options = books.map((book) => {
      const cnt =
        book.id === activeId
          ? opts.store.getEntries().length
          : typeof book.entry_count === 'number'
            ? book.entry_count
            : null;
      return { id: book.id, label: cnt !== null ? `${book.name} (${cnt})` : book.name };
    });
    const selectSig = JSON.stringify([activeId, options]);
    if (selectSig !== lastSelectSig) {
      lastSelectSig = selectSig;
      opts.select.innerHTML = '';
      for (const item of options) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label;
        opts.select.appendChild(opt);
      }
      if (books.some((b) => b.id === activeId)) {
        opts.select.value = activeId;
      }
    }
    opts.select.disabled = busy || books.length === 0;
    const canDelete = books.length > 1;
    opts.deleteBtn.disabled = busy || !canDelete;
    opts.deleteBtn.title = canDelete
      ? 'Delete current journal'
      : 'Create another journal before deleting this one';
    opts.renameBtn.disabled = busy || books.length === 0;
    opts.newBtn.disabled = busy;
    if (mode === 'delete' && !canDelete) {
      mode = 'closed';
    }
    renderInline();
  }

  async function submitInline(): Promise<void> {
    if (busy || mode === 'closed') return;
    const active = opts.store.getActiveJournal();
    const books = opts.store.getJournals();
    const currentMode = mode;
    const trimmed = opts.nameInput.value.trim();

    if (currentMode === 'rename' && !trimmed) {
      opts.nameInput.focus();
      return;
    }

    busy = true;
    sync();
    try {
      await opts.beforeSwitchOrMutate?.();
      if (currentMode === 'create') {
        const finalName = trimmed || `Journal ${books.length + 1}`;
        const created = await opts.store.createJournal(finalName, { switchTo: true });
        mode = 'closed';
        opts.onAfterJournalChange?.();
        opts.onNotify?.(`Created "${created.name}"`, 'success');
      } else if (currentMode === 'rename' && active) {
        const renamed = await opts.store.renameJournal(active.id, trimmed);
        mode = 'closed';
        opts.onNotify?.(`Renamed to "${renamed.name}"`, 'success');
      } else if (currentMode === 'delete' && active) {
        const deletedName = active.name;
        await opts.store.deleteJournal(active.id);
        mode = 'closed';
        opts.onAfterJournalChange?.();
        opts.onNotify?.(`Deleted "${deletedName}"`, 'success');
      }
    } catch (err: any) {
      opts.onNotify?.(err?.message || 'Could not update journal', 'warn');
    } finally {
      busy = false;
      sync();
    }
  }

  opts.select.addEventListener('change', () => {
    const nextId = opts.select.value;
    if (!nextId || nextId === opts.store.getActiveJournalId() || busy) return;
    busy = true;
    mode = 'closed';
    sync();
    void (async () => {
      try {
        await opts.beforeSwitchOrMutate?.();
        await opts.store.switchJournal(nextId);
        opts.onAfterJournalChange?.();
      } catch (err: any) {
        opts.onNotify?.(err?.message || 'Could not switch journal', 'warn');
      } finally {
        busy = false;
        sync();
      }
    })();
  });

  opts.newBtn.addEventListener('click', () => openMode('create'));
  opts.renameBtn.addEventListener('click', () => openMode('rename'));
  opts.deleteBtn.addEventListener('click', () => openMode('delete'));
  opts.cancelBtn.addEventListener('click', () => {
    if (busy) return;
    mode = 'closed';
    renderInline();
  });
  opts.confirmBtn.addEventListener('click', () => {
    void submitInline();
  });
  opts.nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void submitInline();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      mode = 'closed';
      renderInline();
    }
  });

  sync();

  return {
    sync,
    closeInline: () => {
      if (busy || mode === 'closed') return;
      mode = 'closed';
      renderInline();
    },
    isInlineOpen: () => mode !== 'closed',
  };
}
