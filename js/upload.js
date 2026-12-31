// Sends the waiting edits. Works in the page and in the service worker.
import { planEdit, changeXml, NeedsPath } from './changes.js';
import { pointPreset } from './tags.js';
import { ApiError } from './api.js';
import { distance, round7 } from './geo.js';

export const VERSION = '1.5.0';
/** Edits stay on the device this long, so that a mistake can still be corrected. */
export const GRACE = 2 * 60 * 1000;

const count = (n, one, many = one + 's') => n === 1 ? `1 ${one}` : `${n} ${many}`;
export function commentFor(edits) {
  const of = (...kinds) => edits.filter(e => kinds.includes(e.kind));
  const water = of('add-point').filter(e => e.water).length, gates = of('add-point').filter(e => pointPreset(e.tags || {})?.onWay).length, places = of('add-point').length - water - gates;
  const parts = [];
  if (water) parts.push(`add ${count(water, 'water point')}`);
  if (gates) parts.push(`add ${count(gates, 'gate')}`);
  if (places) parts.push(`add ${count(places, 'place')}`);
  if (of('add-path').length) parts.push(`add ${count(of('add-path').length, 'missing path')}`);
  if (of('edit-point', 'edit-way').length) parts.push(`update ${count(of('edit-point', 'edit-way').length, 'feature')}`);
  if (of('delete-point').length) parts.push(`remove ${count(of('delete-point').length, 'place')} no longer there`);
  const gone = of('cut-way').filter(e => e.action === 'gone').length, marked = of('cut-way').length - gone;
  if (gone) parts.push(`remove ${count(gone, 'path section')} that no longer exist${gone === 1 ? 's' : ''}`);
  if (marked) parts.push(`mark ${count(marked, 'path section')} as closed or overgrown`);
  const text = parts.join(', ') + ', surveyed on foot';
  return text[0].toUpperCase() + text.slice(1);
}

const place = e => e.coords ? e.coords[0] : [e.lon, e.lat];

/** What to look for when the answer to an upload got lost. */
function traceOf(change) {
  const node = change.create.nodes[0];
  if (node) return { lat: round7(node.lat), lon: round7(node.lon) };
  const way = change.modify.ways[0] || change.remove.ways[0], el = way || change.modify.nodes[0] || change.remove.nodes[0];
  return { type: way ? 'way' : 'node', id: el.id };
}
export function wasStored(xml, trace) {
  for (const [, type, attrs] of xml.matchAll(/<(node|way)\b([^>]*)>/g)) {
    const at = name => Number(attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]);
    if (trace.id ? type === trace.type && at('id') === trace.id : type === 'node' && at('lat') === trace.lat && at('lon') === trace.lon) return true;
  }
  return false;
}

/**
 * New paths go first, because gates may stand on them.
 * store: { edits(), edit(id), save(edit) }. Returns { sent, review, waiting, stopped }, where stopped is
 * 'login', 'offline' or 'busy' when the rest has to wait.
 */
export async function runQueue({ store, api, now = Date.now, ignoreGrace = false, pause = ms => new Promise(r => setTimeout(r, ms)) }) {
  const result = { sent: 0, review: 0, waiting: 0, stopped: null };
  const all = (await store.edits()).filter(e => e.status === 'waiting' || e.status === 'sending').sort((a, b) => (b.kind === 'add-path') - (a.kind === 'add-path') || a.created - b.created);
  const due = all.filter(e => e.status === 'sending' || ignoreGrace || now() - e.changed >= GRACE);
  result.waiting = all.length - due.length;
  let open = null;
  const close = async () => { if (open) { const id = open.id; open = null; try { await api.closeChangeset(id); } catch { /* it closes by itself after an hour */ } } };
  const finish = async (edit, changeset) => { await store.save({ ...edit, status: 'done', attempt: null, problem: null, changeset: changeset || null, sentAt: now() }); result.sent++; };

  for (let i = 0; i < due.length; i++) {
    let edit = await store.edit(due[i].id), uploading = false;
    if (!edit || edit.status !== due[i].status || edit.changed !== due[i].changed) { if (edit) result.waiting++; continue; }
    try {
      if (edit.status === 'sending') {
        const stored = edit.kind === 'note' ? await api.hasNote(edit.lon, edit.lat, edit.text)
          : edit.attempt && wasStored(await api.changesetContent(edit.attempt.changeset), edit.attempt.trace);
        if (stored) { await finish(edit, edit.attempt?.changeset); continue; }
        edit = { ...edit, status: 'waiting', attempt: null };
        await store.save(edit);
      }
      if (edit.kind === 'note') {
        await store.save({ ...edit, status: 'sending' });
        uploading = true;
        await api.addNote(edit.lon, edit.lat, edit.text);
        await finish(edit);
        continue;
      }
      for (let round = 0; ; round++) {
        const change = await planEdit(edit, api);
        if (!change) { await finish(edit); break; }
        if (open && distance(open.at, place(edit)) > 50000) await close();
        if (!open) {
          const batch = due.slice(i).filter(e => e.kind !== 'note' && distance(place(edit), place(e)) <= 50000);
          open = { at: place(edit), id: await api.openChangeset({ created_by: `Trailfix ${VERSION}`, comment: commentFor(batch), source: 'survey;GPS', ...(batch.some(e => e.imagery) ? { imagery_used: 'Esri World Imagery' } : {}) }) };
        }
        await store.save({ ...edit, status: 'sending', attempt: { changeset: open.id, trace: traceOf(change) } });
        uploading = true;
        try { await api.upload(open.id, changeXml(change, open.id)); await finish(edit, open.id); break; }
        catch (e) {
          if (![400, 404, 409, 410, 412].includes(e.status) || round) throw e;
          // The map moved on between reading and sending: read it again and try once more.
          uploading = false;
          if (/closed/i.test(e.message)) open = null;
          await pause(3000);
        }
      }
    } catch (e) {
      const stop = why => { result.stopped = why; result.waiting += due.length - i; };
      const answered = e instanceof ApiError;
      if (answered ? [400, 404, 409, 410, 412, 413].includes(e.status) : !uploading) {
        await store.save({ ...edit, status: 'review', attempt: null, problem: e.message, needsPath: e instanceof NeedsPath, final: !!e.final });
        result.review++;
        continue;
      }
      // Without an answer nobody knows whether the change arrived. It stays "sending" and is looked up next time.
      const unclear = uploading && (!e.status || e.status >= 500);
      if (!unclear) await store.save({ ...edit, status: 'waiting', attempt: null });
      stop(e.status === 401 || e.status === 403 ? 'login' : e.status ? 'busy' : 'offline');
      result.message = e.message;
      break;
    }
  }
  await close();
  return result;
}
