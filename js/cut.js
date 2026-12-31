// Takes a section out of a path, or marks it as closed or overgrown.
import { plane, nearestOnSegment, distance, lineLength } from './geo.js';

const REUSE = 4;
export const CUTTABLE = /^(path|track|footway|steps|bridleway|cycleway)$/;
/** Where a mark may be next to the path. The path can have been drawn better since the map was saved. */
const REACH = 25;

export const ACTIONS = {
  gone: { label: 'Gone', hint: 'Nothing is left of it, or it never existed. Removes it from the map' },
  closed: { label: 'Closed', hint: 'It is there, but nobody may enter. If you can pass a gate on foot, add a gate instead' },
  overgrown: { label: 'Overgrown', hint: 'It is there, but hard to see or to pass' },
};

/** The tags of a section after the action. */
export function tagsAfter(action, tags) {
  const out = { ...tags };
  if (action === 'closed') {
    out.access = 'no';
    // A permission for one group would still let route planners through.
    for (const k of ['foot', 'bicycle', 'horse', 'vehicle', 'motor_vehicle']) if (/^(yes|designated|permissive|official|destination)$/.test(out[k])) delete out[k];
  }
  if (action === 'overgrown') {
    out.obstacle = 'vegetation';
    if (out.highway !== 'track' && !/^(horrible|no)$/.test(out.trail_visibility)) out.trail_visibility = 'bad';
  }
  return out;
}

const posOf = n => [n.lon, n.lat];

function nearestIn(nodes, data, pos) {
  const pl = plane(pos);
  let best = null;
  for (let i = 1; i < nodes.length; i++) {
    const a = data.nodes.get(nodes[i - 1]), b = data.nodes.get(nodes[i]);
    if (!a || !b) continue;
    const pa = pl.to(posOf(a)), pb = pl.to(posOf(b)), hit = nearestOnSegment([0, 0], pa, pb);
    if (!best || hit.d < best.d - 1e-6) best = { ...hit, i, a, b, toA: Math.hypot(hit.point[0] - pa[0], hit.point[1] - pa[1]), toB: Math.hypot(hit.point[0] - pb[0], hit.point[1] - pb[1]), lonlat: pl.from(hit.point) };
  }
  return best;
}

export const CHANGED = 'Someone else changed this path after your map was downloaded. Update the offline area, delete this change and mark the section again.';

/** Finds the way again; after an earlier cut the section can belong to a new one. */
export function findWay({ osmId, from, to, whole }, data) {
  const fits = (way, reach) => way && [from, to].every(p => { const hit = nearestIn(way.nodes, data, p); return hit && hit.d <= reach; });
  const same = data.ways.get(osmId);
  if (same && (whole || fits(same, REACH))) return same;
  for (const way of data.ways.values()) if (CUTTABLE.test(way.tags?.highway) && fits(way, 3)) return way;
  return null;
}

/**
 * Splits a way at two positions. data ({ nodes, ways }) is not changed.
 * Returns { before, section, after, nodes (new ones), others (ways that share the split spots), closed }, or null when nothing lies between.
 */
export function split(way, { from, to, whole }, data) {
  if (whole) return { before: null, section: way.nodes, after: null, nodes: [], others: [], closed: false };
  const nodes = new Map(data.nodes), ways = new Map([[way.id, way.nodes]]), created = [];
  for (const w of data.ways.values()) if (w.id !== way.id) ways.set(w.id, w.nodes);
  const mark = pos => {
    const hit = nearestIn(ways.get(way.id), { nodes }, pos);
    if (Math.min(hit.toA, hit.toB) <= REUSE) return { id: hit.toA <= hit.toB ? hit.a.id : hit.b.id, near: hit.toA <= hit.toB ? hit.i - 1 : hit.i };
    const node = { id: -1 - created.length, lon: hit.lonlat[0], lat: hit.lonlat[1], tags: {} }, a = hit.a.id, b = hit.b.id;
    created.push(node); nodes.set(node.id, node);
    for (const [id, list] of ways) {
      let changed = false;
      const next = list.flatMap((n, i) => { const m = list[i + 1]; if ((n === a && m === b) || (n === b && m === a)) { changed = true; return [n, node.id]; } return [n]; });
      if (changed) ways.set(id, next);
    }
    return { id: node.id, near: hit.i };
  };
  const p = mark(from), q = mark(to), list = ways.get(way.id);
  // A way can pass the same node twice: take the visit that was marked.
  const index = m => { let best = -1; list.forEach((n, i) => { if (n === m.id && (best < 0 || Math.abs(i - m.near) < Math.abs(best - m.near))) best = i; }); return best; };
  let [lo, hi] = [index(p), index(q)].sort((x, y) => x - y);
  const others = [...ways].filter(([id, l]) => id !== way.id && l !== data.ways.get(id)?.nodes).map(([id, l]) => ({ ...data.ways.get(id), nodes: l }));
  const length = l => lineLength(l.map(id => posOf(nodes.get(id))));
  if (list[0] === list[list.length - 1] && list.length > 3) {
    if (list[lo] === list[hi]) return null;
    const one = list.slice(lo, hi + 1), two = [...list.slice(hi, -1), ...list.slice(0, lo + 1)];
    const [section, rest] = length(one) <= length(two) ? [one, two] : [two, one];
    return { before: null, section, after: rest, nodes: created, others, closed: true, all: nodes };
  }
  if (lo === hi) return null;
  const part = l => l.length > 1 ? l : null;
  return { before: part(list.slice(0, lo + 1)), section: list.slice(lo, hi + 1), after: part(list.slice(hi)), nodes: created, others, closed: false, all: nodes };
}

