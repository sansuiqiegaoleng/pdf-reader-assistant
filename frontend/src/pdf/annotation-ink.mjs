export const defaultInkWidth = 1;
export const inkWidths = [1, 2, 4, 6, 8];
export const maxInkPoints = 8192;

const round = (value) => Math.round(value * 1e6) / 1e6;

export function inkSample(event, rect, previous) {
  const normalize = (value) => round(Math.max(0, Math.min(1, value)));
  const pressure = event.pointerType !== "pen" ? .5
    : event.type === "pointerup" ? previous.pressure : event.pressure;
  return {
    x: normalize((event.clientX - rect.left) / rect.width),
    y: normalize((event.clientY - rect.top) / rect.height),
    pressure: normalize(pressure),
  };
}

export function inkAnnotation(points, inkWidth) {
  const x = Math.min(...points.map((point) => point.x));
  const y = Math.min(...points.map((point) => point.y));
  const inkPoints = points.map((point) => ({
    x: round(point.x - x), y: round(point.y - y), pressure: point.pressure,
  }));
  return { x, y, inkWidth, inkPoints };
}

// Adapted from linjc/smooth-signature (MIT), drawSmoothLine and drawCurveLine.
// https://github.com/linjc/smooth-signature/blob/master/src/index.ts
// The license is distributed in public/vendor/smooth-signature/LICENSE.
function penPoint(point, viewport, width) {
  // Keep a hard pen's hairlines legible at small Chinese character sizes.
  const diameter = Math.round(width * (.7 + .6 * point.pressure) * 32) / 32;
  return { x: point.x * viewport.width, y: point.y * viewport.height, radius: diameter / 2 };
}

