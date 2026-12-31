import { createMap, line, dot } from './map.js';
import { $, h, toast, sheet, closeSheet, choice, km } from './ui.js';
import { svg } from './icons.js';
import { startTips, tipsOn, toggleTips } from './tips.js';
import { Gps } from './gps.js';
import * as db from './db.js';
import { POINTS, PATHS, pointPreset, pathPreset, applyFields, answerOf, valuesFor, isWalkable, isMotorRoad, describe } from './tags.js';
import { boundsOf, distance, inside, lineLength, overlaps, round7, simplify, sliceLine, SegmentGrid } from './geo.js';
import { cleanTrack, findMissing, planPath, JOIN } from './paths.js';
import { ACTIONS, onWay, sectionLine, withoutSection } from './cut.js';
import { boxToLoad, isUnknown, isTooWide, toDrop, KEEP } from './around.js';
import { saveArea, removeArea, fetchData, sidesOf, MAX_SIDE } from './area.js';
import { toGpx } from './gpx.js';
import { readTrack } from './files.js';
import { signIn, finishSignIn, signOut } from './auth.js';
import { sendNow } from './send.js';
import { GRACE, VERSION } from './upload.js';

const S = { edits: [], areas: [], tracks: [], account: null, sending: false, stopped: null, follow: false, known: { points: new Map(), ways: new Map() }, placing: false };
let view, lastFixUi = 0;
const gps = new Gps(onFix);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); toast(e.message || 'Something went wrong.'); } };

// ---------- data ----------
async function reload() {
  [S.edits, S.tracks] = await Promise.all([db.all('edits'), db.all('tracks')]);
  draw();
}
/** Areas are big, so they are only read again after one was saved or deleted. */
async function reloadAreas() {
  S.areas = await db.all('areas');
  await mergeAreas();
}
async function mergeAreas() {
  const points = new Map(), ways = new Map();
  for (const a of S.areas.sort((x, y) => x.saved - y.saved)) {
    // Newer data replaces everything older inside its box, so that deleted things disappear too.
    for (const [k, p] of points) if (inside([p.lon, p.lat], a.bbox)) points.delete(k);
    for (const [k, w] of ways) if (w.geom.every(p => inside(p, a.bbox))) ways.delete(k);
    for (const p of a.points) points.set(p.type + p.id, p);
    for (const w of a.ways) if (!(ways.get(w.id)?.version > w.version)) ways.set(w.id, w);
  }
  S.known = { points, ways };
  S.cutShown = null;
  await reload();
}
const viewBox = () => { const b = view.map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; };
/** Loads the paths and places of the visible map, so that nobody adds what is already there. */
async function loadAround() {
  if (!view || S.loading || !navigator.onLine || document.hidden || Date.now() < (S.loadAfter || 0)) return;
  const bbox = boxToLoad(viewBox(), S.areas, Date.now());
  if (!bbox) return;
  S.loading = true; showStatus();
  try {
    const area = { id: crypto.randomUUID(), hidden: true, auto: true, bbox, saved: Date.now(), ...await fetchData(bbox) }, old = new Set(toDrop(S.areas, bbox).map(a => a.id));
    S.areas = [...S.areas.filter(a => !old.has(a.id)), area];
    S.loadFails = 0; S.loadAfter = 0;
    await mergeAreas();
    // Without room on the device it still works until the app is closed.
    await Promise.all([db.put('areas', area), ...[...old].map(id => db.remove('areas', id))]).catch(console.error);
  } catch (e) {
    console.warn(e);
    S.loadFails = (S.loadFails || 0) + 1;
    S.loadAfter = Date.now() + Math.min(600, 30 * 2 ** S.loadFails) * 1000;
  }
  S.loading = false; showStatus();
  if (!S.loadFails) loadSoon();
}
let loadTimer;
/** Not restarted by every movement: while the map follows a walk it hardly ever rests. */
const loadSoon = () => { loadTimer ||= setTimeout(() => { loadTimer = 0; loadAround(); showStatus(); }, 700); };
const at = e => e.coords ? e.coords[0] : [e.lon, e.lat];
/** A sent change stays visible until the saved area is newer than it. */
const visible = e => e.status !== 'done' || !S.areas.some(a => a.saved > e.sentAt + 600000 && inside(at(e), a.bbox));
const open = () => S.edits.filter(e => e.status !== 'done');

/** The saved paths, without the sections that were removed since the area was saved. */
function drawWays() {
  const cuts = S.edits.filter(e => e.kind === 'cut-way' && e.action === 'gone' && e.status === 'done' && visible(e)), key = cuts.map(e => e.id).join();
  if (S.cutShown === key) return;
  S.cutShown = key;
  view.set('ways', [...S.known.ways.values()].flatMap(w => {
    let keep = [[0, Infinity]];
    for (const c of cuts) if (c.osmId === w.id) { const rest = c.whole ? [] : withoutSection(w.geom, c.coords); keep = keep.flatMap(([a, b]) => rest.map(([x, y]) => [Math.max(a, x), Math.min(b, y)])).filter(([a, b]) => b - a > 1); }
    return keep.map(([a, b]) => line(b === Infinity ? w.geom : sliceLine(w.geom, a, b), { id: w.id, highway: w.tags.highway }));
  }));
}
function draw() {
  if (!view) return;
  drawWays();
  const mine = S.edits.filter(visible), touched = new Set(mine.filter(e => /-point$/.test(e.kind) && e.osmId).map(e => 'node' + e.osmId));
  view.set('points', [...S.known.points.entries()].filter(([k]) => !touched.has(k)).map(([key, p]) => { const t = pointPreset(p.tags); return dot([p.lon, p.lat], { key, icon: `${t?.water ? 'water' : 'place'}-${t?.icon || 'note'}` }); }));
  const tone = e => e.status === 'done' ? 'sent' : e.status === 'review' ? 'review' : 'mine';
  view.set('mylines', mine.flatMap(e => {
    if (e.kind === 'cut-way' && e.action === 'gone' && e.status === 'done') return [];
    const coords = e.coords || (e.kind === 'edit-way' && S.known.ways.get(e.osmId)?.geom);
    return coords ? [line(coords, { edit: e.id, state: e.status })] : [];
  }));
  view.set('mypoints', mine.filter(e => /-point$|^note$/.test(e.kind) && !(e.kind === 'delete-point' && e.status === 'done')).map(e => dot([e.lon, e.lat], { edit: e.id, icon: `${tone(e)}-${(e.tags && pointPreset(e.tags)?.icon) || 'note'}` })));
  drawTrack();
  showStatus();
}
function drawTrack() {
  const pts = gps.recording?.points || [];
  view.set('track', pts.length > 1 ? [line(pts.map(p => [p[0], p[1]]))] : []);
}

