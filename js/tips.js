// Help tooltips for new users, one at a time beside what they explain, as in the Hike Planner.
import { $, h } from './ui.js';

// [id, title, text, { at, need }]. The element carries data-help="<id>" unless `at` gives another selector.
// need: only while this other element is there too. Never use the id of a removed tip again: closed ones stay closed by id.
const free = '#sheet[hidden]';
const GROUPS = [
  ['Basics', [
    ['add', 'Add point', 'For a tap, spring, gate, shelter and more that is missing on the map. Also works without a connection.', { at: '#b-add', need: free }],
    ['map', 'Tap the map to correct it', 'Tap a symbol or a path that is already there: to say that a tap is dry or gone, that a path is closed, or to add details.', { at: '#map', need: free }],
    ['rec', 'Record path', 'Walk a path that is missing, then press Stop. You can record as many as you like on one hike.', { at: '#b-rec', need: free }],
    ['out', 'Changes', 'What you save waits here for 2 minutes and is then sent by itself. Without a connection, it is sent later.', { at: '#b-out', need: free }],
    ['sat', 'Satellite', 'A picture from above helps to find the exact spot. It needs a connection.', { at: '#sat', need: free }],
    ['locate', 'Where am I?', 'Shows your position and follows you. Drag the map to stop following.', { at: '#locate', need: free }],
    ['menu', 'Menu', 'Save an area here before a hike, open a file from your watch, and switch these tooltips off or on.', { at: '#b-menu', need: free }],
  ]],
  ['Add point', [
    ['ring', 'The ring marks the spot', 'Move the map, not the ring, until the ring is exactly where the thing is.', { at: '#cross', need: '[data-help="add-types"]' }],
    ['add-types', 'What is here?', 'Choose what you see. On the next page you can add details, but only answer what you know.'],
    ['add-note', 'Something else', 'Nothing fits? Leave a note, and other mappers correct the map.'],
  ]],
  ['Details', [
    ['point-save', 'Save', 'Keeps the change on this device. You can undo it, or delete it under Changes, until it is sent.'],
  ]],
  ['A place on the map', [
    ['point-here', 'Still here', 'You passed it and all is well? This tells others that it was checked today.'],
    ['point-gone', 'Not there any more', 'Removes the place from the map for everyone. Use it only when you stood there and saw that it is gone.'],
  ]],
  ['A path on the map', [
    ['way-cut', 'Gone, closed or overgrown', 'For the whole path or just a section. You mark where it starts and ends.'],
    ['way-fields', 'Details of the path', 'Add what you saw, for example the surface. Leave out what you do not know.'],
    ['way-note', 'Something else is wrong', 'Leave a note for other mappers when nothing else fits.'],
  ]],
  ['Mark a section', [
    ['cut-next', 'Mark the start, then the end', 'Move the map until the ring is on the right spot of the path, then press this button.'],
    ['cut-whole', 'The whole path', 'Takes the line from end to end. No need to mark anything.'],
    ['cut-types', 'What is it like?', 'Only “Gone” takes it off the map. With the other two, the path stays and hikers are warned.'],
  ]],
  ['Record a path', [
    ['rec-start', 'Start recording', 'Stand where the missing path begins, then press this. Keep the app open and the screen on while you walk.'],
    ['rec-dark', 'Dark screen', 'Saves battery while the recording goes on. Tap twice to come back.'],
  ]],
  ['Missing path', [
    ['path-types', 'What is it?', 'Choose the kind of path. The orange line on the map shows the part that is added.'],
    ['path-joins', 'Joins the map', 'The ends are connected to mapped paths nearby. Untick it when they do not really meet.'],
    ['path-trim', 'Cut off the ends', 'Drag these when the recording started too early or stopped too late.'],
  ]],
  ['Changes', [
    ['out-login', 'Sign in once', 'OpenStreetMap needs to know who changes the map. You type your password only on their site.'],
    ['out-now', 'Send now', 'You do not have to wait: this sends everything at once.'],
    ['out-item', 'A change', 'See it on the map, correct it, or delete it before it is sent.'],
  ]],
  ['Menu', [
    ['menu-areas', 'Offline areas', 'Do this at home before each hike: it saves the map, water points and paths of the area on this device.'],
    ['menu-gpx', 'Open a GPX or FIT file', 'Recorded the hike on your watch? Open the file here (also the ZIP from Garmin Connect), and the app finds the paths that are missing on the map.'],
    ['menu-tracks', 'Tracks', 'Your recordings stay here, so you can look for missing paths later.'],
    ['menu-tips', 'Help tooltips', 'Switches these explanations off. Switch them on again to see all of them from the beginning.'],
  ]],
  ['Offline areas', [
    ['area-save', 'Save this area', 'Move the map until your whole hike is inside the orange frame, then press this.'],
  ]],
];
export const TIPS = GROUPS.flatMap(([group, tips]) => tips.map(([id, title, text, { at = `[data-help="${id}"]`, need = null } = {}]) => ({ id, group, title, text, at, need })));

/** The first tip that is not closed and whose element is there, and the others of its group that wait on this page. */
export function nextTip(closed, seen) {
  const open = t => !closed.includes(t.id) && seen(t), tip = TIPS.find(open);
  return tip ? { tip, rest: TIPS.filter(t => t !== tip && t.group === tip.group && open(t)) } : null;
}

