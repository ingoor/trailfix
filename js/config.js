// Addresses, and the public IDs under which this app is registered at OpenStreetMap (they are not secret).
const SERVERS = {
  live: { web: 'https://www.openstreetmap.org', api: 'https://api.openstreetmap.org', clientId: '6LZw3vbP8pv4t2D7QKU0IRZeRumHMkzFEXNNAvlQ6oI' },
  // OpenStreetMap's test server, with its own accounts and an almost empty map. Open the app with ?server=dev.
  dev: { web: 'https://master.apis.dev.openstreetmap.org', api: 'https://master.apis.dev.openstreetmap.org', clientId: '' },
};
// The simulated server in tests/server.mjs; it can only be reached on the developer's own computer.
if (['localhost', '127.0.0.1'].includes(globalThis.location?.hostname)) SERVERS.mock = { web: location.origin + '/mock', api: location.origin + '/mock', clientId: 'mock' };

export const serverFor = name => ({ name: SERVERS[name] ? name : 'live', ...(SERVERS[name] || SERVERS.live) });
export const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
