// Garmin FIT files: only the positions and times, read on the device without a library.
// After the reader of the Hike Planner. Format: https://developer.garmin.com/fit/protocol/
import { splitAtGaps } from './gpx.js';

const FILE_ID = 0, RECORD = 20, LAT = 0, LON = 1, TIMESTAMP = 253, COURSE = 6;
const EPOCH = 631065600000, DEGREES = 180 / 2 ** 31;

export const isFit = bytes => bytes.length >= 12 && String.fromCharCode(...bytes.subarray(8, 12)) === '.FIT';

/** Returns { segments: lists of [lon, lat, time], planned: whether it is a course and not a recording }. */
export function parseFit(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), points = [];
  let planned = false, start = 0, cut = false;
  // Several files can stand one after another in one file.
  while (start + 12 <= bytes.length && isFit(bytes.subarray(start))) {
    const full = start + view.getUint8(start) + view.getUint32(start + 4, true), end = Math.min(full, bytes.length), kinds = new Map();
    let pos = start + view.getUint8(start), clock = null;
    cut ||= full > bytes.length;
    try {
      while (pos < end) {
        const head = view.getUint8(pos++), packed = head & 0x80, local = packed ? (head >> 5) & 3 : head & 15;
        if (!packed && head & 0x40) {
          const little = view.getUint8(pos + 1) === 0, kind = { little, message: view.getUint16(pos + 2, little), at: new Map(), size: 0 }, count = view.getUint8(pos + 4);
          pos += 5;
          for (let i = 0; i < count; i++, pos += 3) { const size = view.getUint8(pos + 1); kind.at.set(view.getUint8(pos), { offset: kind.size, size }); kind.size += size; }
          // Fields of extra watch apps are skipped.
          if (head & 0x20) for (let i = view.getUint8(pos++); i > 0; i--, pos += 3) kind.size += view.getUint8(pos + 1);
          kinds.set(local, kind);
          continue;
        }
        const kind = kinds.get(local);
        if (!kind) throw new Error('This FIT file is damaged.');
        if (pos + kind.size > end) break;
        const read = (field, size, get, none) => { const f = kind.at.get(field); if (f?.size !== size) return null; const v = view[get](pos + f.offset, kind.little); return v === none ? null : v; };
        if (kind.message === FILE_ID && read(0, 1, 'getUint8', 255) === COURSE) planned = true;
        const time = read(TIMESTAMP, 4, 'getUint32', 0xffffffff);
        if (time !== null) clock = time;
        else if (packed && clock !== null) clock += ((head & 31) - (clock & 31)) & 31;
        if (kind.message === RECORD) {
          const lat = read(LAT, 4, 'getInt32', 0x7fffffff), lon = read(LON, 4, 'getInt32', 0x7fffffff);
          // Some devices write 0, 0 until they know where they are.
          if (lat !== null && lon !== null && (lat || lon) && Math.abs(lat * DEGREES) <= 90) points.push([lon * DEGREES, lat * DEGREES, (time ?? (packed ? clock : null)) === null ? 0 : EPOCH + clock * 1000]);
        }
        pos += kind.size;
      }
    } catch (e) { if (!(e instanceof RangeError)) throw e; cut = true; }
    start = full + 2;
  }
  if (cut && !points.length) throw new Error('This FIT file is cut off.');
  return { segments: splitAtGaps(points), planned };
}