function showStatus() {
  const waiting = S.edits.filter(e => e.status === 'waiting' || e.status === 'sending').length, review = S.edits.filter(e => e.status === 'review').length, el = $('status');
  let text = '', tone = '', zoom = false;
  if (S.sending) text = 'Sending changes…';
  else if (review) { text = `${plural(review, 'change')} need${review === 1 ? 's' : ''} your decision`; tone = 'bad'; }
  else if (waiting && !S.account) { text = navigator.onLine ? `Sign in to send ${plural(waiting, 'change')}` : `${plural(waiting, 'change')} saved on this device`; tone = 'warn'; }
  else if (waiting && !navigator.onLine) text = `${plural(waiting, 'change')} will be sent when you are online`;
  else if (waiting && S.stopped === 'busy') { text = `OpenStreetMap is busy. ${plural(waiting, 'change')} will be sent later`; tone = 'warn'; }
  else if (waiting) text = `${plural(waiting, 'change')} will be sent soon`;
  else if (gps.error === 'denied') { text = 'Position is blocked. Allow it in the browser settings'; tone = 'warn'; }
  else if (!navigator.onLine) text = 'Offline';
  else if (view && isUnknown(viewBox(), S.areas)) {
    if (isTooWide(viewBox())) { text = 'Zoom in to see water points and paths'; zoom = true; }
    else if (S.loadFails && !S.loading) { text = 'Water points and paths could not be loaded'; tone = 'warn'; }
    else text = 'Loading water points and paths…';
  }
  else if (!S.areas.some(a => !a.hidden)) text = 'Going hiking? Save the area first';
  el.textContent = text; el.dataset.tone = tone; el.hidden = !text; S.zoomHint = zoom;
  const n = waiting + review; $('badge').textContent = n; $('badge').hidden = !n;
}
$('status').onclick = () => {
  if (S.zoomHint) view.map.easeTo({ zoom: 15 });
  else if (S.loadFails && !open().length) { S.loadAfter = 0; loadAround(); }
  else if (!open().length && !S.areas.some(a => !a.hidden)) areaSheet();
  else outbox();
};

// ---------- position and recording ----------
function onFix() {
  const f = gps.fix;
  if (f && view) {
    view.showMe(f);
    if (S.follow && !S.placing) { view.map.easeTo({ center: [f.lon, f.lat], ...(S.zoomIn ? { zoom: Math.max(16, view.map.getZoom()) } : {}), duration: 400 }); S.zoomIn = false; }
    if (gps.recording) drawTrack();
  }
  if (Date.now() - lastFixUi > 900) { lastFixUi = Date.now(); recBar(); showStatus(); }
}
function recBar() {
  const r = gps.recording, el = $('recbar');
  $('b-rec').classList.toggle('on', !!r);
  $('b-rec').querySelector('span').textContent = r ? 'Stop' : 'Record path';
  el.hidden = !r;
  if (!r) return;
  const min = Math.floor((Date.now() - r.started) / 60000), signal = r.failed ? 'Storage is full' : !gps.fix || gps.error ? 'Searching for GPS…' : gps.fix.accuracy > 35 ? 'Weak GPS' : '';
  const text = `${km(r.length)} · ${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}${signal ? ' · ' + signal : ''}`;
  el.replaceChildren(h('span', {}, text), h('button', { 'data-help': 'rec-dark', onclick: () => { $('dark').hidden = false; recBar(); } }, 'Dark screen'));
  $('dark').textContent = `Recording\n${text}\n\nTap twice to go back`;
}
let darkTap = 0;
$('dark').onclick = () => { if (Date.now() - darkTap < 600) $('dark').hidden = true; darkTap = Date.now(); };
setInterval(() => gps.recording && recBar(), 5000);

$('locate').onclick = () => {
  gps.start();
  S.follow = S.zoomIn = true; $('locate').classList.add('on');
  if (gps.fix) view.map.easeTo({ center: [gps.fix.lon, gps.fix.lat], zoom: Math.max(view.map.getZoom(), 16) });
  else toast(gps.error === 'denied' ? 'Your position is blocked. Allow it in the browser settings for this page.' : 'Searching for your position…');
};

// ---------- satellite picture ----------
function showSatellite(on) {
  S.satellite = on;
  view.satellite(on);
  $('sat').ariaPressed = String(on);
  $('sat').querySelector('span').textContent = on ? 'Map' : 'Satellite';
}
$('sat').onclick = () => {
  if (!view) return;
  showSatellite(!S.satellite);
  db.setSetting('satellite', S.satellite).catch(() => {});
  if (S.satellite && !navigator.onLine) toast('The satellite picture needs a connection. Until then you see the normal map.');
};

$('b-rec').onclick = guard(async () => {
  if (gps.recording) {
    if (!confirm('Stop recording?')) return;
    const track = await gps.stop();
    recBar(); await reload();
    if (!track) return toast('Nothing was recorded: there was no good GPS position.');
    return reviewTrack(track);
  }
  sheet('Record a path', [
    h('p', {}, 'Record just the missing path, or your whole hike. Afterwards the app compares it with the map and shows you the parts that are missing.'),
    h('p', { className: 'hint' }, 'Keep this page open while you walk: a web app gets no GPS once the screen is off. The app keeps the screen on, and “Dark screen” saves battery.'),
    h('p', { className: 'hint' }, 'For long hikes, record on your watch instead and open its FIT or GPX file here later (Menu).'),
    h('div', { className: 'row' }, h('button', { 'data-help': 'rec-start', className: 'main', onclick: guard(async () => { closeSheet(); await gps.record(); S.follow = S.zoomIn = true; $('locate').classList.add('on'); recBar(); if (gps.fix) gps.take({ coords: { longitude: gps.fix.lon, latitude: gps.fix.lat, accuracy: gps.fix.accuracy }, timestamp: Date.now() }); }) }, 'Start recording')),
  ]);
});

