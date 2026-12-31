// Turns one edit made in the field into an OpenStreetMap change, checked against the map as it is now.
import { distance, round7, boundsOf } from './geo.js';
import { pointPreset, keysOf, POINTS } from './tags.js';
import { findWay, planCut, CHANGED } from './cut.js';
import { planPath, planOnWay, mappedShare } from './paths.js';

/** The map changed in a way that needs a decision by the user. */
export class NeedsReview extends Error {
  /** final: sending it anyway is not possible. */
  constructor(text, final = false) { super(text); this.final = final; }
}
/** A gate on a path that is not on the map yet. It is tried again when a new path is saved. */
export class NeedsPath extends NeedsReview {}

const WATER = POINTS.filter(p => p.water).map(p => p.id);
const same = (a, b) => (a ?? '') === (b ?? '');

/** Puts the user's tag changes on top of the current tags. Changes by others to other tags are kept. */
export function mergeTags(base, mine, current, force) {
  const out = { ...current };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (same(base[key], mine[key]) || same(current[key], mine[key])) continue;
    if (!same(current[key], base[key]) && !force) throw new NeedsReview(`Someone else changed “${key}” to “${current[key] ?? 'nothing'}” after your map was downloaded.`);
    if (mine[key] == null) delete out[key]; else out[key] = mine[key];
  }
  return out;
}

const equalTags = (a, b) => Object.keys({ ...a, ...b }).every(k => same(a[k], b[k]));
const empty = () => ({ create: { nodes: [], ways: [] }, modify: { nodes: [], ways: [], relations: [] }, remove: { nodes: [], ways: [] } });

/** Returns a change, or null when the map already says what the edit wants. */
export async function planEdit(edit, api) {
  const change = empty();
  if (edit.kind === 'add-point') {
    const onWay = pointPreset(edit.tags)?.onWay;
    // The server only returns ways with a node inside the box, so for a point on a way it reaches further.
    const near = onWay || !edit.force ? await api.map(boundsOf([[edit.lon, edit.lat]], onWay ? 400 : 25)) : null;
    if (!edit.force) {
      const mine = pointPreset(edit.tags)?.id;
      for (const node of near.nodes.values()) {
        const other = pointPreset(node.tags || {})?.id;
        const alike = onWay ? node.tags?.barrier : other && (other === mine || (WATER.includes(other) && WATER.includes(mine)));
        if (alike && distance([node.lon, node.lat], [edit.lon, edit.lat]) <= 20) throw new NeedsReview('The map already has a point like this within 20 metres.');
      }
    }
    const spot = onWay ? planOnWay(edit, near) : null;
    if (onWay && !spot && !edit.force) throw new NeedsPath('No path or road is mapped within 25 metres. Add the path as well, and this is sent after it.');
    if (spot && !spot.isNew) change.modify.nodes.push({ ...spot.node, tags: edit.tags });
    else if (spot) { change.create.nodes.push({ ...spot.node, tags: edit.tags }); change.modify.ways = spot.changedWays; }
    else change.create.nodes.push({ id: -1, lon: edit.lon, lat: edit.lat, tags: edit.tags });
    return change;
  }
  if (edit.kind === 'edit-point' || edit.kind === 'delete-point') {
    const node = await api.element('node', edit.osmId);
    if (!node) { if (edit.kind === 'delete-point') return null; throw new NeedsReview('Someone else has removed this point.'); }
    if (edit.kind === 'delete-point') {
      if (!edit.force && (!equalTags(node.tags, edit.base.tags) || distance([node.lon, node.lat], [edit.base.lon, edit.base.lat]) > 5)) throw new NeedsReview('Someone else changed this point after your map was downloaded.');
      if (await api.isInWay(edit.osmId)) {
        // The node also shapes a path: keep it there and take only the place away.
        const preset = pointPreset(node.tags), keys = new Set(['name', 'check_date', ...Object.keys(preset?.tags || {}), ...(preset?.fields || []).flatMap(keysOf)]);
        change.modify.nodes.push({ ...node, tags: Object.fromEntries(Object.entries(node.tags).filter(([k]) => !keys.has(k))) });
      } else change.remove.nodes.push(node);
      return change;
    }
    const tags = mergeTags(edit.base.tags, edit.tags, node.tags, edit.force);
    const moved = distance([edit.lon, edit.lat], [edit.base.lon, edit.base.lat]) > 0.5;
    const next = { ...node, tags };
    if (moved) {
      if (!edit.force && distance([node.lon, node.lat], [edit.base.lon, edit.base.lat]) > 0.5) throw new NeedsReview('Someone else moved this point after your map was downloaded.');
      if (await api.isInWay(edit.osmId)) throw new NeedsReview('This point is part of a path, so moving it would bend the path. Delete this change and leave a note instead.');
      next.lon = edit.lon; next.lat = edit.lat;
    }
    if (!moved && equalTags(tags, node.tags)) return null;
    change.modify.nodes.push(next);
    return change;
  }
  if (edit.kind === 'edit-way') {
    const way = await api.element('way', edit.osmId);
    if (!way) throw new NeedsReview('Someone else has removed this path.');
    const tags = mergeTags(edit.base.tags, edit.tags, way.tags, edit.force);
    if (equalTags(tags, way.tags)) return null;
    change.modify.ways.push({ ...way, tags });
    return change;
  }
  if (edit.kind === 'add-path') {
    // The server only returns ways with a node inside the box, so it reaches well past the path.
    const data = await api.map(boundsOf(edit.coords, 400));
    const ways = [...data.ways.values()].map(w => ({ tags: w.tags, geom: w.nodes.map(id => data.nodes.get(id)).filter(Boolean).map(n => [n.lon, n.lat]) }));
    if (!edit.force && mappedShare(edit.coords, ways) > 0.5) throw new NeedsReview('Most of this path is on the map already.');
    const plan = planPath(edit, data);
    change.create.nodes = plan.nodes;
    change.create.ways = plan.ways;
    change.modify.ways = plan.changedWays;
    return change;
  }
  if (edit.kind === 'cut-way') {
    const data = await api.map(boundsOf(edit.coords, 400)), way = findWay(edit, data);
    if (!way) {
      if (edit.action === 'gone' && !await api.element('way', edit.osmId)) return null;
      throw new NeedsReview(CHANGED, true);
    }
    return planCut(edit, way, data, (text, final) => { throw new NeedsReview(text, final); }, mergeTags);
  }
  throw new Error('Unknown edit: ' + edit.kind);
}

