// The OpenStreetMap editing API.
import { tagsXml } from './changes.js';

export class ApiError extends Error {
  constructor(status, text) { super(text || `The server answered ${status}`); this.status = status; }
}

export class OsmApi {
  constructor({ api, token, fetch: f = globalThis.fetch.bind(globalThis) }) { this.base = api + '/api/0.6'; this.token = token; this.fetch = f; }

  async call(path, { method = 'GET', body, type } = {}) {
    const headers = {};
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (body != null) headers['Content-Type'] = type || 'text/xml';
    let res, text;
    try {
      res = await this.fetch(this.base + path, { method, headers, body, cache: 'no-store', signal: AbortSignal.timeout(90000) });
      text = await res.text();
    } catch { throw new ApiError(0, 'No answer from OpenStreetMap'); }
    if (!res.ok) throw new ApiError(res.status, text.slice(0, 300));
    return text;
  }
  async json(path) { return JSON.parse(await this.call(path)); }

  async userName() { return (await this.json('/user/details.json')).user.display_name; }

  /** Current node or way, or null when it was deleted. */
  async element(type, id) {
    try { const el = (await this.json(`/${type}/${id}.json`)).elements[0]; return { ...el, tags: el.tags || {} }; }
    catch (e) { if (e.status === 410 || e.status === 404) return null; throw e; }
  }
  async isInWay(nodeId) { return (await this.json(`/node/${nodeId}/ways.json`)).elements.length > 0; }

  /** Everything in a box. A box with too much in it is split into four. */
  async map(b, depth = 0) {
    const data = { nodes: new Map(), ways: new Map(), relations: new Map() };
    try {
      const { elements } = await this.json(`/map.json?bbox=${b.map(v => v.toFixed(7)).join(',')}`);
      for (const el of elements) {
        if (el.type === 'node') data.nodes.set(el.id, { ...el, tags: el.tags || {} });
        else if (el.type === 'way' || el.type === 'relation') data[el.type + 's'].set(el.id, { ...el, tags: el.tags || {} });
      }
    } catch (e) {
      if (e.status !== 400 || depth > 3) throw e;
      const x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      for (const q of [[b[0], b[1], x, y], [x, b[1], b[2], y], [b[0], y, x, b[3]], [x, y, b[2], b[3]]]) {
        const part = await this.map(q, depth + 1);
        for (const kind of ['nodes', 'ways', 'relations']) for (const [k, v] of part[kind]) data[kind].set(k, v);
      }
    }
    return data;
  }

  async openChangeset(tags) { return Number(await this.call('/changeset/create', { method: 'PUT', body: `<osm><changeset>${tagsXml(tags)}</changeset></osm>` })); }
  closeChangeset(id) { return this.call(`/changeset/${id}/close`, { method: 'PUT' }); }
  upload(id, xml) { return this.call(`/changeset/${id}/upload`, { method: 'POST', body: xml }); }
  changesetContent(id) { return this.call(`/changeset/${id}/download`); }

  addNote(lon, lat, text) { return this.call('/notes.json', { method: 'POST', type: 'application/x-www-form-urlencoded', body: new URLSearchParams({ lat: lat.toFixed(7), lon: lon.toFixed(7), text }).toString() }); }
  async hasNote(lon, lat, text) {
    const d = 0.0002, { features } = await this.json(`/notes.json?bbox=${[lon - d, lat - d, lon + d, lat + d].map(v => v.toFixed(7)).join(',')}`);
    return features.some(f => f.properties.comments?.[0]?.text?.trim() === text.trim());
  }
}