// ---------- adding and changing points ----------
/** Map position under the cross, which sits in the middle of the visible part of the map. */
function placeCross() {
  const top = innerWidth >= 900 && innerHeight >= 700 ? innerHeight / 2 : (innerHeight - $('sheet').offsetHeight) / 2 + 30;
  document.documentElement.style.setProperty('--cross', top + 'px');
  return S.cross = [innerWidth / 2, top];
}
addEventListener('resize', () => S.placing && placeCross());
const crossAt = () => { const p = view.map.unproject(S.cross); return [round7(p.lng), round7(p.lat)]; };
function centreCross(lonlat, zoom) {
  const map = view.map, [x, y] = placeCross(), box = map.getContainer().getBoundingClientRect();
  map.easeTo({ center: lonlat, zoom: Math.max(map.getZoom(), zoom), offset: [x - box.width / 2, y - box.height / 2], duration: 300 });
}
function startPlacing(lonlat) {
  S.placing = true; $('cross').hidden = false;
  requestAnimationFrame(() => centreCross(lonlat || (gps.fix && gps.fix.accuracy < 60 ? [gps.fix.lon, gps.fix.lat] : view.map.getCenter().toArray()), S.satellite ? 18 : 17));
}
function stopPlacing() { S.placing = false; $('cross').hidden = true; }
const typeButton = (t, onclick, pressed) => h('button', { type: 'button', className: 'type', onclick, ariaPressed: pressed == null ? null : String(pressed) }, h('i', { className: t.water ? 'water' : t.id === 'note' ? 'note' : '', html: svg(t.icon || 'path') }), h('span', {}, t.label, t.hint ? h('small', {}, t.hint) : ''));
const fieldsFor = (fields, tags, changed) => fields.map(f => f.text
  ? h('div', { className: 'field' }, h('label', {}, h('p', { className: 'label' }, f.label), h('input', { type: 'text', maxLength: 255, dir: 'auto', value: tags[f.key] || '', oninput: e => changed(f.key, e.target.value) })))
  : choice({ label: f.label, options: f.options, value: answerOf(f, tags), onpick: v => Object.entries(valuesFor(f, v)).forEach(([k, x]) => changed(k, x)) }));

$('b-add').onclick = () => { gps.start(); addSheet(); };
function addSheet() {
  sheet('What is here?', [
    h('p', { className: 'hint' }, 'Move the map until the ring is on the right spot, then choose:'),
    h('div', { 'data-help': 'add-types', className: 'types' }, POINTS.map(t => typeButton(t, () => pointForm(t, { at: crossAt() }))), h('div', { 'data-help': 'add-note', style: 'display:grid' }, typeButton({ id: 'note', icon: 'note', label: 'Something else', hint: 'Leave a note' }, () => noteForm({ at: crossAt() })))),
  ], { onClose: stopPlacing });
  startPlacing();
}

const add = guard(async edit => {
  const now = Date.now(), full = { id: crypto.randomUUID(), created: now, status: 'waiting', ...edit, imagery: !!edit.imagery || (S.satellite && navigator.onLine), changed: now };
  await db.put('edits', full);
  if (full.kind === 'add-path') for (const e of S.edits) if (e.status === 'review' && e.needsPath) await db.put('edits', { ...e, status: 'waiting', needsPath: false, problem: null, changed: now });
  await reload();
  navigator.storage?.persist?.();
  // The browser sends in the background once there is a connection, even when the app is closed.
  navigator.serviceWorker?.ready.then(r => r.sync?.register('send')).catch(() => {});
  return full;
});
const undoable = (edit, text) => edit && toast(text, { label: 'Undo', run: guard(async () => {
  const now = await db.get('edits', edit.id);
  if (now?.status !== 'waiting') return toast('This change is already on its way.');
  await db.remove('edits', edit.id); await reload();
}) });

/** Is there a path or road that a gate at this spot can be put on? */
function nearPath(spot) {
  const area = boundsOf([spot], 60), grid = new SegmentGrid(spot);
  for (const w of [...S.known.ways.values(), ...ownPaths()]) {
    if (isWalkable(w.tags) && !isMotorRoad(w.tags) && overlaps(boundsOf(w.geom), area)) for (let i = 1; i < w.geom.length; i++) if (overlaps(boundsOf([w.geom[i - 1], w.geom[i]]), area)) grid.add(w.geom[i - 1], w.geom[i], {});
  }
  return !!grid.nearest(spot, JOIN);
}

/** New point, or a waiting one that is changed (`edit`), or one on the map (`osm`). */
function pointForm(type, { at: start, edit, osm }) {
  const before = edit?.tags || osm?.tags || type.tags, values = {};
  const save = guard(async () => {
    const [lon, lat] = crossAt(), tags = applyFields(before, values), text = type.onWay && !osm && !nearPath([lon, lat]) ? `${type.label} saved. There is no path here on your map yet: record it too` : `${type.label} saved`;
    closeSheet();
    if (edit) { if (await stillMine(edit)) await add({ ...edit, tags, lon, lat, status: 'waiting', problem: null }); toast(text); }
    else if (osm) undoable(await add({ kind: 'edit-point', osmId: osm.id, base: { tags: osm.tags, lon: osm.lon, lat: osm.lat }, tags, ...(!type.onWay && distance([lon, lat], [osm.lon, osm.lat]) > 1 ? { lon, lat } : { lon: osm.lon, lat: osm.lat }) }), text);
    else undoable(await add({ kind: 'add-point', tags, water: !!type.water, lon, lat }), text);
  });
  sheet(type.label, [
    h('p', { className: 'hint' }, type.onWay ? osm ? 'Answer only what you know.' : 'Put the ring where it stands on the path. The app connects it to the path.' : 'The ring marks the spot. Answer only what you know.'),
    fieldsFor(type.fields, before, (k, v) => { values[k] = v; }),
    h('div', { className: 'row' }, h('button', { 'data-help': 'point-save', className: 'main', onclick: save }, 'Save')),
  ], { onClose: stopPlacing });
  startPlacing(start);
}
function noteForm({ at: start, edit, text = '', replaces }) {
  const input = h('textarea', { rows: 3, maxLength: 1500, dir: 'auto', value: edit?.text || text, placeholder: 'For example: the bridge is gone, the path ends at a fence' });
  sheet('Leave a note', [
    h('p', { className: 'hint' }, 'Other mappers read the note and correct the map. Everyone can see it.'),
    h('label', {}, h('p', { className: 'label' }, 'What is wrong or missing?'), input),
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: guard(async () => {
      const value = input.value.trim(), [lon, lat] = crossAt();
      if (!value) return input.focus();
      closeSheet();
      if (edit) { if (await stillMine(edit)) await add({ ...edit, text: value, lon, lat, status: 'waiting', problem: null }); } else {
        const note = await add({ kind: 'note', text: value, lon, lat });
        if (note && replaces && await stillMine(replaces)) { await db.remove('edits', replaces.id); await reload(); }
        undoable(note, 'Note saved');
      }
    }) }, 'Save note')),
  ], { onClose: stopPlacing });
  startPlacing(start);
}
/** A change that is being sent, or was sent meanwhile, must not be changed any more. */
async function stillMine(edit) {
  const now = await db.get('edits', edit.id), ok = now && (now.status === 'waiting' || now.status === 'review');
  if (!ok) toast('This change was already sent.');
  return ok;
}

