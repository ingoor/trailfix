import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { parseFit } from '../js/fit.js';
import { readTrack } from '../js/files.js';
import { plane, distance } from '../js/geo.js';

const pl = plane([35, 32]), at = (x, y) => pl.from([x, y]), T = 1_100_000_000, semi = d => Math.round(d / 180 * 2 ** 31);
/** Writes a small FIT file, in either byte order. */
function fit(points, { little = true, type = 4, extra = false, packed = false } = {}) {
  const out = [], num = (v, size) => { const b = [...Array(size)].map((_, i) => (v >>> (8 * i)) & 255); out.push(...(little ? b : b.reverse())); };
  const define = (local, message, fields, dev = 0) => { out.push(0x40 | (dev ? 0x20 : 0) | local, 0, little ? 0 : 1); num(message, 2); out.push(fields.length, ...fields.flat()); if (dev) out.push(1, 0, dev, 0); };
  define(0, 0, [[0, 1, 0]]); out.push(0, type);
  define(1, 20, [[0, 4, 0x85], [2, 2, 0x84], [1, 4, 0x85], ...(packed ? [] : [[253, 4, 0x86]])], extra ? 3 : 0);
  if (packed) { define(2, 21, [[253, 4, 0x86]]); out.push(2); num(T, 4); }
  for (const [lon, lat, s] of points) { out.push(packed ? 0x80 | (1 << 5) | ((T + s) & 31) : 1); num(lat === null ? 0x7fffffff : semi(lat), 4); num(5000, 2); num(lon === null ? 0x7fffffff : semi(lon), 4); if (!packed) num(T + s, 4); if (extra) out.push(9, 9, 9); }
  const head = new Uint8Array(14); head.set([14, 0x20]); new DataView(head.buffer).setUint32(4, out.length, true); head.set([...'.FIT'].map(c => c.charCodeAt(0)), 8);
  return new Uint8Array([...head, ...out, 0, 0]);
}
function zip(name, data, method = 8) {
  const n = new TextEncoder().encode(name), body = method ? deflateRawSync(data) : data, local = new Uint8Array(30), central = new Uint8Array(46), end = new Uint8Array(22), v = a => new DataView(a.buffer);
  v(local).setUint32(0, 0x04034b50, true); v(local).setUint16(8, method, true); v(local).setUint16(26, n.length, true);
  v(central).setUint32(0, 0x02014b50, true); v(central).setUint16(10, method, true); v(central).setUint32(20, body.length, true); v(central).setUint32(24, data.length, true); v(central).setUint16(28, n.length, true);
  v(end).setUint32(0, 0x06054b50, true); v(end).setUint16(10, 1, true); v(end).setUint32(16, 30 + n.length + body.length, true);
  return new Uint8Array([...local, ...n, ...body, ...central, ...n, ...end]);
}
const walk = [0, 10, 20, 30].map((x, i) => [...at(x, 0), i * 5]);

test('FIT: positions and times, in both byte orders, with extra fields and short times', () => {
  for (const options of [{}, { little: false }, { extra: true }, { packed: true }]) {
    const { segments, planned } = parseFit(fit(walk, options)); assert.equal(planned, false); assert.equal(segments.length, 1); assert.equal(segments[0].length, 4);
    segments[0].forEach((p, i) => { assert.ok(distance(p, walk[i]) < 0.05); assert.equal(p[2], 631065600000 + (T + i * 5) * 1000, JSON.stringify(options)); });
  }
});
test('FIT: gaps, missing positions, courses, joined and damaged files', () => {
  assert.equal(parseFit(fit([...walk, [...at(600, 0), 900], [...at(610, 0), 905]])).segments.length, 2);
  assert.equal(parseFit(fit([[null, null, 0], [0, 0, 1], ...walk])).segments[0].length, 4);
  assert.equal(parseFit(fit(walk, { type: 6 })).planned, true);
  assert.equal(parseFit(new Uint8Array([...fit(walk), ...fit([40, 50].map((x, i) => [...at(x, 0), 20 + i * 5]))])).segments[0].length, 6);
  const whole = fit(walk); assert.equal(parseFit(whole.subarray(0, whole.length - 10)).segments[0].length, 3, 'what arrived is used'); assert.throws(() => parseFit(whole.subarray(0, 40)), /cut off/);
});
test('opening: the content decides, also inside a ZIP', async () => {
  const gpx = new TextEncoder().encode('<?xml version="1.0"?><gpx><trk><trkseg><trkpt lon="35" lat="32"/><trkpt lon="35.0001" lat="32"/></trkseg></trk></gpx>');
  for (const [name, bytes, points] of [['Hike.FIT', fit(walk), 4], ['Hike.bin', fit(walk), 4], ['Hike.gpx', gpx, 2], ['Hike.zip', zip('1_ACTIVITY.fit', fit(walk)), 4], ['Hike.zip', zip('a.gpx', gpx, 0), 2]]) {
    const t = await readTrack(name, bytes.slice().buffer); assert.equal(t.segments[0].length, points); assert.match(t.name, /^Hike/);
  }
  await assert.rejects(readTrack('a.jpg', new Uint8Array(50).buffer), /not a GPX or FIT/); await assert.rejects(readTrack('a.zip', zip('a.txt', gpx).buffer), /no GPX or FIT/); await assert.rejects(readTrack('a.fit', fit([]).buffer), /without GPS/);
});
