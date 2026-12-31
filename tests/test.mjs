import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { plane, distance, simplify, sliceLine, lineLength, resample } from '../js/geo.js';
import { cleanTrack, findMissing, planPath } from '../js/paths.js';
import { mergeTags, changeXml, NeedsReview } from '../js/changes.js';
import { runQueue, commentFor, wasStored, GRACE, VERSION } from '../js/upload.js';
import { OsmApi } from '../js/api.js';
import { parseGpx, toGpx, splitAtGaps } from '../js/gpx.js';
import { tilesOf, tileKey } from '../js/tiles.js';
import { POINTS, pointPreset, applyFields, answerOf, valuesFor } from '../js/tags.js';
import { MockOsm } from './osm-mock.mjs';

const home = [35, 32], pl = plane(home), at = (x, y) => pl.from([x, y]);
let seed = 7; const rnd = () => ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5) * 2;
/** Walks along corners given in metres, a fix every 6 m, with GPS noise. */
const walk = (corners, noise = 3) => cleanTrack(resample(corners.map(c => at(...c)), 6).map(p => { const q = pl.to(p); return [...at(q[0] + rnd() * noise, q[1] + rnd() * noise), 0, 5]; }));
const wayGeom = (id, corners, tags = { highway: 'track' }) => ({ id, tags, geom: corners.map(c => at(...c)) });
const near = (p, x, y, d) => assert.ok(distance(p, at(x, y)) <= d, `${pl.to(p).map(Math.round)} is not within ${d} m of ${x},${y}`);
const world = () => { // a road along y=0 and one along x=1000
  const o = new MockOsm();
  o.node(1, ...at(-500, 0)); o.node(2, ...at(500, 0)); o.node(3, ...at(1000, 0)); o.node(4, ...at(1000, 1000));
  o.way(10, [1, 2, 3], { highway: 'track' }); o.way(11, [3, 4], { highway: 'path' });
  return o;
};
const memory = edits => { const m = new Map(edits.map(e => [e.id, e])); return { m, edits: async () => [...m.values()], edit: async id => m.get(id), save: async e => { m.set(e.id, e); } }; };
let serial = 0;
const edit = e => ({ id: 'e' + ++serial, created: serial, changed: 0, status: 'waiting', ...e });
const send = (o, store, token = 'good') => runQueue({ store, api: new OsmApi({ api: 'http://mock', token, fetch: o.fetch }), pause: async () => {} });
const water = (x, y, tags = { amenity: 'drinking_water' }) => { const [lon, lat] = at(x, y); return edit({ kind: 'add-point', lon, lat, tags, water: true }); };

test('geometry: slicing and simplifying', () => {
  const line = [at(0, 0), at(100, 0), at(200, 0), at(200, 100)];
  assert.equal(simplify(line, 3).length, 3);
  assert.ok(Math.abs(lineLength(sliceLine(line, 50, 250)) - 200) < 0.5);
  assert.ok(Math.abs(lineLength(resample(line, 7)) - 300) < 3);
});

