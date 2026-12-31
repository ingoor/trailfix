// Decides which part of the map still needs its paths and places, so that they appear without saving an area.
const GRID = 25;                         // squares of 1/25 degree, about 4 km
const MAX_SPAN = 0.1;                    // degrees; on a wider view the data would be too much
const HALF_HOUR = 1800e3, DAY = 864e5;
export const KEEP = 14 * DAY, MAX_KEPT = 40;

export const isTooWide = v => v[2] - v[0] > MAX_SPAN || v[3] - v[1] > MAX_SPAN;
const holds = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];

/** The squares of the view that no area covers. With `now`, areas that are not recent do not count. */
function missing(view, areas, now) {
  const use = now ? areas.filter(a => now - a.saved < (a.hidden ? HALF_HOUR : DAY)) : areas, out = [];
  for (let x = Math.floor(view[0] * GRID); x / GRID < view[2]; x++) for (let y = Math.floor(view[1] * GRID); y / GRID < view[3]; y++) {
    const cell = [x / GRID, y / GRID, (x + 1) / GRID, (y + 1) / GRID];
    const seen = [Math.max(cell[0], view[0]), Math.max(cell[1], view[1]), Math.min(cell[2], view[2]), Math.min(cell[3], view[3])];
    if (!use.some(a => holds(a.bbox, seen))) out.push(cell);
  }
  return out;
}
/** The box to load for a view [west, south, east, north], or null when nothing is needed. */
export function boxToLoad(view, areas, now) {
  if (isTooWide(view)) return null;
  const cells = missing(view, areas, now);
  return cells.length ? [0, 1, 2, 3].map(i => Math[i < 2 ? 'min' : 'max'](...cells.map(c => c[i]))) : null;
}
/** Whether something in the view has never been loaded, so that an empty map says nothing. */
export const isUnknown = (view, areas) => isTooWide(view) ? !areas.some(a => holds(a.bbox, view)) : missing(view, areas).length > 0;

/** Loaded parts that a new one replaces, and the oldest ones when there are too many. */
export function toDrop(areas, bbox) {
  const own = areas.filter(a => a.auto), inside = own.filter(a => holds(bbox, a.bbox)), rest = own.filter(a => !inside.includes(a)).sort((a, b) => b.saved - a.saved);
  return [...inside, ...rest.slice(MAX_KEPT - 1)];
}