/** The nearest spot on a way: { lonlat, d in metres }. */
export const onWay = (way, pos, data) => nearestIn(way.nodes, data, pos);

/** The section as a line, for showing it. */
export function sectionLine(way, marks, data) {
  const s = split(way, marks, data);
  return s && s.section.map(id => posOf((s.all || data.nodes).get(id)));
}

export const routeName = r => r.tags.name || r.tags['name:en'] || r.tags.ref || 'without a name';

/** Puts the parts of a way in the place of the way in a relation. Parts are given in the direction of the way. */
function replaceMember(relation, wayId, parts, nodesOf) {
  const ends = ref => { const n = nodesOf(ref); return n ? [n[0], n[n.length - 1]] : []; };
  const [first] = ends(wayId), last = ends(wayId)[1], all = relation.members;
  return { ...relation, members: all.flatMap((m, i) => {
    if (m.type !== 'way' || m.ref !== wayId) return [m];
    const side = o => o?.type === 'way' ? ends(o.ref) : [], prev = side(all[i - 1]), next = side(all[i + 1]);
    const backwards = first !== last && (prev.includes(last) && !prev.includes(first) || (!prev.includes(first) && next.includes(first) && !next.includes(last)));
    return (backwards ? [...parts].reverse() : parts).map(ref => ({ ...m, ref }));
  }) };
}

/**
 * The change for the map. stop(text, final) reports what needs a decision; final means that this app cannot do it.
 */
export function planCut(edit, way, data, stop, merge) {
  const cut = split(way, edit, data);
  if (!cut) stop('The section is too short.', true);
  const nodeAt = id => (cut.all || data.nodes).get(id), length = l => lineLength(l.map(id => posOf(nodeAt(id))));
  // Never removes or marks more or less than what was shown.
  if (Math.abs(length(cut.section) - edit.length) > Math.max(30, edit.length * 0.15)) stop(CHANGED, true);
  const gone = edit.action === 'gone', change = { create: { nodes: cut.nodes, ways: [] }, modify: { nodes: [], ways: [...cut.others], relations: [] }, remove: { nodes: [], ways: [] } };
  const relations = [...data.relations.values()].filter(r => r.members.some(m => m.type === 'way' && m.ref === way.id));

  // The longest part that stays keeps the number of the way, and with it its history.
  const parts = [cut.before, cut.section, cut.after].map((nodes, i) => nodes && { nodes, mine: i === 1 }).filter(p => p && !(gone && p.mine));
  const keeper = parts.reduce((a, b) => !a || length(b.nodes) > length(a.nodes) ? b : a, null);
  let next = -100;
  for (const p of parts) {
    p.id = p === keeper ? way.id : next--;
    p.tags = p.mine ? merge(edit.base.tags, tagsAfter(edit.action, edit.base.tags), way.tags, edit.force) : way.tags;
    if (p !== keeper) change.create.ways.push({ id: p.id, nodes: p.nodes, tags: p.tags });
    else change.modify.ways.push({ ...way, nodes: p.nodes, tags: p.tags });
  }
  if (!keeper) change.remove.ways.push(way);
  if (!gone && parts.length === 1 && Object.keys({ ...way.tags, ...parts[0].tags }).every(k => way.tags[k] === parts[0].tags[k])) return null;

  // A whole path that only gets other tags stays the same member everywhere.
  if (gone || parts.length > 1) for (const r of relations) {
    const type = r.tags?.type;
    if (type !== 'route' && (gone || !/^(multipolygon|boundary|site|collection|network)$/.test(type))) stop('This path is also part of something else on the map, such as a turning rule or a border, which this app cannot change. Leave a note instead.', true);
    if (gone && !edit.force && !edit.routesSeen?.includes(routeName(r))) stop(`This is part of the marked trail “${routeName(r)}”. Removing it leaves a gap in that trail.`);
    const changed = replaceMember(r, way.id, parts.map(p => p.id), ref => data.ways.get(ref)?.nodes);
    if (!changed.members.length) stop(`This path is all there is of the marked trail “${routeName(r)}”. Leave a note instead.`, true);
    change.modify.relations.push(changed);
  }

  if (gone) {
    const used = new Set([...parts.flatMap(p => p.nodes), ...cut.others.flatMap(w => w.nodes)]);
    for (const w of data.ways.values()) if (w.id !== way.id) for (const id of w.nodes) used.add(id);
    for (const r of data.relations.values()) for (const m of r.members) if (m.type === 'node') used.add(m.ref);
    for (const id of new Set(cut.section)) { const n = data.nodes.get(id); if (n && !used.has(id) && !Object.keys(n.tags || {}).length) change.remove.nodes.push(n); }
  }
  return change;
}

/** The parts of a drawn line, as distances from its start, that stay when a section is removed. */
export function withoutSection(line, section) {
  const pl = plane(section[0]), a = section[0], b = section[section.length - 1];
  const alongOf = p => { let at = 0, best = { d: Infinity }; const q = pl.to(p); for (let i = 1; i < line.length; i++) { const hit = nearestOnSegment(q, pl.to(line[i - 1]), pl.to(line[i])), len = distance(line[i - 1], line[i]); if (hit.d < best.d) best = { d: hit.d, at: at + hit.t * len }; at += len; } return best.at; };
  const total = lineLength(line), [from, to] = [alongOf(a), alongOf(b)].sort((x, y) => x - y);
  // On a round path the section may run over the point where the line starts.
  const wraps = Math.abs(to - from - lineLength(section)) > Math.abs(total - (to - from) - lineLength(section));
  return wraps ? [[from, to]] : [[0, from], [to, total]];
}
