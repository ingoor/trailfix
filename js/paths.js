// Compares a walked track with the mapped paths, and turns a missing section into map data.
import { plane, distance, lineLength, nearestOnSegment, crossing, resample, smooth, simplify, sliceLine, boundsOf, inside, SegmentGrid } from './geo.js';
import { isWalkable, isOffGround, isMotorRoad } from './tags.js';

const STEP = 8;            // spacing of the points that are compared
const NEAR = 20;           // closer than this to a mapped way counts as walking on it
const RETRACE = 10;        // closer than this to the own earlier track counts as walking back
const MIN_LENGTH = 60;     // shorter sections are GPS noise
export const JOIN = 25;    // an end this close to a way is joined to it
const REUSE = 4;           // use an existing node this close instead of adding one

/** GPS fixes to a clean line: inaccurate fixes out, noise evened out. */
export function cleanTrack(fixes) {
  const good = fixes.filter(p => !(p[3] > 35));
  const spaced = [];
  for (const p of good) if (!spaced.length || distance(spaced[spaced.length - 1], p) >= 4) spaced.push(p);
  return smooth(spaced);
}

function gridOf(ways, origin, area) {
  const grid = new SegmentGrid(origin);
  for (const way of ways) {
    if (!isWalkable(way.tags)) continue;
    for (let i = 1; i < way.geom.length; i++) {
      const a = way.geom[i - 1], b = way.geom[i];
      if (area && Math.max(a[0], b[0]) < area[0] || area && Math.min(a[0], b[0]) > area[2] ||
          area && Math.max(a[1], b[1]) < area[1] || area && Math.min(a[1], b[1]) > area[3]) continue;
      grid.add(a, b, { way });
    }
  }
  return grid;
}

/** Share (0-1) of a line that already lies on mapped ways. */
export function mappedShare(line, ways, radius = 12) {
  const pts = resample(line, STEP), grid = gridOf(ways, line[0], boundsOf(line, 100));
  return pts.filter(p => grid.nearest(p, radius)).length / pts.length;
}

/**
 * Sections of a clean track that are not on the map.
 * Returns [{ coords, length, start, end }]; start/end is the way it meets there, 'track' for the own new path, or null.
 */
export function findMissing(track, ways) {
  if (track.length < 2) return [];
  const pts = resample(track, STEP), n = pts.length;
  const grid = gridOf(ways, pts[0], boundsOf(pts, 100)), own = new SegmentGrid(pts[0]);
  const kind = new Array(n), hits = new Array(n);
  for (let i = 0; i < n; i++) {
    hits[i] = grid.nearest(pts[i], NEAR);
    if (hits[i]) { kind[i] = 'mapped'; continue; }
    const back = own.nearest(pts[i], RETRACE, info => i - info.i > 80 / STEP);
    kind[i] = back ? 'back' : 'new';
    if (back) hits[i] = back;
    else if (i && kind[i - 1] === 'new') own.add(pts[i - 1], pts[i], { i });
  }
  // Switchbacks come close to themselves for a moment. Only a long stretch means walking back.
  eachBlock(kind, (type, from, to) => { if (type === 'back' && (to - from + 1) * STEP < 120) for (let i = from; i <= to; i++) { kind[i] = 'new'; hits[i] = null; } });
  // Crossing a mapped way does not end a new path; walking along it does.
  eachBlock(kind, (type, from, to) => {
    if (type !== 'mapped' || !from || to === n - 1 || kind[from - 1] !== 'new' || kind[to + 1] !== 'new') return;
    if ((to - from + 1) * STEP > 72) return;
    let mid = from;
    for (let i = from; i <= to; i++) if (hits[i].d < hits[mid].d) mid = i;
    const p = grid.plane.to(pts[from - 1]), q = grid.plane.to(pts[to + 1]), { a, b } = hits[mid].seg;
    const turn = Math.abs(Math.atan2(q[1] - p[1], q[0] - p[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])) % Math.PI;
    if (Math.min(turn, Math.PI - turn) > Math.PI / 6) for (let i = from; i <= to; i++) kind[i] = 'new';
  });
  const out = [];
  eachBlock(kind, (type, from, to) => {
    if (type !== 'new') return;
    let turned = false;
    if (kind[to + 1] === 'back') {
      const early = hits[to + 1].info.i;
      if (to + 1 - early < 170 / STEP) { to = Math.round((to + 1 + early) / 2); turned = true; }
    }
    const start = reach(from, -1), end = turned ? { i: to, meets: null } : reach(to, 1);
    const coords = simplify(sliceLine(track, start.i * STEP, end.i * STEP), 3), length = lineLength(coords);
    if ((to - from) * STEP >= MIN_LENGTH && coords.length > 1) out.push({ coords, length, start: start.meets, end: end.meets });
  });
  return out;

  // Follows the track to the spot where it is closest to the way that it comes from or goes to.
  function reach(i, dir) {
    let j = i + dir;
    if (j < 0 || j >= n || !hits[j]) return { i, meets: null };
    const meets = hits[j].info.way || 'track';
    while (hits[j + dir] && hits[j].d > 2 && hits[j + dir].d < hits[j].d) j += dir;
    return { i: j, meets };
  }
}