test('finds the unmapped part of a hike and where it leaves and meets the map', () => {
  const ways = [wayGeom(10, [[-500, 0], [1000, 0]]), wayGeom(11, [[1000, 0], [1000, 1000]])];
  const found = findMissing(walk([[-300, 0], [200, 0], [200, 500], [1000, 500], [1000, 900]]), ways);
  assert.equal(found.length, 1);
  near(found[0].coords[0], 200, 0, 12); near(found[0].coords.at(-1), 1000, 500, 12);
  assert.equal(found[0].start.id, 10); assert.equal(found[0].end.id, 11);
  assert.ok(Math.abs(found[0].length - 1300) < 60, String(found[0].length));
});
test('a hike on mapped paths gives nothing', () => assert.equal(findMissing(walk([[-300, 0], [1000, 0], [1000, 900]]), [wayGeom(10, [[-500, 0], [1000, 0]]), wayGeom(11, [[1000, 0], [1000, 1000]])]).length, 0));
test('crossing a mapped path does not cut the new path in two', () => {
  const found = findMissing(walk([[0, -400], [0, 400]]), [wayGeom(10, [[-500, 0], [500, 0]])]);
  assert.equal(found.length, 1); assert.ok(found[0].length > 750);
});
test('walking to a dead end and back gives the path once', () => {
  const found = findMissing(walk([[-200, 0], [0, 0], [0, 600], [0, 0], [300, 0]], 2), [wayGeom(10, [[-500, 0], [500, 0]])]);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].length - 600) < 40, String(found[0].length));
  near(found[0].coords.at(-1), 0, 600, 35); assert.equal(found[0].end, null); assert.equal(found[0].start.id, 10);
});
test('switchbacks stay whole', () => {
  const found = findMissing(walk([[0, 0], [0, 100], [150, 120], [0, 145], [150, 170], [0, 195], [0, 400]], 2), [wayGeom(10, [[-500, 0], [500, 0]])]);
  assert.equal(found.length, 1); assert.ok(found[0].length > 850, String(found[0].length));
});

test('a new path is joined at both ends with shared nodes', async () => {
  const o = world(), store = memory([edit({ kind: 'add-path', tags: { highway: 'path' }, joinStart: true, joinEnd: true, coords: [at(200, 8), at(200, 500), at(990, 500)] })]);
  const r = await send(o, store);
  assert.deepEqual([r.sent, r.review, r.stopped], [1, 0, null]);
  const way = [...o.ways.values()].find(w => w.id >= 1000), road = o.ways.get(10), side = o.ways.get(11);
  assert.equal(road.nodes.length, 4); assert.equal(road.nodes[1], way.nodes[0]);
  assert.equal(side.nodes.length, 3); assert.equal(side.nodes[1], way.nodes.at(-1));
  assert.equal(road.version, 2); assert.equal(o.nodes.get(way.nodes[0]).lat.toFixed(5), '32.00000');
  assert.equal([...o.changesets.values()][0].open, false);
  assert.equal([...o.changesets.values()][0].tags.comment, 'Add 1 missing path, surveyed on foot');
});
const planOn = async (o, e) => planPath(e, await new OsmApi({ api: 'http://mock', fetch: o.fetch }).map([34.9, 31.9, 35.1, 32.1]));
test('an end that overshoots the junction is cut there', async () => {
  const p = await planOn(world(), { tags: {}, coords: [at(200, 300), at(200, -15)], joinStart: false });
  const last = p.nodes.find(n => n.id === p.ways[0].nodes.at(-1)); near([last.lon, last.lat], 200, 0, 0.1); assert.equal(p.ways[0].nodes.length, 2);
});
test('an existing node close to the junction is used again', async () => {
  const p = await planOn(world(), { tags: {}, coords: [at(502, 300), at(502, 5)], joinStart: false });
  assert.equal(p.ways[0].nodes.at(-1), 2); assert.equal(p.changedWays.length, 0);
});
test('crossings get a shared node, bridges do not', async () => {
  const o = world(), e = { tags: {}, coords: [at(200, -300), at(200, 300)] };
  let p = await planOn(o, e); assert.equal(p.crossings, 1); assert.equal(p.ways[0].nodes.length, 3); assert.equal(p.changedWays[0].nodes[1], p.ways[0].nodes[1]);
  o.ways.get(10).tags.bridge = 'yes'; p = await planOn(o, e); assert.equal(p.crossings, 0);
});
test('a node added to a stretch shared by two ways goes into both', async () => {
  const o = world(); o.way(12, [2, 1], { highway: 'service' });
  const p = await planOn(o, { tags: {}, coords: [at(200, 300), at(200, 3)] });
  assert.equal(p.changedWays.length, 2); assert.ok(p.changedWays.every(w => w.nodes[1] === p.ways[0].nodes.at(-1)));
});
test('a round path closes on itself', async () => {
  const p = await planOn(world(), { tags: {}, coords: [at(200, 5), at(200, 200), at(300, 300), at(100, 300), at(195, 205)] });
  const ids = p.ways[0].nodes; assert.equal(ids.at(-1), ids[1]); assert.equal(p.joined.end, 'self');
});
test('joining can be switched off', async () => { const p = await planOn(world(), { tags: {}, coords: [at(200, 8), at(200, 300)], joinStart: false, joinEnd: false }); assert.equal(p.changedWays.length, 0); assert.equal(p.ways[0].nodes.length, 2); });
test('very long paths are split and stay connected', async () => {
  const p = await planOn(new MockOsm(), { tags: {}, coords: Array.from({ length: 4000 }, (_, i) => at(i * 5, i % 2 * 9)) });
  assert.equal(p.ways.length, 3); assert.ok(p.ways.every(w => w.nodes.length <= 1900)); assert.equal(p.ways[0].nodes.at(-1), p.ways[1].nodes[0]);
});
test('a second new path joins the first one from the same upload', async () => {
  const o = world(), tags = { highway: 'path' };
  const store = memory([edit({ kind: 'add-path', tags, coords: [at(200, 5), at(200, 600)] }), edit({ kind: 'add-path', tags, coords: [at(205, 300), at(700, 300)] })]);
  assert.equal((await send(o, store)).sent, 2);
  const [a, b] = [...o.ways.values()].filter(w => w.id >= 1000); assert.ok(o.ways.get(a.id).nodes.includes(b.nodes[0])); assert.equal(o.changesets.size, 1);
});