function pointSheet(p) {
  const type = pointPreset(p.tags), save = (tags, text) => guard(async () => { closeSheet(); undoable(await add({ kind: 'edit-point', osmId: p.id, base: { tags: p.tags, lon: p.lon, lat: p.lat }, tags, lon: p.lon, lat: p.lat }), text); });
  const facts = Object.entries({ drinking_water: { yes: 'Drinkable', no: 'Not drinkable' }, seasonal: { yes: 'Only part of the year', no: 'All year' }, intermittent: { yes: 'Runs dry at times' } }).map(([k, v]) => v[p.tags[k]]).filter(Boolean);
  const pass = type?.fields.find(f => f.sets), who = pass && answerOf(pass, p.tags);
  if (who) facts.push(`Who can pass: ${pass.options.find(o => o[0] === who)[1].toLowerCase()}`);
  if (p.tags.check_date) facts.push('Checked ' + p.tags.check_date);
  if (p.type !== 'node' || !type) return sheet(describe(p.tags), [h('p', {}, facts.join(' · ')), h('p', {}, 'This place is drawn as a building or an area, which cannot be changed here.'), h('button', { className: 'plain wide', onclick: () => noteForm({ at: [p.lon, p.lat] }) }, 'Leave a note')]);
  const dry = type.id === 'spring' ? { tags: { ...p.tags, intermittent: 'yes' }, label: 'Dry now', hint: 'Marks it as a spring that runs dry at times' }
    : type.water ? { tags: Object.fromEntries(Object.entries(p.tags).map(([k, v]) => type.tags[k] === v ? ['disused:' + k, v] : [k, v])), label: 'Broken or closed', hint: 'It is still there, but gives no water' } : null;
  sheet(describe(p.tags), [
    facts.length ? h('p', {}, facts.join(' · ')) : '',
    p.tags.description && h('p', { className: 'hint', dir: 'auto' }, p.tags.description),
    h('button', { 'data-help': 'point-here', className: 'plain wide', onclick: save({ ...p.tags, check_date: today() }, 'Marked as checked today') }, 'Still here', h('small', {}, 'Tells others that it was checked today')),
    h('button', { className: 'plain wide', onclick: () => pointForm(type, { at: [p.lon, p.lat], osm: p }) }, type.onWay ? 'Change details' : 'Move or change', h('small', {}, type.onWay ? 'For example, who can pass' : 'Correct the spot, or add details')),
    dry && h('button', { className: 'plain wide', onclick: save(dry.tags, 'Change saved') }, dry.label, h('small', {}, dry.hint)),
    h('button', { 'data-help': 'point-gone', className: 'plain wide', onclick: guard(async () => { closeSheet(); undoable(await add({ kind: 'delete-point', osmId: p.id, base: { tags: p.tags, lon: p.lon, lat: p.lat }, tags: p.tags, lon: p.lon, lat: p.lat }), 'Will be removed from the map'); }) }, 'Not there any more', h('small', {}, 'Removes it from the map for everyone')),
  ]);
}

function waySheet(w, tapped) {
  const known = pathPreset(w.tags), values = {};
  view.set('section', [line(w.geom)]);
  sheet(describe(w.tags), [
    h('button', { 'data-help': 'way-cut', className: 'plain wide', onclick: () => cutStart(w, tapped) }, 'Gone, closed or overgrown', h('small', {}, 'The whole path, or just a section of it')),
    known ? [h('div', { 'data-help': 'way-fields' }, fieldsFor(known.fields, w.tags, (k, v) => { values[k] = v; })),
      h('div', { className: 'row' }, h('button', { className: 'main', onclick: guard(async () => {
        const tags = applyFields(w.tags, values);
        closeSheet();
        if (Object.keys({ ...tags, ...w.tags }).some(k => tags[k] !== w.tags[k])) undoable(await add({ kind: 'edit-way', osmId: w.id, base: { tags: w.tags }, tags, lon: tapped[0], lat: tapped[1] }), 'Change saved');
      }) }, 'Save details'))] : h('p', {}, 'Details of roads are not changed here.'),
    h('button', { 'data-help': 'way-note', className: 'plain wide', onclick: () => noteForm({ at: tapped, text: '' }) }, 'Something else is wrong', h('small', {}, 'Leave a note for other mappers')),
  ], { onClose: () => view.set('section', []) });
}

// ---------- a path or a section of it is gone, closed or overgrown ----------
const middle = coords => { const half = lineLength(coords) / 2; return sliceLine(coords, 0, half).at(-1).map(round7); };
const waitingCuts = w => S.edits.filter(e => e.kind === 'cut-way' && e.osmId === w.id && visible(e));

/** Marks where the section starts and then where it ends. The ring snaps to the path. */
function cutStart(w, tapped) {
  const data = nearbyData(w.geom), ring = w.nodes.length > 3 && w.nodes[0] === w.nodes.at(-1);
  const mark = (from, at) => {
    const info = h('p', {}), next = h('button', { 'data-help': 'cut-next', className: 'main' }, from ? 'It ends here' : 'It starts here');
    let spot = null, coords = null;
    const update = () => {
      const hit = onWay(w, crossAt(), data);
      spot = hit && hit.d < 40 ? hit.lonlat.map(round7) : null;
      coords = spot && from && distance(spot, from) > 1 ? sectionLine(w, { from, to: spot }, data) : null;
      const length = coords ? lineLength(coords) : 0;
      view.set('section', from ? coords ? [line(coords)] : [] : [line(w.geom)]);
      view.set('joins', [from, spot].filter(Boolean).map((p, i) => dot(p, { open: from ? i === 1 : true })));
      info.textContent = !spot ? 'The ring is not on the path. Move the map back to it.' : !from ? 'Move the map until the ring is where the section starts.' : length < 10 ? 'Now move the map along the path to where the section ends.' : `${km(length)} marked.${ring ? ' On a round path the shorter side is meant.' : ''}`;
      next.disabled = from ? length < 10 : !spot;
    };
    next.onclick = () => from ? cutForm(w, { from: coords[0], to: coords.at(-1), whole: false, coords }) : mark(spot, spot);
    const here = gps.fix && gps.fix.accuracy < 30 ? [gps.fix.lon, gps.fix.lat] : null, near = here && onWay(w, here, data)?.d < 40;
    sheet(from ? 'Where does it end?' : 'Where does it start?', [
      info,
      near && h('button', { className: 'plain wide', onclick: () => centreCross(here, 17) }, 'Go to where I am'),
      !from && !waitingCuts(w).length && h('button', { 'data-help': 'cut-whole', className: 'plain wide', onclick: () => cutForm(w, { from: w.geom[0], to: w.geom.at(-1), whole: true, coords: w.geom }) }, `The whole path, ${km(lineLength(w.geom))}`, h('small', {}, 'Only the marked line. A long path often has several pieces on the map')),
      h('div', { className: 'row' }, from && h('button', { className: 'plain', onclick: () => mark(null, from) }, 'Back'), next),
    ], { onClose: () => { view.map.off('move', update); stopPlacing(); view.set('section', []); view.set('joins', []); } });
    startPlacing(at);
    view.map.on('move', update);
    requestAnimationFrame(update);
  };
  mark(null, tapped);
}

