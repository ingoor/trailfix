// Geometry on small areas. Positions are [lon, lat]; distances are in metres.
const R = 6371008.8, RAD = Math.PI / 180;

export const round7 = v => Math.round(v * 1e7) / 1e7;

/** Flat metre grid around an origin: exact enough for the few km a path covers. */
export function plane(origin) {
  const kx = R * RAD * Math.cos(origin[1] * RAD), ky = R * RAD;
  return {
    to: p => [(p[0] - origin[0]) * kx, (p[1] - origin[1]) * ky],
    from: q => [origin[0] + q[0] / kx, origin[1] + q[1] / ky],
  };
}

export function distance(a, b) {
  const dx = (b[0] - a[0]) * RAD * Math.cos((a[1] + b[1]) / 2 * RAD), dy = (b[1] - a[1]) * RAD;
  return R * Math.hypot(dx, dy);
}

export function lineLength(line) {
  let sum = 0;
  for (let i = 1; i < line.length; i++) sum += distance(line[i - 1], line[i]);
  return sum;
}

/** Closest point of segment a-b to p, all in plane coordinates. */
export function nearestOnSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const point = [a[0] + t * dx, a[1] + t * dy];
  return { t, point, d: Math.hypot(p[0] - point[0], p[1] - point[1]) };
}

/** Crossing of a-b and c-d in plane coordinates, or null. t runs along a-b, u along c-d. */
export function crossing(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const q = [c[0] - a[0], c[1] - a[1]];
  const t = (q[0] * s[1] - q[1] * s[0]) / den, u = (q[0] * r[1] - q[1] * r[0]) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, point: [a[0] + t * r[0], a[1] + t * r[1]] };
}

/** Douglas-Peucker, without recursion so that long tracks are safe. */
export function simplify(line, tolerance) {
  if (line.length < 3) return line.slice();
  const pl = plane(line[0]), pts = line.map(pl.to), keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let worst = 0, at = -1;
    for (let i = from + 1; i < to; i++) {
      const { d } = nearestOnSegment(pts[i], pts[from], pts[to]);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tolerance) { keep[at] = 1; stack.push([from, at], [at, to]); }
  }
  return line.filter((_, i) => keep[i]);
}

/** Evens out GPS noise with a short weighted average; the ends stay where they are. */
export function smooth(line) {
  return line.map((p, i) => {
    if (i === 0 || i === line.length - 1) return p.slice(0, 2);
    const a = line[i - 1], b = line[i + 1];
    return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4];
  });
}

/** Points every `step` metres along the line, the last point included. */
export function resample(line, step) {
  if (!line.length) return [];
  const out = [line[0].slice(0, 2)];
  let rest = step;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], len = distance(a, b);
    let at = rest;
    while (at <= len) {
      out.push([a[0] + (b[0] - a[0]) * at / len, a[1] + (b[1] - a[1]) * at / len]);
      at += step;
    }
    rest = at - len;
  }
  const last = line[line.length - 1];
  if (distance(out[out.length - 1], last) > step / 4) out.push(last.slice(0, 2));
  return out;
}

/** [west, south, east, north] around points, widened by a margin in metres. */
export function boundsOf(points, margin = 0) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const my = margin / (R * RAD), mx = my / Math.max(0.05, Math.cos((s + n) / 2 * RAD));
  return [w - mx, s - my, e + mx, n + my];
}

export const inside = (p, b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
export const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** Looks up segments near a point without checking all of them. */
export class SegmentGrid {
  constructor(origin, cell = 60) { this.plane = plane(origin); this.cell = cell; this.cells = new Map(); }
  add(a, b, info) {
    const p = this.plane.to(a), q = this.plane.to(b), c = this.cell, seg = { a: p, b: q, info };
    const x0 = Math.floor(Math.min(p[0], q[0]) / c), x1 = Math.floor(Math.max(p[0], q[0]) / c);
    const y0 = Math.floor(Math.min(p[1], q[1]) / c), y1 = Math.floor(Math.max(p[1], q[1]) / c);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = x + ',' + y, list = this.cells.get(key);
      if (list) list.push(seg); else this.cells.set(key, [seg]);
    }
  }
  /** Nearest accepted segment within `radius` (at most one cell). */
  nearest(point, radius, accept) {
    const p = this.plane.to(point), c = this.cell, x = Math.floor(p[0] / c), y = Math.floor(p[1] / c);
    let best = null;
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      for (const seg of this.cells.get(i + ',' + j) || []) {
        if (accept && !accept(seg.info)) continue;
        const hit = nearestOnSegment(p, seg.a, seg.b);
        if (hit.d <= radius && (!best || hit.d < best.d)) best = { ...hit, seg, info: seg.info };
      }
    }
    if (best) best.lonlat = this.plane.from(best.point);
    return best;
  }
}

/** The part of a line between two distances from its start. */
export function sliceLine(line, from, to) {
  const out = [];
  let at = 0;
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], len = distance(a, b), end = at + len;
    if (len && end >= from && at <= to) {
      if (!out.length) out.push(from > at ? mix(a, b, (from - at) / len) : a);
      out.push(end > to ? mix(a, b, (to - at) / len) : b);
    }
    at = end;
  }
  return out;
}