function between(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// Commit only the section behind the tip. A sharp turn goes through the
// actual sample so that a short hook or a square corner survives smoothing.
function advance(state, next, draw) {
  const { tip, previous } = state;
  if (!tip) {
    state.start = state.tip = next;
    return;
  }
  const dx = next.x - tip.x;
  const dy = next.y - tip.y;
  let corner = false;
  if (previous) {
    const ax = tip.x - previous.x;
    const ay = tip.y - previous.y;
    corner = ax * dx + ay * dy < .4 * Math.hypot(ax, ay) * Math.hypot(dx, dy);
  }
  const ratio = Math.abs(dx) + Math.abs(dy) <= 1 ? .5 : .3;
  const straightStart = !previous || corner;
  const end = straightStart ? tip : between(tip, next, ratio);
  if (previous) draw(state.start, corner ? null : tip, end, tip.radius * 2);
  state.start = end;
  if (straightStart || ratio < .5) {
    state.start = between(tip, next, 1 - ratio);
    draw(end, null, state.start, tip.radius + next.radius);
  }
  state.previous = tip;
  state.tip = next;
}

function paint(painter, from, control, to, width) {
  painter.beginPath();
  painter.lineWidth = width;
  painter.moveTo(from.x, from.y);
  if (control) painter.quadraticCurveTo(control.x, control.y, to.x, to.y);
  else painter.lineTo(to.x, to.y);
  painter.stroke();
}

function clearArea(painter, bounds) {
  if (!bounds) return;
  const [left, top, right, bottom] = bounds;
  const { a, d } = painter.getTransform();
  painter.clearRect(left - 2 / a, top - 2 / d, right - left + 4 / a, bottom - top + 4 / d);
}

function expand(bounds, point, padding) {
  const box = bounds ?? [Infinity, Infinity, -Infinity, -Infinity];
  box[0] = Math.min(box[0], point.x - padding);
  box[1] = Math.min(box[1], point.y - padding);
  box[2] = Math.max(box[2], point.x + padding);
  box[3] = Math.max(box[3], point.y + padding);
  return box;
}

export class InkPreview {
  constructor(fixed, active, viewport, width, color) {
    this.fixed = fixed;
    this.active = active;
    this.viewport = viewport;
    this.width = width;
    this.draw = (from, control, to, size) => paint(fixed, from, control, to, size);
    for (const painter of [fixed, active]) {
      painter.setTransform(painter.canvas.width / viewport.width, 0, 0, painter.canvas.height / viewport.height, 0, 0);
      painter.strokeStyle = color;
      painter.lineCap = "round";
    }
  }

  append(point) {
    const sample = penPoint(point, this.viewport, this.width);
    this.bounds = expand(this.bounds, sample, this.width);
    advance(this, sample, this.draw);
  }

  paint() {
    // Show the latest sample immediately, including a tap or two-point stroke.
    clearArea(this.active, this.activeBounds);
    const { start, tip, width } = this;
    paint(this.active, start, null, tip, tip.radius * 2);
    this.activeBounds = expand(expand(null, start, width), tip, width);
  }

  clear() {
    clearArea(this.fixed, this.bounds);
    clearArea(this.active, this.activeBounds);
    this.bounds = this.activeBounds = undefined;
    this.previous = this.tip = this.start = undefined;
  }
}

export function inkGeometry(item, viewport) {
  const points = item.inkPoints.map((point) => penPoint({
    x: item.x + point.x, y: item.y + point.y, pressure: point.pressure,
  }, viewport, item.inkWidth));
  const state = {};
  const runs = [];
  let bounds;
  // Group equal widths to keep the SVG and PDF compact.
  function draw(from, control, to, width) {
    let run = runs.at(-1);
    if (!run || run.width !== width) {
      run = { width, start: from, segments: [] };
      runs.push(run);
    }
    run.segments.push({ control, to });
  }
  for (const point of points) {
    bounds = expand(bounds, point, item.inkWidth * .67);
    advance(state, point, draw);
  }
  draw(state.start, null, state.tip, state.tip.radius * 2);
  return { points, runs, bounds };
}

// Sample the eraser sweep in screen pixels, even for fast pointer movements.
export function hitsInk(geometry, viewport, scale, from, to) {
  const radius = 8 / scale;
  const start = { x: from.x * viewport.width, y: from.y * viewport.height };
  const dx = to.x * viewport.width - start.x;
  const dy = to.y * viewport.height - start.y;
  const { points, bounds: [left, top, right, bottom] } = geometry;
  if (Math.max(start.x, start.x + dx) < left - radius || Math.min(start.x, start.x + dx) > right + radius ||
      Math.max(start.y, start.y + dy) < top - radius || Math.min(start.y, start.y + dy) > bottom + radius) return false;

  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / radius));
  for (let i = 0; i <= steps; i++) {
    const x = start.x + dx * i / steps;
    const y = start.y + dy * i / steps;
    for (let j = 0; j < points.length; j++) {
      const a = points[j - 1] ?? points[j];
      const b = points[j];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const lengthSquared = vx * vx + vy * vy;
      const projection = lengthSquared ? ((x - a.x) * vx + (y - a.y) * vy) / lengthSquared : 0;
      const t = Math.max(0, Math.min(1, projection));
      const width = a.radius + t * (b.radius - a.radius);
      if ((x - a.x - vx * t) ** 2 + (y - a.y - vy * t) ** 2 <= (radius + width) ** 2) return true;
    }
  }
  return false;
}

export function inkPath(run, format = (operator, values) => [operator, ...values].join(" ")) {
  let from = run.start;
  const commands = [format("M", [round(from.x), round(from.y)])];
  for (const { control, to } of run.segments) {
    if (control) {
      // PDF represents quadratic curves as equivalent cubic Beziers.
      const a = between(from, control, 2 / 3);
      const b = between(to, control, 2 / 3);
      commands.push(format("C", [a.x, a.y, b.x, b.y, to.x, to.y].map(round)));
    } else {
      commands.push(format("L", [round(to.x), round(to.y)]));
    }
    from = to;
  }
  return commands.join(" ");
}
