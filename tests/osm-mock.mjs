// A small OpenStreetMap server in memory. It checks what the real one checks: versions, references, order, changesets.
import { createHash } from 'node:crypto';

const unesc = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const attrsOf = s => Object.fromEntries([...s.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], unesc(m[2])]));
const tagsOf = s => Object.fromEntries([...s.matchAll(/<tag ([^>]*)\/>/g)].map(m => { const a = attrsOf(m[1]); return [a.k, a.v]; }));
class Fail extends Error { constructor(status, text) { super(text); this.status = status; } }

export class MockOsm {
  constructor() { this.nodes = new Map(); this.ways = new Map(); this.relations = new Map(); this.changesets = new Map(); this.notes = []; this.next = 1000; this.codes = new Map(); this.loseAnswer = 0; this.down = false; }
  node(id, lon, lat, tags = {}) { this.nodes.set(id, { type: 'node', id, lon, lat, version: 1, tags }); return id; }
  way(id, nodes, tags) { this.ways.set(id, { type: 'way', id, nodes, version: 1, tags }); return id; }
  relation(id, members, tags) { this.relations.set(id, { type: 'relation', id, members, version: 1, tags }); return id; }
  /** For OsmApi: a fetch that answers from memory. */
  fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    if (this.down) throw new TypeError('Failed to fetch');
    const u = new URL(url), r = this.handle(method, u.pathname, u.searchParams, body || '', headers.Authorization);
    if (/upload$|notes.json$/.test(u.pathname) && method === 'POST' && this.loseAnswer-- > 0) throw new TypeError('Failed to fetch');
    return new Response(r.body, { status: r.status });
  };
  handle(method, path, query, body, auth) {
    try { const out = this.route(method, path, query, body, auth); return { status: 200, body: typeof out === 'string' ? out : JSON.stringify(out) }; }
    catch (e) { if (e instanceof Fail) return { status: e.status, body: e.message }; throw e; }
  }
  route(method, path, query, body, auth) {
    let m;
    if (path.endsWith('/oauth2/token')) {
      const f = new URLSearchParams(body), c = this.codes.get(f.get('code'));
      if (!c || c.challenge !== createHash('sha256').update(f.get('code_verifier')).digest('base64url') || c.redirect !== f.get('redirect_uri')) throw new Fail(400, 'invalid_grant');
      return { access_token: 'good', token_type: 'Bearer' };
    }
    if (path.endsWith('/oauth2/revoke')) return {};
    path = path.replace(/^.*\/api\/0\.6/, '');
    const write = method !== 'GET' || path.startsWith('/user/');
    if (write && auth !== 'Bearer good') throw new Fail(401, "Couldn't authenticate you");
    if (path === '/user/details.json') return { user: { display_name: 'Test Hiker' } };
    if (path === '/map.json') {
      const [w, s, e, n] = query.get('bbox').split(',').map(Number), hit = new Set([...this.nodes.values()].filter(p => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n).map(p => p.id));
      if (hit.size > (this.maxNodes || 50000)) throw new Fail(400, 'You requested too many nodes');
      const ways = [...this.ways.values()].filter(x => x.nodes.some(id => hit.has(id)));
      for (const x of ways) x.nodes.forEach(id => hit.add(id));
      const ids = new Set(ways.map(x => x.id)), relations = [...this.relations.values()].filter(r => r.members.some(m => m.type === 'way' ? ids.has(m.ref) : hit.has(m.ref)));
      return { elements: [...[...hit].map(id => this.nodes.get(id)), ...ways, ...relations] };
    }
    if ((m = path.match(/^\/node\/(\d+)\/ways\.json$/))) return { elements: [...this.ways.values()].filter(x => x.nodes.includes(+m[1])) };
    if ((m = path.match(/^\/(node|way)\/(\d+)\.json$/))) { const el = this[m[1] + 's'].get(+m[2]); if (!el) throw new Fail(410, 'gone'); return { elements: [el] }; }
    if (path === '/notes.json' && method === 'POST') { const f = new URLSearchParams(body); this.notes.push({ lat: +f.get('lat'), lon: +f.get('lon'), text: f.get('text') }); return {}; }
    if (path === '/notes.json') { const [w, s, e, n] = query.get('bbox').split(',').map(Number); return { features: this.notes.filter(p => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n).map(p => ({ properties: { comments: [{ text: p.text }] } })) }; }
    if (path === '/changeset/create') { const id = this.next++; this.changesets.set(id, { open: true, tags: tagsOf(body), xml: '' }); return String(id); }
    if ((m = path.match(/^\/changeset\/(\d+)\/(\w+)$/))) {
      const cs = this.changesets.get(+m[1]);
      if (!cs) throw new Fail(404, '');
      if (m[2] === 'download') return `<osmChange>${cs.xml}</osmChange>`;
      if (!cs.open) throw new Fail(409, `The changeset ${m[1]} was closed at 2026-12-31`);
      if (m[2] === 'close') { cs.open = false; return ''; }
      if (m[2] === 'upload') return this.upload(+m[1], cs, body);
    }
    throw new Fail(404, 'no route ' + path);
  }
  upload(csId, cs, xml) {
    const nodes = new Map(this.nodes), ways = new Map(this.ways), relations = new Map(this.relations), ids = {}, diff = [];
    let stored = '';
    for (const [, action, content] of xml.matchAll(/<(create|modify|delete)>([\s\S]*?)<\/\1>/g)) {
      stored += `<${action}>`;
      for (const [, type, head, inner] of content.matchAll(/<(node|way|relation) ([^>]*)>([\s\S]*?)<\/\1>/g)) {
        const a = attrsOf(head), tags = tagsOf(inner), store = { node: nodes, way: ways, relation: relations }[type];
        if (+a.changeset !== csId) throw new Fail(409, 'Changeset mismatch');
        let id = +a.id, version = 1;
        if (action === 'create') { if (id >= 0) throw new Fail(400, 'Placeholder must be negative'); id = this.next++; ids[type + a.id] = id; }
        else {
          const cur = store.get(id);
          if (!cur) throw new Fail(410, 'gone');
          if (cur.version !== +a.version) throw new Fail(409, `Version mismatch: Provided ${a.version}, server had: ${cur.version} of ${type} ${id}`);
          version = cur.version + 1;
        }
        if (action === 'delete') { if (type === 'way' ? [...relations.values()].some(r => r.members.some(m => m.type === 'way' && m.ref === id)) : false) throw new Fail(412, `Way ${id} is still used by relations`); if (type === 'node' && [...ways.values()].some(x => x.nodes.includes(id))) throw new Fail(412, `Node ${id} is still used by ways`); store.delete(id); }
        else if (type === 'node') store.set(id, { type, id, lat: +a.lat, lon: +a.lon, version, tags });
        else if (type === 'relation') {
          const members = [...inner.matchAll(/<member ([^>]*)\/>/g)].map(m => attrsOf(m[1])).map(m => ({ type: m.type, ref: +m.ref < 0 ? ids[m.type + m.ref] : +m.ref, role: m.role }));
          if (members.some(m => m.type === 'way' && !ways.has(m.ref) && relations.get(id).members.every(o => o.ref !== m.ref))) throw new Fail(412, 'Relation needs members that do not exist');
          store.set(id, { type, id, members, version, tags });
        }
        else {
          const refs = [...inner.matchAll(/<nd ref="(-?\d+)"\/>/g)].map(r => +r[1]).map(r => r < 0 ? ids['node' + r] : r);
          if (refs.length < 2 || refs.length > 2000) throw new Fail(400, 'Bad number of nodes');
          if (refs.some(r => !nodes.has(r))) throw new Fail(412, 'Way needs nodes that do not exist');
          store.set(id, { type, id, nodes: refs, version, tags });
        }
        stored += `<${type} id="${id}" lat="${a.lat || ''}" lon="${a.lon || ''}" version="${version}"/>`;
        diff.push(`<${type} old_id="${a.id}" new_id="${id}" new_version="${version}"/>`);
      }
      stored += `</${action}>`;
    }
    this.nodes = nodes; this.ways = ways; this.relations = relations; cs.xml += stored;
    return `<diffResult>${diff.join('')}</diffResult>`;
  }
}
