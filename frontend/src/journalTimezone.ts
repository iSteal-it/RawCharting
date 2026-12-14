export interface ZonedDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
  weekday: number; // 0 = Sun .. 6 = Sat
}

export interface JournalTimezonePreset {
  value: string;
  label: string;
}

const FIXED_OFFSET_RE = /^([+-])(\d{1,2})(?::?(\d{2}))?$/;

const TIMEZONE_ALIASES: Record<string, string> = {
  utc: 'Etc/UTC',
  gmt: 'Etc/UTC',
  z: 'Etc/UTC',
  est: 'America/New_York',
  edt: 'America/New_York',
  ny: 'America/New_York',
  newyork: 'America/New_York',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  chicago: 'America/Chicago',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  la: 'America/Los_Angeles',
  uk: 'Europe/London',
  london: 'Europe/London',
  bst: 'Europe/London',
  cet: 'Europe/Berlin',
  cest: 'Europe/Berlin',
  frankfurt: 'Europe/Berlin',
  berlin: 'Europe/Berlin',
  eet: 'Europe/Athens',
  eest: 'Europe/Athens',
  athens: 'Europe/Athens',
  dubai: 'Asia/Dubai',
  gst: 'Asia/Dubai',
  ist: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  kolkata: 'Asia/Kolkata',
  mumbai: 'Asia/Kolkata',
  sgt: 'Asia/Singapore',
  singapore: 'Asia/Singapore',
  hkt: 'Asia/Hong_Kong',
  hongkong: 'Asia/Hong_Kong',
  jst: 'Asia/Tokyo',
  tokyo: 'Asia/Tokyo',
  aest: 'Australia/Sydney',
  aedt: 'Australia/Sydney',
  sydney: 'Australia/Sydney',
};

export const JOURNAL_WORLD_TIMEZONES: JournalTimezonePreset[] = [
  { value: 'America/New_York', label: 'New York' },
  { value: 'America/Chicago', label: 'Chicago' },
  { value: 'Europe/London', label: 'London' },
  { value: 'Europe/Berlin', label: 'Frankfurt' },
  { value: 'Europe/Athens', label: 'Athens / EET' },
  { value: '+02:00', label: 'Fixed UTC+2' },
  { value: '+03:00', label: 'Fixed UTC+3' },
  { value: 'Asia/Dubai', label: 'Dubai' },
  { value: 'Asia/Kolkata', label: 'India (IST)' },
  { value: 'Asia/Singapore', label: 'Singapore' },
  { value: 'Asia/Tokyo', label: 'Tokyo' },
  { value: 'Australia/Sydney', label: 'Sydney' },
];

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();
const displayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(ianaTz: string): Intl.DateTimeFormat {
  let fmt = partsFormatterCache.get(ianaTz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    partsFormatterCache.set(ianaTz, fmt);
  }
  return fmt;
}

function getDisplayFormatter(key: string, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let fmt = displayFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
    displayFormatterCache.set(key, fmt);
  }
  return fmt;
}

/** Parse a fixed-offset zone identifier (e.g. "+02:00", "-05:30", "Etc/UTC") into offset minutes from UTC, or null for IANA zones. */
export function parseFixedOffsetMinutes(tz?: string | null): number | null {
  const clean = (tz || '').trim();
  if (!clean) return null;
  const low = clean.toLowerCase();
  if (low === 'utc' || low === 'gmt' || low === 'z' || low === 'etc/utc' || low === 'etc/gmt') {
    return 0;
  }
  const m = FIXED_OFFSET_RE.exec(clean);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const hh = Number.parseInt(m[2], 10);
  const mm = m[3] ? Number.parseInt(m[3], 10) : 0;
  const total = hh * 60 + mm;
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm >= 60 || total > 14 * 60) {
    return null;
  }
  return sign * total;
}

