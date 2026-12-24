// Local test of the notification worker with fake Google services.
import assert from 'node:assert/strict';
import test from 'node:test';
import { handle, eventFor, sweep } from '../src/index.js';

const enc = new TextEncoder();
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const PROJECT = 'demo-proj';

async function keyPair() {
  return crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
}
async function signJwt(priv, header, claims) {
  const u = `${b64url(enc.encode(JSON.stringify(header)))}.${b64url(enc.encode(JSON.stringify(claims)))}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, enc.encode(u));
  return `${u}.${b64url(sig)}`;
}
const fs = (v) => {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fs) } };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fs(x)])) } };
};

test('worker: verifies sign-in, notifies the right player once, drops dead tokens', async () => {
  const google = await keyPair();
  const sa = await keyPair();
  const jwk = { ...(await crypto.subtle.exportKey('jwk', google.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', sa.privateKey)).toString('base64').match(/.{1,64}/g).join('\n');
  const env = {
    PROJECT_ID: PROJECT,
    APP_URL: 'https://example.github.io/HandAndFoot/',
    ALLOWED_ORIGINS: 'https://example.github.io',
    FIREBASE_SA: JSON.stringify({ client_email: 'sa@demo.iam.gserviceaccount.com', private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n` }),
  };
  const now = Math.floor(Date.now() / 1000);
  const idToken = (sub) => signJwt(google.privateKey, { alg: 'RS256', kid: 'k1' }, { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub, iat: now - 10, exp: now + 3000 });

  const db = {
    'games/g1': { players: ['u0', 'u1'], names: { u0: 'Michael', u1: 'Maddy Lee' }, status: 'playing', turn: 1, round: 0, results: [], updatedAt: Date.now(),
      lastTurn: { seat: 0, lines: ['drew 2 cards', 'added 2 to the 10s', 'discarded 4♣'] }, log: [{ s: 0, t: 'discarded 4♣' }] },
    'pushTokens/u1': { tokens: ['good-token', 'dead-token'] },
  };
  const sent = [];
  const commits = [];
  let assertionChecked = false;
  let queryRows = () => [];
  global.fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.includes('/jwk/securetoken')) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'max-age=100' } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const assertion = new URLSearchParams(opts.body).get('assertion');
      const [h, c, sgn] = assertion.split('.');
      assertionChecked = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', sa.publicKey, Buffer.from(sgn, 'base64url'), enc.encode(`${h}.${c}`));
      return new Response(JSON.stringify({ access_token: 'AT', expires_in: 3600 }));
    }
    if (url.includes('documents:runQuery')) {
      const q = JSON.parse(opts.body).structuredQuery;
      assert.equal(q.where.fieldFilter.field.fieldPath, 'updatedAt');
      return new Response(JSON.stringify(queryRows()));
    }
    if (url.includes('documents:commit')) {
      const body = JSON.parse(opts.body);
      commits.push(body);
      for (const w of body.writes) {
        if (!w.update) continue;
        const path = w.update.name.split('/documents/')[1];
        if (w.updateMask) {
          // A partial update (the send record on pushTokens/{uid}).
          db[path] = { ...(db[path] || {}) };
          for (const f of w.updateMask.fieldPaths) db[path][f] = Object.fromEntries(Object.entries(w.update.fields[f].mapValue.fields).map(([k, v]) => [k, v.stringValue ?? Number(v.integerValue)]));
        } else db[path] = { key: w.update.fields.key.stringValue };
      }
      return new Response('{}');
    }
    if (url.includes('firestore.googleapis.com')) {
      assert.equal(opts.headers.authorization, 'Bearer AT');
      const path = decodeURIComponent(url.split('/documents/')[1]);
      if (!db[path]) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({ fields: fs(db[path]).mapValue.fields }));
    }
    if (url.includes('fcm.googleapis.com')) {
      const m = JSON.parse(opts.body).message;
      if (m.token === 'dead-token' || m.token === 'gone-token') return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 });
      sent.push(m);
      return new Response('{}');
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const call = async (token, gameId = 'g1') => handle(new Request('https://w.example/notify', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, origin: 'https://example.github.io', 'content-type': 'application/json' }, body: JSON.stringify({ gameId }),
  }), env);

  // Bad token.
  let r = await call('nope');
  assert.equal(r.status, 401);
  // Someone not in the game.
  r = await call(await idToken('stranger'));
  assert.equal(r.status, 403);
  // Michael finished his turn: Maddy hears about it.
  r = await call(await idToken('u0'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { sent: 1 });
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.github.io');
  assert.ok(assertionChecked, 'service account JWT is correctly signed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, 'good-token');
  assert.equal(sent[0].data.title, 'Your turn');
  assert.match(sent[0].data.body, /^Michael added 2 to the 10s, discarded 4♣ · with Michael$/);
  assert.equal(sent[0].data.url, 'https://example.github.io/HandAndFoot/#/g/g1');
  // The dead token was removed.
  assert.ok(commits.some((c) => c.writes.some((w) => w.transform && w.transform.fieldTransforms[0].removeAllFromArray.values[0].stringValue === 'dead-token')));
  // Same moment reported again: nothing new.
  r = await call(await idToken('u0'));
  assert.deepEqual(await r.json(), { sent: 0, reason: 'already sent' });
  assert.equal(sent.length, 1);
  // The cron sweep: the same moment again sends nothing; a new turn sends once.
  db['games/g1'].turn = 0;
  db['games/g1'].lastTurn = { seat: 1, lines: ['drew 2 cards', 'discarded 9♦'] };
  db['pushTokens/u0'] = { tokens: ['michael-token'] };
  queryRows = () => [{ document: { name: `projects/${PROJECT}/databases/(default)/documents/games/g1`, fields: fs(db['games/g1']).mapValue.fields } }];
  assert.equal(await sweep(env), 1);
  assert.equal(sent.at(-1).token, 'michael-token');
  assert.match(sent.at(-1).data.body, /^Maddy discarded 9♦/);
  assert.equal(await sweep(env), 0, 'no repeat on the next minute');
  // Someone with the app open isn't sent a notification.
  db['games/g1'].turn = 1;
  db['games/g1'].lastTurn = { seat: 0, lines: ['drew 2 cards', 'discarded 5♠'] };
  db['presence/u1'] = { visibleAt: Date.now() - 5000 };
  const before = sent.length;
  assert.equal(await sweep(env), 0, 'Maddy has the app open');
  assert.equal(sent.length, before);
  // ...but is once she's been away for more than a minute.
  db['games/g1'].turn = 0;
  db['games/g1'].lastTurn = { seat: 1, lines: ['drew 2 cards', 'discarded 6♠'] };
  assert.equal(await sweep(env), 1, 'Michael (not on screen) still hears about his turn');
  db['games/g1'].turn = 1;
  db['games/g1'].lastTurn = { seat: 0, lines: ['drew 2 cards', 'added 1 to the 9s', 'discarded 7♠'] };
  db['presence/u1'] = { visibleAt: Date.now() - 90000 };
  assert.equal(await sweep(env), 1);
  // Every send leaves a record of what Firebase said.
  assert.equal(db['pushTokens/u1'].lastWeb.sent, 1);
  // A test notification goes to the caller's own browsers, even with the app open, and
  // reports what Firebase said for each one.
  db['pushTokens/u1'].tokens = ['good-token', 'gone-token'];
  db['presence/u1'] = { visibleAt: Date.now() };
  const nSent = sent.length;
  r = await handle(new Request('https://w.example/test', { method: 'POST', headers: { authorization: `Bearer ${await idToken('u1')}`, origin: 'https://example.github.io' } }), env);
  const t = await r.json();
  assert.equal(t.devices, 2);
  assert.equal(t.sent, 1);
  assert.equal(t.failed, 1);
  assert.match(t.errors[0], /^404 UNREGISTERED/);
  assert.equal(sent.at(-1).data.title, 'Test notification');
  assert.equal(sent.length, nSent + 1);
  assert.equal(db['pushTokens/u1'].lastWeb.failed, 1);
  r = await handle(new Request('https://w.example/test', { method: 'POST', headers: { authorization: 'Bearer nope' } }), env);
  assert.equal(r.status, 401);
  // CORS preflight.
  r = await handle(new Request('https://w.example/notify', { method: 'OPTIONS', headers: { origin: 'https://example.github.io' } }), env);
  assert.equal(r.status, 204);
});