test('points: add, special characters, comment', async () => {
  const o = world(), tags = { natural: 'spring', name: 'עין "A" & <B>\n' }, store = memory([water(50, 50, tags)]);
  assert.equal((await send(o, store)).sent, 1);
  assert.deepEqual([...o.nodes.values()].at(-1).tags, tags);
  assert.equal(commentFor([water(0, 0), water(1, 1), edit({ kind: 'delete-point' })]), 'Add 2 water points, remove 1 place no longer there, surveyed on foot');
});
test('a point that is on the map already waits for a decision, and can be forced', async () => {
  const o = world(); o.node(20, ...at(50, 50), { amenity: 'drinking_water' });
  const e = water(55, 50), store = memory([e]);
  assert.equal((await send(o, store)).review, 1); assert.equal(o.changesets.size, 0);
  store.m.set(e.id, { ...e, force: true }); assert.equal((await send(o, store)).sent, 1);
});
test('changes by others are kept, conflicts are shown', async () => {
  assert.deepEqual(mergeTags({ a: '1' }, { a: '2' }, { a: '1', b: '9' }), { a: '2', b: '9' });
  assert.throws(() => mergeTags({ a: '1' }, { a: '2' }, { a: '3' }), NeedsReview);
  assert.deepEqual(mergeTags({ a: '1' }, { a: '2' }, { a: '3' }, true), { a: '2' });
  assert.deepEqual(mergeTags({ a: '1', c: '1' }, { a: '1' }, { a: '1', c: '1' }), { a: '1' });
});
test('removing: a free point is deleted, a point in a path only loses its tags', async () => {
  const o = world(), [lon, lat] = at(50, 50), [x, y] = at(500, 0); o.node(20, lon, lat, { amenity: 'drinking_water' }); o.nodes.get(2).tags = { natural: 'spring', ele: '5' };
  const store = memory([edit({ kind: 'delete-point', osmId: 20, lon, lat, base: { tags: { amenity: 'drinking_water' }, lon, lat } }), edit({ kind: 'delete-point', osmId: 2, lon: x, lat: y, base: { tags: { natural: 'spring', ele: '5' }, lon: x, lat: y } })]);
  assert.equal((await send(o, store)).sent, 2); assert.equal(o.nodes.has(20), false); assert.deepEqual(o.nodes.get(2).tags, { ele: '5' });
});