/** Convert an offset in minutes into canonical "±HH:MM" string. */
export function formatOffsetMinutesZone(offsetMinutes: number): string {
  const rounded = Math.round(offsetMinutes);
  const sign = rounded < 0 ? '-' : '+';
  const abs = Math.abs(rounded);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

/** Format offset minutes as concise human label like "UTC+2", "UTC+5:30", or "UTC+0". */
export function formatOffsetMinutesLabel(offsetMinutes: number): string {
  const rounded = Math.round(offsetMinutes);
  if (rounded === 0) return 'UTC+0';
  const sign = rounded < 0 ? '-' : '+';
  const abs = Math.abs(rounded);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm > 0 ? `UTC${sign}${hh}:${String(mm).padStart(2, '0')}` : `UTC${sign}${hh}`;
}

/** Format MT5 server_offset_ms into a crisp badge label such as "UTC+2" (or "Unknown" when unavailable). */
export function formatBrokerOffsetLabel(brokerOffsetMs?: number | null): string {
  if (brokerOffsetMs == null || !Number.isFinite(brokerOffsetMs)) return 'Unknown';
  return formatOffsetMinutesLabel(Math.round(brokerOffsetMs / 60_000));
}

/** Return the browser's detected local IANA timezone identifier. */
let localZone = 'Etc/UTC';
let localCheckedAt = -Infinity;
export function getLocalSystemTimeZone(): string {
  const now = Date.now();
  if (now >= localCheckedAt && now - localCheckedAt < 30000) return localZone;
  localCheckedAt = now;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidIanaTimeZone(tz)) localZone = tz;
  } catch {
    // ignore
  }
  return localZone;
}

const validZones = new Map<string,boolean>();
/** Check whether an IANA zone string is supported by Intl.DateTimeFormat. */
export function isValidIanaTimeZone(tz: string): boolean {
  const clean = (tz || '').trim();
  if (!clean) return false;
  const cached=validZones.get(clean);
  if(cached!==undefined)return cached;
  if(validZones.size>=256)validZones.clear();
  try {
    getPartsFormatter(clean);
    validZones.set(clean,true);
    return true;
  } catch {
    validZones.set(clean,false);
    return false;
  }
}

/**
 * Parse arbitrary user timezone input into canonical preference format
 * ("local", "broker", "Etc/UTC", "±HH:MM", or valid IANA Region/City). Returns null if unrecognized.
 */
export function parseCustomJournalTimezone(rawInput: string): string | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return null;
  const compact = trimmed.toLowerCase().replace(/\s+/g, '');
  if (compact === 'local' || compact === 'system') return 'local';
  if (compact === 'broker' || compact === 'server' || compact === 'mt5') return 'broker';
  const alias = TIMEZONE_ALIASES[compact];
  if (alias) return alias;

  // Accept "UTC+2", "UTC+05:30", "GMT-4", "+2", "+5.5", "-0530", "+02:00"
  const utcStripped = compact.replace(/^(?:utc|gmt)/, '');
  if (utcStripped === '') return 'Etc/UTC';

  // Decimal hours e.g. "+5.5", "-3.5"
  const decMatch = /^([+-])(\d{1,2})\.(\d{1,2})$/.exec(utcStripped);
  if (decMatch) {
    const sign = decMatch[1] === '-' ? -1 : 1;
    const hours = Number.parseFloat(`${decMatch[2]}.${decMatch[3]}`);
    const totalMins = Math.round(hours * 60);
    if (totalMins <= 14 * 60) {
      return totalMins === 0 ? 'Etc/UTC' : formatOffsetMinutesZone(sign * totalMins);
    }
  }

  const fixedMins = parseFixedOffsetMinutes(utcStripped);
  if (fixedMins !== null) {
    return fixedMins === 0 ? '+00:00' : formatOffsetMinutesZone(fixedMins);
  }

  if (trimmed.includes('/') && isValidIanaTimeZone(trimmed)) {
    return trimmed;
  }
  return null;
}

