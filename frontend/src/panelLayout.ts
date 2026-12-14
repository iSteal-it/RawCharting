export const edges = ['top', 'right', 'bottom', 'left'] as const;
export type Edge = typeof edges[number];
export type Layout = {
  hasAlertTool?: boolean;
  hasMarketTools?: boolean;
  hasDrawingsOnlyBin?: boolean;
  items: Record<Edge, string[]>;
  size: Record<Edge, number>;
  drawer: Edge;
  drawerWidth?: number;
  drawerHeight?: number;
};

export const vertical = (edge: Edge) => edge === 'left' || edge === 'right';
export const validEdge = (value: unknown): value is Edge => edges.some(edge => edge === value);

export function defaultLayout(groups: string[]): Layout {
  return {
    hasAlertTool: true,
    hasMarketTools: true,
    hasDrawingsOnlyBin: true,
    size: { top: 44, bottom: 32, left: 44, right: 44 },
    drawer: 'right',
    items: {
      top: ['symbol-picker-btn', 'timeframe-group', 'chart-style-btn', 'indicators-btn',
        'replay-toggle-btn', 'undo-drawing-btn', 'redo-drawing-btn', 'toggle-drawings-btn',
        'clear-drawings-btn', 'trade-history-btn', 'chart-grid-btn', 'chart-settings-btn'],
      right: ['rail-watchlist-btn', 'rail-alerts-btn', 'rail-calendar-btn', 'rail-news-btn', 'rail-gemini-btn', 'rail-notes-btn',
        'rail-journal-btn', 'rail-update-btn', 'theme-toggle-btn'],
      bottom: ['tz-quick-group', 'live-demo-toggle-btn', 'status-pill', 'tz-picker-btn'],
      left: ['cursor', ...groups, 'measure', 'eraser', 'magnet', 'stay', 'clear-drawings-only-btn'],
    },
  };
}

export function restoreLayout(defaults: Layout, data: Partial<Layout>): Layout {
  const result = structuredClone(defaults);
  const remaining = new Set(Object.values(defaults.items).flat());
  if (!edges.every(edge => Array.isArray(data?.items?.[edge]))) return result;
  for (const edge of edges) {
    result.items[edge] = data.items![edge].filter(id => remaining.delete(id));
    const n = data.size?.[edge];
    if (typeof n === 'number' && n >= 32 && n <= 72) result.size[edge] = n;
  }
  if (!data.hasAlertTool && remaining.has('rail-alerts-btn')) {
    moveTool(result, 'rail-alerts-btn', 'right', 'rail-news-btn');
  }
  if (!data.hasDrawingsOnlyBin && remaining.has('clear-drawings-only-btn')) {
    result.items.left.push('clear-drawings-only-btn');
  }
  if (!data.hasMarketTools) {
    moveTool(result, 'rail-calendar-btn', edges.find(e => result.items[e].includes('rail-news-btn')) ?? 'right', 'rail-news-btn');
    moveTool(result, 'chart-grid-btn', 'top', 'chart-settings-btn');
  }
  if (validEdge(data.drawer)) result.drawer = data.drawer;
  if (typeof data.drawerWidth === 'number') result.drawerWidth = Math.min(760, Math.max(220, data.drawerWidth));
  if (typeof data.drawerHeight === 'number') result.drawerHeight = Math.min(700, Math.max(160, data.drawerHeight));
  return result;
}

export function moveTool(layout: Layout, id: string, to: Edge | null, before?: string) {
  if (before === id) return;
  for (const edge of edges) layout.items[edge] = layout.items[edge].filter(item => item !== id);
  if (to) {
    const items = layout.items[to];
    const index = before ? items.indexOf(before) : -1;
    items.splice(index < 0 ? items.length : index, 0, id);
  }
}

export function swapPanels(layout: Layout, from: Edge, to: Edge) {
  for (const field of [layout.items, layout.size]) {
    [field[from], field[to]] = [field[to], field[from]];
  }
  if (layout.drawer === from) layout.drawer = to;
  else if (layout.drawer === to) layout.drawer = from;
}
