// The same service worker, plus sending in the background once there is a connection (Chrome and Edge).
// The version has to stand in this file: browsers only look here for a new release, not in the files it imports.
import './sw.js?v=1.3.0';
import { sendNow } from './js/send.js';

self.addEventListener('sync', e => {
  if (e.tag !== 'send') return;
  e.waitUntil((async () => {
    const r = await sendNow();
    for (const c of await self.clients.matchAll()) c.postMessage('sent');
    // Failing makes the browser try again later by itself.
    if (r && (r.waiting || r.stopped) && r.stopped !== 'login') throw new Error('Some changes are still waiting');
  })());
});
