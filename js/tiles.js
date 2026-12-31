// Which map tiles an area needs, and the name under which each is stored. Shared with the tests.
export const MAP_HOST = 'https://tiles.openfreemap.org';
export const SAVED = 'trailfix-map';
export const MAX_TILES = 3000, MAX_BYTES = 50e6;   // OpenFreeMap's limits for one offline download

/** Tile addresses contain the week of the map. Without it, a saved tile is still found next week. */
export const tileKey = url => url.replace(/\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/, '/planet/$1');

export function tilesOf([w, s, e, n]) {
  const out = [];
  for (let z = 0; z <= 14; z++) {
    const size = 2 ** z, clamp = v => Math.max(0, Math.min(size - 1, Math.floor(v)));
    const x = lon => clamp((lon + 180) / 360 * size);
    const y = lat => clamp((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * size);
    for (let i = x(w); i <= x(e); i++) for (let j = y(n); j <= y(s); j++) out.push(`${z}/${i}/${j}`);
  }
  return out;
}
