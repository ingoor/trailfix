// The map: background, saved paths and places, own changes, track and position.
import { Map as GlMap, Marker, ScaleControl, AttributionControl, addProtocol, setWorkerUrl } from '../vendor/maplibre-gl.mjs';
import { symbol } from './icons.js';
import { POINTS } from './tags.js';

setWorkerUrl(new URL('../vendor/maplibre-gl-worker.mjs', import.meta.url).href);
export const COLORS = { water: '#1769aa', place: '#5b6b3a', mine: '#d9480f', review: '#b00020', sent: '#2b8a3e' };
// Esri lets OpenStreetMap editors trace from this imagery (https://wiki.openstreetmap.org/wiki/Esri), but not store it.
const IMAGERY = 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/';
// Where there is no sharper picture, "not found" makes the map enlarge the next coarser one.
addProtocol('imagery', async ({ url }, { signal }) => {
  const res = await fetch(url.replace('imagery://', IMAGERY) + '?blankTile=false', { signal }).catch(e => { if (signal.aborted) throw e; });
  if (!res?.ok) throw Object.assign(new Error('No picture here'), { status: 404 });
  return { data: await res.arrayBuffer() };
});
const TILES = ['imagery://{z}/{y}/{x}'];
const empty = { type: 'FeatureCollection', features: [] };
export const line = (coords, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: coords } });
export const dot = (at, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: at } });

export async function createMap(container, view) {
  const map = new GlMap({ container, style: 'style/map.json', center: view.center, zoom: view.zoom, attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 20 });
  map.touchZoomRotate.disableRotation();
  map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
  map.addControl(new AttributionControl({ compact: true }), 'bottom-left');
  await new Promise(done => map.once('style.load', done));
  const icons = [...new Set([...POINTS.map(p => p.icon), 'note'])];
  await Promise.all(icons.flatMap(i => Object.entries(COLORS).map(async ([k, c]) => map.addImage(`${k}-${i}`, await symbol(i, c, '#fff'), { pixelRatio: 2 }))));
  for (const id of ['ways', 'points', 'track', 'section', 'mylines', 'mypoints', 'joins', 'box', 'me']) map.addSource(id, { type: 'geojson', data: empty });
  map.addSource('imagery', { type: 'raster', tiles: TILES, tileSize: 256, maxzoom: 19, attribution: 'Satellite: <a href="https://wiki.openstreetmap.org/wiki/Esri" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics' });
  // Over the drawn map but under its names. Without a connection the drawn map shows through.
  map.addLayer({ id: 'imagery', type: 'raster', source: 'imagery', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } }, 'waterway_line_label');
  const add = (id, type, source, paint, more = {}) => map.addLayer({ id, type, source, paint, ...more });
  const round = { 'line-join': 'round', 'line-cap': 'round' }, wide = (a, b) => ['interpolate', ['linear'], ['zoom'], 12, a, 18, b];
  add('box', 'line', 'box', { 'line-color': COLORS.mine, 'line-width': 3, 'line-dasharray': [2, 1] });
  const paths = ['match', ['get', 'highway'], ['path', 'track', 'footway', 'steps', 'bridleway', 'cycleway'], true, false];
  add('ways-edge', 'line', 'ways', { 'line-color': '#fff', 'line-opacity': 0.85, 'line-width': wide(2.6, 7) }, { minzoom: 11, filter: paths, layout: { visibility: 'none' } });
  add('ways', 'line', 'ways', { 'line-color': ['match', ['get', 'highway'], 'track', '#7a4a1d', '#8c2f39'], 'line-width': wide(1.2, 4), 'line-dasharray': [3, 1.2] }, { minzoom: 11, filter: paths });
  add('track', 'line', 'track', { 'line-color': '#6741d9', 'line-width': wide(3, 6), 'line-opacity': 0.75 }, { layout: round });
  add('mylines-edge', 'line', 'mylines', { 'line-color': '#fff', 'line-width': wide(5, 10) }, { layout: round });
  add('mylines', 'line', 'mylines', { 'line-color': ['match', ['get', 'state'], 'done', COLORS.sent, 'review', COLORS.review, COLORS.mine], 'line-width': wide(3, 6) }, { layout: round });
  add('section-edge', 'line', 'section', { 'line-color': '#fff', 'line-width': wide(8, 14) }, { layout: round });
  add('section', 'line', 'section', { 'line-color': COLORS.mine, 'line-width': wide(5, 9) }, { layout: round });
  add('joins', 'circle', 'joins', { 'circle-radius': 8, 'circle-color': ['case', ['get', 'open'], '#fff', COLORS.sent], 'circle-stroke-color': ['case', ['get', 'open'], COLORS.mine, '#fff'], 'circle-stroke-width': 3 });
  const symbols = { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 15, 1] };
  add('points', 'symbol', 'points', {}, { layout: symbols, minzoom: 11 });
  add('mypoints', 'symbol', 'mypoints', {}, { layout: { ...symbols, 'icon-size': 1.1 } });
  add('me', 'circle', 'me', { 'circle-color': '#1c7ed6', 'circle-opacity': 0.15, 'circle-stroke-color': '#1c7ed6', 'circle-stroke-width': 1, 'circle-radius': 0 });

  const el = document.createElement('div'); el.className = 'me';
  const marker = new Marker({ element: el });
  let shown = false;
  return {
    map,
    set: (id, features) => map.getSource(id).setData({ type: 'FeatureCollection', features }),
    showMe({ lon, lat, accuracy }) {
      marker.setLngLat([lon, lat]);
      if (!shown) { marker.addTo(map); shown = true; }
      map.getSource('me').setData({ type: 'FeatureCollection', features: [dot([lon, lat])] });
      map.setPaintProperty('me', 'circle-radius', ['interpolate', ['exponential', 2], ['zoom'], 0, 0, 22, accuracy / (0.018661 * Math.cos(lat * Math.PI / 180))]);
    },
    satellite(on) { for (const id of ['imagery', 'ways-edge']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); },
    /** Asks again for pictures that did not arrive while there was no connection. */
    retrySatellite: () => map.getSource('imagery').setTiles(TILES),
    /** Shows a box, leaving room for the panel at the bottom. */
    fit: (b, bottom = 0) => map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 90, left: 40, right: 40, bottom: bottom + 40 }, maxZoom: 17, duration: 500 }),
    /** What was tapped, with the generous reach that a thumb needs. */
    at(point, layers) { const r = 16; return map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers })[0] || null; },
  };
}
