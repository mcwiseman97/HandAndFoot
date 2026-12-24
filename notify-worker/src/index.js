// Hand & Foot notifications, as a Cloudflare Worker (free plan).
//
// After a player's move, their app calls POST /notify with { gameId } and their Firebase
// sign-in token. The worker checks the token, reads the game with a Firebase service
// account, works out who needs to know (whose turn it is, a new round, the final score)
// and sends them a push notification through Firebase Cloud Messaging.
//
// Settings (wrangler.toml [vars]): PROJECT_ID, APP_URL, ALLOWED_ORIGINS (comma separated).
// Secret: FIREBASE_SA, the service account key JSON (wrangler secret put FIREBASE_SA).

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlJSON = (obj) => b64url(enc.encode(JSON.stringify(obj)));
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const first = (name) => String(name || 'Someone').split(' ')[0];

// ---------- Firebase sign-in tokens ----------
let jwks = { keys: null, until: 0 };
async function googleKeys() {
  if (jwks.keys && Date.now() < jwks.until) return jwks.keys;
  const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!res.ok) throw new Error('could not load Google keys');
  const body = await res.json();
  const maxAge = Number((/max-age=(\d+)/.exec(res.headers.get('cache-control') || '') || [])[1] || 3600);
  jwks = { keys: body.keys, until: Date.now() + maxAge * 1000 };
  return jwks.keys;
}

export async function verifyIdToken(token, projectId, now = Date.now() / 1000) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
  if (header.alg !== 'RS256') throw new Error('bad token');
  const jwk = (await googleKeys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error('bad signature');
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('wrong project');
  if (!(claims.exp > now) || !(claims.iat <= now + 300) || !claims.sub) throw new Error('expired');
  return claims.sub;
}

// ---------- service account access token ----------
let access = { token: null, until: 0 };
async function accessToken(env) {
  if (access.token && Date.now() < access.until) return access.token;
  const sa = JSON.parse(env.FIREBASE_SA);
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', fromB64url(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = `${b64urlJSON({ alg: 'RS256', typ: 'JWT' })}.${b64urlJSON({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat,
    exp: iat + 3600,
  })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${unsigned}.${b64url(sig)}`,
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  const body = await res.json();
  access = { token: body.access_token, until: Date.now() + (body.expires_in - 120) * 1000 };
  return access.token;
}

// ---------- Firestore (REST) ----------
export function decode(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]));
  return null;
}

const docUrl = (env, path) => `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/${path}`;

async function getDoc(env, path) {
  const res = await fetch(docUrl(env, path), { headers: { authorization: `Bearer ${await accessToken(env)}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`read ${path}: ${res.status}`);
  return decode({ mapValue: { fields: (await res.json()).fields || {} } });
}

