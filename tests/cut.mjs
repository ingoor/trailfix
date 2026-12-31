import test from 'node:test';
import assert from 'node:assert/strict';
import { plane, distance, lineLength, sliceLine } from '../js/geo.js';
import { tagsAfter, sectionLine, withoutSection } from '../js/cut.js';
import { runQueue, commentFor } from '../js/upload.js';
import { OsmApi } from '../js/api.js';
import { MockOsm } from './osm-mock.mjs';

const pl = plane([35, 32]), at = (x, y) => pl.from([x, y]);
// Path 10 from x=0 to x=1000 with a node every 100 m (ids 1-11), and path 20 going north from x=500.
const world = () => { const o = new MockOsm(); for (let i = 0; i <= 10; i++) o.node(i + 1, ...at(i * 100, 0)); o.node(30, ...at(500, 200)); o.way(10, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], { highway: 'path', foot: 'yes', name: 'Old path' }); o.way(20, [6, 30], { highway: 'track' }); return o; };
const live = o => ({ nodes: o.nodes, ways: o.ways });
let n = 0;
const cut = (o, action, x1, x2, more = {}) => {
  const way = o.ways.get(10), marks = more.whole ? { from: at(0, 0), to: at(1000, 0), whole: true } : { from: at(x1, 3), to: at(x2, -3), whole: false }, coords = sectionLine(way, marks, live(o));
  return { id: 'c' + ++n, created: n, changed: 0, status: 'waiting', kind: 'cut-way', osmId: 10, action, base: { tags: way.tags }, tags: way.tags, coords, length: lineLength(coords), ...marks, ...(more.whole ? {} : { from: coords[0], to: coords[coords.length - 1] }), ...more };
};
const send = async (o, ...edits) => { const m = new Map(edits.map(e => [e.id, e])); const r = await runQueue({ store: { edits: async () => [...m.values()], edit: async id => m.get(id), save: async e => { m.set(e.id, e); } }, api: new OsmApi({ api: 'http://mock', token: 'good', fetch: o.fetch }), pause: async () => {} }); return { ...r, edits: [...m.values()] }; };
const xs = (o, w) => w.nodes.map(id => Math.round(pl.to([o.nodes.get(id).lon, o.nodes.get(id).lat])[0]));
const news = o => [...o.ways.values()].filter(w => w.id >= 1000);
/** Every way and relation refers only to things that exist, and no loose nodes are left. */
const sound = o => { const used = new Set(); for (const w of o.ways.values()) for (const id of w.nodes) { assert.ok(o.nodes.has(id)); used.add(id); } for (const r of o.relations.values()) for (const m of r.members) if (m.type === 'way') assert.ok(o.ways.has(m.ref), 'member ' + m.ref); for (const x of o.nodes.values()) assert.ok(used.has(x.id) || Object.keys(x.tags).length, 'loose node ' + x.id); };

