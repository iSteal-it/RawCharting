const root = document.documentElement;
const key = 'rawcharting.appearance.v1';
const defaults = { tone: 'Blue', compact: false };
let appearance = { ...defaults };
try {
  appearance = { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
} catch { /* Use defaults when browser storage is unavailable. */ }

function applyAppearance() {
  root.dataset.tone = appearance.tone;
  root.classList.toggle('compact', appearance.compact);
  document.querySelectorAll<HTMLButtonElement>('#appearance button[data-tone]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.tone === appearance.tone));
  });
}
applyAppearance();

// The picker replaces its children on market changes. Keep the selection
// highlight on the persistent group so it glides between intervals.
function trackInterval() {
  const group = document.getElementById('timeframe-group')!;
  function align() {
    const button = group.querySelector<HTMLElement>('.tf-btn.active');
    if (!button) return;
    group.style.setProperty('--interval-left', button.offsetLeft + 'px');
    group.style.setProperty('--interval-width', button.offsetWidth + 'px');
    group.dataset.aligned = 'true';
  }
  new ResizeObserver(align).observe(group);
  new MutationObserver(align).observe(group, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class'],
  });
  align();
}

export function initWorkspace(resize: () => void) {
  trackInterval();
  const panel = document.getElementById('appearance')!;
  function update() {
    applyAppearance();
    requestAnimationFrame(resize);
    try { localStorage.setItem(key, JSON.stringify(appearance)); } catch { /* Session only */ }
  }
  panel.querySelectorAll<HTMLButtonElement>('button[data-tone]').forEach(btn => {
    btn.onclick = () => {
      appearance.tone = btn.dataset.tone!;
      update();
    };
  });
  const compact = panel.querySelector<HTMLInputElement>('[data-pref="compact"]')!;
  compact.checked = appearance.compact;
  compact.onchange = () => {
    appearance.compact = compact.checked;
    update();
  };
  document.getElementById('open-chart-options')!.onclick = () => {
    panel.hidePopover();
    document.getElementById('chart-settings-btn')!.click();
  };
  const focus = document.getElementById('focus-view')!;
  focus.onclick = () => {
    const active = root.classList.toggle('focus-view');
    focus.setAttribute('aria-pressed', String(active));
    focus.title = active ? 'Exit focus view (Esc)' : 'Focus chart';
    requestAnimationFrame(resize);
  };
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && root.classList.contains('focus-view') &&
        !document.querySelector('.modal-backdrop:not(.hidden), :popover-open')) focus.click();
  });

  function restore(next: typeof defaults) {
    appearance = { ...next };
    compact.checked = appearance.compact;
    update();
  }
  return () => {
    const previous = { ...appearance };
    restore(defaults);
    return () => restore(previous);
  };
}