const gate = (x, y, tags = { barrier: 'gate', foot: 'yes', motor_vehicle: 'private' }) => { const [lon, lat] = at(x, y); return edit({ kind: 'add-point', lon, lat, tags }); };
test('a gate becomes part of the path it stands on', async () => {
  const o = world(); assert.equal((await send(o, memory([gate(200, 9)]))).sent, 1);
  const road = o.ways.get(10), node = o.nodes.get(road.nodes[1]);
  assert.equal(road.nodes.length, 4); assert.deepEqual(node.tags, { barrier: 'gate', foot: 'yes', motor_vehicle: 'private' }); near([node.lon, node.lat], 200, 0, 0.1);
  assert.equal([...o.changesets.values()][0].tags.comment, 'Add 1 gate, surveyed on foot');
});
test('changesets say when the satellite picture was used', async () => { const o = world(); await send(o, memory([{ ...water(50, 50), imagery: true }])); assert.equal([...o.changesets.values()][0].tags.imagery_used, 'Esri World Imagery'); });
test('a gate next to a junction does not close the junction', async () => {
  const o = world(); o.node(5, ...at(500, 300)); o.way(12, [2, 5], { highway: 'path' });
  await send(o, memory([gate(501, 1)])); assert.deepEqual(o.nodes.get(2).tags, {});
  const n = [...o.nodes.values()].find(x => x.tags.barrier); assert.ok(distance([n.lon, n.lat], at(500, 0)) >= 4.9);
});
test('a gate uses a plain bend of the path that is right there', async () => { const o = world(); await send(o, memory([gate(501, 1)])); assert.equal(o.nodes.get(2).tags.barrier, 'gate'); assert.equal(o.ways.get(10).version, 1); });
test('a gate that is mapped already waits for a decision', async () => { const o = world(); o.nodes.get(2).tags = { barrier: 'swing_gate' }; assert.equal((await send(o, memory([gate(505, 0)]))).review, 1); });
test('a gate on a missing path is sent after that path', async () => {
  const o = world(), g = gate(200, 300), alone = memory([g]); await send(o, alone);
  assert.deepEqual([alone.m.get(g.id).status, alone.m.get(g.id).needsPath], ['review', true]);
  assert.equal((await send(o, memory([g, edit({ kind: 'add-path', tags: { highway: 'path' }, coords: [at(200, 5), at(200, 600)] })]))).sent, 2);
  const w = [...o.ways.values()].find(x => x.id >= 1000); assert.equal(o.nodes.get(w.nodes[1]).tags.barrier, 'gate');
});
test('a gate that is gone only loses its own tags', async () => {
  const o = world(), tags = { barrier: 'gate', locked: 'yes', access: 'private', ele: '5' }, [lon, lat] = at(500, 0); o.nodes.get(2).tags = tags;
  assert.equal((await send(o, memory([edit({ kind: 'delete-point', osmId: 2, lon, lat, base: { tags, lon, lat } })]))).sent, 1); assert.deepEqual(o.nodes.get(2).tags, { ele: '5' });
});
test('answers that set several tags', () => {
  const f = POINTS.find(p => p.id === 'gate').fields[0], locked = applyFields({ barrier: 'gate' }, valuesFor(f, 'none')), foot = applyFields(locked, valuesFor(f, 'foot'));
  assert.deepEqual(foot, { barrier: 'gate', foot: 'yes', motor_vehicle: 'private' });
  assert.deepEqual([answerOf(f, locked), answerOf(f, foot), answerOf(f, {}), pointPreset({ barrier: 'swing_gate' }).id], ['none', 'foot', null, 'gate']);
});