function cutForm(w, part) {
  const apart = (line, p) => { const data = { nodes: new Map(line.map((q, i) => [i, { id: i, lon: q[0], lat: q[1] }])) }; return onWay({ nodes: line.map((_, i) => i) }, p, data).d; };
  if (waitingCuts(w).some(e => apart(part.coords, middle(e.coords)) < 1 || apart(e.coords, middle(part.coords)) < 1)) { closeSheet(); return toast('You already changed a part of this section. Look under Changes.'); }
  let action = null;
  const warning = h('p', { className: 'problem', dir: 'auto', hidden: true }), save = h('button', { className: 'main', disabled: true }, 'Save'), types = h('div', { 'data-help': 'cut-types' });
  const pick = a => {
    action = a; save.disabled = !a;
    save.textContent = a === 'gone' ? 'Remove from the map' : 'Save';
    warning.hidden = a !== 'gone' || !w.routes?.length;
    types.replaceChildren(...Object.entries(ACTIONS).map(([id, t]) => h('button', { type: 'button', className: 'type wide', ariaPressed: String(id === a), onclick: () => pick(id) }, h('span', {}, t.label, h('small', {}, t.hint)))));
  };
  if (w.routes?.length) warning.textContent = `This belongs to the marked trail ${w.routes.map(r => `“${r}”`).join(', ')}. Removing it leaves a gap in the trail. If the trail still goes here, choose “Closed” or “Overgrown”, or leave a note.`;
  pick(null);
  save.onclick = guard(async () => {
    if (action === 'gone' && w.routes?.length && !confirm(`This is part of the marked trail “${w.routes[0]}”. Remove it from the map for everyone?`)) return;
    closeSheet();
    undoable(await add({ kind: 'cut-way', action, osmId: w.id, base: { tags: w.tags }, tags: w.tags, ...part, length: lineLength(part.coords), ...(action === 'gone' ? { routesSeen: w.routes || [] } : {}) }), action === 'gone' ? 'Will be removed from the map' : 'Change saved');
  });
  sheet('What is it like?', [
    h('p', {}, `${describe(w.tags)}, ${km(lineLength(part.coords))}. Say only what you saw yourself.`), warning, types,
    h('div', { className: 'row' }, h('button', { className: 'plain', onclick: () => cutStart(w, part.from) }, 'Back'), save),
  ], { onClose: () => view.set('section', []) });
  view.set('section', [line(part.coords)]);
  view.fit(boundsOf(part.coords), $('sheet').offsetHeight - $('bar').offsetHeight);
}

// ---------- tracks: finding and adding missing paths ----------
const ownPaths = () => S.edits.filter(e => e.kind === 'add-path' && visible(e)).map(e => ({ id: 'own', tags: e.tags, geom: e.coords }));
const covered = track => track.segments.every(s => s.every(p => S.areas.some(a => inside(p, a.bbox))));

const reviewTrack = guard(async track => {
  const all = track.segments.flat();
  view.fit(boundsOf(all), innerHeight * 0.4);
  view.set('section', []);
  if (!covered(track)) {
    if (!navigator.onLine) return sheet('Track saved', [h('p', {}, 'The map data for this walk is not on your device. Once you are online, open Menu › Tracks to look for missing paths.')]);
    const bar = h('progress', { max: 1, value: 0 });
    sheet('Comparing with the map…', [bar]);
    // In pieces along the way, so that a long walk does not load a whole region.
    for (const piece of pieces(all)) {
      if (S.areas.some(a => inside(piece.slice(0, 2), a.bbox) && inside(piece.slice(2), a.bbox))) continue;
      if (Math.max(...sidesOf(piece)) > 60) throw new Error('This track jumps too far to be compared.');
      await db.put('areas', { id: crypto.randomUUID(), hidden: true, bbox: piece, saved: Date.now(), ...await fetchData(piece, v => { bar.value = v; }) });
    }
    await reloadAreas();
  }
  const ways = [...S.known.ways.values(), ...ownPaths()], found = [];
  for (const s of track.segments) for (const f of findMissing(cleanTrack(s), ways)) {
    found.push(f);
    ways.push({ id: 'own', tags: { highway: 'path' }, geom: f.coords });
  }
  await db.put('tracks', { ...track, checked: Date.now() });
  await reload();
  if (!found.length) return sheet('Everything is on the map', [
    h('p', {}, 'All of this walk follows paths that are already mapped.'),
    h('p', { className: 'hint' }, 'A path that runs less than 20 metres beside a mapped one is not noticed. You can still add it by hand:'),
    h('button', { className: 'plain wide', onclick: () => wizard(track.segments.map(s => simplify(cleanTrack(s), 3)).filter(c => c.length > 1).map(coords => ({ coords, length: lineLength(coords) }))) }, 'Use the whole track'),
  ]);
  wizard(found);
});
function pieces(points) {
  const out = [];
  let part = [];
  for (const p of points) {
    const b = boundsOf([...part, p]);
    if (part.length && Math.max(...sidesOf(b)) > 10) { out.push(boundsOf(part, 150)); part = [part[part.length - 1]]; }
    part.push(p);
    if (part.length > 200) part = [[b[0], b[1]], [b[2], b[3]], p];
  }
  out.push(boundsOf(part, 150));
  return out;
}

/** Goes through the missing sections one by one. */
function wizard(list, i = 0, added = 0) {
  if (i >= list.length) { closeSheet(); return added && toast(`${plural(added, 'path')} saved`); }
  pathForm(list[i], { title: list.length > 1 ? `Missing path ${i + 1} of ${list.length}` : 'Missing path', next: saved => wizard(list, i + 1, added + (saved ? 1 : 0)) });
}

function nearbyData(coords) {
  const area = boundsOf(coords, 200), data = { nodes: new Map(), ways: new Map() };
  for (const w of S.known.ways.values()) {
    if (!overlaps(boundsOf(w.geom), area)) continue;
    data.ways.set(w.id, w);
    w.nodes.forEach((id, i) => data.nodes.set(id, { id, lon: w.geom[i][0], lat: w.geom[i][1] }));
  }
  return data;
}

