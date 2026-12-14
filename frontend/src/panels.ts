import type { Vela, VelaTheme } from '@luxalgo/vela';
import { createDrawingPanels } from './drawingPanels';
import { defaultLayout, edges, moveTool, restoreLayout, swapPanels, validEdge, vertical, type Edge } from './panelLayout';

const key = 'rawcharting.panels.v1';
const byId = (id: string) => document.getElementById(id)!;
const name = (edge: Edge) => edge[0].toUpperCase() + edge.slice(1);
const names: Record<string, string> = {
  'rail-calendar-btn': 'Economic calendar', 'chart-grid-btn': 'Chart layouts',
  'symbol-picker-btn': 'Symbol search', 'timeframe-group': 'Timeframes',
  'chart-style-btn': 'Chart style', 'indicators-btn': 'Indicators', 'replay-toggle-btn': 'Replay',
  'undo-drawing-btn': 'Undo', 'redo-drawing-btn': 'Redo', 'toggle-drawings-btn': 'Drawing visibility',
  'clear-drawings-only-btn': 'Clear drawings only',
  'clear-drawings-btn': 'Clear drawings and chart notes', 'trade-history-btn': 'Trade history',
  'chart-settings-btn': 'Chart settings', 'rail-watchlist-btn': 'Watchlist', 'rail-news-btn': 'News',
  'rail-alerts-btn': 'Price alerts', 'rail-gemini-btn': 'AI', 'rail-notes-btn': 'Notes', 'rail-journal-btn': 'Journal',
  'rail-update-btn': 'Updates', 'theme-toggle-btn': 'Light / dark theme',
  'tz-quick-group': 'Quick time zones', 'live-demo-toggle-btn': 'Trading account',
  'status-pill': 'MT5 connection', 'tz-picker-btn': 'Clock and time zone',
};

export function placeMenu(menu: HTMLElement, anchor: DOMRect) {
  const below = innerHeight - anchor.bottom;
  const above = anchor.top;
  const limit = menu.matches('.tf-popover') ? 540 : menu.matches('.tz-popover') ? 480 : innerHeight - 16;
  const up = below < menu.offsetHeight + 12 && above > below;
  menu.style.bottom = up ? Math.max(6, innerHeight - anchor.top + 5) + 'px' : 'auto';
  menu.style.top = up ? 'auto' : Math.max(6, anchor.bottom + 5) + 'px';
  menu.style.maxHeight = Math.min(limit, Math.max(140, (up ? above : below) - 14)) + 'px';
}

function button(label: string, title: string, click: () => void) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = label;
  el.title = title;
  el.setAttribute('aria-label', title);
  el.onclick = click;
  return el;
}

