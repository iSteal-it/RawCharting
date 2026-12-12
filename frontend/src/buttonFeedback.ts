const INTERACTIVE_SELECTOR = [
  'button:not(:disabled)',
  '[role="button"]:not([aria-disabled="true"])',
  '.vela-dtb-btn',
  '.vela-dtb-item',
  '.wl-row',
  '.wl-search-item',
  '.news-card',
  '.symbol-row',
  '.tz-pop-row',
  '.news-ext-link',
].join(', ');

let initialized = false;
let toastTimer: number | null = null;

function controlFor(event: Event) {
  if (!(event.target instanceof Element)) return null;
  const el = event.target.closest<HTMLElement>(INTERACTIVE_SELECTOR);
  return el?.matches(':disabled, [aria-disabled="true"], .unsupported') ? null : el;
}

// A short press remains visible for one beat. A held control releases immediately.
function installPressFeedback() {
  let pressed: HTMLElement | null = null;
  let started = 0;
  let pointer: number | null = null;
  const timers = new WeakMap<HTMLElement, number>();

  function release(cancel = false) {
    const el = pressed;
    if (!el) return;
    pressed = null;
    pointer = null;
    const remaining = cancel ? 0 : 78 - (performance.now() - started);
    if (remaining <= 0) el.classList.remove('is-pressed');
    else timers.set(el, window.setTimeout(() => el.classList.remove('is-pressed'), remaining));
  }
  function press(el: HTMLElement, id: number | null) {
    release(true);
    clearTimeout(timers.get(el));
    started = performance.now();
    pressed = el;
    pointer = id;
    el.classList.add('is-pressed');
  }
  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    const el = controlFor(event);
    if (el) press(el, event.pointerId);
  }, true);
  window.addEventListener('pointerup', event => {
    if (pointer === event.pointerId) release();
  }, true);
  window.addEventListener('pointercancel', event => {
    if (pointer === event.pointerId) release(true);
  }, true);
  document.addEventListener('keydown', event => {
    if (event.repeat || !['Enter', ' '].includes(event.key)) return;
    const el = controlFor(event);
    if (el && event.target === el && !el.isContentEditable) press(el, null);
  }, true);
  window.addEventListener('keyup', event => {
    if (pointer === null && ['Enter', ' '].includes(event.key)) release();
  }, true);
  window.addEventListener('blur', () => release(true));
  document.addEventListener('focusout', () => { if (pointer === null) release(true); });
}

const hints: Record<string, string> = {
  'chart-settings-btn': 'Chart settings',
  'chart-style-btn': 'Change chart style',
  'toggle-drawings-btn': 'Hide or show drawings',
  'indicators-btn': 'Indicators and Pine Script',
  'tf-more-btn': 'Intervals and toolbar settings',
  'trade-history-btn': 'Show MT5 trade history',
  'clear-drawings-btn': 'Clear drawings and chart notes',
  'wl-cols-btn': 'Watchlist columns',
  'symbol-picker-btn': 'Search MT5 symbols',
};

function installTooltips() {
  const tip = document.createElement('div');
  tip.className = 'control-tip';
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);
  let current: HTMLElement | null = null;
  let title = '';
  let timer = 0;
  function hide() {
    clearTimeout(timer);
    if (current && title && !current.title) current.title = title;
    current = null;
    tip.classList.remove('visible');
  }
  function show(event: Event) {
    const el = controlFor(event);
    if (!el || el === current || !el.closest('.edge, .wl-header, .chart-nav-bar, .notes-toolbox-header, .news-header, .ai-header')) return;
    if (!el.title || el.matches('#status-pill, #rail-update-btn')) return;
    hide();
    current = el;
    title = el.title;
    if (!el.getAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', title);
    el.removeAttribute('title');
    timer = window.setTimeout(() => {
      if (!el.isConnected || !el.getClientRects().length) return hide();
      const label = hints[el.id] ?? title;
      const shortcut = label.match(/\((Ctrl\+.|Alt\+.|Esc|[+-])\)$/);
      tip.textContent = shortcut ? label.slice(0, shortcut.index).trim() : label;
      if (shortcut) {
        const key = document.createElement('kbd');
        key.textContent = shortcut[1];
        tip.append(key);
      }
      const rect = el.getBoundingClientRect();
      const left = rect.left + (rect.width - tip.offsetWidth) / 2;
      tip.style.left = Math.max(6, Math.min(left, innerWidth - tip.offsetWidth - 6)) + 'px';
      tip.style.top = (rect.bottom + tip.offsetHeight + 12 < innerHeight
        ? rect.bottom + 8 : rect.top - tip.offsetHeight - 8) + 'px';
      tip.classList.add('visible');
    }, event.type === 'focusin' ? 100 : 380);
  }
  document.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') show(e); });
  document.addEventListener('pointerout', e => {
    if (current && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) hide();
  });
  document.addEventListener('focusin', e => {
    if (e.target instanceof Element && e.target.matches(':focus-visible')) show(e);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, true);
}

export function initGlobalButtonFeedback(): void {
  if (initialized) return;
  initialized = true;
  installPressFeedback();
  installTooltips();
}

export function flashButtonConfirm(el: HTMLElement | null | undefined, durationMs = 900): void {
  if (!el) return;
  const prev = Number(el.dataset.confirmTimer || '0');
  if (prev) window.clearTimeout(prev);
  el.classList.remove('is-confirmed');
  void el.offsetWidth;
  el.classList.add('is-confirmed');
  const tid = window.setTimeout(() => {
    el.classList.remove('is-confirmed');
    delete el.dataset.confirmTimer;
  }, durationMs);
  el.dataset.confirmTimer = String(tid);
}

export function showAppToast(
  message: string,
  tone: 'neutral' | 'success' | 'warn' = 'neutral',
  durationMs = 1700,
): void {
  const node = document.getElementById('app-toast');
  if (!node) return;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  node.textContent = message;
  node.className = `app-toast ${tone}`;
  void node.offsetWidth;
  node.classList.add('visible');

  toastTimer = window.setTimeout(() => {
    node.classList.remove('visible');
    toastTimer = window.setTimeout(() => {
      node.classList.add('hidden');
      toastTimer = null;
    }, 160);
  }, durationMs);
}