const esc = v => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"\n\t\r]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': '&#10;', '\t': '&#9;', '\r': '&#13;' })[c]);
export const tagsXml = tags => Object.entries(tags || {}).map(([k, v]) => `<tag k="${esc(k)}" v="${esc(v)}"/>`).join('');

export function changeXml(change, changeset) {
  const head = el => `id="${el.id}" changeset="${changeset}"${el.version ? ` version="${el.version}"` : ''}`;
  const node = n => `<node ${head(n)} lat="${round7(n.lat).toFixed(7)}" lon="${round7(n.lon).toFixed(7)}">${tagsXml(n.tags)}</node>`;
  const way = w => `<way ${head(w)}>${w.nodes.map(id => `<nd ref="${id}"/>`).join('')}${tagsXml(w.tags)}</way>`;
  const relation = r => `<relation ${head(r)}>${r.members.map(m => `<member type="${m.type}" ref="${m.ref}" role="${esc(m.role || '')}"/>`).join('')}${tagsXml(r.tags)}</relation>`;
  const part = (name, body) => body ? `<${name}>${body}</${name}>` : '';
  // Ways are deleted before the nodes that they use. New nodes come first: ways may only refer to nodes that were sent before them.
  return `<osmChange version="0.6" generator="Trailfix">` +
    part('create', change.create.nodes.map(node).join('') + change.create.ways.map(way).join('')) +
    part('modify', change.modify.nodes.map(node).join('') + change.modify.ways.map(way).join('') + (change.modify.relations || []).map(relation).join('')) +
    part('delete', (change.remove.ways || []).map(way).join('') + change.remove.nodes.map(node).join('')) + `</osmChange>`;
}
