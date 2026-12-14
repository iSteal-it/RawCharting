import { getDrawingType, registerDrawingType } from '@luxalgo/vela';

export function installPositionPlacement() {
  const position = getDrawingType('position');
  if (!position) return;
  registerDrawingType({
    ...position,
    create(init) {
      const drawing = position.create(init);
      const place = drawing.onPlaced.bind(drawing);
      drawing.onPlaced = (projector) => {
        const [entry, target] = drawing.anchors;
        // Vela computes the stop and target prices but always expands right.
        // Keep the preview's time span unless both clicks share the same x.
        place(projector);
        if (entry && target && entry.time !== target.time && drawing.anchors.length === 3) {
          drawing.anchors[1].time = drawing.anchors[2].time = target.time;
        }
      };
      return drawing;
    },
  });
}

// Keep enough of the header visible to grab a note near the plot edge.
export function noteOrigin(x: number, y: number, width: number, top: number, height: number, minX = 4) {
  return {
    x: Math.max(minX, Math.min(x, Math.max(4, width - 52))),
    y: Math.max(top + 4, Math.min(y, top + height - 34)),
  };
}