async function commit(env, writes) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents:commit`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken(env)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) throw new Error(`commit: ${res.status}`);
}
const docName = (env, path) => `projects/${env.PROJECT_ID}/databases/(default)/documents/${path}`;

// ---------- who to tell, and what ----------
// One "event" per moment worth a notification; the key stops repeats when several
// players' apps (or retries) report the same moment.
export function eventFor(g, callerUid) {
  const last = (g.log || [])[(g.log || []).length - 1];
  const lastLine = last && last.s != null ? `${first(g.names[g.players[last.s]])} ${last.t}` : '';
  const exceptCaller = (uids) => uids.filter((u) => u !== callerUid && !(g.status === 'spinning' && g.round === 0 && u === g.createdBy));
  if (g.status === 'spinning') {
    const waiting = g.players.filter((u, s) => !g.spins || g.spins[s] === undefined || g.spins[s] === null);
    const fresh = g.round === 0;
    return {
      key: `spin:${g.round}`,
      to: exceptCaller(waiting),
      title: fresh ? 'New Hand & Foot game' : `Round ${g.round + 1}`,
      body: fresh ? `${first(g.names[g.createdBy])} started a game. Spin to grab your cards` : 'Spin to grab your cards',
    };
  }
  if (g.status === 'playing') {
    const uid = g.players[g.turn];
    const lt = g.lastTurn;
    const line = lt && lt.seat != null && lt.lines && lt.lines.length
      ? `${first(g.names[g.players[lt.seat]])} ${lt.lines.filter((t) => !/^drew 2/.test(t)).slice(-2).join(', ') || lt.lines[lt.lines.length - 1]}`
      : lastLine;
    return { key: `turn:${g.round}:${g.turn}:${(g.results || []).length}:${lt ? `${lt.seat}-${(lt.lines || []).length}` : 'start'}`, to: exceptCaller([uid]), title: 'Your turn', body: line || 'It’s your turn in Hand & Foot' };
  }
  if (g.status === 'roundEnd' || g.status === 'over') {
    const res = (g.results || [])[g.results.length - 1];
    const outUid = res && res.out != null ? g.players[res.out] : null;
    const who = outUid ? `${first(g.names[outUid])} went out` : 'The draw pile ran out';
    return {
      key: `end:${g.round}:${g.status}`,
      to: exceptCaller(g.players.filter((u) => u !== outUid)),
      title: g.status === 'over' ? 'Game over' : `Round ${g.round + 1} is over`,
      body: `${who}. See the scores`,
    };
  }
  return null;
}

// Someone whose app was on screen in the last 25 seconds sees the change already (the web app
// checks in every 15 seconds while it's open, and says so when it's closed). A browser has to
// show every push it receives, so on-screen players are skipped here rather than on the phone.
export const ON_SCREEN_MS = 25 * 1000;

// ---------- sending, with a record of what Firebase said ----------
// Firebase's answer to a failed send, in a few words (e.g. "404 UNREGISTERED").
export function fcmError(status, text) {
  let code = '';
  try {
    const e = JSON.parse(text).error || {};
    code = ((e.details || []).find((d) => d.errorCode) || {}).errorCode || e.status || '';
  } catch { /* not JSON */ }
  return `${status}${code ? ` ${code}` : ''}`;
}

// Send one message to each of a player's tokens in `field`. Tokens Firebase says are gone
// are removed, and the outcome is saved on pushTokens/{uid} as `record`, so a problem
// (an expired registration, a missing key) shows up in the database instead of vanishing.
export async function pushTo(env, uid, tokens, field, record, makeMessage) {
  const out = { sent: 0, failed: 0, errors: [] };
  const dead = [];
  for (const token of tokens) {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${env.PROJECT_ID}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken(env)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: makeMessage(token) }),
    });
    if (res.ok) { out.sent++; continue; }
    const text = await res.text();
    out.failed++;
    out.errors.push(fcmError(res.status, text));
    if (res.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(text)) dead.push(token);
  }
  if (out.errors.length) console.warn('push', uid, field, out.errors.join(', '));
  const writes = [{
    update: {
      name: docName(env, `pushTokens/${uid}`),
      fields: {
        [record]: {
          mapValue: {
            fields: {
              at: { integerValue: String(Date.now()) },
              sent: { integerValue: String(out.sent) },
              failed: { integerValue: String(out.failed) },
              error: { stringValue: out.errors.join(', ') },
            },
          },
        },
      },
    },
    updateMask: { fieldPaths: [record] },
    currentDocument: { exists: true },
  }];
  if (dead.length) {
    writes.push({
      transform: {
        document: docName(env, `pushTokens/${uid}`),
        fieldTransforms: [{ fieldPath: field, removeAllFromArray: { values: dead.map((t) => ({ stringValue: t })) } }],
      },
    });
  }
  await commit(env, writes).catch((e) => console.warn('record', e));
  return out;
}

const webMessage = (token, data) => ({ token, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });

async function sendTo(env, uid, g, gameId, ev, now = Date.now()) {
  const tokens = ((await getDoc(env, `pushTokens/${uid}`)) || {}).tokens || [];
  if (!tokens.length) return 0;
  const seen = ((await getDoc(env, `presence/${uid}`)) || {}).visibleAt || 0;
  if (now - seen < ON_SCREEN_MS) return 0;
  const base = String(env.APP_URL || '').replace(/\/?$/, '/');
  const others = g.players.filter((u) => u !== uid).map((u) => first(g.names[u])).join(', ');
  const data = { title: ev.title, body: `${ev.body} · with ${others}`, url: `${base}#/g/${gameId}`, tag: `game-${gameId}` };
  return (await pushTo(env, uid, tokens, 'tokens', 'lastWeb', (token) => webMessage(token, data))).sent;
}

