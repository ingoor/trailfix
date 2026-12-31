// GPX files, for example from a Garmin watch.
import { distance } from './geo.js';

const attr = (s, name) => Number(s.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`))?.[1] ?? NaN);

/** A gap in the recording must not become a straight path through the landscape. */
export function splitAtGaps(points) {
  const parts = [[]];
  for (const p of points) {
    const part = parts[parts.length - 1], last = part[part.length - 1];
    if (last) {
      const d = distance(last, p), s = p[2] && last[2] ? (p[2] - last[2]) / 1000 : 0;
      if (d > 120 || (d > 60 && s > 90)) { parts.push([p]); continue; }
    }
    part.push(p);
  }
  return parts.filter(p => p.length > 1);
}

/** Returns lists of [lon, lat, time]. */
export function parseGpx(text) {
  const segments = [];
  const blocks = text.match(/<(?:\w+:)?(trkseg|rte)\b[\s\S]*?<\/(?:\w+:)?\1>/g) || [];
  for (const block of blocks) {
    const points = [];
    for (const [, attrs, , body] of block.matchAll(/<(?:\w+:)?(?:trkpt|rtept)\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:\w+:)?(?:trkpt|rtept)>)/g)) {
      const lon = attr(attrs, 'lon'), lat = attr(attrs, 'lat'), time = Date.parse(body?.match(/<(?:\w+:)?time>([^<]+)</)?.[1] || '');
      if (Math.abs(lon) <= 180 && Math.abs(lat) <= 90) points.push([lon, lat, time || 0]);
    }
    segments.push(...splitAtGaps(points));
  }
  return segments;
}

export function toGpx(track) {
  const name = track.name.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trailfix" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name>` +
    track.segments.map(s => '<trkseg>' + s.map(p => `<trkpt lat="${p[1].toFixed(7)}" lon="${p[0].toFixed(7)}">${p[2] ? `<time>${new Date(p[2]).toISOString()}</time>` : ''}</trkpt>`).join('') + '</trkseg>').join('') + '</trk></gpx>';
}