export function initPanels(chart: Vela, theme: VelaTheme, resetWorkspace: () => () => void) {
  const app = byId('app');
  const pop = byId('appearance');
  const area = app.querySelector<HTMLElement>('.workspace')!;
  const tools = new Map<string, HTMLElement>();
  const parked = document.createElement('div');
  parked.hidden = true;
  app.append(parked);
  for (const id of Object.keys(names)) {
    const node = byId(id);
    const tool = id === 'chart-style-btn' || id === 'live-demo-toggle-btn' ? node.parentElement! : node;
    tool.dataset.control = id;
    tools.set(id, tool);
    parked.append(tool);
  }
  const customize = byId('workspace-options');
  const focus = byId('focus-view');
  const bars = {} as Record<Edge, HTMLElement>;
  const strips = {} as Record<Edge, HTMLElement>;
  for (const edge of edges) {
    const bar = app.querySelector<HTMLElement>('[data-edge="' + edge + '"]')!;
    bars[edge] = bar;
    bar.classList.add(vertical(edge) ? 'side-edge' : 'flat-edge');
    bar.setAttribute('aria-label', name(edge) + ' toolbar');
    const strip = document.createElement('div');
    strip.className = 'edge-items';
    strips[edge] = strip;
    bar.replaceChildren(strip);
    strip.addEventListener('wheel', event => {
      if (!vertical(edge) && strip.scrollWidth > strip.clientWidth && !event.deltaX && !event.ctrlKey) {
        strip.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    }, { passive: false });
  }
  bars.top.append(focus, customize);

  const drawing = createDrawingPanels(chart, theme, strips);
  const labels = { ...names, ...drawing.labels };
  const defaults = defaultLayout(drawing.groups);
  let layout = structuredClone(defaults);
  try {
    const saved = localStorage.getItem(key);
    const priorWidth = Number(localStorage.getItem('rawcharting.watchlist.width.v1'));
    if (saved) layout = restoreLayout(defaults, JSON.parse(saved));
    else if (priorWidth >= 220 && priorWidth <= 760) layout.drawerWidth = priorWidth;
  } catch { /* Defaults */ }
  let selected: Edge = 'top';
  let dragging = '';
  const sides = byId('panel-sides');
  const list = byId('panel-tools');
  const size = byId('edge-size') as HTMLInputElement;
  const swap = byId('edge-swap') as HTMLSelectElement;
  const drawer = byId('drawer-edge') as HTMLSelectElement;
  const drawerSize = byId('drawer-size') as HTMLInputElement;
  const grip = byId('drawer-resize');
  const add = byId('add-tool') as HTMLSelectElement;

  function save() {
    try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Session only */ }
  }

  function resize() {
    for (const edge of edges) {
      bars[edge].style.setProperty('--thickness', layout.size[edge] + 'px');
    }
    app.style.setProperty('--top-size', layout.size.top + 'px');
    area.style.setProperty('--drawer-height', (layout.drawerHeight || 250) + 'px');
    if (layout.drawerWidth) area.style.setProperty('--drawer-width', layout.drawerWidth + 'px');
    else area.style.removeProperty('--drawer-width');
    byId('size-value').textContent = size.value + ' px';
    const side = vertical(layout.drawer);
    const panel = area.querySelector<HTMLElement>('aside:not(.hidden)');
    drawerSize.min = side ? '220' : '160';
    drawerSize.max = String(Math.max(Number(drawerSize.min), Math.min(side ? 760 : 700,
      side ? Math.floor(area.clientWidth * (innerWidth <= 800 ? 1 : .66)) : Math.floor(area.clientHeight * .72))));
    drawerSize.value = String(side ? layout.drawerWidth ?? (panel?.offsetWidth || 308) : layout.drawerHeight ?? 250);
    byId('drawer-value').textContent = drawerSize.value + ' px';
    grip.setAttribute('aria-orientation', side ? 'vertical' : 'horizontal');
    grip.setAttribute('aria-valuenow', drawerSize.value);
    grip.setAttribute('aria-valuemin', drawerSize.min);
    grip.setAttribute('aria-valuemax', drawerSize.max);
  }
  new ResizeObserver(() => chart.resize()).observe(app.querySelector('.chart-viewport')!);

  function render() {
    for (const tool of tools.values()) parked.append(tool);
    for (const edge of edges) {
      const ids = layout.items[edge];
      bars[edge].classList.toggle('empty-edge', !ids.length);
      ids.forEach((id, i) => {
        const tool = tools.get(id);
        if (!tool) return;
        tool.style.order = String(i);
        strips[edge].append(tool);
      });
    }
    drawing.apply(layout);
    area.dataset.drawer = layout.drawer;
    area.classList.toggle('custom-width', Boolean(layout.drawerWidth));
    // A hidden launcher must not leave a panel stranded.
    for (const id of ['rail-watchlist-btn','rail-alerts-btn','rail-calendar-btn','rail-news-btn','rail-gemini-btn','rail-notes-btn','rail-journal-btn']) {
      const launcher = byId(id);
      if (parked.contains(launcher) && launcher.getAttribute('aria-pressed') === 'true') launcher.click();
    }
    resize();
    save();
    editor();
  }

  function change(id: string, target: Edge | null, before?: string) {
    moveTool(layout, id, target, before);
    render();
  }

  // Alt-drag edits the live strip without invoking the underlying tool.
  function startDirectMove(event: PointerEvent) {
    if (!event.altKey || event.button !== 0) return;
    const source = (event.target as Element).closest<HTMLElement>('[data-control]');
    const id = source?.dataset.control;
    if (!source || !id) return;
    event.preventDefault();
    event.stopPropagation();
    const bar = event.currentTarget as HTMLElement;
    bar.setPointerCapture(event.pointerId);
    const badge = document.createElement('div');
    badge.className = 'drag-tool';
    badge.textContent = labels[id];
    document.body.append(badge);
    let target: HTMLElement | null = null;
    let before: HTMLElement | null = null;
    function highlight(e: PointerEvent) {
      badge.style.left = e.clientX + 12 + 'px';
      badge.style.top = e.clientY + 12 + 'px';
      target?.classList.remove('drop-here');
      before?.classList.remove('insert-before');
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      target = hit?.closest<HTMLElement>('.edge') ?? null;
      target?.classList.add('drop-here');
      before = null;
      const edge = target?.dataset.edge;
      if (!validEdge(edge)) return;
      const side = vertical(edge);
      for (const node of Array.from(strips[edge].querySelectorAll<HTMLElement>('[data-control]'))
          .sort((a, b) => Number(a.style.order) - Number(b.style.order))) {
        const r = node.getBoundingClientRect();
        if (node !== source && (side ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2)) {
          before = node;
          node.classList.add('insert-before');
          break;
        }
      }
    }
    function finish(e: PointerEvent) {
      target?.classList.remove('drop-here');
      before?.classList.remove('insert-before');
      badge.remove();
      bar.removeEventListener('pointermove', highlight);
      bar.removeEventListener('pointerup', finish);
      bar.removeEventListener('lostpointercapture', finish);
      const edge = target?.dataset.edge;
      if (e.type === 'pointerup' && validEdge(edge)) change(id!, edge, before?.dataset.control);
    }
    highlight(event);
    bar.addEventListener('pointermove', highlight);
    bar.addEventListener('pointerup', finish);
    bar.addEventListener('lostpointercapture', finish);
  }

  function acceptDrop(el: HTMLElement, edge: Edge, before?: string) {
    el.ondragover = e => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add('drop-here');
    };
    el.ondragleave = e => {
      if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) el.classList.remove('drop-here');
    };
    el.ondrop = e => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop-here');
      const id = dragging;
      dragging = '';
      selected = edge;
      change(id, edge, before);
    };
  }

  function select(edge: Edge) {
    selected = edge;
    list.scrollTop = 0;
    editor();
  }

  function editor() {
    const scroll = list.scrollTop;
    for (const tab of sides.querySelectorAll('button')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.side === selected));
    }
    size.value = String(layout.size[selected]);
    byId('size-value').textContent = size.value + ' px';
    swap.replaceChildren(new Option('Choose edge…', ''));
    for (const edge of edges) if (edge !== selected) swap.add(new Option(name(edge), edge));
    drawer.value = layout.drawer;
    add.replaceChildren(new Option('+ Add tool', ''));
    const items = layout.items[selected];
    for (const id of Object.keys(labels)) {
      const origin = edges.find(edge => layout.items[edge].includes(id));
      if (origin !== selected) add.add(new Option(labels[id] + (origin ? ' · ' + name(origin) : ''), id));
    }
    list.replaceChildren();
    if (!items.length) list.textContent = 'Empty panel. Add a tool to show it.';
    items.forEach((id, index) => {
      const row = document.createElement('div');
      row.className = 'panel-row';
      row.draggable = true;
      const label = document.createElement('span');
      label.textContent = labels[id];
      const up = button('↑', 'Move ' + labels[id] + ' up', () => change(id, selected, items[index - 1]));
      const down = button('↓', 'Move ' + labels[id] + ' down', () => change(id, selected, items[index + 2]));
      up.disabled = index === 0;
      down.disabled = index === items.length - 1;
      const destination = document.createElement('select');
      destination.setAttribute('aria-label', 'Move ' + labels[id] + ' to');
      for (const edge of edges) destination.add(new Option(name(edge), edge));
      destination.value = selected;
      destination.onchange = () => {
        if (validEdge(destination.value)) change(id, destination.value);
      };
      row.append(label, up, down, destination, button('×', 'Hide ' + labels[id], () => change(id, null)));
      row.ondragstart = e => {
        dragging = id;
        e.dataTransfer?.setData('text/plain', labels[id]);
        row.classList.add('moving');
      };
      row.ondragend = () => {
        dragging = '';
        row.classList.remove('moving');
        document.querySelectorAll('.drop-here').forEach(n => n.classList.remove('drop-here'));
      };
      acceptDrop(row, selected, id);
      list.append(row);
    });
    list.scrollTop = scroll;
    acceptDrop(list, selected);
  }

  function view(current: string) {
    byId('panel-editor').hidden = current !== 'panels';
    byId('appearance-editor').hidden = current !== 'style';
    pop.querySelectorAll<HTMLElement>('[data-view]').forEach(tab => {
      tab.setAttribute('aria-pressed', String(tab.dataset.view === current));
    });
  }
  for (const tab of pop.querySelectorAll<HTMLElement>('[data-view]')) {
    tab.onclick = () => view(tab.dataset.view!);
  }
  for (const edge of edges) {
    const tab = button(name(edge), 'Edit ' + edge + ' panel', () => select(edge));
    tab.dataset.side = edge;
    sides.append(tab);
    drawer.add(new Option(name(edge), edge));
    acceptDrop(tab, edge);
    acceptDrop(bars[edge], edge);
    bars[edge].addEventListener('pointerdown', startDirectMove, true);
    bars[edge].addEventListener('contextmenu', event => {
      if (event.defaultPrevented || (event.target as Element).closest('.tf-btn,.tz-quick-chip,.vela-dtb-cell')) return;
      event.preventDefault();
      view('panels');
      select(edge);
      if (!pop.matches(':popover-open')) pop.showPopover();
    });
  }

  size.oninput = () => {
    layout.size[selected] = Number(size.value);
    resize();
    save();
  };
  drawer.onchange = () => {
    if (!validEdge(drawer.value)) return;
    layout.drawer = drawer.value;
    render();
  };
  swap.onchange = () => {
    const next = swap.value;
    if (!validEdge(next)) return;
    swapPanels(layout, selected, next);
    selected = next;
    render();
  };
  add.onchange = () => {
    if (add.value) change(add.value, selected);
    list.scrollTop = list.scrollHeight;
  };
  const undo = byId('layout-undo');
  const reset = byId('layout-reset');
  const clearUndo = () => {
    undo.hidden = true;
    undo.onclick = null;
    reset.hidden = false;
  };
  pop.addEventListener('toggle', () => {
    if (!pop.matches(':popover-open')) clearUndo();
  });
  reset.onclick = () => {
    const previous = layout;
    const previousEdge = selected;
    layout = structuredClone(defaults);
    selected = 'top';
    const restoreWorkspace = resetWorkspace();
    view('panels');
    render();
    list.scrollTop = 0;
    reset.hidden = true;
    undo.hidden = false;
    undo.onclick = () => {
      layout = previous;
      selected = previousEdge;
      restoreWorkspace();
      render();
      clearUndo();
    };
  };

  pop.addEventListener('toggle', resize);
  window.addEventListener('resize', resize);
  drawerSize.oninput = () => {
    if (vertical(layout.drawer)) {
      layout.drawerWidth = Number(drawerSize.value);
      area.classList.add('custom-width');
    } else layout.drawerHeight = Number(drawerSize.value);
    resize();
    save();
  };
  grip.onkeydown = event => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    resize();
    const delta = ['ArrowUp','ArrowLeft'].includes(event.key) ? -10 : 10;
    drawerSize.value = String(Number(drawerSize.value) + (['top','left'].includes(layout.drawer) ? delta : -delta));
    drawerSize.dispatchEvent(new Event('input'));
  };
  grip.onpointerdown = event => {
    if (event.button !== 0) return;
    const panel = area.querySelector<HTMLElement>('aside:not(.hidden)');
    if (!panel) return;
    event.preventDefault();
    const edge = layout.drawer;
    const side = vertical(edge);
    const rect = panel.getBoundingClientRect();
    grip.setPointerCapture(event.pointerId);
    grip.onpointermove = move => {
      const delta = (side ? move.clientX - event.clientX : move.clientY - event.clientY) *
        (edge === 'left' || edge === 'top' ? 1 : -1);
      if (side) {
        layout.drawerWidth = Math.max(220, Math.min(760, area.clientWidth - 240, rect.width + delta));
        area.classList.add('custom-width');
      } else {
        layout.drawerHeight = Math.max(160, Math.min(700, area.clientHeight - 160, rect.height + delta));
      }
      resize();
    };
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      save();
    };
  };
  grip.ondblclick = () => {
    delete layout.drawerWidth;
    delete layout.drawerHeight;
    area.classList.remove('custom-width');
    resize();
    save();
  };
  render();
}