function pathForm(section, { title, next, edit }) {
  const total = lineLength(section.coords), state = { type: edit ? pathPreset(edit.tags) : null, from: 0, to: total, joinStart: edit?.joinStart ?? true, joinEnd: edit?.joinEnd ?? true }, values = {};
  const nearby = nearbyData(section.coords), info = h('p', {}), joins = h('div', { 'data-help': 'path-joins' }), detail = h('div'), save = h('button', { className: 'main', disabled: !state.type }, edit ? 'Save' : 'Add to the map');
  const coords = () => state.from || state.to < total ? sliceLine(section.coords, state.from, state.to) : section.coords;
  const update = () => {
    const c = coords(), ends = [c[0], c[c.length - 1]];
    view.set('section', [line(c)]);
    info.textContent = `${km(lineLength(c))} long`;
    let joined = {};
    try { joined = planPath({ coords: c, tags: {} }, nearby).joined; } catch { /* too short: Save explains it */ }
    view.set('joins', ends.map((p, i) => dot(p, { open: !(joined[i ? 'end' : 'start'] && state[i ? 'joinEnd' : 'joinStart']) })));
    joins.replaceChildren(...['start', 'end'].map(side => {
      const way = joined[side], key = side === 'start' ? 'joinStart' : 'joinEnd', name = side === 'start' ? 'Start' : 'End';
      if (!way) return h('p', { className: 'hint' }, `${name}: no mapped path within 25 metres`);
      return h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: state[key], onchange: e => { state[key] = e.target.checked; update(); } }), way === 'self' ? `${name}: joins this path itself` : `${name}: joins “${describe(way.tags)}”`);
    }));
  };
  const types = h('div', { 'data-help': 'path-types', className: 'types' });
  const pick = t => {
    state.type = t; save.disabled = false;
    types.replaceChildren(...PATHS.map(p => typeButton(p, () => pick(p), p === t)));
    detail.replaceChildren(...(t ? fieldsFor(t.fields, edit?.tags || values, (k, v) => { values[k] = v; }) : []));
  };
  pick(state.type); save.disabled = !state.type;
  const slider = (label, value, set) => h('label', { className: 'field' }, h('p', { className: 'label' }, label), h('input', { type: 'range', min: 0, max: 1000, value, oninput: e => { set(e.target.value / 1000 * total); update(); } }));
  let done = false;
  save.onclick = guard(async () => {
    const c = simplify(coords(), 0.5).map(p => p.map(round7));
    if (c.length < 2 || lineLength(c) < 15) return toast('This section is too short.');
    const keep = Object.fromEntries(Object.entries(values).filter(([k]) => state.type.fields.some(f => f.key === k)));
    const base = edit && pathPreset(edit.tags) === state.type ? edit.tags : state.type.tags;
    const change = { kind: 'add-path', coords: c, tags: applyFields(base, keep), joinStart: state.joinStart, joinEnd: state.joinEnd };
    if (edit) { if (await stillMine(edit)) await add({ ...edit, ...change, status: 'waiting', problem: null }); } else await add(change);
    done = true; clear(); next(true);
  });
  const clear = () => { view.set('section', []); view.set('joins', []); };
  sheet(title, [
    info, h('p', { className: 'label' }, 'What is it?'), types, detail,
    h('p', { className: 'label' }, 'Joins the map'), joins,
    h('div', { 'data-help': 'path-trim' }, slider('Cut off the beginning', 0, v => { state.from = Math.min(v, state.to - 5); }), slider('Cut off the end', 1000, v => { state.to = Math.max(v, state.from + 5); })),
    h('div', { className: 'row' }, edit ? '' : h('button', { className: 'plain', onclick: () => { done = true; clear(); next(false); } }, 'Not a path'), save),
  ], { onClose: () => { if (!done) clear(); } });
  update();
  view.fit(boundsOf(section.coords), $('sheet').offsetHeight - $('bar').offsetHeight);
}

