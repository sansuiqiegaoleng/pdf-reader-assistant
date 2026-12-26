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