/** Resolve a stored preference ("local", "broker", fixed offset, or IANA zone) into a concrete zone string. */
export function resolveEffectiveTimezone(
  prefTz?: string | null,
  brokerOffsetMs?: number | null,
): string {
  const pref = (prefTz || '').trim();
  const low = pref.toLowerCase();
  if (!pref || low === 'local' || low === 'system') {
    return getLocalSystemTimeZone();
  }
  if (low === 'broker' || low === 'server' || low === 'mt5') {
    if (brokerOffsetMs != null && Number.isFinite(brokerOffsetMs)) {
      return formatOffsetMinutesZone(Math.round(brokerOffsetMs / 60_000));
    }
    return getLocalSystemTimeZone();
  }
  if (parseFixedOffsetMinutes(pref) !== null || isValidIanaTimeZone(pref)) {
    return pref;
  }
  return getLocalSystemTimeZone();
}

/** Extract calendar & clock fields of UTC ms in the target timezone. */
export function getZonedDateParts(tsMs: number, timeZone?: string): ZonedDateParts {
  const eff = timeZone?.trim() || getLocalSystemTimeZone();
  const fixedMins = parseFixedOffsetMinutes(eff);
  if (fixedMins !== null) {
    const shifted = new Date(tsMs + fixedMins * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
      weekday: shifted.getUTCDay(),
    };
  }

  if (!isValidIanaTimeZone(eff)) {
    const d = new Date(tsMs);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      weekday: d.getDay(),
    };
  }

  const parts = getPartsFormatter(eff).formatToParts(new Date(tsMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number.parseInt(part.value, 10) || year;
    else if (part.type === 'month') month = Number.parseInt(part.value, 10) || month;
    else if (part.type === 'day') day = Number.parseInt(part.value, 10) || day;
    else if (part.type === 'hour') {
      const h = Number.parseInt(part.value, 10);
      hour = Number.isFinite(h) ? h % 24 : 0;
    } else if (part.type === 'minute') minute = Number.parseInt(part.value, 10) || 0;
    else if (part.type === 'second') second = Number.parseInt(part.value, 10) || 0;
    else if (part.type === 'weekday') weekday = WEEKDAY_MAP[part.value] ?? weekday;
  }
  return { year, month, day, hour, minute, second, weekday };
}

/** Return the UTC offset in minutes of `timeZone` at instant `tsMs`. */
export function getZoneOffsetMinutesAt(tsMs: number, timeZone?: string): number {
  const eff = timeZone?.trim() || getLocalSystemTimeZone();
  const fixedMins = parseFixedOffsetMinutes(eff);
  if (fixedMins !== null) return fixedMins;
  const p = getZonedDateParts(tsMs, eff);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const baseSec = Math.floor(tsMs / 1000) * 1000;
  return Math.round((asUtc - baseSec) / 60_000);
}

/** Convert calendar wall-clock time in `timeZone` to true UTC epoch milliseconds. */
export function zonedWallTimeToUtcMs(
  year: number,
  month1: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
  timeZone?: string,
): number {
  const eff = timeZone?.trim();
  if (!eff) {
    return new Date(year, month1 - 1, day, hour, minute, second, ms).getTime();
  }
  const fixedMins = parseFixedOffsetMinutes(eff);
  if (fixedMins !== null) {
    return Date.UTC(year, month1 - 1, day, hour, minute, second, ms) - fixedMins * 60_000;
  }
  if (!isValidIanaTimeZone(eff)) {
    return new Date(year, month1 - 1, day, hour, minute, second, ms).getTime();
  }
  const wallAsUtc = Date.UTC(year, month1 - 1, day, hour, minute, second, ms);
  const off1 = getZoneOffsetMinutesAt(wallAsUtc, eff);
  let guess = wallAsUtc - off1 * 60_000;
  const off2 = getZoneOffsetMinutesAt(guess, eff);
  if (off2 !== off1) {
    guess = wallAsUtc - off2 * 60_000;
  }
  return guess;
}

