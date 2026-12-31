// One upload run with the signed-in account. Only one tab or worker sends at a time.
import { OsmApi } from './api.js';
import { runQueue } from './upload.js';
import { serverFor } from './config.js';
import { queueStore, setting } from './db.js';

export async function sendNow({ ignoreGrace = false } = {}) {
  return navigator.locks.request('trailfix-send', { ifAvailable: true }, async lock => {
    if (!lock) return null;
    const account = await setting('account');
    if (!account) return { sent: 0, review: 0, waiting: 0, stopped: 'login' };
    return runQueue({ store: queueStore, api: new OsmApi({ api: serverFor(account.server).api, token: account.token }), ignoreGrace });
  });
}
