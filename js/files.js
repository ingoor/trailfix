// Opens a track file: GPX, FIT, or the ZIP that Garmin Connect makes of a FIT file.
import { parseGpx } from './gpx.js';
import { isFit, parseFit } from './fit.js';

const MAX = 200e6;
/** The first track file in a ZIP: { name, bytes }. */
async function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let tail = bytes.length - 22;
  while (tail >= 0 && view.getUint32(tail, true) !== 0x06054b50) tail--;
  if (tail < 0) throw new Error('This ZIP file is damaged.');
  let at = view.getUint32(tail + 16, true);
  for (let n = view.getUint16(tail + 10, true); n > 0 && at + 46 <= bytes.length; n--) {
    const [method, packed, size, a, b, c, local] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + a));
    if (/\.(fit|gpx)$/i.test(name) && !/(^|\/)(__MACOSX|\.)/.test(name)) {
      if (size > MAX || ![0, 8].includes(method)) break;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true), data = bytes.subarray(start, start + packed);
      return { name, bytes: method ? new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()) : data };
    }
    at += 46 + a + b + c;
  }
  throw new Error('There is no GPX or FIT file in this ZIP file.');
}

/** Returns { name, segments, planned }. What is in the file counts, not its name. */
export async function readTrack(name, buffer) {
  let bytes = new Uint8Array(buffer);
  if (bytes.length > MAX) throw new Error('This file is too big.');
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    bytes = (await unzip(bytes)).bytes;
  }
  const text = isFit(bytes) ? '' : new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
  if (!isFit(bytes) && !/<(\w+:)?gpx\b/i.test(text)) throw new Error('This is not a GPX or FIT file.');
  const { segments, planned } = text ? { segments: parseGpx(text), planned: false } : parseFit(bytes);
  if (!segments.length) throw new Error('There is no track in this file. It may be an activity without GPS.');
  return { name: name.replace(/\.(gpx|fit|zip)$/i, ''), segments, planned };
}