const GAP = 12, EDGE = 8;
/** Where the box goes: below its element, else above, beside it, or as low as possible. */
export function placeTip(target, size, room) {
  const inside = (x, length, all) => Math.max(EDGE, Math.min(x, all - length - EDGE)), left = inside(target.left + target.width / 2 - size.width / 2, size.width, room.width);
  const below = target.top + target.height + GAP, above = target.top - GAP - size.height;
  if (below + size.height + EDGE <= room.height) return { left, top: below };
  if (above >= EDGE) return { left, top: above };
  const top = inside(target.top + target.height / 2 - size.height / 2, size.height, room.height), right = target.left + target.width + GAP;
  if (right + size.width + EDGE <= room.width) return { left: right, top };
  if (target.left - GAP - size.width >= EDGE) return { left: target.left - GAP - size.width, top };
  return { left, top: inside(below, size.height, room.height) };
}

// All pages of ingoor.github.io share this storage, hence the name of the app in the key.
const KEY = 'trailfix-tips';
export function readTips(text) {
  try { const { on, closed } = JSON.parse(text) ?? {}; return { on: on !== false, closed: Array.isArray(closed) ? closed.filter(x => typeof x === 'string') : [] }; }
  catch { return { on: true, closed: [] }; }
}
let state = { on: true, closed: [] }, layer, shown = '', target = null, scrolledTo = null, timer;
function change(next) {
  state = next;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* without storage they come back next time */ }
  look();
  clearInterval(timer);
  if (state.on && TIPS.some(t => !state.closed.includes(t.id))) timer = setInterval(look, 400);
}
const close = ids => change({ ...state, closed: [...new Set([...state.closed, ...ids])] });
export const tipsOn = () => state.on;
/** Switching them on again starts from the beginning. */
export const toggleTips = () => change({ on: !state.on, closed: [] });

/** The part of an element that can be seen, or null. */
function seenPart(el) {
  let { left, top, right, bottom } = el.getBoundingClientRect();
  left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, innerWidth); bottom = Math.min(bottom, innerHeight);
  const body = el.closest('.body');
  if (body) { const box = body.getBoundingClientRect(), foot = body.querySelector(':scope > .row:last-child'); top = Math.max(top, box.top); bottom = Math.min(bottom, foot && !foot.contains(el) ? foot.getBoundingClientRect().top : box.bottom); }
  if (right - left < 4 || bottom - top < 14) return null;
  // The ring lets touches through, so it is never "hit".
  if (el.id !== 'cross') { const hit = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2).find(x => !layer.contains(x)); if (!hit || !(el.contains(hit) || hit.contains(el))) return null; }
  return { left, top, width: right - left, height: bottom - top };
}
function look() {
  if (document.hidden || !$('dark').hidden) return;
  const found = new Map();
  const next = state.on ? nextTip(state.closed, t => {
    if (t.need && !document.querySelector(t.need)) return false;
    const el = document.querySelector(t.at);
    if (!el || !el.getClientRects().length) return false;
    const part = seenPart(el);
    if (part || el.closest('#sheet .body')) found.set(t.id, { el, part });
    return found.has(t.id);
  }) : null;
  const { el, part } = found.get(next?.tip.id) || {};
  target = part ? { id: next.tip.id, el } : null;
  // Scrolled to once; after that the person scrolls.
  if (el && !part && scrolledTo !== next.tip.id) { scrolledTo = next.tip.id; el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  const now = part ? JSON.stringify([next.tip.id, next.rest.length, part, innerWidth, innerHeight]) : '';
  if (now !== shown) { shown = now; draw(next, part); }
}
function draw(next, part) {
  if (!part) return layer.replaceChildren();
  const { tip, rest } = next;
  const bubble = h('div', { className: 'tip', role: 'dialog', ariaLabel: `Help: ${tip.title}` },
    h('div', { className: 'tip-head' }, h('b', {}, tip.title), h('button', { ariaLabel: 'Close this tip', onclick: () => close([tip.id]) }, '✕')),
    h('p', {}, tip.text),
    h('div', { className: 'tip-row' }, rest.length ? h('button', { className: 'tip-link', onclick: () => close([tip.id, ...rest.map(t => t.id)]) }, `Skip ${tip.group} (${rest.length + 1})`) : h('small', {}, tip.group),
      h('button', { className: 'tip-next', onclick: () => close([tip.id]) }, rest.length ? 'Next' : 'Got it')),
    h('div', { className: 'tip-foot' }, h('button', { className: 'tip-link', onclick: () => change({ ...state, on: false }) }, 'Hide all tooltips'), h('small', {}, 'You can switch them on again in the menu.')));
  const ring = h('span', { className: 'tip-ring' });
  Object.assign(ring.style, { left: part.left - 4 + 'px', top: part.top - 4 + 'px', width: part.width + 8 + 'px', height: part.height + 8 + 'px' });
  layer.replaceChildren(ring, bubble);
  const at = placeTip(part, { width: bubble.offsetWidth, height: bubble.offsetHeight }, { width: innerWidth, height: innerHeight });
  Object.assign(bubble.style, { left: at.left + 'px', top: at.top + 'px' });
}
export function startTips() {
  layer = h('div', { id: 'tips' });
  document.body.append(layer);
  addEventListener('resize', look);
  addEventListener('scroll', look, true);
  // Whoever uses the element has understood it.
  document.addEventListener('click', e => { if (target?.el.contains(e.target)) close([target.id]); }, true);
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* blocked */ }
  change(readTips(saved));
}
