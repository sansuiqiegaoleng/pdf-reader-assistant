export const defaultInkWidth = 2;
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

export function inkPoint(point, viewport, width) {
  return {
    x: point.x * viewport.width,
    y: point.y * viewport.height,
    radius: width * (.45 + 1.1 * point.pressure) / 2,
  };
}

export function inkGeometry(item, viewport) {
  const points = item.inkPoints.map((point) => inkPoint({
    ...point, x: item.x + point.x, y: item.y + point.y,
  }, viewport, item.inkWidth));
  const bounds = [
    Math.min(...points.map(({ x, radius }) => x - radius)),
    Math.min(...points.map(({ y, radius }) => y - radius)),
    Math.max(...points.map(({ x, radius }) => x + radius)),
    Math.max(...points.map(({ y, radius }) => y + radius)),
  ];
  return { points, bounds };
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

export function traceInkPoint(path, point, previous) {
  const { x, y, radius: r } = point;
  if (previous) {
    const { x: px, y: py, radius: pr } = previous;
    const distance = Math.hypot(x - px, y - py);
    if (distance > 0) {
      const nx = (py - y) / distance;
      const ny = (x - px) / distance;
      path.moveTo(px + nx * pr, py + ny * pr);
      path.lineTo(px - nx * pr, py - ny * pr);
      path.lineTo(x - nx * r, y - ny * r);
      path.lineTo(x + nx * r, y + ny * r);
      path.closePath();
    }
  }
  const k = r * .5522847498;
  path.moveTo(x + r, y);
  path.bezierCurveTo(x + r, y + k, x + k, y + r, x, y + r);
  path.bezierCurveTo(x - k, y + r, x - r, y + k, x - r, y);
  path.bezierCurveTo(x - r, y - k, x - k, y - r, x, y - r);
  path.bezierCurveTo(x + k, y - r, x + r, y - k, x + r, y);
  path.closePath();
}

export function inkPath(points, format = (operator, values) => [operator, ...values].join(" ")) {
  const commands = [];
  const command = (operator) => (...values) => commands.push(format(operator, values.map(round)));
  const path = { moveTo: command("M"), lineTo: command("L"), bezierCurveTo: command("C"), closePath: command("Z") };
  points.forEach((point, index) => traceInkPoint(path, point, points[index - 1]));
  return commands.join(" ");
}
