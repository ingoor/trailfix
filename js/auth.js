// Sign-in at OpenStreetMap (OAuth 2 with PKCE). The password is only ever typed on openstreetmap.org.
import { serverFor } from './config.js';
import { OsmApi } from './api.js';
import { setting, setSetting, remove } from './db.js';

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const home = () => new URL('./', location.href.split(/[?#]/)[0]).href;

export async function signIn(serverName) {
  const server = serverFor(serverName), verifier = random(), state = random();
  if (!server.clientId) throw new Error('This app is not registered at OpenStreetMap yet, so signing in is not possible.');
  await setSetting('signin', { verifier, state, server: server.name });
  const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.href = `${server.web}/oauth2/authorize?` + new URLSearchParams({ response_type: 'code', client_id: server.clientId, redirect_uri: home(), scope: 'read_prefs write_api write_notes', state, code_challenge: challenge, code_challenge_method: 'S256' });
}

/** Completes the sign-in after OpenStreetMap sent the user back. Returns the account, or null when this is a normal start. */
export async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has('state') || !(q.has('code') || q.has('error'))) return null;
  history.replaceState(null, '', home());
  const pending = await setting('signin');
  await remove('kv', 'signin');
  if (!pending || pending.state !== q.get('state')) throw new Error('The sign-in did not match. Please sign in again.');
  if (q.has('error')) throw new Error('You did not allow the sign-in.');
  const server = serverFor(pending.server);
  const res = await fetch(`${server.web}/oauth2/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: home(), client_id: server.clientId, code_verifier: pending.verifier }) });
  if (!res.ok) throw new Error('OpenStreetMap did not complete the sign-in. Please try again.');
  const { access_token: token } = await res.json();
  const account = { server: server.name, token, name: await new OsmApi({ api: server.api, token }).userName() };
  await setSetting('account', account);
  return account;
}

export async function signOut() {
  const account = await setting('account');
  await remove('kv', 'account');
  if (!account) return;
  const server = serverFor(account.server);
  try { await fetch(`${server.web}/oauth2/revoke`, { method: 'POST', body: new URLSearchParams({ token: account.token, client_id: server.clientId }) }); } catch { /* offline: the token is gone from this device anyway */ }
}
