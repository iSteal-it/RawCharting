import { subscribeChartCoordinates } from './chartNoteOverlay';
import type { PriceAlert } from './priceAlertEngine';

// Search the existing sorted index, including when the price scale is inverted.
function lowerBound(levels: readonly PriceAlert[], price: number, lo = 0) {
  let hi = levels.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (levels[mid].level < price) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function createAlertMarkers(host: HTMLElement, active: () => readonly PriceAlert[]) {
  const strip = document.createElement('div');
  strip.className = 'pa-markers';
  host.append(strip);
  const bells: HTMLElement[] = [];
  let lastCanvas: HTMLCanvasElement | undefined;
  let size = '';
  const frames = subscribeChartCoordinates((canvas, {coords, scale, bounds}) => {
    const levels = active();
    if (!levels.length || !coords.width || !bounds.height) {
      if (!strip.hidden) strip.hidden = true;
      while (bells.length) bells.pop()!.remove();
      return;
    }
    if (strip.hidden) strip.hidden = false;
    const top = bounds.top;
    const bottom = top + bounds.height;
    const signature = [coords.width, coords.height, top, bottom].join('/');
    if (canvas !== lastCanvas || size !== signature) {
      const box = canvas.getBoundingClientRect();
      const parent = host.getBoundingClientRect();
      strip.style.left = (box.left - parent.left + coords.width) + 'px';
      strip.style.top = (box.top - parent.top + top) + 'px';
      strip.style.height = bounds.height + 'px';
      size = signature;
      lastCanvas = canvas;
    }

    const at = (y: number) => coords.yToPrice(y, scale, bounds);
    const a = at(top), b = at(bottom);
    const direction = a < b ? 1 : -1;
    let used = 0;
    // Stagger nearby bells. Keep a tick at each remaining visible pixel in dense clusters.
    const lanes = [-Infinity, -Infinity, -Infinity];
    let i = lowerBound(levels, Math.min(a, b));
    while (i < levels.length && levels[i].level <= Math.max(a, b)) {
      const level = levels[i].level;
      const y = coords.priceToY(level, scale, bounds);
      if (!Number.isFinite(y)) break;
      const lane = lanes.findIndex(last => Math.abs(y - last) >= 19);
      if (lane >= 0) lanes[lane] = y;
      const nextY = y + direction;
      const next = nextY < top || nextY > bottom ? levels.length :
        lowerBound(levels, at(nextY), i + 1);
      let bell = bells[used];
      if (!bell) {
        bell = document.createElement('span');
        bell.className = 'pa-marker';
        bell.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 1 0-12 0c0 5-2.5 6-2.5 8h17C20.5 15 18 14 18 9ZM10 20a2.3 2.3 0 0 0 4 0M12 2v1"/></svg>';
        strip.append(bell);
        bells.push(bell);
      }
      const offset = String(y - top);
      if (bell.dataset.offset !== offset) {
        bell.dataset.offset = offset;
        bell.style.transform = 'translateY(' + offset + 'px)';
      }
      if (bell.dataset.lane !== String(lane)) bell.dataset.lane = String(lane);
      const label = levels[i].symbol + ' alert at ' + level;
      if (bell.title !== label) bell.title = label;
      used++;
      i = next;
    }
    while (bells.length > used) bells.pop()!.remove();
  });
  return {
    refresh: frames.refresh,
    destroy() { frames.destroy(); strip.remove(); },
  };
}