function eachBlock(list, fn) {
  const blocks = [];
  for (let i = 0; i < list.length;) { let j = i; while (j + 1 < list.length && list[j + 1] === list[i]) j++; blocks.push([list[i], i, j]); i = j + 1; }
  for (const b of blocks) fn(...b);
}

/**
 * Puts a point, such as a gate, on the nearest way. Returns { node, isNew, changedWays, distance }, or null without a way close by.
 * Junctions are avoided: a gate there would close every path that meets in it.
 */
export function planOnWay({ lon, lat }, data) {
  const pl = plane([lon, lat]), users = new Map();
  let best = null;
  for (const way of data.ways.values()) {
    if (!isWalkable(way.tags) || isMotorRoad(way.tags)) continue;
    for (const id of new Set(way.nodes)) users.set(id, (users.get(id) || 0) + 1);
    for (let i = 1; i < way.nodes.length; i++) {
      const a = data.nodes.get(way.nodes[i - 1]), b = data.nodes.get(way.nodes[i]);
      if (!a || !b || a === b) continue;
      const pa = pl.to([a.lon, a.lat]), pb = pl.to([b.lon, b.lat]), hit = nearestOnSegment([0, 0], pa, pb);
      if (hit.d <= JOIN && (!best || hit.d < best.d)) best = { ...hit, a, b, pa, pb };
    }
  }
  if (!best) return null;
  const { a, b, pa, pb } = best, len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  for (const [node, gap] of [[a, best.t * len], [b, (1 - best.t) * len]]) {
    if (gap <= REUSE && users.get(node.id) === 1 && !Object.keys(node.tags || {}).length) return { node, isNew: false, changedWays: [], distance: best.d };
  }
  const room = Math.min(REUSE + 1, len / 2) / len, t = Math.max(room, Math.min(1 - room, best.t));
  const [x, y] = pl.from([pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1])]), node = { id: -1, lon: x, lat: y, tags: {} };
  const changedWays = [];
  for (const way of data.ways.values()) {
    const nodes = way.nodes.flatMap((id, i) => {
      const next = way.nodes[i + 1];
      return (id === a.id && next === b.id) || (id === b.id && next === a.id) ? [id, node.id] : [id];
    });
    if (nodes.length !== way.nodes.length) changedWays.push({ ...way, nodes });
  }
  return { node, isNew: true, changedWays, distance: best.d };
}

/**
 * Map data for a new path, joined to the ways in `data` ({ nodes: Map, ways: Map }).
 * Returns { nodes, ways, changedWays, joined: { start, end }, crossings }. New elements have negative ids.
 */
