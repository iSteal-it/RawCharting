import { defaultToolbar, DrawingToolbar, type Vela, type VelaTheme } from '@luxalgo/vela';
import { edges, type Edge, type Layout } from './panelLayout';

export function createDrawingPanels(chart: Vela, initialTheme: VelaTheme, strips: Record<Edge, HTMLElement>) {
  const definition = defaultToolbar();
  const groups = definition.groups.map(group => group.id);
  const labels: Record<string, string> = {
    cursor: 'Cursor', measure: 'Measure', eraser: 'Eraser', magnet: 'Magnet', stay: 'Stay in drawing mode',
  };
  for (const group of definition.groups) labels[group.id] = String(group.label);

  const tools = chart.drawings;
  const bars = new Map<Edge, { bar: DrawingToolbar; root: HTMLElement; host: HTMLElement }>();
  let theme = initialTheme;
  let current: Layout;

  function create(edge: Edge) {
    // Keep flyouts outside the scrolling strips. The native bar assumes a left gutter.
    const host = document.createElement('div');
    host.className = 'drawing-menus';
    document.body.append(host);
    const bar = new DrawingToolbar(host, theme,
      type => tools.setTool(type),
      mode => tools.setSnapMode(mode),
      () => tools.setMode(tools.getMode() === 'measure' ? null : 'measure'),
      () => tools.setMode(tools.getMode() === 'eraser' ? null : 'eraser'),
      (type, on) => tools.setFavorite(type, on),
      on => tools.setStayMode(on), { dock: 'static' });
    const root = host.querySelector<HTMLElement>('.vela-dtb')!;
    strips[edge].append(root);
    bar.setVisible(true);
    new MutationObserver(() => {
      const anchor = root.querySelector('.vela-open')?.getBoundingClientRect();
      const fly = host.querySelector<HTMLElement>('.vela-dtb-flyout:last-child');
      if (!fly || !anchor) return;
      fly.style.maxHeight = Math.max(100, innerHeight - 20) + 'px';
      const x = edge === 'right' ? anchor.left - fly.offsetWidth - 6 :
        edge === 'left' ? anchor.right + 6 : anchor.left;
      const y = edge === 'bottom' ? anchor.top - fly.offsetHeight - 6 :
        edge === 'top' ? anchor.bottom + 6 : anchor.top;
      fly.style.left = Math.max(6, Math.min(innerWidth - fly.offsetWidth - 6, x)) + 'px';
      fly.style.top = Math.max(6, Math.min(innerHeight - fly.offsetHeight - 6, y)) + 'px';
    }).observe(host, { childList: true });
    const entry = { bar, root, host };
    bars.set(edge, entry);
    return entry;
  }

  function sync() {
    for (const { bar } of bars.values()) {
      bar.setActiveTool(tools.getTool());
      bar.setMagnetMode(tools.getSnapMode());
      bar.setMeasureActive(tools.getMode() === 'measure');
      bar.setEraserActive(tools.getMode() === 'eraser');
      bar.setStayMode(tools.getStayMode());
    }
  }

  function apply(layout: Layout) {
    current = layout;
    for (const edge of edges) {
      const items = layout.items[edge];
      const previous = bars.get(edge);
      if (!items.some(id => id in labels)) {
        previous?.bar.destroy();
        previous?.host.remove();
        bars.delete(edge);
        continue;
      }
      const { root, bar } = previous ?? create(edge);
      bar.setDefinition({ groups: definition.groups.filter(group => items.includes(group.id)) });
      bar.setFavorites(tools.favorites());
      // Vela tags groups by ID. Its four utility buttons are in a fixed order.
      const utility = ['cursor', 'measure', 'eraser', 'stay'];
      for (const node of root.querySelectorAll<HTMLElement>(':scope > .vela-dtb-btn, :scope > .vela-dtb-cell')) {
        const id = node.matches('.vela-dtb-cell') ? node.dataset.group || 'magnet' : utility.shift();
        if (!id || !items.includes(id)) continue;
        node.dataset.control = id;
        node.style.order = String(items.indexOf(id));
      }
    }
    sync();
  }
  chart.on('drawing:tool', sync);
  chart.on('drawing:snap', sync);
  chart.on('drawing:mode', sync);
  chart.on('drawing:stay', sync);
  chart.on('drawing:favorites', () => {
    for (const { bar } of bars.values()) bar.setFavorites(tools.favorites());
  });
  chart.on('theme:changed', value => {
    theme = value;
    for (const { bar } of bars.values()) bar.setTheme(theme);
    apply(current);
  });
  return { apply, groups, labels };
}
