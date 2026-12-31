// Position, and recording a track. Every fix is stored at once, so a crash or an empty battery loses nothing.
import { distance } from './geo.js';
import { put, setting, setSetting, remove, fixesOf, dropFixes } from './db.js';
import { splitAtGaps } from './gpx.js';

export class Gps {
  constructor(onFix) { this.onFix = onFix; this.fix = null; this.error = null; this.recording = null; this.watch = null; this.lock = null; }

  start() {
    if (this.watch != null || !navigator.geolocation) return;
    this.watch = navigator.geolocation.watchPosition(p => this.take(p), e => {
      this.error = e.code === 1 ? 'denied' : 'weak';
      if (e.code === 1) { navigator.geolocation.clearWatch(this.watch); this.watch = null; }
      this.onFix();
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  }
  take({ coords: c, timestamp }) {
    this.error = null;
    this.fix = { lon: c.longitude, lat: c.latitude, accuracy: c.accuracy, time: timestamp };
    const rec = this.recording;
    if (rec && c.accuracy <= 50) {
      const p = [c.longitude, c.latitude, timestamp, Math.round(c.accuracy)], last = rec.points[rec.points.length - 1];
      if (!last || distance(last, p) >= 3) {
        if (last && distance(last, p) < 120) rec.length += distance(last, p);
        rec.points.push(p);
        put('fixes', { track: rec.id, n: rec.points.length, p }).catch(() => { rec.failed = true; });
      }
    }
    this.onFix();
  }

  async record() {
    const rec = { id: crypto.randomUUID(), started: Date.now(), points: [], length: 0 };
    await setSetting('recording', { id: rec.id, started: rec.started });
    this.recording = rec;
    this.start();
    await this.keepAwake();
  }
  /** Goes on with a recording that was interrupted because the page was closed. */
  async resume() {
    const open = await setting('recording');
    if (!open) return false;
    const points = (await fixesOf(open.id)).map(f => f.p);
    let length = 0;
    for (let i = 1; i < points.length; i++) { const d = distance(points[i - 1], points[i]); if (d < 120) length += d; }
    this.recording = { ...open, points, length };
    this.start();
    await this.keepAwake();
    return true;
  }
  /** Returns the finished track, or null when nothing usable was recorded. */
  async stop() {
    const rec = this.recording;
    const segments = splitAtGaps(rec.points);
    const track = segments.length ? { id: rec.id, name: 'Walk ' + new Date(rec.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), created: rec.started, segments } : null;
    if (track) await put('tracks', track);
    this.recording = null;
    await remove('kv', 'recording');
    await dropFixes(rec.id);
    this.lock?.release().catch(() => {});
    this.lock = null;
    return track;
  }
  /** Browsers stop the GPS when the screen goes off, so the screen has to stay on. */
  async keepAwake() {
    if (!this.recording || document.visibilityState !== 'visible') return;
    try { this.lock = await navigator.wakeLock.request('screen'); } catch { this.lock = null; }
  }
}