export function planPath({ coords, tags, joinStart = true, joinEnd = true }, data) {
  const pl = plane(coords[0]);
  const area = boundsOf(coords, 100);
  const segments = [], usedBy = new Map();
  for (const way of data.ways.values()) {
    if (!isWalkable(way.tags) || isMotorRoad(way.tags) || isOffGround(way.tags)) continue;
    for (let i = 1; i < way.nodes.length; i++) {
      const a = data.nodes.get(way.nodes[i - 1]), b = data.nodes.get(way.nodes[i]);
      if (!a || !b || a === b) continue;
      const pa = [a.lon, a.lat], pb = [b.lon, b.lat];
      if (!inside(pa, area) && !inside(pb, area) && !nearLine(pa, pb)) continue;
      segments.push({ way, a, b, pa: pl.to(pa), pb: pl.to(pb) });
    }
  }
  function nearLine(pa, pb) { const box = boundsOf([pa, pb]); return box[0] <= area[2] && box[2] >= area[0] && box[1] <= area[3] && box[3] >= area[1]; }

  let nextId = -1;
  const newNodes = [], splits = new Map();
  const makeNode = pos => { const [lon, lat] = pl.from(pos), node = { id: nextId--, lon, lat, tags: {} }; newNodes.push(node); return node; };
  const touch = (node, way) => { if (!usedBy.has(node.id)) usedBy.set(node.id, new Set()); usedBy.get(node.id).add(way.id); };

  // The node where the new path meets a segment: one that is there already, or a new one in that way.
  function nodeOn(seg, point) {
    const gap = q => Math.hypot(q[0] - point[0], q[1] - point[1]);
    const da = gap(seg.pa), db = gap(seg.pb);
    if (Math.min(da, db) <= REUSE) return da <= db ? seg.a : seg.b;
    const key = seg.a.id < seg.b.id ? `${seg.a.id},${seg.b.id}` : `${seg.b.id},${seg.a.id}`;
    const list = splits.get(key) || [];
    const there = list.find(s => gap(s.pos) <= REUSE);
    if (there) return there.node;
    const node = makeNode(point);
    list.push({ node, pos: point });
    splits.set(key, list);
    return node;
  }
  const posOf = node => pl.to([node.lon, node.lat]);

  // The line as a list of { pos, node }: node is set where it shares one with the map.
  let line = coords.map(c => ({ pos: pl.to(c), node: null }));
  const joined = { start: null, end: null };
  if (joinEnd) joined.end = joinLast();
  line.reverse();
  if (joinStart) joined.start = joinLast();
  line.reverse();

  function joinLast() {
    const last = line[line.length - 1];
    let best = null;
    for (const seg of segments) {
      const hit = nearestOnSegment(last.pos, seg.pa, seg.pb);
      if (hit.d <= JOIN && (!best || hit.d < best.d)) best = { ...hit, seg };
    }
    if (!best) return joinSelf(last) ? 'self' : null;
    // Walked a little past the junction: end the path at the junction.
    let back = 0;
    for (let i = line.length - 1; i > 0 && back < JOIN + 5; i--) {
      const p = line[i].pos, q = line[i - 1].pos;
      for (const seg of segments) {
        if (seg.way !== best.seg.way) continue;
        const x = crossing(p, q, seg.pa, seg.pb);
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (x && back + x.t * len <= JOIN + 5 && (i > 1 || (1 - x.t) * len > 5)) {
          const node = nodeOn(seg, x.point);
          line = line.slice(0, i).concat({ pos: posOf(node), node });
          touch(node, seg.way);
          return seg.way;
        }
      }
      back += Math.hypot(q[0] - p[0], q[1] - p[1]);
    }
    const node = nodeOn(best.seg, best.point), item = { pos: posOf(node), node };
    if (best.d < 6 && line.length > 1) line[line.length - 1] = item; else line.push(item);
    touch(node, best.seg.way);
    return best.seg.way;
  }

  // The end of a round path meets the path itself.
  function joinSelf(last) {
    let along = 0, best = null;
    for (let i = line.length - 1; i > 0; i--) {
      const p = line[i].pos, q = line[i - 1].pos, len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (along > 80) {
        const hit = nearestOnSegment(last.pos, p, q);
        if (hit.d <= JOIN && (!best || hit.d < best.d)) best = { ...hit, i };
      }
      along += len;
    }
    if (!best) return false;
    const near = [line[best.i], line[best.i - 1]].find(v => Math.hypot(v.pos[0] - best.point[0], v.pos[1] - best.point[1]) <= REUSE);
    const vertex = near || { pos: best.point, node: null };
    if (!near) line.splice(best.i, 0, vertex);
    if (best.d < 6) line[line.length - 1] = vertex; else line.push(vertex);
    return true;
  }

  // Shared nodes where the new path crosses mapped ways, so that routes can turn there.
  const ends = [line[0], line[line.length - 1]].filter(v => v.node);
  let crossings = 0;
  const full = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1].pos, q = line[i].pos, found = [];
    for (const seg of segments) {
      const x = crossing(p, q, seg.pa, seg.pb);
      if (!x) continue;
      if (ends.some(e => usedBy.get(e.node.id)?.has(seg.way.id) && Math.hypot(e.pos[0] - x.point[0], e.pos[1] - x.point[1]) < 12)) continue;
      found.push({ ...x, seg });
    }
    found.sort((a, b) => a.t - b.t);
    for (const x of found) {
      const node = nodeOn(x.seg, x.point);
      if (full.some(v => v.node === node) || ends.some(e => e.node === node)) continue;
      full.push({ pos: posOf(node), node });
      crossings++;
    }
    full.push(line[i]);
  }

  for (const v of full) v.node ||= makeNode(v.pos);
  const ids = full.map(v => v.node.id).filter((id, i, all) => id !== all[i - 1]);
  if (new Set(ids).size < 2) throw new Error('The path is too short.');

  const ways = [];
  for (let i = 0; i < ids.length - 1; i += 1899) ways.push({ id: nextId--, tags, nodes: ids.slice(i, i + 1900) });

  const changedWays = [];
  if (splits.size) for (const way of data.ways.values()) {
    const nodes = [way.nodes[0]];
    for (let i = 1; i < way.nodes.length; i++) {
      const a = way.nodes[i - 1], b = way.nodes[i], list = splits.get(a < b ? `${a},${b}` : `${b},${a}`);
      if (list) {
        const from = posOf(data.nodes.get(a));
        nodes.push(...list.map(s => [Math.hypot(s.pos[0] - from[0], s.pos[1] - from[1]), s.node.id]).sort((x, y) => x[0] - y[0]).map(x => x[1]));
      }
      nodes.push(b);
    }
    if (nodes.length !== way.nodes.length) changedWays.push({ ...way, nodes });
  }
  return { nodes: newNodes, ways, changedWays, joined, crossings };
}