test('removing a section leaves both ends, the longer one with the old number', async () => {
  const o = world(), r = await send(o, cut(o, 'gone', 150, 350)); assert.equal(r.sent, 1); sound(o);
  assert.deepEqual(xs(o, o.ways.get(10)), [350, 400, 500, 600, 700, 800, 900, 1000]); assert.deepEqual(news(o).map(w => xs(o, w)), [[0, 100, 150]]);
  assert.equal(news(o)[0].tags.name, 'Old path'); assert.equal(o.nodes.has(3), false); assert.equal(o.nodes.has(4), false);
  assert.equal([...o.changesets.values()][0].tags.comment, 'Remove 1 path section that no longer exists, surveyed on foot');
});
test('a junction inside the removed section stays for the other path', async () => { const o = world(); assert.equal((await send(o, cut(o, 'gone', 400, 600))).sent, 1); sound(o); assert.ok(o.nodes.has(6)); assert.deepEqual(o.ways.get(20).nodes, [6, 30]); assert.equal(o.ways.size, 3); });
test('removing the beginning, and the whole path', async () => {
  let o = world(); assert.equal((await send(o, cut(o, 'gone', 0, 300))).sent, 1); sound(o); assert.equal(news(o).length, 0); assert.equal(xs(o, o.ways.get(10))[0], 300);
  o = world(); assert.equal((await send(o, cut(o, 'gone', 0, 0, { whole: true }))).sent, 1); sound(o); assert.equal(o.ways.has(10), false); assert.deepEqual([...o.nodes.keys()], [6, 30]);
});
test('closing a section changes only its tags', async () => {
  const o = world(); assert.equal((await send(o, cut(o, 'closed', 200, 400))).sent, 1); sound(o); assert.equal(o.ways.size, 4);
  const closed = [...o.ways.values()].filter(w => w.tags.access === 'no'); assert.equal(closed.length, 1); assert.deepEqual(xs(o, closed[0]), [200, 300, 400]); assert.deepEqual(closed[0].tags, { highway: 'path', name: 'Old path', access: 'no' });
  assert.equal(o.ways.get(10).tags.foot, 'yes');
});
test('tags', () => {
  assert.deepEqual(tagsAfter('overgrown', { highway: 'path' }), { highway: 'path', obstacle: 'vegetation', trail_visibility: 'bad' }); assert.deepEqual(tagsAfter('overgrown', { highway: 'track' }), { highway: 'track', obstacle: 'vegetation' });
  assert.equal(tagsAfter('overgrown', { highway: 'path', trail_visibility: 'no' }).trail_visibility, 'no'); assert.equal(tagsAfter('closed', { highway: 'path', foot: 'no' }).foot, 'no');
});
const trail = (o, before = 50, after = 51) => { o.node(40, ...at(-100, 0)); o.node(41, ...at(1100, 0)); o.way(50, [40, 1], { highway: 'path' }); o.way(51, [11, 41], { highway: 'path' }); o.relation(7, [{ type: 'way', ref: before, role: '' }, { type: 'way', ref: 10, role: 'forward' }, { type: 'way', ref: after, role: '' }], { type: 'route', route: 'hiking', name: 'Blue trail' }); };
const order = o => o.relations.get(7).members.map(m => m.ref < 1000 && m.ref !== 10 ? m.ref : xs(o, o.ways.get(m.ref))[0]);
test('a marked trail keeps all parts in walking order, in both directions', async () => {
  let o = world(); trail(o); assert.equal((await send(o, cut(o, 'overgrown', 200, 400))).sent, 1); sound(o); assert.deepEqual(order(o), [50, 0, 200, 400, 51]); assert.equal(o.relations.get(7).members[2].role, 'forward');
  o = world(); trail(o, 51, 50); await send(o, cut(o, 'overgrown', 200, 400)); assert.deepEqual(order(o), [51, 400, 200, 0, 50]);
});
test('removing part of a marked trail waits for a decision, unless the warning was seen', async () => {
  let o = world(); trail(o); let r = await send(o, cut(o, 'gone', 200, 400)); assert.equal(r.review, 1); assert.match(r.edits[0].problem, /Blue trail/); assert.equal(r.edits[0].final, false); assert.equal(o.ways.get(10).version, 1);
  r = await send(o, { ...r.edits[0], status: 'waiting', force: true }); assert.equal(r.sent, 1); sound(o); assert.deepEqual(order(o), [50, 0, 400, 51]);
  o = world(); trail(o); assert.equal((await send(o, cut(o, 'gone', 0, 0, { whole: true, routesSeen: ['Blue trail'] }))).sent, 1); sound(o); assert.deepEqual(o.relations.get(7).members.map(m => m.ref), [50, 51]);
});
test('a path in a turning rule is never split or removed', async () => { for (const action of ['gone', 'closed']) { const o = world(); o.relation(8, [{ type: 'way', ref: 10, role: 'from' }], { type: 'restriction' }); const r = await send(o, { ...cut(o, action, 200, 400), force: true }); assert.equal(r.review, 1); assert.equal(r.edits[0].final, true); assert.equal(o.ways.get(10).version, 1); } });
test('round path: the shorter side between the marks is meant', async () => {
  const o = new MockOsm(); [[0, 0], [300, 0], [300, 300], [0, 300]].forEach((p, i) => o.node(i + 1, ...at(...p))); o.way(10, [1, 2, 3, 4, 1], { highway: 'path' });
  const marks = { from: at(100, 0), to: at(0, 100), whole: false }, coords = sectionLine(o.ways.get(10), marks, live(o)); assert.ok(Math.abs(lineLength(coords) - 200) < 1);
  assert.equal((await send(o, { id: 'r', created: 1, changed: 0, status: 'waiting', kind: 'cut-way', osmId: 10, action: 'gone', base: { tags: { highway: 'path' } }, tags: {}, coords, length: 200, ...marks })).sent, 1); sound(o);
  assert.equal(o.ways.size, 1); assert.equal(o.ways.get(10).nodes.length, 5); assert.equal(o.nodes.has(1), false);
});
test('two sections of the same path, one after the other', async () => { const o = world(); const r = await send(o, cut(o, 'gone', 100, 300), cut(o, 'closed', 0, 100), cut(o, 'overgrown', 700, 900)); assert.deepEqual([r.sent, r.review], [3, 0]); sound(o); assert.equal([...o.ways.values()].filter(w => w.tags.obstacle).length, 1); assert.equal([...o.ways.values()].filter(w => w.tags.access).length, 1); });
test('a stretch shared with another path gets the new nodes in both', async () => { const o = world(); o.way(21, [4, 3, 2], { highway: 'track' }); assert.equal((await send(o, cut(o, 'gone', 150, 350))).sent, 1); sound(o); assert.equal(o.ways.get(21).nodes.length, 4); assert.ok(o.nodes.has(3)); });
test('changes by others: removed is fine, redrawn is asked, a lost answer is not sent twice', async () => {
  let o = world(), e = cut(o, 'gone', 200, 400); o.ways.delete(10); assert.equal((await send(o, e)).sent, 1); assert.equal(o.changesets.size, 0);
  o = world(); e = { ...cut(o, 'gone', 0, 0, { whole: true }) }; o.ways.get(10).nodes = [1, 2, 3]; assert.equal((await send(o, { ...e, force: true })).review, 1); assert.deepEqual(o.ways.get(10).nodes, [1, 2, 3]);
  o = world(); e = cut(o, 'gone', 200, 400); o.loseAnswer = 1; let r = await send(o, e); assert.equal(r.stopped, 'offline'); const size = o.ways.size; r = await send(o, ...r.edits); assert.equal(r.sent, 1); assert.equal(o.ways.size, size);
  o = world(); e = cut(o, 'gone', 0, 0, { whole: true }); o.loseAnswer = 1; r = await send(o, e); assert.equal((await send(o, ...r.edits)).sent, 1); assert.equal(o.ways.has(10), false);
});
test('drawing: the removed section disappears from the line', () => { const line = [at(0, 0), at(1000, 0)], section = [at(400, 0), at(600, 0)], rest = withoutSection(line, section).map(([a, b]) => lineLength(sliceLine(line, a, b))); assert.ok(rest.every(l => Math.abs(l - 400) < 0.5)); assert.ok(distance(line[0], line[1]) > 999); });