test('a fresh edit waits before it is sent', async () => { const o = world(), e = { ...water(50, 50), changed: Date.now() }; let r = await send(o, memory([e])); assert.deepEqual([r.sent, r.waiting], [0, 1]); r = await runQueue({ store: memory([e]), now: () => Date.now() + GRACE + 1, api: new OsmApi({ api: 'http://mock', token: 'good', fetch: o.fetch }) }); assert.equal(r.sent, 1); });
test('offline: nothing is lost', async () => { const o = world(), store = memory([water(50, 50)]); o.down = true; const r = await send(o, store); assert.deepEqual([r.stopped, r.waiting], ['offline', 1]); assert.equal([...store.m.values()][0].status, 'waiting'); o.down = false; assert.equal((await send(o, store)).sent, 1); });
test('a lost answer does not send anything twice', async () => {
  const o = world(), store = memory([water(50, 50), edit({ kind: 'add-path', tags: { highway: 'path' }, coords: [at(200, 5), at(200, 600)] }), edit({ kind: 'note', lon: home[0], lat: home[1], text: 'Bridge is gone' })]);
  const before = o.nodes.size;
  for (let i = 0; i < 3; i++) { o.loseAnswer = 1; const r = await send(o, store); assert.equal(r.stopped, 'offline'); }
  o.loseAnswer = 0; await send(o, store);
  assert.ok([...store.m.values()].every(e => e.status === 'done')); assert.equal(o.nodes.size, before + 3); assert.equal(o.ways.size, 3); assert.equal(o.notes.length, 1);
});
test('a rejected sign-in stops the upload and keeps the edit', async () => { const o = world(), store = memory([water(50, 50)]); assert.equal((await send(o, store, 'bad')).stopped, 'login'); assert.equal([...store.m.values()][0].status, 'waiting'); });
test('a version clash is read again and sent once more', async () => {
  const o = world(), store = memory([edit({ kind: 'add-path', tags: { highway: 'path' }, coords: [at(200, 5), at(200, 600)] })]), upload = o.upload.bind(o); let first = true;
  o.upload = (...a) => { if (first) { first = false; o.ways.set(10, { ...o.ways.get(10), version: 5 }); } return upload(...a); };
  assert.equal((await send(o, store)).sent, 1); assert.equal(o.ways.get(10).version, 6);
});
test('one bad edit does not hold up the others', async () => { const o = world(), store = memory([edit({ kind: 'edit-way', osmId: 999, base: { tags: {} }, tags: { a: '1' } }), water(50, 50)]); const r = await send(o, store); assert.deepEqual([r.review, r.sent], [1, 1]); });
test('a crowded box is read in parts', async () => { const o = world(); o.maxNodes = 2; const d = await new OsmApi({ api: 'http://mock', fetch: o.fetch }).map([34.99, 31.99, 35.02, 32.02]); assert.equal(d.nodes.size, 4); assert.equal(d.ways.size, 2); });