test('worker: events for spins, turns and round ends', () => {
  const g = { players: ['a', 'b', 'c', 'd'], names: { a: 'Ann', b: 'Bo', c: 'Cy', d: 'Di' }, createdBy: 'a', round: 0, status: 'spinning', spins: {} };
  let ev = eventFor(g, 'a');
  assert.deepEqual(ev.to, ['b', 'c', 'd']);
  assert.deepEqual(eventFor(g, null).to, ['b', 'c', 'd'], 'the creator is never told about their own new game');
  assert.equal(ev.title, 'New Hand & Foot game');
  ev = eventFor({ ...g, round: 2, spins: { 0: 20 } }, 'a');
  assert.deepEqual(ev.to, ['b', 'c', 'd']);
  assert.equal(ev.title, 'Round 3');
  ev = eventFor({ ...g, status: 'playing', turn: 2, round: 1, results: [{}], lastTurn: null, log: [] }, 'b');
  assert.deepEqual(ev.to, ['c']);
  ev = eventFor({ ...g, status: 'roundEnd', round: 1, results: [{}, { out: 1 }] }, 'b');
  assert.deepEqual(ev.to, ['a', 'c', 'd']);
  assert.equal(ev.body, 'Bo went out. See the scores');
  // Your own turn never notifies you.
  ev = eventFor({ ...g, status: 'playing', turn: 0, round: 0, results: [], log: [] }, 'a');
  assert.deepEqual(ev.to, []);
});