// ---------- changes ----------
const TITLES = { 'add-point': 'New', 'edit-point': 'Changed', 'delete-point': 'Remove', 'add-path': 'New', 'edit-way': 'Changed', note: 'Note' };
const titleOf = e => e.kind === 'note' ? `Note: ${e.text.slice(0, 80)}` : `${TITLES[e.kind] || ACTIONS[e.action].label}: ${describe(e.tags)}${e.coords ? `, ${km(lineLength(e.coords))}` : ''}`;
function outbox() {
  const waiting = open().sort((a, b) => b.created - a.created), sent = S.edits.filter(e => e.status === 'done').sort((a, b) => b.sentAt - a.sentAt);
  const show = e => { closeSheet(); S.follow = false; $('locate').classList.remove('on'); view.fit(boundsOf(e.coords || [[e.lon, e.lat]], 60)); };
  const change = e => { if (e.kind === 'add-path') pathForm({ coords: e.coords }, { title: 'Change path', edit: e, next: closeSheet }); else if (e.kind === 'note') noteForm({ at: [e.lon, e.lat], edit: e }); else pointForm(pointPreset(e.tags), { at: [e.lon, e.lat], edit: e }); };
  const drop = guard(async e => { if (!confirm('Delete this change? It will not be sent.')) return; if (await stillMine(e)) await db.remove('edits', e.id); await reload(); outbox(); });
  const item = e => h('div', { 'data-help': e.status === 'waiting' ? 'out-item' : null, className: 'item' }, h('b', { dir: 'auto' }, titleOf(e)),
    e.status === 'review' ? h('p', { className: 'problem' }, e.problem) : h('small', {}, e.status === 'done' ? `Sent ${new Date(e.sentAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : e.status === 'sending' ? 'Being sent' : 'Waiting'),
    h('div', { className: 'links' }, h('button', { onclick: () => show(e) }, 'Show'),
      e.status === 'review' && e.final && h('button', { onclick: () => noteForm({ at: middle(e.coords), replaces: e, text: `Path ${{ gone: 'no longer exists', closed: 'is closed', overgrown: 'is overgrown' }[e.action]} here, for about ${km(e.length)}. Checked on foot.` }) }, 'Leave a note instead'),
      e.status === 'review' && !e.final && h('button', { onclick: guard(async () => { if (await stillMine(e)) await add({ ...e, status: 'waiting', force: true, problem: null }); outbox(); send(true); }) }, 'Send anyway'),
      (e.status === 'waiting' || e.status === 'review') && (/^(add-|note)/.test(e.kind)) && h('button', { onclick: () => change(e) }, 'Change'),
      (e.status === 'waiting' || e.status === 'review') && h('button', { onclick: () => drop(e) }, 'Delete'),
      e.status === 'done' && e.changeset && S.account?.server === 'live' && h('a', { href: `https://www.openstreetmap.org/changeset/${e.changeset}`, target: '_blank', rel: 'noopener', style: 'padding:10px 0' }, 'View on OpenStreetMap')));
  sheet('Changes', [
    !S.account && h('p', {}, 'Sign in once with your OpenStreetMap account. After that, changes are sent by themselves.'),
    !S.account && h('button', { 'data-help': 'out-login', className: 'main', style: 'width:100%', onclick: guard(() => signIn(serverName)) }, 'Sign in to OpenStreetMap'),
    S.account && waiting.some(e => e.status !== 'review') && h('p', { className: 'hint' }, `Changes are sent by themselves ${GRACE / 60000} minutes after you save them, or as soon as you are online.`),
    S.account && navigator.onLine && waiting.some(e => e.status !== 'review') && h('button', { 'data-help': 'out-now', className: 'main', style: 'width:100%', disabled: S.sending, onclick: () => { closeSheet(); send(true); } }, 'Send now'),
    waiting.length ? waiting.map(item) : h('p', { className: 'item' }, 'No changes are waiting.'),
    sent.length ? [h('p', { className: 'label' }, 'Sent'), sent.slice(0, 50).map(item)] : '',
  ], { tall: true });
}
$('b-out').onclick = outbox;

async function send(now = false) {
  if (S.sending || !S.account || !navigator.onLine) return;
  const due = S.edits.filter(e => e.status === 'sending' || (e.status === 'waiting' && (now || Date.now() - e.changed >= GRACE)));
  if (!due.length) return;
  S.sending = true; showStatus();
  let r = null;
  try { r = await sendNow({ ignoreGrace: now }); } catch (e) { console.error(e); }
  S.sending = false; S.stopped = r?.stopped || null;
  await reload();
  if (r?.stopped === 'login') { S.account = null; await db.remove('kv', 'account'); showStatus(); toast('OpenStreetMap asks you to sign in again. Your changes are kept.'); }
  else if (r?.sent) toast(`${plural(r.sent, 'change')} sent to OpenStreetMap. Thank you!`);
  else if (now && r?.stopped) toast(r.stopped === 'offline' ? 'No connection to OpenStreetMap. Your changes are kept.' : 'OpenStreetMap is busy. The app tries again later.');
}

// ---------- menu ----------
$('b-menu').onclick = () => sheet('Menu', [
  h('button', { 'data-help': 'menu-areas', className: 'plain wide', onclick: areaSheet }, 'Offline areas', h('small', {}, 'Save the map before you go')),
  h('button', { 'data-help': 'menu-gpx', className: 'plain wide', onclick: () => $('file').click() }, 'Open a GPX or FIT file', h('small', {}, 'From your watch or another app')),
  h('button', { 'data-help': 'menu-tracks', className: 'plain wide', onclick: tracksSheet }, 'Tracks', h('small', {}, S.tracks.length ? plural(S.tracks.length, 'recorded or opened track') : 'None yet')),
  h('button', { className: 'plain wide', onclick: accountSheet }, 'OpenStreetMap account', h('small', { dir: 'auto' }, S.account ? `Signed in as ${S.account.name}` : 'Not signed in')),
  h('button', { 'data-help': 'menu-tips', className: 'plain wide', ariaPressed: String(tipsOn()), onclick: () => { closeSheet(); toggleTips(); toast(tipsOn() ? 'Help tooltips are on, from the beginning.' : 'Help tooltips are off.'); } }, `Help tooltips: ${tipsOn() ? 'on' : 'off'}`, h('small', {}, tipsOn() ? 'Explain every part of the app once. Tap to switch off' : 'Tap to see all explanations from the beginning')),
  h('button', { className: 'plain wide', onclick: about }, 'Help and about'),
], { tall: true });

function accountSheet() {
  sheet('OpenStreetMap account', S.account
    ? [h('p', { dir: 'auto' }, `Signed in as ${S.account.name}.`), S.account.server !== 'live' && h('p', { className: 'problem' }, 'This is the test server. Nothing goes to the real map.'), h('button', { className: 'plain wide', onclick: guard(async () => { await signOut(); S.account = null; closeSheet(); showStatus(); toast('Signed out. Waiting changes are kept.'); }) }, 'Sign out')]
    : [h('p', {}, 'Your changes are published under your OpenStreetMap name. You type your password only on openstreetmap.org, never in this app.'), h('button', { className: 'main', style: 'width:100%', onclick: guard(() => signIn(serverName)) }, 'Sign in to OpenStreetMap')]);
}

function areaSheet() {
  const info = h('p', {}), save = h('button', { 'data-help': 'area-save', className: 'main', style: 'width:100%' }, 'Save this area'), name = h('input', { type: 'text', maxLength: 60, dir: 'auto', value: `Area ${S.areas.filter(a => !a.hidden).length + 1}` });
  // The part of the map that is visible above the panel.
  const box = () => { const wide = innerWidth >= 900 && innerHeight >= 700, m = view.map, a = m.unproject([wide ? 470 : 14, 70]), b = m.unproject([innerWidth - 14, wide ? innerHeight - 90 : innerHeight - $('sheet').offsetHeight - 14]); return [a.lng, b.lat, b.lng, a.lat]; };
  const update = () => { const b = box(), [x, y] = sidesOf(b), big = Math.max(x, y) > MAX_SIDE; view.set('box', [line([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]])]); info.textContent = big ? `This is ${Math.round(x)} × ${Math.round(y)} km. Zoom in: up to ${MAX_SIDE} × ${MAX_SIDE} km can be saved at once.` : `Move the map until your hike is inside the frame (${x.toFixed(x < 10 ? 1 : 0)} × ${y.toFixed(y < 10 ? 1 : 0)} km).`; save.disabled = big || !navigator.onLine; };
  save.onclick = guard(async () => {
    const bbox = box(), title = name.value.trim() || 'Area', bar = h('progress', { max: 1, value: 0 });
    sheet('Saving…', [h('p', {}, 'Keep the app open until this is finished.'), bar]);
    try { await saveArea({ name: title, bbox }, v => { bar.value = v; }); } catch (e) { closeSheet(); throw e; }
    navigator.storage?.persist?.();
    await reloadAreas(); closeSheet(); toast(`${title} is saved. It now works without a connection.`);
  });
  const refresh = a => guard(async () => { const bar = h('progress', { max: 1, value: 0 }); sheet('Updating…', [bar]); try { await saveArea(a, v => { bar.value = v; }); } catch (e) { closeSheet(); throw e; } await reloadAreas(); areaSheet(); });
  const list = S.areas.filter(a => !a.hidden).map(a => h('div', { className: 'item' }, h('b', { dir: 'auto' }, a.name), h('small', {}, `Saved ${new Date(a.saved).toLocaleDateString([], { dateStyle: 'medium' })} · ${plural(a.ways.length, 'path or road', 'paths and roads')}`),
    h('div', { className: 'links' }, h('button', { onclick: () => { closeSheet(); view.fit(a.bbox); } }, 'Show'), h('button', { onclick: refresh(a) }, 'Update'), h('button', { onclick: guard(async () => { if (!confirm(`Delete “${a.name}” from this device?`)) return; await removeArea(a); await reloadAreas(); areaSheet(); }) }, 'Delete'))));
  sheet('Offline areas', [info, h('label', {}, h('p', { className: 'label' }, 'Name'), name), h('div', { className: 'row' }, save), navigator.onLine ? '' : h('p', { className: 'problem' }, 'You need a connection to save an area.'), list], { onClose: () => { view.map.off('move', update); view.set('box', []); } });
  view.map.on('move', update);
  requestAnimationFrame(update);
}

function tracksSheet() {
  const file = t => { const a = h('a', { href: URL.createObjectURL(new Blob([toGpx(t)], { type: 'application/gpx+xml' })), download: t.name.replace(/[^\p{L}\p{N} -]+/gu, '-') + '.gpx' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
  sheet('Tracks', S.tracks.length ? S.tracks.sort((a, b) => b.created - a.created).map(t => h('div', { className: 'item' }, h('b', { dir: 'auto' }, t.name), h('small', {}, `${km(t.segments.reduce((n, s) => n + lineLength(s), 0))}${t.checked ? '' : ' · not compared with the map yet'}`),
    h('div', { className: 'links' }, h('button', { onclick: () => reviewTrack(t) }, 'Find missing paths'), h('button', { onclick: () => file(t) }, 'Save as GPX'), h('button', { onclick: guard(async () => { if (!confirm('Delete this track from this device?')) return; await db.remove('tracks', t.id); await reload(); tracksSheet(); }) }, 'Delete')))) : h('p', {}, 'Record a path, or open a GPX or FIT file from the menu.'), { tall: true });
}

$('file').onchange = guard(async () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (!f) return;
  const { name, segments, planned } = await readTrack(f.name, await f.arrayBuffer());
  if (planned && !confirm('This file is a planned route (a course), not a recording. Only add paths that you really walked. Go on?')) return;
  const track = { id: crypto.randomUUID(), name, created: planned ? Date.now() : segments[0][0][2] || Date.now(), segments };
  await db.put('tracks', track);
  await reload();
  await reviewTrack(track);
});

function about() {
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  sheet('Help and about', [
    h('p', { className: 'label' }, 'On a hike'),
    h('p', {}, 'With a connection, the app loads the water points, gates and paths of the visible map by itself. Before a hike, save the area, so that it also works without one. On the way, use Add point for water, gates and other places, or tap one on the map to correct it. Use Record path where the map shows nothing. Tap a path to say that it, or a section of it, is gone, closed or overgrown.'),
    h('p', { className: 'label' }, 'What to send'),
    h('p', {}, 'Only what you saw yourself. The satellite picture in this app may be used to find the exact spot, but it can be some years old and shifted by a few metres. Do not copy from other maps or signboards with maps: their owners do not allow it. Do not add paths that you made yourself across open ground.'),
    h('p', { className: 'label' }, 'Your data'),
    h('p', {}, 'Tracks stay on this device. OpenStreetMap receives only the changes you save, under your OpenStreetMap name, and they are public. The free map servers see which part of the map you open. Clearing the browser data deletes everything that was not sent.'),
    h('p', { className: 'label' }, 'Credits'),
    h('p', { className: 'hint' }, 'Map data ', link('https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors'), ' (ODbL). Background map ', link('https://openfreemap.org', 'OpenFreeMap'), ' © ', link('https://openmaptiles.org', 'OpenMapTiles'), ', style based on OSM Liberty (CC BY 4.0). Satellite pictures Esri World Imagery. Map display MapLibre GL JS (BSD). Not run or endorsed by the OpenStreetMap Foundation.'),
    h('p', { className: 'hint' }, `Trailfix ${VERSION}`),
  ], { tall: true });
}

// ---------- start ----------
const serverName = (() => { const q = new URLSearchParams(location.search).get('server'); if (q) localStorage.setItem('server', q); return q || localStorage.getItem('server') || 'live'; })();

async function start() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (navigator.serviceWorker && (!local || localStorage.getItem('sw'))) {
    const opened = Date.now(), updating = !!navigator.serviceWorker.controller, signingIn = location.search.includes('state='), fresh = { updateViaCache: 'none' };
    navigator.serviceWorker.register('sw-sync.js', { type: 'module', ...fresh }).catch(() => navigator.serviceWorker.register('sw.js', fresh))
      .then(reg => document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && navigator.onLine && reg.update().catch(() => {}))).catch(console.error);
    // A new version has arrived: show it at once when nothing has been started yet, otherwise offer it.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!updating) return;
      if (Date.now() - opened < 20000 && !signingIn && $('sheet').hidden && !gps.recording && !S.sending) location.reload();
      else toast('A new version of Trailfix is ready.', { label: 'Load it', run: () => location.reload() });
    });
    navigator.serviceWorker.addEventListener('message', reload);
  }
  let signedIn = null;
  try { signedIn = await finishSignIn(); } catch (e) { toast(e.message); }
  S.account = signedIn || await db.setting('account', null);
  startTips();
  const seen = await db.setting('view', { center: [35.2, 31.8], zoom: 7 });
  view = await createMap('map', seen);
  const map = view.map;
  // Map data that was only loaded to compare a track gets old and is loaded again when it is needed.
  for (const a of await db.all('areas')) if (a.hidden && Date.now() - a.saved > KEEP) await db.remove('areas', a.id);
  showSatellite(await db.setting('satellite', false));
  await reloadAreas();
  map.on('moveend', loadSoon);
  loadSoon();
  map.on('moveend', () => db.setSetting('view', { center: map.getCenter().toArray(), zoom: map.getZoom() }).catch(() => {}));
  map.on('dragstart', () => { S.follow = false; $('locate').classList.remove('on'); });
  map.on('click', e => {
    if (!$('sheet').hidden) return;
    const mine = view.at(e.point, ['mypoints', 'mylines']);
    // The map draws a moment later: a change that was just undone can still be on it.
    if (mine && S.edits.some(x => x.id === mine.properties.edit)) return outbox();
    const p = view.at(e.point, ['points']);
    if (p) return pointSheet(S.known.points.get(p.properties.key));
    const w = view.at(e.point, ['ways']);
    if (w) waySheet(S.known.ways.get(w.properties.id), [round7(e.lngLat.lng), round7(e.lngLat.lat)]);
  });
  if (signedIn) { toast(`Signed in as ${signedIn.name}`); }
  if (await gps.resume()) { S.follow = true; recBar(); toast('The recording goes on.'); }
  else if ((await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null))?.state === 'granted') gps.start();
  addEventListener('online', () => { S.loadAfter = 0; loadSoon(); showStatus(); send(); if (S.satellite) view.retrySatellite(); });
  addEventListener('offline', showStatus);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { gps.keepAwake(); reload().then(() => send()); } });
  setInterval(() => { send(); loadSoon(); }, 30000);
  send();
}
guard(start)();