// A test notification to the caller's own browsers, sent straight away (even if the app is
// open), so anyone can check their alerts work. Returns what Firebase said for each.
export async function sendTest(env, uid) {
  const tokens = ((await getDoc(env, `pushTokens/${uid}`)) || {}).tokens || [];
  if (!tokens.length) return { devices: 0, sent: 0, failed: 0, errors: [] };
  const base = String(env.APP_URL || '').replace(/\/?$/, '/');
  const data = { title: 'Test notification', body: 'Turn alerts are working on this device.', url: base, tag: 'hf-test' };
  return { devices: tokens.length, ...(await pushTo(env, uid, tokens, 'tokens', 'lastWeb', (token) => webMessage(token, data))) };
}

// Send an event's notifications, once per moment (shared by the app's ping and the cron).
async function deliver(env, gameId, g, ev) {
  if (!ev || !ev.to.length) return { sent: 0 };
  const seen = (await getDoc(env, `notify/${gameId}`)) || {};
  if (seen.key === ev.key) return { sent: 0, reason: 'already sent' };
  await commit(env, [{
    update: { name: docName(env, `notify/${gameId}`), fields: { key: { stringValue: ev.key }, at: { integerValue: String(Date.now()) } } },
  }]);
  let sent = 0;
  sent += (await Promise.all(ev.to.map((to) => sendTo(env, to, g, gameId, ev).catch(() => 0)))).reduce((a, b) => a + b, 0);
  return { sent };
}

// Every minute: look at games that changed in the last few minutes and send anything that
// hasn't gone out yet. This covers players whose app is out of date and doesn't ping.
export async function sweep(env, now = Date.now()) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents:runQuery`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken(env)}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'games' }],
        where: { fieldFilter: { field: { fieldPath: 'updatedAt' }, op: 'GREATER_THAN', value: { integerValue: String(now - 4 * 60 * 1000) } } },
        limit: 50,
      },
    }),
  });
  if (!res.ok) throw new Error(`query: ${res.status}`);
  let sent = 0;
  for (const row of await res.json()) {
    if (!row.document) continue;
    const gameId = row.document.name.split('/').pop();
    const g = decode({ mapValue: { fields: row.document.fields || {} } });
    const out = await deliver(env, gameId, g, eventFor(g, null)).catch((e) => { console.error(e); return { sent: 0 }; });
    sent += out.sent;
  }
  return sent;
}

// ---------- HTTP ----------
function cors(env, req) {
  const origin = req.headers.get('origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    'access-control-allow-origin': allowed.includes(origin) ? origin : allowed[0] || '',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json' } });

export async function handle(req, env) {
  const h = cors(env, req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const url = new URL(req.url);
  if (req.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'hand-and-foot-notify' }, 200, h);
  if (req.method !== 'POST' || (url.pathname !== '/notify' && url.pathname !== '/test')) return json({ error: 'not found' }, 404, h);

  let uid;
  try {
    uid = await verifyIdToken((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), env.PROJECT_ID);
  } catch {
    return json({ error: 'sign in again' }, 401, h);
  }
  if (url.pathname === '/test') return json(await sendTest(env, uid), 200, h);
  let gameId;
  try { gameId = String((await req.json()).gameId || ''); } catch { gameId = ''; }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(gameId)) return json({ error: 'bad game' }, 400, h);

  const g = await getDoc(env, `games/${gameId}`);
  if (!g || !(g.players || []).includes(uid)) return json({ error: 'not your game' }, 403, h);
  if (g.updatedAt && Date.now() - g.updatedAt > 10 * 60 * 1000) return json({ sent: 0, reason: 'stale' }, 200, h);

  const sent = await deliver(env, gameId, g, eventFor(g, uid));
  return json(sent, 200, h);
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweep(env).catch((e) => console.error('sweep', e)));
  },
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (err) {
      console.error(err);
      return json({ error: 'something went wrong' }, 500, cors(env, req));
    }
  },
};