test('GPX: read, gaps, write', () => {
  const pts = [0, 10, 20, 500, 510].map((x, i) => [...at(x, 0), 1.8e12 + i * 5000]);
  assert.equal(splitAtGaps(pts).length, 2);
  const again = parseGpx(toGpx({ name: 'A & B', segments: splitAtGaps(pts) }));
  assert.deepEqual(again.map(s => s.length), [3, 2]); assert.equal(again[0][0][2], 1.8e12); assert.ok(distance(again[1][1], pts[4]) < 0.05);
  assert.equal(parseGpx(`<gpx><trk><trkseg><trkpt lon='35' lat='32'/><trkpt lon='35.0001' lat='32'></trkpt></trkseg></trk></gpx>`)[0].length, 2);
});
test('tiles', () => { assert.equal(tileKey('https://tiles.openfreemap.org/planet/20261227_080001_pt/14/1/2.pbf'), 'https://tiles.openfreemap.org/planet/14/1/2.pbf'); const n = tilesOf([35, 32, 35.32, 32.27]).length; assert.ok(n > 200 && n < 500, String(n)); });
test('new nodes are sent before the ways that use them', () => { const x = changeXml({ create: { nodes: [{ id: -1, lon: 1, lat: 2, tags: {} }], ways: [{ id: -2, nodes: [-1], tags: {} }] }, modify: { nodes: [], ways: [] }, remove: { nodes: [] } }, 5); assert.ok(x.indexOf('<node') < x.indexOf('<way')); assert.ok(wasStored('<node id="7" lat="2.0000000" lon="1.0000000"/>', { lat: 2, lon: 1 })); });
test('a release raises the version everywhere, and the offline list is complete', () => {
  const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), sw = read('sw.js');
  assert.ok(sw.includes(`'trailfix-app-${VERSION}'`)); assert.ok(read('sw-sync.js').includes(`./sw.js?v=${VERSION}'`));
  for (const f of readdirSync(new URL('../js', import.meta.url))) assert.ok(sw.includes(`'${f.replace('.js', '')}'`), f);
});
test('loading the visible map: only what is missing, in fixed squares', async () => {
  const { boxToLoad, isUnknown, isTooWide, toDrop } = await import('../js/around.js'), now = 1e12, view = [35.255, 32.990, 35.265, 32.999], box = boxToLoad(view, [], now);
  assert.deepEqual(box, [35.24, 32.96, 35.28, 33]);
  const area = { id: 'a', auto: true, hidden: true, bbox: box, saved: now - 60e3 }; assert.equal(boxToLoad(view, [area], now), null); assert.equal(isUnknown(view, [area]), false);
  assert.deepEqual(boxToLoad(view, [{ ...area, saved: now - 3600e3 }], now), box); assert.equal(isUnknown(view, [{ ...area, saved: 0 }]), false);
  assert.equal(boxToLoad(view, [{ ...area, hidden: false, auto: false, saved: now - 3600e3 }], now), null, 'a saved area holds for a day');
  assert.deepEqual(boxToLoad([35.27, 32.99, 35.29, 32.999], [area], now), [35.28, 32.96, 35.32, 33]);
  assert.equal(boxToLoad(view, [{ ...area, bbox: [35.25, 32.98, 35.27, 32.9995] }], now), null, 'a frame that ends inside a square is enough');
  assert.equal(isTooWide([35, 32, 35.2, 32.1]), true); assert.equal(boxToLoad([35, 32, 35.2, 32.1], [], now), null); assert.equal(isUnknown([35, 32, 35.2, 32.1], []), true);
  const many = Array.from({ length: 45 }, (_, i) => ({ id: i, auto: true, bbox: [i, 0, i + 1, 1], saved: i })); assert.deepEqual(toDrop([...many, { id: 'mine', bbox: [44, 0, 45, 1], saved: 0 }], [44, 0, 45, 1]).map(a => a.id), [44, 4, 3, 2, 1, 0]);
});
test('help tooltips: each has its element, one at a time, and stays closed', async () => {
  const { TIPS, nextTip, placeTip, readTips } = await import('../js/tips.js'), read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), app = read('js/app.js'), html = read('index.html');
  assert.equal(new Set(TIPS.map(t => t.id)).size, TIPS.length);
  for (const t of TIPS) assert.ok(t.at.startsWith('#') ? html.includes(`id="${t.at.slice(1)}"`) : app.includes(`'${t.id}'`), t.id);
  for (const [, id] of app.matchAll(/'data-help': '([^']+)'/g)) assert.ok(TIPS.some(t => t.id === id), id);
  const here = ['add', 'rec', 'way-cut'], first = nextTip([], t => here.includes(t.id)); assert.equal(first.tip.id, 'add'); assert.deepEqual(first.rest.map(t => t.id), ['rec']);
  assert.equal(nextTip(['add', 'rec'], t => here.includes(t.id)).tip.id, 'way-cut'); assert.equal(nextTip(here, t => here.includes(t.id)), null);
  const room = { width: 390, height: 800 }, size = { width: 290, height: 200 }; for (const target of [{ left: 0, top: 740, width: 90, height: 60 }, { left: 0, top: 0, width: 390, height: 732 }, { left: 330, top: 120, width: 60, height: 60 }]) { const p = placeTip(target, size, room); assert.ok(p.left >= 8 && p.top >= 8 && p.left + 290 <= 382 && p.top + 200 <= 792); }
  assert.deepEqual(readTips('{"on":false,"closed":["add",3]}'), { on: false, closed: ['add'] }); assert.deepEqual(readTips('nonsense'), { on: true, closed: [] }); assert.deepEqual(readTips(null), { on: true, closed: [] });
});