/** Format timestamp as compact human date + clock string (e.g. "Dec 12, 07:45 PM") in `timeZone`. */
export function formatInZoneDateTime(tsMs: number, timeZone?: string): string {
  const eff = timeZone?.trim() || getLocalSystemTimeZone();
  const fixedMins = parseFixedOffsetMinutes(eff);
  if (fixedMins !== null) {
    const shifted = new Date(tsMs + fixedMins * 60_000);
    return getDisplayFormatter('dt:UTC', 'UTC', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(shifted);
  }
  const safeTz = isValidIanaTimeZone(eff) ? eff : getLocalSystemTimeZone();
  return getDisplayFormatter(`dt:${safeTz}`, safeTz, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(tsMs));
}

/** Format timestamp clock time (e.g. "19:45" or "19:45:08") in `timeZone`. */
export function formatInZoneClockTime(
  tsMs: number,
  includeSeconds = false,
  timeZone?: string,
): string {
  const p = getZonedDateParts(tsMs, timeZone);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  if (!includeSeconds) return `${hh}:${mm}`;
  const ss = String(p.second).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/** Format timestamp as YYYY-MM-DD in `timeZone`. */
export function formatInZoneDateInput(tsMs: number, timeZone?: string): string {
  return dateKeyFromParts(getZonedDateParts(tsMs, timeZone));
}
export function dateKeyFromParts(p: ZonedDateParts): string {
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Format timestamp as YYYY-MM-DDTHH:mm for <input type="datetime-local"> in `timeZone`. */
export function formatInZoneDateTimeInput(tsMs: number, timeZone?: string): string {
  const p = getZonedDateParts(tsMs, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Format timestamp as ISO-like wall clock "YYYY-MM-DD HH:mm:ss" in `timeZone` for CSV export. */
export function formatInZoneCsvDateTime(tsMs: number, timeZone?: string): string {
  const p = getZonedDateParts(tsMs, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
}

/** Parse YYYY-MM-DDTHH:mm[:ss] interpreted in `timeZone` back into UTC epoch ms. */
export function parseZoneDateTimeInput(value: string, timeZone?: string): number | null {
  const clean = (value || '').trim();
  if (!clean) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(clean);
  if (!m) {
    const parsed = Date.parse(clean);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const year = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  const day = Number.parseInt(m[3], 10);
  const hour = Number.parseInt(m[4], 10);
  const minute = Number.parseInt(m[5], 10);
  const second = m[6] ? Number.parseInt(m[6], 10) : 0;
  return zonedWallTimeToUtcMs(year, month, day, hour, minute, second, 0, timeZone);
}

/** Return UTC ms corresponding to 00:00:00.000 of YYYY-MM-DD in `timeZone`. */
export function startOfDayMsInZone(dateStr: string, timeZone?: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  if (!m) return null;
  return zonedWallTimeToUtcMs(
    Number.parseInt(m[1], 10),
    Number.parseInt(m[2], 10),
    Number.parseInt(m[3], 10),
    0,
    0,
    0,
    0,
    timeZone,
  );
}

/** Return UTC ms corresponding to 23:59:59.999 of YYYY-MM-DD in `timeZone`. */
export function endOfDayMsInZone(dateStr: string, timeZone?: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  if (!m) return null;
  return zonedWallTimeToUtcMs(
    Number.parseInt(m[1], 10),
    Number.parseInt(m[2], 10),
    Number.parseInt(m[3], 10),
    23,
    59,
    59,
    999,
    timeZone,
  );
}

/** Format timezone label for badges and tooltips. */
export function describeTimezoneLabel(
  prefTz?: string | null,
  brokerOffsetMs?: number | null,
): string {
  const pref = (prefTz || '').trim();
  const low = pref.toLowerCase();
  if (!pref || low === 'local') {
    const localTz = getLocalSystemTimeZone();
    const offLabel = formatOffsetMinutesLabel(getZoneOffsetMinutesAt(Date.now(), localTz));
    return `Local (${offLabel})`;
  }
  if (low === 'broker') {
    const bLabel = formatBrokerOffsetLabel(brokerOffsetMs);
    return bLabel === 'Unknown' ? 'Broker Time' : `Broker (${bLabel})`;
  }
  const fixed = parseFixedOffsetMinutes(pref);
  if (fixed !== null) {
    return fixed === 0 && (low === 'etc/utc' || low === 'utc') ? 'UTC (UTC+0)' : formatOffsetMinutesLabel(fixed);
  }
  const offLabel = formatOffsetMinutesLabel(getZoneOffsetMinutesAt(Date.now(), pref));
  const city = pref.split('/').pop()?.replace(/_/g, ' ') || pref;
  return `${city} (${offLabel})`;
}

export interface JournalTimezoneControlState {
  prefTimezone: string;
  brokerOffsetMs?: number | null;
  serverName?: string | null;
}

export interface JournalTimezoneControlParams {
  container: HTMLElement | null;
  compact?: boolean;
  onChange: (nextPrefTimezone: string) => void;
}

export interface JournalTimezoneController {
  update: (state: JournalTimezoneControlState) => void;
}

/** Build the reusable "Broker TZ badge + Display Timezone dropdown (+ Custom input)" widget. */
export function initJournalTimezoneControl(
  params: JournalTimezoneControlParams,
): JournalTimezoneController {
  const { container, compact = false, onChange } = params;
  if (!container) {
    return { update: () => undefined };
  }

  let currentPref = 'local';
  let currentBrokerOffsetMs: number | null = null;
  let currentServerName = '';

  const brokerBadge = document.createElement('span');
  brokerBadge.className = 'jp-tz-broker-badge';
  brokerBadge.textContent = compact ? 'Broker: --' : 'Broker TZ: --';

  const selectEl = document.createElement('select');
  selectEl.className = 'jp-tz-select';
  selectEl.setAttribute('aria-label', 'Journal display timezone');
  selectEl.title = 'Display timezone applied to all journal dates, charts, calendar, and CSV exports';

  const customWrap = document.createElement('div');
  customWrap.className = 'jp-tz-custom-row hidden';

  const customInput = document.createElement('input');
  customInput.type = 'text';
  customInput.className = 'jp-tz-custom-input';
  customInput.placeholder = 'e.g. UTC+5:30 or America/New_York';
  customInput.setAttribute('aria-label', 'Custom timezone or UTC offset');

  const applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'jp-tz-custom-btn primary';
  applyBtn.textContent = 'Set';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'jp-tz-custom-btn';
  cancelBtn.textContent = 'Cancel';

  const errEl = document.createElement('span');
  errEl.className = 'jp-tz-custom-err hidden';

  customWrap.append(customInput, applyBtn, cancelBtn, errEl);
  container.replaceChildren(brokerBadge, selectEl, customWrap);

  const rebuildOptions = () => {
    const now = Date.now();
    const localZone = getLocalSystemTimeZone();
    const localOff = formatOffsetMinutesLabel(getZoneOffsetMinutesAt(now, localZone));
    const brokerKnown = currentBrokerOffsetMs != null && Number.isFinite(currentBrokerOffsetMs);
    const brokerOffLabel = brokerKnown ? formatBrokerOffsetLabel(currentBrokerOffsetMs) : '';

    brokerBadge.textContent = compact
      ? `Broker: ${brokerKnown ? brokerOffLabel : '--'}`
      : `Broker TZ: ${brokerKnown ? brokerOffLabel : '--'}`;
    brokerBadge.classList.toggle('is-known', brokerKnown);
    brokerBadge.title = brokerKnown
      ? `Extracted broker data timezone${currentServerName ? ` (${currentServerName})` : ''}: ${brokerOffLabel}`
      : 'Sync MT5 or connect an account to detect broker server timezone';

    selectEl.replaceChildren();
    const addOpt = (val: string, label: string) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      selectEl.appendChild(opt);
    };

    const localCity = localZone.split('/').pop()?.replace(/_/g, ' ') || localZone;
    addOpt('local', compact ? `Local (${localOff})` : `Local · ${localCity} (${localOff})`);
    addOpt(
      'broker',
      brokerKnown
        ? `Broker Time (${brokerOffLabel})`
        : 'Broker Time (auto)',
    );
    addOpt('Etc/UTC', 'UTC (UTC+0)');

    const knownValues = new Set<string>(['local', 'broker', 'Etc/UTC']);
    for (const preset of JOURNAL_WORLD_TIMEZONES) {
      knownValues.add(preset.value);
      const offLabel = formatOffsetMinutesLabel(getZoneOffsetMinutesAt(now, preset.value));
      const label = preset.value.startsWith('+') || preset.value.startsWith('-')
        ? preset.label
        : `${preset.label} (${offLabel})`;
      addOpt(preset.value, label);
    }

    const effPref = currentPref || 'local';
    if (!knownValues.has(effPref)) {
      addOpt(effPref, `Custom · ${describeTimezoneLabel(effPref, currentBrokerOffsetMs)}`);
    }
    addOpt('__custom__', 'Custom UTC / Zone...');
    selectEl.value = knownValues.has(effPref) || effPref !== '__custom__' ? effPref : 'local';
  };

  const closeCustom = () => {
    customWrap.classList.add('hidden');
    errEl.classList.add('hidden');
    errEl.textContent = '';
    rebuildOptions();
  };

  const submitCustom = () => {
    const parsed = parseCustomJournalTimezone(customInput.value);
    if (!parsed) {
      errEl.textContent = 'Use e.g. UTC+5:30, -04:00, or Asia/Kolkata';
      errEl.classList.remove('hidden');
      customInput.focus();
      return;
    }
    currentPref = parsed;
    customWrap.classList.add('hidden');
    errEl.classList.add('hidden');
    rebuildOptions();
    onChange(parsed);
  };

  selectEl.addEventListener('change', () => {
    const val = selectEl.value;
    if (val === '__custom__') {
      customInput.value =
        currentPref !== 'local' && currentPref !== 'broker' ? currentPref : '';
      errEl.classList.add('hidden');
      customWrap.classList.remove('hidden');
      customInput.focus();
      customInput.select();
      return;
    }
    if (val === currentPref) return;
    currentPref = val;
    customWrap.classList.add('hidden');
    onChange(val);
  });

  applyBtn.addEventListener('click', submitCustom);
  cancelBtn.addEventListener('click', closeCustom);
  customInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitCustom();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeCustom();
    }
  });

  rebuildOptions();

  return {
    update: (next: JournalTimezoneControlState) => {
      currentPref = (next.prefTimezone || 'local').trim() || 'local';
      currentBrokerOffsetMs =
        next.brokerOffsetMs != null && Number.isFinite(next.brokerOffsetMs)
          ? next.brokerOffsetMs
          : null;
      currentServerName = (next.serverName || '').trim();
      if (customWrap.classList.contains('hidden')) {
        rebuildOptions();
      } else {
        const brokerKnown = currentBrokerOffsetMs != null && Number.isFinite(currentBrokerOffsetMs);
        const brokerOffLabel = brokerKnown ? formatBrokerOffsetLabel(currentBrokerOffsetMs) : '--';
        brokerBadge.textContent = compact ? `Broker: ${brokerOffLabel}` : `Broker TZ: ${brokerOffLabel}`;
        brokerBadge.classList.toggle('is-known', brokerKnown);
      }
    },
  };
}
