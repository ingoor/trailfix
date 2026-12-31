// Serves the app with a simulated OpenStreetMap for trying it out: node tests/server.mjs, then open the address with ?server=mock
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockOsm } from './osm-mock.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), port = Number(process.argv[2]) || 8137, osm = new MockOsm();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let body = ''; for await (const c of req) body += c;
  if (url.pathname === '/mock/oauth2/authorize') {
    const q = url.searchParams, code = 'c' + Math.random();
    osm.codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
    res.writeHead(302, { location: `${q.get('redirect_uri')}?code=${code}&state=${q.get('state')}` }); return res.end();
  }
  if (url.pathname === '/mock/state') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ nodes: [...osm.nodes.values()], ways: [...osm.ways.values()], relations: [...osm.relations.values()], notes: osm.notes, changesets: [...osm.changesets] })); }
  if (url.pathname === '/mock/load') { const { points, ways, relations = [] } = JSON.parse(body); for (const r of relations) osm.relations.set(r.id, { version: 1, ...r }); for (const w of ways) { w.nodes.forEach((id, i) => osm.nodes.has(id) || osm.node(id, w.geom[i][0], w.geom[i][1])); osm.ways.set(w.id, { type: 'way', id: w.id, version: w.version, tags: w.tags, nodes: w.nodes }); } for (const p of points) if (p.type === 'node') osm.nodes.set(p.id, { ...p }); osm.next = 9e12; return res.end('ok'); }
  if (url.pathname.startsWith('/mock/')) { const r = osm.handle(req.method, url.pathname, url.searchParams, body, req.headers.authorization); res.writeHead(r.status); return res.end(r.body); }
  try {
    const file = normalize(join(root, decodeURIComponent(url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname)));
    if (!file.startsWith(root)) throw 0;
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/?server=mock`));
