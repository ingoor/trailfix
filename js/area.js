// Saves an area for use without a connection: the background map, and the paths and places that can be edited.
import { OVERPASS } from './config.js';
import { POINTS } from './tags.js';
import { MAP_HOST, SAVED, MAX_TILES, MAX_BYTES, tileKey, tilesOf } from './tiles.js';
import { put, remove, all } from './db.js';
import { distance } from './geo.js';
import { routeName } from './cut.js';

export const MAX_SIDE = 30;   // km
export const sidesOf = ([w, s, e, n]) => [distance([w, (s + n) / 2], [e, (s + n) / 2]) / 1000, distance([w, s], [w, n]) / 1000];

function query(b) {
  const box = `(${b[1].toFixed(5)},${b[0].toFixed(5)},${b[3].toFixed(5)},${b[2].toFixed(5)})`;
  const places = POINTS.map(p => 'nwr' + Object.entries(p.tags).map(([k, v]) => p.also?.[k] ? `["${k}"~"^(${[v, ...p.also[k]].join('|')})$"]` : `["${k}"="${v}"]`).join('') + box + ';').join('');
  return `[out:json][timeout:60];(${places});out meta center;way["highway"]${box}->.w;.w out meta geom;rel(bw.w)["type"="route"];out body;`;
}

async function ask(b) {
  let problem;
  for (const url of [...OVERPASS, OVERPASS[0]]) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query(b) }), signal: AbortSignal.timeout(75000) });
      if (!res.ok) throw new Error('The map data server is busy. Please try again in a minute.');
      const data = await res.json();
      // It reports a time-out in a normal answer; half the paths would look like missing ones.
      if (data.remark && /error|timed out|memory/i.test(data.remark)) throw new Error('The map data server could not finish. Please save a smaller area.');
      return data.elements;
    } catch (e) { problem = e; await new Promise(r => setTimeout(r, 1500)); }
  }
  throw problem instanceof TypeError ? new Error('No connection to the map data server.') : problem;
}

/** Paths and places in a box, in the compact form that is stored. */
export async function fetchData(b, progress = () => {}) {
  const points = new Map(), ways = new Map(), routes = new Map(), cells = [];
  const nx = Math.max(1, Math.ceil((b[2] - b[0]) / 0.12)), ny = Math.max(1, Math.ceil((b[3] - b[1]) / 0.12));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) cells.push([b[0] + (b[2] - b[0]) * i / nx, b[1] + (b[3] - b[1]) * j / ny, b[0] + (b[2] - b[0]) * (i + 1) / nx, b[1] + (b[3] - b[1]) * (j + 1) / ny]);
  for (const [i, cell] of cells.entries()) {
    for (const el of await ask(cell)) {
      if (el.type === 'relation' && el.tags?.type === 'route') routes.set(el.id, el);
      else if (el.tags?.highway && el.geometry) ways.set(el.id, { id: el.id, version: el.version, tags: el.tags, nodes: el.nodes, geom: el.geometry.map(g => [g.lon, g.lat]) });
      else if (el.tags) { const at = el.center || el; points.set(el.type + el.id, { id: el.id, type: el.type, version: el.version, tags: el.tags, lon: at.lon, lat: at.lat }); }
    }
    progress((i + 1) / cells.length);
  }
  // The names of marked trails on each path, for the warning before a path is removed.
  for (const r of routes.values()) for (const m of r.members) {
    const w = m.type === 'way' && ways.get(m.ref);
    if (w && !(w.routes ||= []).includes(routeName(r))) w.routes.push(routeName(r));
  }
  return { points: [...points.values()], ways: [...ways.values()] };
}

async function fetchTiles(b, progress) {
  const cache = await caches.open(SAVED), info = await fetch(MAP_HOST + '/planet');
  if (!info.ok) throw new Error('The background map is not available right now.');
  await cache.put(MAP_HOST + '/planet', info.clone());
  const template = (await info.json()).tiles[0], list = tilesOf(b);
  if (list.length > MAX_TILES) throw new Error('This area is too big. Zoom in and save a smaller one.');
  let next = 0, done = 0, bytes = 0, failed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < list.length && bytes < MAX_BYTES) {
      const url = template.replace('{z}/{x}/{y}', list[next++]);
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (res.ok || res.status === 204) { const body = await res.arrayBuffer(); bytes += body.byteLength; await cache.put(tileKey(url), new Response(body, { headers: { 'content-type': 'application/x-protobuf', date: new Date().toUTCString() } })); }
        else if (res.status !== 404) failed++;
      } catch { failed++; }
      progress(++done / list.length);
    }
  }));
  if (bytes >= MAX_BYTES) throw new Error('This area has too much detail for one download. Zoom in and save it in two parts.');
  if (failed > list.length / 20) throw new Error('Too many parts of the map did not arrive. Please try again with a better connection.');
  return bytes;
}

export async function saveArea({ id = crypto.randomUUID(), name, bbox }, progress = () => {}) {
  const part = { data: 0, tiles: 0 }, show = () => progress((part.data + part.tiles) / 2);
  const [data, bytes] = await Promise.all([fetchData(bbox, v => { part.data = v; show(); }), fetchTiles(bbox, v => { part.tiles = v; show(); })]);
  const area = { id, name, bbox, saved: Date.now(), bytes, ...data };
  await put('areas', area);
  return area;
}

export async function removeArea(area) {
  await remove('areas', area.id);
  const keep = new Set((await all('areas')).filter(a => !a.hidden).flatMap(a => tilesOf(a.bbox))), cache = await caches.open(SAVED);
  await Promise.all(tilesOf(area.bbox).filter(t => !keep.has(t) && Number(t.split('/')[0]) > 6).map(t => cache.delete(`${MAP_HOST}/planet/${t}.pbf`)));
}
