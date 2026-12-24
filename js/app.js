import * as E from './engine.js';
import * as CONFIG from './config.js';
const { firebaseConfig, vapidKey } = CONFIG;
const appCheckSiteKey = CONFIG.appCheckSiteKey || '';
const pushEnabled = CONFIG.pushEnabled !== false;
import { esc, friendly, validPin, cleanName } from './util.js';
import { isCard } from './sanitize.js';
import { createDemoBackend } from './backend-demo.js';
import { wheelSVG, spinTo, restOn } from './wheel.js';
import { createPracticeBackend, isPracticeId } from './backend-practice.js';
import { planTurn, BOT_UID } from './bot.js';
import { planAutoTurn, LEVELS } from './advisor.js';
import { sfx, setSoundEnabled, unlockAudio } from './sound.js';

// Player settings kept on this device.
const SETTINGS_KEY = 'hf-settings';
const DEFAULT_SETTINGS = { felt: 'bottle', back: 'garnet', sound: true, layout: 'fan' };
function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings)); } catch { /* ignore */ }
  applySettings();
}
const FELT_META = { bottle: '#0a2a20', navy: '#0b1629', oxblood: '#26090f', graphite: '#131718' };
function currentGameId() { return S.route && S.route.name === 'game' ? S.route.id : null; }
function themeFor(gid) {
  const o = gid && S.settings.perGame && S.settings.perGame[gid];
  return { felt: (o && o.felt) || S.settings.felt, back: (o && o.back) || S.settings.back };
}
function applySettings() {
  const t = themeFor(currentGameId());
  document.body.dataset.felt = t.felt;
  document.body.dataset.back = t.back;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', FELT_META[t.felt] || FELT_META.bottle);
  setSoundEnabled(S.settings.sound);
}
// Change the felt or card back, for this game only or for every game.
function setTheme(key, value, scope) {
  const gid = currentGameId();
  if (scope === 'game' && gid) {
    S.settings.perGame = { ...(S.settings.perGame || {}) };
    S.settings.perGame[gid] = { ...(S.settings.perGame[gid] || {}), [key]: value };
  } else {
    S.settings[key] = value;
    if (gid && S.settings.perGame && S.settings.perGame[gid]) {
      // "All games" from inside a game also clears this game's own override for that setting.
      const o = { ...S.settings.perGame[gid] };
      delete o[key];
      S.settings.perGame = { ...S.settings.perGame, [gid]: o };
    }
  }
  saveSettings();
}
export const FELTS = [
  { id: 'bottle', name: 'Bottle green' },
  { id: 'navy', name: 'Midnight' },
  { id: 'oxblood', name: 'Oxblood' },
  { id: 'graphite', name: 'Graphite' },
];
export const BACKS = [
  { id: 'garnet', name: 'Garnet' },
  { id: 'cobalt', name: 'Cobalt' },
  { id: 'brass', name: 'Brass' },
  { id: 'forest', name: 'Forest' },
];

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  backend: null,
  isAdmin: false, // developer tools; set from the server, never from local settings
  devAuto: {}, // game id -> Auto mode on (developer accounts only)
  devAutoPlan: null,
  devAutoRun: null,
  devAutoSkip: null,
  user: null,
  authReady: false,
  profiles: [],
  profilesLoaded: false,
  games: [],
  gamesLoaded: false,
  route: { name: 'home' },
  game: null,
  hand: null,
  prevHand: null,
  fresh: new Set(),
  sel: new Set(),
  sheet: null,
  busy: false,
  spin: null, // { gameId, round, value, phase: 'spinning' | 'result' }
  dismissedRound: {}, // gameId -> round index whose results were closed
  installEvt: null,
  pushStatus: 'unknown',
  newGame: { size: 2, picks: [], mode: 'partners', partner: null, name: '' },
  reactOpen: false,
  bubbles: {}, // seat -> { e, until }
  seenReaction: {}, // gameId -> reaction n already shown
  showFinished: false,
  settings: null,
  practice: null,
  remoteGames: [],
  practiceGames: [],
  botBusy: {},
  lastTap: null,
};
S.settings = loadSettings();
// Which backend owns a game: practice games live on this device.
const B = (id) => (isPracticeId(id) ? S.practice : S.backend);
let unsubGames = null, unsubGame = null, unsubHand = null, unsubProfiles = null, unsubPractice = null;

const $ = (sel, root = document) => root.querySelector(sel);
const SEAT_COLORS = ['#e8b64c', '#6cc3f2', '#f28b82', '#b79cff'];
const isDemo = () => S.backend && S.backend.kind === 'demo';
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const initials = (name) => String(name || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const firstName = (name) => String(name || '').split(' ')[0];

// ---------------------------------------------------------------------------
// Rendering helpers (regions only re-render when their HTML changes)
// ---------------------------------------------------------------------------
const regionCache = new Map();
function setRegion(id, html) {
  const el = document.getElementById(id);
  if (!el) return false;
  if (regionCache.get(id) === html) return false;
  regionCache.set(id, html);
  el.innerHTML = html;
  return true;
}

// A layer (sheet or overlay) keeps its outer shell while open, so its open animation
// plays once; only the inner content is replaced on updates.
function setLayer(id, layer) {
  const el = document.getElementById(id);
  if (!el) return false;
  if (!layer) {
    if (el.dataset.key) { el.innerHTML = ''; el.dataset.key = ''; regionCache.delete(id); }
    return false;
  }
  if (el.dataset.key !== layer.key || !el.querySelector('[data-body]')) {
    el.innerHTML = layer.shell;
    el.dataset.key = layer.key;
    regionCache.delete(id);
  }
  if (regionCache.get(id) === layer.inner) return false;
  regionCache.set(id, layer.inner);
  el.querySelector('[data-body]').innerHTML = layer.inner;
  return true;
}

const COURT = { K: '♚', Q: '♛', J: '♞' };
const SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };

// A playing card. `fid` tags it for move animations; `mini` is the tiny version used in melds.
function cardHTML(c, { sel = false, fresh = false, small = false, data = true, hint = false, mini = false, fid = true, style = '' } = {}) {
  // Only real cards are drawn; anything else (a tampered game) becomes an empty slot.
  if (!isCard(c)) return '<span class="pc empty" aria-hidden="true"></span>';
  const r = E.rank(c);
  const s = E.suit(c);
  const joker = r === 'JK';
  const court = !!COURT[r];
  const cls = ['pc', E.isRed(c) ? 'red' : 'black', joker ? 'joker' : '', court ? 'court' : '', r === 'A' ? 'ace' : '', E.isWild(c) ? 'wild' : '',
    sel ? 'sel' : '', fresh ? 'fresh' : '', small ? 'sm' : '', mini ? 'mini' : '', hint ? 'hint' : ''].filter(Boolean).join(' ');
  const label = joker ? 'Joker' : `${{ A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack' }[r] || r} of ${SUIT_NAME[s]}`;
  const g = E.GLYPH[s];
  const idx = joker ? '<span class="ix tl"><b>J</b><b>O</b><b>K</b><b>E</b><b>R</b></span>' : `<span class="ix tl"><b>${r}</b><i>${g}</i></span>`;
  let center = '';
  if (!mini) {
    if (joker) center = '<span class="ctr jk"><span class="jk-star">★</span><span class="jk-cap">♛</span></span>';
    else if (court) center = `<span class="ctr crt"><span class="crt-frame"><span class="crt-glyph">${COURT[r]}</span><span class="crt-suit">${g}</span></span></span>`;
    else if (r === 'A') center = `<span class="ctr ace-pip">${g}</span>`;
    else center = `<span class="ctr pip">${g}</span>`;
  }
  const br = mini || joker ? '' : `<span class="ix br"><b>${r}</b><i>${g}</i></span>`;
  const fidAttr = fid ? ` data-fid="${c}"` : '';
  const st = style ? ` style="${style}"` : '';
  const inner = `${idx}${center}${br}`;
  if (!data) return `<span class="${cls}"${fidAttr}${st} role="img" aria-label="${label}">${inner}</span>`;
  return `<button class="${cls}"${fidAttr}${st} data-act="card" data-card="${c}" aria-pressed="${sel}" aria-label="${label}${E.isWild(c) ? ', wild' : ''}">${inner}</button>`;
}

const backHTML = (extra = '') => `<span class="pc back ${extra}" aria-hidden="true"><span class="back-art"></span></span>`;

function toast(msg, kind = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.className = 'toast'; }, kind === 'error' ? 3800 : 2600);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Portrait only. A web page can't lock a phone's orientation, so when a phone is turned
// sideways the page turns the other way (css: html[data-rot]) and stays put on the screen.
// ---------------------------------------------------------------------------
const PHONE = (() => {
  try { return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600; } catch { return false; }
})();
let pageRot = 0; // how far the page is turned to stay upright: 0, 90 or -90 degrees

function keepPortrait() {
  let rot = 0;
  if (PHONE && innerWidth > innerHeight) {
    // window.orientation: 90 when the phone is turned to the left, -90 to the right.
    let a = typeof window.orientation === 'number' ? window.orientation
      : (screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : 90);
    if (a > 180) a -= 360;
    rot = a < 0 ? 90 : -90;
  }
  if (rot === pageRot) return;
  pageRot = rot;
  if (rot) document.documentElement.dataset.rot = String(rot);
  else delete document.documentElement.dataset.rot;
}
keepPortrait();
addEventListener('resize', keepPortrait);
addEventListener('orientationchange', () => { keepPortrait(); setTimeout(keepPortrait, 250); });
try { screen.orientation && screen.orientation.addEventListener('change', keepPortrait); } catch { /* older browsers */ }

// The page's own width and height (the portrait ones, even while the phone is sideways).
const viewW = () => (pageRot ? innerHeight : innerWidth);
const viewH = () => (pageRot ? innerWidth : innerHeight);
// A distance measured on the screen, in the page's own directions.
const toPage = (dx, dy) => (pageRot === -90 ? [-dy, dx] : pageRot === 90 ? [dy, -dx] : [dx, dy]);
function scrollPageTop() {
  window.scrollTo(0, 0);
  if (pageRot) document.body.scrollTop = 0;
}

async function boot() {
  const forceDemo = new URLSearchParams(location.search).has('demo');
  const configured = !forceDemo && firebaseConfig && firebaseConfig.apiKey && !/PASTE/i.test(firebaseConfig.apiKey);
  try {
    if (configured) {
      const { createFirebaseBackend } = await import('./backend-firebase.js');
      S.backend = await createFirebaseBackend(firebaseConfig, pushEnabled ? vapidKey : '', { pushEnabled, notifyUrl: CONFIG.notifyUrl || '', notifyIosUrl: CONFIG.notifyIosUrl || '', appCheckSiteKey });
    } else {
      S.backend = createDemoBackend();
    }
  } catch (e) {
    console.error('Firebase failed to start', e);
    setRegion('app', `<div class="center-screen"><div class="panel center" style="margin:0 16px">
      <h2>Can’t reach the game server</h2>
      <p class="muted">Check your internet connection and try again.</p>
      <button class="btn primary" onclick="location.reload()">Try again</button></div></div>`);
    return;
  }
  await S.backend.init();
  document.body.classList.toggle('demo', isDemo());
  applySettings();
  S.practice = createPracticeBackend(() => S.user, S.backend.practiceSync || null);
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  // iOS: block pinch/double-tap zoom gestures inside the app (Safari ignores maximum-scale).
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

  unsubProfiles = S.backend.watchProfiles((list) => { S.profiles = list; S.profilesLoaded = true; render(); });
  S.backend.onAuth((user) => {
    const changed = (S.user && S.user.uid) !== (user && user.uid);
    S.user = user;
    S.authReady = true;
    if (changed) {
      if (unsubGames) unsubGames();
      if (unsubPractice) unsubPractice();
      S.games = []; S.remoteGames = []; S.practiceGames = []; S.gamesLoaded = false;
      S.isAdmin = false;
      if (user) setTimeout(() => { presence(); if (S.backend.push && S.backend.push.refresh) S.backend.push.refresh({ force: true }); }, 0);
      if (user && S.backend.checkAdmin) {
        const uid0 = user.uid;
        S.backend.checkAdmin(uid0).then((ok) => { if (S.user && S.user.uid === uid0 && ok) { S.isAdmin = true; render(); } });
      }
      if (user) {
        unsubGames = S.backend.watchMyGames(user.uid, (list) => { S.remoteGames = list; S.gamesLoaded = true; onGames(); });
        unsubPractice = S.practice.watchMyGames(user.uid, (list) => { S.practiceGames = list; onGames(); });
        S.practice.startSync(user.uid);
      }
      openRoute();
      refreshPush();
    }
    render();
    const notice = S.backend.takeAuthNotice ? S.backend.takeAuthNotice() : '';
    if (notice && !user) toast(notice, 'error');
  });

  window.addEventListener('hashchange', () => openRoute());
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; render(); });
  window.addEventListener('appinstalled', () => { S.installEvt = null; render(); });
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  document.addEventListener('input', onInput);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { updateBadge(); if (S.user && S.backend && S.backend.push) S.backend.push.refresh(); }
    presence();
  });
  window.addEventListener('focus', () => presence());
  window.addEventListener('blur', () => presence(false));
  window.addEventListener('pagehide', () => presence(false));
  setInterval(() => { if (inUse()) presence(); }, 15000);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
    // A newer version took over while the app was open: offer a reload.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) { S.updateReady = true; render(); } });
    // Look for updates whenever the app comes back to the front (at most once a minute).
    let lastCheck = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || Date.now() - lastCheck < 60000) return;
      lastCheck = Date.now();
      navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
    });
    appVersion().then((v) => { S.appVersion = v; });
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open' && e.data.url) location.hash = new URL(e.data.url, location.href).hash;
    });
  }
  render();
}

// The installed app version, from the name of its saved-files cache (hf-v27 -> 27).
async function appVersion() {
  try {
    const keys = 'caches' in window ? await caches.keys() : [];
    const v = keys.filter((k) => /^hf-v\d+$/.test(k)).map((k) => Number(k.slice(4))).sort((a, b) => b - a)[0];
    return v ? String(v) : '';
  } catch { return ''; }
}

// Load the newest version of the app. The service worker is kept (unregistering it would
// also turn off this phone's notifications): it's asked to update, the saved copies of
// the app's files are cleared, and the page reloads from the network.
async function getLatestVersion() {
  toast('Getting the latest version…');
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) await Promise.race([reg.update(), wait(4000)]);
    if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* reload anyway */ }
  const url = new URL(location.href);
  url.searchParams.set('v', String(Date.now()));
  location.replace(url.toString());
}

// Tell the server whether the app is on screen and in use (see setPresence in the Firebase
// backend). A tab left open behind other windows doesn't count, so its player still gets
// notifications; on a phone, "in use" and "on screen" are the same thing.
const inUse = () => !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
function presence(visible = inUse()) {
  if (S.user && S.backend && S.backend.setPresence) S.backend.setPresence(visible);
}

async function refreshPush() {
  try { S.pushStatus = S.user ? await S.backend.push.status() : 'unknown'; } catch { S.pushStatus = 'unavailable'; }
  render();
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  // Game ids are Firestore ids (or p-… for practice): nothing else is opened.
  if (h.startsWith('g/') && /^[A-Za-z0-9_-]{1,64}$/.test(h.slice(2))) return { name: 'game', id: h.slice(2) };
  if (h === 'new') return { name: 'new' };
  return { name: 'home' };
}

function openRoute() {
  S.route = parseRoute();
  S.sheet = null;
  applySettings();
  const wantGame = S.user && S.route.name === 'game' ? S.route.id : null;
  if (!wantGame || (S.game && S.game.id !== wantGame)) closeGame();
  if (wantGame && !unsubGame) {
    S.sel.clear();
    unsubGame = B(wantGame).watchGame(wantGame, (g) => {
      const prev = S.game;
      S.game = g ? { ...g, id: g.id || wantGame } : { missing: true, id: wantGame };
      if (g && prev && !prev.missing) noticeChanges(prev, S.game);
      else if (g) showReaction(S.game);
      render();
      if (g && isPracticeId(wantGame)) driveBot(wantGame);
      if (g && S.isAdmin && S.settings.devPile && (!S.devPileCards || S.devPileCards.gid !== wantGame || S.devPileCards.seq !== g.seq)) devPileWatch();
      if (S.isAdmin) devAutoSoon();
    });
    unsubHand = B(wantGame).watchHand(wantGame, S.user.uid, (h) => {
      if (h && S.hand) {
        const before = new Set([...S.hand.hand]);
        const added = h.hand.filter((c) => !before.has(c));
        if (added.length && added.length <= 8 && h.inFoot === S.hand.inFoot) S.fresh = new Set(added);
        else if (h.inFoot !== S.hand.inFoot) S.fresh = new Set();
      }
      S.animateHand = !!S.hand; // don't deal-in the hand when a game first opens
      S.hand = h;
      for (const c of [...S.sel]) if (!h || !h.hand.includes(c)) S.sel.delete(c);
      render();
      if (S.isAdmin) devAutoSoon();
    });
  }
  if (S.route.name === 'new') resetNewGame();
  render();
  scrollPageTop();
}

function closeGame() {
  if (unsubGame) unsubGame();
  if (unsubHand) unsubHand();
  unsubGame = unsubHand = null;
  S.game = null; S.hand = null; S.sel.clear(); S.fresh = new Set();
}

const go = (hash) => { if (location.hash === hash) openRoute(); else location.hash = hash; };

// ---------------------------------------------------------------------------
// Game change notices
// ---------------------------------------------------------------------------
function mySeat(g = S.game) { return g && S.user ? g.players.indexOf(S.user.uid) : -1; }
const nameOf = (g, seat) => (g.names && g.names[g.players[seat]]) || 'Player';
const displayName = (g, seat) => (seat === mySeat(g) ? 'You' : firstName(nameOf(g, seat)));

function soundFor(line) {
  if (/went out/.test(line)) return null;
  if (/closed a/.test(line)) return null; // book chime handles it
  if (/discarded/.test(line)) return 'card';
  if (/drew|picked up/.test(line)) return 'draw';
  if (/meld|added|went down/.test(line)) return 'meld';
  return null;
}

function noticeChanges(prev, g) {
  const me = mySeat(g);
  // Sounds for whatever just happened at the table.
  if (g.seq !== prev.seq && g.round === prev.round) {
    const newLines = (g.log || []).slice(Math.max(0, (g.log || []).length - Math.max(1, (g.seq || 0) - (prev.seq || 0))));
    const kinds = [...new Set(newLines.map((l) => soundFor(l.t)).filter(Boolean))];
    kinds.slice(0, 2).forEach((k, i) => setTimeout(() => sfx[k](), i * 160));
  }
  if (g.status === 'playing' && prev.status === 'spinning') setTimeout(() => sfx.shuffle(), 150);
  if (g.status === 'playing' && g.turn === me && (prev.turn !== me || prev.status !== 'playing')) {
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    toast('Your turn', 'good');
    setTimeout(() => sfx.turn(), 250);
  }
  // A book was just finished: celebrate your team's, nod at the other team's.
  const myTi = E.teamIndexOf(g, me);
  g.teams.forEach((t, ti) => {
    const before = new Map(((prev.teams[ti] || {}).melds || []).map((m) => [m.id, m]));
    for (const m of t.melds) {
      const b = before.get(m.id);
      const wasBook = b ? E.isBook(b) : false;
      if (E.isBook(m) && !wasBook && g.round === prev.round) {
        const kind = E.isClean(m) ? 'clean' : 'dirty';
        if (ti === myTi) { confetti({ count: kind === 'clean' ? 90 : 60, gold: kind === 'clean' }); sfx.book(); toast(`${kind === 'clean' ? 'Clean' : 'Dirty'} book of ${E.rankName(m.r)}!`, 'good'); }
        else toast(`${teamLabel(g, ti)} closed a ${kind} book of ${E.rankName(m.r)}`);
      }
    }
  });
  // Round or game finished.
  if ((g.status === 'roundEnd' || g.status === 'over') && prev.status === 'playing') {
    const res = g.results[g.results.length - 1];
    const best = Math.max(...res.rows.map((r) => r.total));
    const won = g.status === 'over' ? (g.winners || []).includes(myTi) : res.rows[myTi].total === best;
    if (won) { confetti({ count: g.status === 'over' ? 220 : 140, gold: true }); sfx.win(); }
  }
  showReaction(g);
}

function showReaction(g) {
  const r = g.reaction;
  if (S.seenReaction[g.id] === undefined) { S.seenReaction[g.id] = r ? r.n : 0; return; }
  if (!r) return;
  if (r.n <= S.seenReaction[g.id]) return;
  S.seenReaction[g.id] = r.n;
  floatReaction(r.e, displayName(g, r.s));
  sfx.pop();
  if (r.s !== mySeat(g) && navigator.vibrate) navigator.vibrate(20);
}

// A reaction is an emoji, or a word naming a picture in icons/ (react-gulp.png).
const PICTURE_REACTIONS = { gulp: 'Gulp', toolbox: 'Toolbox' };
function reactionHTML(e) {
  return PICTURE_REACTIONS[e] ? `<img class="react-img" src="./icons/react-${e}.png" alt="${PICTURE_REACTIONS[e]}" draggable="false">` : esc(e);
}

// A reaction floats over the screen (fixed, so it shows wherever you've scrolled).
function floatReaction(emoji, who) {
  const el = document.createElement('div');
  el.className = 'react-float';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="rf-emoji">${reactionHTML(emoji)}</span><span class="rf-who">${esc(who)}</span>`;
  el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 60)}px`);
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2900);
}

const teamLabel = (g, ti) => g.teams[ti].seats.map((s) => displayName(g, s)).join(' & ');

// Lightweight confetti on a temporary canvas.
function confetti({ count = 100, gold = false } = {}) {
  if (reducedMotion()) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = viewW(), H = viewH();
  c.width = W * dpr; c.height = H * dpr;
  document.body.appendChild(c);
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  const colors = gold ? ['#e8b64c', '#f4cf74', '#fbf8f1', '#c4182f', '#6fd39a'] : ['#fbf8f1', '#6cc3f2', '#e8b64c', '#b79cff'];
  const parts = Array.from({ length: count }, () => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.3,
    y: H * 0.35,
    vx: (Math.random() - 0.5) * 11,
    vy: -6 - Math.random() * 9,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    w: 6 + Math.random() * 6,
    h: 8 + Math.random() * 8,
    col: colors[Math.floor(Math.random() * colors.length)],
  }));
  const start = performance.now();
  const step = (now) => {
    const t = now - start;
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - t / 2200);
      ctx.fillStyle = p.col; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (t < 2200) requestAnimationFrame(step); else c.remove();
  };
  requestAnimationFrame(step);
}

function onGames() {
  const prev = new Map(S.games.map((g) => [g.id, g]));
  S.games = [...S.remoteGames, ...S.practiceGames].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const g of S.games) {
    const p = prev.get(g.id);
    const me = mySeat(g);
    if (p && S.route.name !== 'game' && !g.practice && isMyMove(g) && !isMyMove(p)) {
      toast(g.status === 'spinning' ? `Time to spin in ${gameTitle(g)}` : `Your turn in ${gameTitle(g)}`, 'good');
    }
    void me;
  }
  for (const g of S.practiceGames) driveBot(g.id);
  updateBadge();
  render();
}

function isMyMove(g) {
  const me = mySeat(g);
  if (me < 0) return false;
  if (g.status === 'playing') return g.turn === me;
  if (g.status === 'spinning') return g.spins[me] === undefined;
  return false;
}

function updateBadge() {
  const n = S.games.filter((g) => !g.practice && isMyMove(g)).length;
  try {
    if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge();
  } catch { /* unsupported */ }
  document.title = n ? `(${n}) Hand & Foot` : 'Hand & Foot';
}

function gameTitle(g) {
  const others = g.players.filter((u) => u !== (S.user && S.user.uid)).map((u) => firstName(g.names[u]));
  return `With ${others.join(', ')}`;
}

// ---------------------------------------------------------------------------
// Top-level render
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Card movement animations: cards glide from where they were to where they are now.
// ---------------------------------------------------------------------------
function captureRects() {
  const m = new Map();
  document.querySelectorAll('#app [data-fid]').forEach((el) => m.set(el.dataset.fid, el.getBoundingClientRect()));
  return m;
}

function playMoves(before) {
  if (reducedMotion() || !before.size || !Element.prototype.animate) return;
  const g = S.game;
  const stock = document.querySelector('#app .stock .stock-top');
  const stockR = stock && stock.getBoundingClientRect();
  const last = (g.log || [])[g.log.length - 1];
  const actorSeat = last && last.s != null ? last.s : g.turn;
  const actorEl = document.querySelector(`#app .seat[data-seat="${actorSeat}"]`);
  const actorR = actorEl && actorEl.getBoundingClientRect();
  const els = [...document.querySelectorAll('#app [data-fid]')];
  const fresh = els.filter((el) => !before.has(el.dataset.fid));
  const dealing = fresh.filter((el) => el.closest('.hand')).length > 8;
  let k = 0;
  for (const el of els) {
    const now = el.getBoundingClientRect();
    const was = before.get(el.dataset.fid);
    let from = null;
    let delay = 0;
    if (was) {
      if (Math.abs(was.left - now.left) < 1 && Math.abs(was.top - now.top) < 1) continue;
      from = was;
    } else if (el.closest('.hand')) {
      if (!S.animateHand || !stockR) continue;
      from = stockR;
      delay = (k++) * (dealing ? 55 : 110);
    } else if (actorR && fresh.length < 12) {
      from = actorR;
    }
    if (!from || !now.width) continue;
    const [dx, dy] = toPage(from.left + from.width / 2 - (now.left + now.width / 2), from.top + from.height / 2 - (now.top + now.height / 2));
    const sc = Math.max(0.35, Math.min(2.4, from.width / now.width));
    try {
      el.animate(
        [{ translate: `${dx}px ${dy}px`, scale: `${sc}`, opacity: was ? 1 : 0.2 }, { translate: '0px 0px', scale: '1', opacity: 1 }],
        { duration: was ? 420 : 520, delay, easing: 'cubic-bezier(.22,.9,.24,1)', fill: 'backwards' },
      );
    } catch { /* older browsers: skip */ }
  }
}

function render() {
  if (S.peek && (!S.sheet || S.sheet.type !== 'peek')) { S.peek.unsub && S.peek.unsub(); S.peek = null; }
  devCleanup();
  if (!S.backend || !S.authReady) {
    setRegion('app', `<div class="center-screen"><div class="spinner" aria-label="Loading"></div></div>`);
    return;
  }
  let html;
  if (!S.user) html = whoView();
  else if (S.route.name === 'new') html = newGameView();
  else if (S.route.name === 'game') html = gameView();
  else html = homeView();
  const view = !S.user ? 'who' : S.route.name;
  document.body.dataset.view = view;
  document.documentElement.dataset.view = view;
  const animate = S.route.name === 'game' && S.game && !S.game.missing;
  const before = animate && regionCache.get('app') !== html ? captureRects() : null;
  if (S.updateReady) html += '<button class="update-pill" data-act="getLatest">New version ready · Tap to update</button>';
  // In a game only the middle of the screen scrolls; keep its place when the screen redraws.
  const screenKey = S.route.name === 'game' ? `game:${S.route.id}` : view;
  const oldMain = document.querySelector('#app > main.screen');
  const keepScroll = oldMain && S.screenKey === screenKey ? oldMain.scrollTop : 0;
  S.screenKey = screenKey;
  if (setRegion('app', html) && keepScroll) {
    const m = document.querySelector('#app > main.screen');
    if (m) m.scrollTop = keepScroll;
  }
  if (before) playMoves(before);
  setLayer('sheet', S.sheet ? sheetLayer(S.sheet) : null);
  document.body.classList.toggle('has-sheet', !!S.sheet);
  renderOverlay();
}

// ---------------------------------------------------------------------------
// Who's playing (signed out)
// ---------------------------------------------------------------------------
function whoView() {
  const people = S.profilesLoaded
    ? S.profiles.length
      ? S.profiles.map((p) => `
        <button class="person" data-act="pickProfile" data-id="${esc(p.id)}">
          <span class="avatar" style="--hue:${hueFor(p.id)}">${esc(initials(p.name))}</span>
          <span class="person-name">${esc(p.name)}</span>
        </button>`).join('')
      : '<p class="muted">No players yet. Add yourself to get started.</p>'
    : '<div class="spinner sm"></div>';
  return `
  <main class="screen who">
    <div class="hero">
      ${fanHTML()}
      <h1 class="brand-title">Hand &amp; Foot</h1>
      <p class="hero-sub">The family card game, on everyone’s phone.</p>
    </div>
    ${isDemo() ? demoNote() : ''}
    ${isStandalone() && !isDemo() ? '<div class="notice muted-notice"><div class="notice-icon">🔑</div><div class="notice-body"><strong>Just added the app?</strong><span>Tap your name and enter your PIN once. Your games are saved online and will all be here.</span></div></div>' : ''}
    <section class="panel">
      <h2>Who’s playing?</h2>
      <div class="people">${people}</div>
      <button class="btn ghost wide" data-act="newPlayer"><span class="plus">+</span> New player</button>
    </section>
    ${rulesHTML()}
  </main>`;
}

const demoNote = () => `<div class="demo-note"><strong>Demo mode.</strong> Games are saved on this device only. Try the sample players (PIN <b>1234</b>), or connect Firebase to play across phones.</div>`;

function fanHTML() {
  const cards = ['A-S-0', 'K-H-0', 'JK-X-0', '7-D-0', '2-C-0'];
  return `<div class="fan" aria-hidden="true">${cards.map((c, i) => `<span class="fan-card" style="--i:${i - 2}">${cardHTML(c, { data: false })}</span>`).join('')}</div>`;
}

function hueFor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function homeView() {
  const active = S.games.filter((g) => g.status !== 'over' && g.status !== 'ended');
  const done = S.games.filter((g) => g.status === 'over');
  // Practice is always waiting on you (Rook plays straight away), so it lives in the Practice
  // tile instead of the "your turn" card, the list and the count.
  const practiceNow = livePractice();
  const waiting = active.filter((g) => !g.practice && isMyMove(g));
  const next = waiting[0] || null;
  const rest = active.filter((g) => (!next || g.id !== next.id) && (!practiceNow || g.id !== practiceNow.id));
  const games = S.gamesLoaded
    ? rest.length
      ? rest.map(gameRowHTML).join('')
      : `<p class="empty">${next ? 'Nothing else in progress.' : done.length ? 'No games in progress. Start one above.' : 'No games yet. Start one and invite your crew.'}</p>`
    : '<div class="spinner sm"></div>';
  const rec = record();
  const groups = historyGroups();
  const st = myStats();
  const statsStrip = st.games ? `
    <button class="stat-strip" data-act="stats" aria-label="Your stats">
      <span><b>${rec.w}–${rec.l}${rec.t ? `–${rec.t}` : ''}</b><small>Record</small></span>
      <span><b>${Math.round((rec.w / st.games) * 100)}%</b><small>Win rate</small></span>
      <span><b>${st.best ? st.best.toLocaleString() : '—'}</b><small>Best round</small></span>
      <span><b>${st.grabs}</b><small>Perfect grabs</small></span>
    </button>` : '';
  const finished = groups.length ? `
    <section class="panel">
      <div class="panel-head"><h2>History</h2>${rec.w + rec.l + rec.t ? `<span class="record">${rec.w}–${rec.l}${rec.t ? `–${rec.t}` : ''} overall</span>` : ''}</div>
      <div class="game-list">${groups.map(historyRowHTML).join('')}</div>
    </section>` : '';
  const nWait = waiting.length;
  return `
  <header class="topbar">
    <div class="brand"><img class="brand-icon" src="./icons/icon-192.png" alt="" width="34" height="34"> Hand &amp; Foot</div>
    <button class="avatar-btn" data-act="menu" aria-label="Account menu">
      <span class="avatar" style="--hue:${hueFor(S.user.profileId)}">${esc(initials(S.user.name))}</span>
    </button>
  </header>
  <main class="screen home">
    <div class="greet">
      <h1 class="hello">Hi, ${esc(firstName(S.user.name))}</h1>
      <p class="muted">${S.gamesLoaded ? (nWait ? `${nWait} game${nWait === 1 ? ' is' : 's are'} waiting on you.` : active.length ? 'Nothing waiting on you right now.' : 'Ready for a game?') : ''}</p>
    </div>
    ${isDemo() ? demoNote() : ''}
    ${next ? upNextHTML(next) : ''}
    <div class="tiles">
      <button class="tile tile-new" data-act="goNew"><span class="tile-ico" aria-hidden="true">＋</span><b>New game</b><small>With friends &amp; family</small></button>
      ${practiceTileHTML(practiceNow)}
    </div>
    ${installCardHTML()}
    ${alertsCardHTML()}
    <section class="panel">
      <div class="panel-head"><h2>${next ? 'Also in progress' : 'Your games'}</h2>${rest.length ? `<span class="count">${rest.length}</span>` : ''}</div>
      <div class="game-list">${games}</div>
    </section>
    ${statsStrip}
    ${finished}
    ${rulesHTML()}
  </main>`;
}

// The practice game in progress, if any (the newest one).
function livePractice() {
  return S.games.find((g) => g.practice && g.status !== 'over' && g.status !== 'ended') || null;
}

// Practice: start one, or pick the one in progress back up.
function practiceTileHTML(g) {
  if (!g) return `<button class="tile tile-practice" data-act="practice"><span class="tile-ico" aria-hidden="true">♜</span><b>Practice</b><small>vs Rook, works offline</small></button>`;
  const me = mySeat(g);
  const state = g.status === 'spinning' ? (g.spins[me] === undefined ? 'Spin to start' : 'Dealing…')
    : g.status === 'playing' ? (g.turn === me ? 'Your turn' : `${esc(displayName(g, g.turn))}’s turn`)
    : `Round ${g.round + 1} finished`;
  return `<button class="tile tile-practice live" data-act="openGame" data-id="${esc(g.id)}" aria-label="Resume practice: round ${g.round + 1} of 4, ${state}">
    <span class="tile-ico" aria-hidden="true">♜</span><span class="tile-live" aria-hidden="true"></span>
    <b>Resume practice</b><small>Round ${g.round + 1} of 4 · ${state}</small></button>`;
}

// The game that's waiting on you, front and center.
function upNextHTML(g) {
  const me = mySeat(g);
  const ti = E.teamIndexOf(g, me);
  const spin = g.status === 'spinning';
  const opp = g.teams.map((_, i) => i).filter((i) => i !== ti);
  const score = g.results.length
    ? `<span class="un-score"><b>You ${g.totals[ti].toLocaleString()}</b>${opp.map((i) => ` · ${esc(teamNameFor(g, i))} ${g.totals[i].toLocaleString()}`).join('')}</span>`
    : `<span class="un-score">Go down at ${g.mins[g.round]}</span>`;
  const c = g.counts && g.counts[me];
  const where = !spin && c ? ` · you're in your ${c.inFoot ? 'foot' : 'hand'}` : '';
  return `
  <div class="upnext-wrap">
  <button class="upnext" data-act="openGame" data-id="${esc(g.id)}">
    <span class="un-deco" aria-hidden="true">${backHTML()}${backHTML()}${backHTML()}</span>
    <span class="un-label">${spin ? 'Spin to grab your cards' : 'Your turn'} · Round ${g.round + 1} of 4${where}</span>
    <span class="un-title">${esc(matchupLabel(g).replace(/^vs /, 'vs '))}${g.practice ? ' <span class="tag">Practice</span>' : ''}</span>
    ${score}
    <span class="un-play">${spin ? 'Spin' : 'Play'}</span>
  </button>
  <button class="row-more un-more" data-act="rowMenu" data-id="${esc(g.id)}" aria-label="Options for this game">⋯</button>
  </div>`;
}

function myStats() {
  const finished = S.games.filter((g) => g.status === 'over' && !g.practice && g.winners);
  let best = 0, grabs = 0;
  for (const g of finished) {
    const ti = E.teamIndexOf(g, mySeat(g));
    for (const res of g.results) {
      best = Math.max(best, res.rows[ti].total);
      grabs += Math.round((res.rows[ti].spin || 0) / 100);
    }
  }
  return { games: finished.length, best, grabs };
}

function record() {
  const r = { w: 0, l: 0, t: 0 };
  for (const g of S.games) {
    if (g.status !== 'over' || !g.winners || g.practice) continue;
    const ti = E.teamIndexOf(g, mySeat(g));
    if (!g.winners.includes(ti)) r.l++;
    else if (g.winners.length > 1) r.t++;
    else r.w++;
  }
  return r;
}

// ---------------------------------------------------------------------------
// History: finished games grouped by who you played with
// ---------------------------------------------------------------------------
function matchupKey(g) {
  const me = mySeat(g);
  const ti = E.teamIndexOf(g, me);
  const partners = g.teams[ti].seats.filter((s) => s !== me).map((s) => g.players[s]).sort();
  const opps = g.teams.filter((_, i) => i !== ti).map((t) => t.seats.map((s) => g.players[s]).sort().join('+')).sort();
  return `${g.practice ? 'P' : 'R'}|${partners.join('+')}|${opps.join('/')}`;
}

function matchupLabel(g) {
  const me = mySeat(g);
  const ti = E.teamIndexOf(g, me);
  const partners = g.teams[ti].seats.filter((s) => s !== me).map((s) => firstName(nameOf(g, s)));
  const opps = g.teams.filter((_, i) => i !== ti).map((t) => t.seats.map((s) => firstName(nameOf(g, s))).join(' & '));
  return partners.length ? `You & ${partners.join(' & ')} vs ${opps.join(', ')}` : `vs ${opps.join(', ')}`;
}

function gameOutcome(g) {
  const ti = E.teamIndexOf(g, mySeat(g));
  const mine = g.totals[ti];
  const best = Math.max(...g.totals.filter((_, i) => i !== ti));
  const res = !g.winners || !g.winners.includes(ti) ? 'L' : g.winners.length > 1 ? 'T' : 'W';
  return { res, mine, theirs: best, margin: mine - best };
}

function historyGroups() {
  const map = new Map();
  for (const g of S.games) {
    if (g.status !== 'over' || !g.winners) continue;
    const key = matchupKey(g);
    if (!map.has(key)) map.set(key, { key, label: matchupLabel(g), practice: !!g.practice, games: [] });
    map.get(key).games.push(g);
  }
  const groups = [...map.values()];
  for (const grp of groups) {
    grp.games.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const o = grp.games.map(gameOutcome);
    grp.w = o.filter((x) => x.res === 'W').length;
    grp.l = o.filter((x) => x.res === 'L').length;
    grp.t = o.filter((x) => x.res === 'T').length;
    grp.pointsFor = o.reduce((a, x) => a + x.mine, 0);
    grp.pointsAgainst = o.reduce((a, x) => a + x.theirs, 0);
    grp.bestWin = Math.max(0, ...o.map((x) => x.margin));
    grp.last = grp.games[0].updatedAt || 0;
  }
  return groups.sort((a, b) => a.practice - b.practice || b.last - a.last);
}

function historyRowHTML(grp) {
  const lead = grp.w > grp.l ? 'You lead' : grp.w < grp.l ? 'You trail' : 'Tied';
  const date = new Date(grp.last).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `
  <button class="game-row hist-row" data-act="history" data-id="${esc(grp.key)}">
    <span class="gr-main">
      <span class="gr-title">${esc(grp.label)}${grp.practice ? ' <span class="tag">Practice</span>' : ''}</span>
      <span class="gr-sub">${grp.games.length} game${grp.games.length === 1 ? '' : 's'} · last ${date}</span>
    </span>
    <span class="h2h ${grp.w > grp.l ? 'up' : grp.w < grp.l ? 'down' : ''}"><b>${grp.w}–${grp.l}${grp.t ? `–${grp.t}` : ''}</b><small>${lead}</small></span>
  </button>`;
}

function historySheet(sh) {
  const grp = historyGroups().find((x) => x.key === sh.key);
  if (!grp) return '<div class="sheet-grab"></div><p>No games yet.</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const n = (v) => Number(v).toLocaleString();
  const rows = grp.games.map((g) => {
    const o = gameOutcome(g);
    const date = new Date(g.updatedAt || g.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    return `
    <button class="hist-game" data-act="openGame" data-id="${esc(g.id)}">
      <span class="res res-${o.res}">${{ W: 'Won', L: 'Lost', T: 'Tie' }[o.res]}</span>
      <span class="hg-main"><b>${n(o.mine)} – ${n(o.theirs)}</b><small>${date} · ${o.margin >= 0 ? '+' : '−'}${n(Math.abs(o.margin))}</small></span>
      <span class="hg-rounds">${g.results.map((r) => { const ti = E.teamIndexOf(g, mySeat(g)); const mine = r.rows[ti].total; const top = Math.max(...r.rows.map((x) => x.total)); return `<i class="${mine === top ? 'w' : ''}" title="Round ${r.round + 1}"></i>`; }).join('')}</span>
    </button>`;
  }).join('');
  const tile = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  return `
    <div class="sheet-grab"></div>
    <h2>${esc(grp.label)}</h2>
    <div class="stats">
      ${tile(`${grp.w}–${grp.l}${grp.t ? `–${grp.t}` : ''}`, 'Your wins–losses')}
      ${tile(n(grp.pointsFor - grp.pointsAgainst), 'Point difference, all games')}
      ${tile(n(Math.round(grp.pointsFor / grp.games.length)), 'Your average score')}
      ${tile(grp.bestWin ? `+${n(grp.bestWin)}` : '—', 'Biggest win')}
    </div>
    <h3 class="sheet-sub">Games <span class="muted">(dots show rounds you won)</span></h3>
    <div class="hist-list">${rows}</div>
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function gameRowHTML(g) {
  const me = mySeat(g);
  let status, cls = '';
  if (g.status === 'spinning') {
    status = g.spins[me] === undefined ? 'Spin now' : 'Waiting for spins';
    if (g.spins[me] === undefined) cls = 'mine';
  } else if (g.status === 'playing') {
    status = g.turn === me ? 'Your turn' : `${firstName(nameOf(g, g.turn))}’s turn`;
    if (g.turn === me) cls = 'mine';
  } else if (g.status === 'roundEnd') status = `Round ${g.round + 1} finished`;
  else status = finalLine(g);
  const date = new Date(g.updatedAt || g.createdAt || Date.now()).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const style = g.practice ? 'Practice' : g.mode === 'partners' ? 'Partners' : `${g.players.length} players`;
  return `
  <div class="row-wrap">
    <button class="game-row ${cls}" data-act="openGame" data-id="${esc(g.id)}">
      <span class="gr-main">
        <span class="gr-title">${esc(gameTitle(g))}</span>
        <span class="gr-sub">${style} · ${g.status === 'over' ? 'Final' : `Round ${g.round + 1} of 4`} · ${date}</span>
        ${g.results && g.results.length ? `<span class="gr-score">${(() => { const ti = E.teamIndexOf(g, me); return `You ${g.totals[ti].toLocaleString()} · ${g.teams.map((_, i) => i).filter((i) => i !== ti).map((i) => `${esc(teamNameFor(g, i))} ${g.totals[i].toLocaleString()}`).join(' · ')}`; })()}</span>` : ''}
      </span>
      <span class="gr-status ${cls}">${esc(status)}</span>
    </button>
    <button class="row-more" data-act="rowMenu" data-id="${esc(g.id)}" aria-label="Options for ${esc(gameTitle(g))}">⋯</button>
  </div>`;
}

function finalLine(g) {
  const me = mySeat(g);
  const myTeam = E.teamIndexOf(g, me);
  if (!g.winners) return 'Game over';
  if (g.winners.includes(myTeam)) return g.winners.length > 1 ? 'Tied for the win' : 'You won!';
  const w = g.teams[g.winners[0]].seats.map((s) => firstName(nameOf(g, s))).join(' & ');
  return `${w} won`;
}

function installCardHTML() {
  if (isStandalone() || localStorage.getItem('hf-install-dismissed')) return '';
  if (S.installEvt) {
    return `<div class="notice">
      <div class="notice-icon">⤓</div>
      <div class="notice-body"><strong>Install the app</strong><span>Put Hand &amp; Foot on your home screen and get turn alerts.</span></div>
      <button class="btn small primary" data-act="install">Install</button>
      <button class="x" data-act="dismissInstall" aria-label="Dismiss">×</button>
    </div>`;
  }
  if (isIOS()) {
    return `<div class="notice">
      <div class="notice-icon">⤓</div>
      <div class="notice-body"><strong>Add to Home Screen</strong><span>Install the app to play full screen and get turn alerts.</span></div>
      <button class="btn small" data-act="iosInstall">How</button>
      <button class="x" data-act="dismissInstall" aria-label="Dismiss">×</button>
    </div>`;
  }
  return '';
}

function alertsCardHTML() {
  if (S.pushStatus === 'on' || S.pushStatus === 'unknown') return '';
  if (isDemo() || S.backend.push.disabled) return '';
  const p = S.backend.push;
  if (S.pushStatus === 'blocked') {
    return `<div class="notice muted-notice"><div class="notice-icon">🔕</div><div class="notice-body"><strong>Turn alerts are blocked</strong><span>Allow notifications for this app in your phone’s settings.</span></div></div>`;
  }
  if (!p.supported) {
    return `<div class="notice muted-notice"><div class="notice-icon">🔔</div><div class="notice-body"><strong>Turn alerts</strong><span>${esc(p.reason)}</span></div></div>`;
  }
  return `<div class="notice">
    <div class="notice-icon">🔔</div>
    <div class="notice-body"><strong>Turn alerts</strong><span>Get a notification when it’s your turn.</span></div>
    <button class="btn small primary" data-act="enablePush">Turn on</button>
  </div>`;
}

function rulesList() {
  return `
    <ul>
      <li>11-card hand and 11-card foot each. Every game uses four decks of cards, jokers in.</li>
      <li>Before each round, spin the wheel to “grab” your cards. Land on exactly 22 for +100.</li>
      <li>Four rounds. You need 50, 90, 120, then 150 points to go down.</li>
      <li>On your turn, draw 2 from the stock, or pick up the top 7 cards of the pile with two natural cards that match the top card. You can’t pick up a wild or a 3.</li>
      <li>Melds start with at least 3 cards of one rank and must have more natural cards than wilds. Wilds are 2s and jokers, and a meld can hold any number of them as long as it has more naturals. A meld becomes a book at 7 cards.</li>
      <li>Books can keep growing past 7, and you can start another meld of a rank you already have. Wilds can’t go on a clean book.</li>
      <li>3s can’t be melded. Black 3s count −10 and red 3s −300 if they’re left in your hand or foot.</li>
      <li>To go out your team needs a book of 7s (clean or dirty), plus 2 clean books and 2 dirty books. 7s books never count as one of the clean or dirty books.</li>
      <li>To go out you must be in your foot and play every card, by melding or discarding your last one. Until your team has its books, keep at least 2 cards in your foot.</li>
      <li>Clean book 500, dirty book 300, going out +100. Card values: joker 50, ace and 2 20, 8 to king 10, 4 to 7 5. Cards left in hand or foot count against you.</li>
    </ul>`;
}

function rulesHTML() {
  return `<details class="rules"><summary>House rules</summary>${rulesList()}</details>`;
}

// ---------------------------------------------------------------------------
// New game
// ---------------------------------------------------------------------------
function resetNewGame() {
  S.newGame = { size: 2, picks: [], mode: 'partners', partner: null };
}

function newGameView() {
  const ng = S.newGame;
  const others = S.profiles.filter((p) => p.uid !== S.user.uid);
  const need = ng.size - 1;
  const chips = others.length
    ? others.map((p) => {
      const on = ng.picks.includes(p.uid);
      return `<button class="chip ${on ? 'on' : ''}" data-act="pickPlayer" data-id="${esc(p.uid)}" aria-pressed="${on}">
        <span class="avatar xs" style="--hue:${hueFor(p.id)}">${esc(initials(p.name))}</span>${esc(p.name)}</button>`;
    }).join('')
    : '<p class="muted">Nobody else has joined yet. Send them the link so they can add themselves.</p>';
  let teamsBlock = '';
  if (ng.size === 4) {
    teamsBlock = `
    <section class="panel">
      <h2>Play style</h2>
      <div class="seg" role="radiogroup">
        <button class="${ng.mode === 'partners' ? 'on' : ''}" data-act="ngMode" data-v="partners" role="radio" aria-checked="${ng.mode === 'partners'}">Partners</button>
        <button class="${ng.mode === 'solo' ? 'on' : ''}" data-act="ngMode" data-v="solo" role="radio" aria-checked="${ng.mode === 'solo'}">Everyone for themselves</button>
      </div>
      ${ng.mode === 'partners' ? `
        <p class="hint">Who’s your partner?</p>
        <div class="chips">${ng.picks.length ? ng.picks.map((uid) => {
          const p = S.profiles.find((x) => x.uid === uid);
          const on = ng.partner === uid;
          return `<button class="chip ${on ? 'on' : ''}" data-act="pickPartner" data-id="${esc(uid)}">${esc(p ? p.name : '?')}</button>`;
        }).join('') : '<span class="muted">Pick players first.</span>'}</div>` : ''}
    </section>`;
  }
  const ready = ng.picks.length === need && (ng.size === 2 || ng.mode === 'solo' || ng.partner);
  const left = need - ng.picks.length;
  const startHint = left > 0 ? `Pick ${left} ${left === 1 ? 'player' : 'players'}` : 'Pick your partner';
  return `
  <header class="topbar">
    <button class="icon-btn" data-act="goHome" aria-label="Back">${chevron()}</button>
    <div class="topbar-title">New game</div>
    <span class="icon-btn-spacer"></span>
  </header>
  <main class="screen newgame">
    <section class="panel">
      <h2>How many players?</h2>
      <div class="seg" role="radiogroup">
        <button class="${ng.size === 2 ? 'on' : ''}" data-act="ngSize" data-v="2" role="radio" aria-checked="${ng.size === 2}">2 players</button>
        <button class="${ng.size === 4 ? 'on' : ''}" data-act="ngSize" data-v="4" role="radio" aria-checked="${ng.size === 4}">4 players</button>
      </div>
    </section>
    <section class="panel">
      <h2>Who’s playing with you? <span class="count">${ng.picks.length}/${need}</span></h2>
      <div class="chips">${chips}</div>
    </section>
    ${teamsBlock}
    <div class="sticky-cta">
      <button class="btn primary big wide" data-act="createGame" ${ready ? '' : 'disabled'}>${ready ? 'Start game' : startHint}</button>
    </div>
  </main>`;
}

const chevron = () => '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------
function gameView() {
  const g = S.game;
  if (!g) return `<div class="center-screen"><div class="spinner"></div></div>`;
  if (g.missing) {
    return `<main class="screen"><div class="panel center"><h2>Game not found</h2><p class="muted">It may have been deleted.</p><button class="btn primary" data-act="goHome">Back to games</button></div></main>`;
  }
  const me = mySeat(g);
  if (me < 0) return `<main class="screen"><div class="panel center"><h2>You’re not in this game</h2><button class="btn primary" data-act="goHome">Back to games</button></div></main>`;
  const myTeamIdx = E.teamIndexOf(g, me);
  const myTurn = g.status === 'playing' && g.turn === me;

  const header = `
  <header class="gbar">
    <button class="icon-btn" data-act="goHome" aria-label="Back to games">${chevron()}</button>
    <div class="gbar-title">
      <strong>${g.status === 'over' ? 'Final scores' : `Round ${g.round + 1} of 4`}</strong>
      <span>${g.practice ? 'Practice · ' : ''}Go down ${g.mins[g.round]} · ${g.stockCount ?? 0} left</span>
    </div>
    <button class="icon-btn sm" data-act="toggleReact" aria-label="Send a reaction" aria-expanded="${!!S.reactOpen}">😊</button>
    <button class="icon-btn sm" data-act="gameMenu" aria-label="Table options">⋯</button>
    <button class="pill" data-act="scores">Scores</button>
  </header>
  ${S.reactOpen ? `<div class="react-bar" role="toolbar" aria-label="Reactions">${E.REACTIONS.map((e) => `<button data-act="react" data-e="${e}" aria-label="Send ${PICTURE_REACTIONS[e] || e}">${reactionHTML(e)}</button>`).join('')}</div>` : ''}`;

  const seats = `<div class="seats" style="grid-template-columns:repeat(${g.players.length}, minmax(0, 1fr))">${g.players.map((uid, s) => seatChip(g, s)).join('')}</div>`;

  const teamOrder = [myTeamIdx, ...g.teams.map((_, i) => i).filter((i) => i !== myTeamIdx)];
  const teams = teamOrder.map((ti) => teamHTML(g, ti, ti === myTeamIdx)).join('');

  return `
  ${header}
  <main class="screen game ${myTurn ? 'my-turn' : ''}">
    ${nextGameHTML(g)}
    ${seats}
    ${statusBanner(g)}
    ${tableHTML(g)}
    ${teams}
    ${logHTML(g)}
  </main>
  ${dockHTML(g)}`;
}

// "Hand" or "Foot" badge for where a player is playing from.
function whereTag(c) {
  if (!c) return '';
  return c.inFoot ? '<span class="where foot" title="Playing from their foot">Foot</span>' : '<span class="where hand" title="Still in their hand">Hand</span>';
}

// Quick switch: jump to another game that's waiting on you.
function nextGameHTML(g) {
  const others = S.games
    .filter((x) => x.id !== g.id && !x.practice && x.status !== 'over' && x.status !== 'ended' && isMyMove(x))
    .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  if (!others.length) return '';
  const n = others[0];
  const what = n.status === 'spinning' ? 'Spin' : 'Your turn';
  const mineHere = (g.status === 'playing' && g.turn === mySeat(g)) || (g.status === 'spinning' && g.spins[mySeat(g)] === undefined);
  return `<button class="next-game ${mineHere ? 'quiet' : ''}" data-act="openGame" data-id="${esc(n.id)}">
    <span class="ng-dot"></span>
    <span class="ng-text"><b>${what}</b> ${esc(gameTitle(n).replace(/^With /, 'with '))}${others.length > 1 ? ` <span class="ng-more">+${others.length - 1} more</span>` : ''}</span>
    <span class="ng-go">Go ›</span>
  </button>`;
}

function seatChip(g, s) {
  const c = g.counts[s];
  const me = mySeat(g);
  const active = (g.status === 'playing' && g.turn === s) || (g.status === 'spinning' && g.spins[s] === undefined);
  const team = E.teamIndexOf(g, s);
  let sub = '—';
  if (c) sub = `${c.hand} card${c.hand === 1 ? '' : 's'}${c.inFoot || g.players.length > 2 ? '' : ` · foot ${c.foot}`}`;
  if (g.status === 'spinning') sub = g.spins[s] === undefined ? 'Spinning…' : `Grabbed ${g.spins[s]}`;
  const tag = g.status !== 'spinning' ? whereTag(c) : '';
  // Developer card peek: a real button (iPhone Safari ignores taps on plain elements).
  const peek = S.isAdmin && S.settings.devPeek && s !== me && (g.status === 'playing' || g.status === 'spinning');
  const tagName = peek ? 'button' : 'div';
  const extra = peek ? ` type="button" data-act="peek" data-seat-peek="${s}" aria-label="See ${esc(firstName(nameOf(g, s)))}’s cards"` : '';
  return `<${tagName} class="seat ${active ? 'active' : ''} ${s === me ? 'me' : ''}${peek ? ' peekable' : ''}" data-seat="${s}"${extra} style="--team:${SEAT_COLORS[team % 4]}">
    <span class="seat-dot"></span>
    <span class="seat-name"><span class="seat-nm">${esc(s === me ? 'You' : firstName(nameOf(g, s)))}</span>${tag}${peek ? '<span class="peek-eye" aria-hidden="true">👁</span>' : ''}</span>
    <span class="seat-sub ${c && c.inFoot ? 'in-foot' : ''}">${esc(sub)}</span>
  </${tagName}>`;
}

function statusBanner(g) {
  const me = mySeat(g);
  if (g.status === 'spinning') return `<div class="banner">Spin the wheel to grab your cards for round ${g.round + 1}.</div>`;
  if (g.status === 'roundEnd') return `<div class="banner">Round ${g.round + 1} is over. <button class="link" data-act="showRound">See scores</button></div>`;
  if (g.status === 'ended') return `<div class="banner">${esc(g.endedBy != null ? displayName(g, g.endedBy) : 'Someone')} ended this game early. It doesn’t count toward anyone’s record.</div>`;
  if (g.status === 'over') return `<div class="banner good">${esc(finalLine(g))} <button class="link" data-act="showRound">See scores</button></div>`;
  if (g.turn !== me) {
    const demoBtn = isDemo() && !g.practice ? ` <button class="link" data-act="demoSwitch" data-id="${esc(g.players[g.turn])}">Play as ${esc(firstName(nameOf(g, g.turn)))}</button>` : '';
    return `<div class="banner">Waiting for ${esc(firstName(nameOf(g, g.turn)))}…${demoBtn}</div>`;
  }
  const team = g.teams[E.teamIndexOf(g, me)];
  const lt = g.lastTurn;
  const recap = g.phase === 'draw' && lt && lt.seat !== me && lt.lines && lt.lines.length
    ? `<div class="recap"><b>${esc(firstName(nameOf(g, lt.seat)))}</b> ${esc(lt.lines.join(' · '))}</div>` : '';
  const ready = E.requirements(team).met && S.hand && S.hand.inFoot;
  if (g.phase === 'draw') return `<div class="banner mine">${recap}<strong>Your turn.</strong> Draw 2, or tap the pile to pick it up if you hold two of its top card.</div>`;
  if (ready) return `<div class="banner good"><strong>You can go out!</strong> Your team has all its books. Play or discard every card left in your foot to end the round.</div>`;
  if (!team.down) return `<div class="banner mine"><strong>Your turn.</strong> Lay down ${g.mins[g.round]}+ points to go down, or discard to end your turn.</div>`;
  return `<div class="banner mine"><strong>Your turn.</strong> Tap cards, then a meld to add them. Cards with a gold dot fit a meld you already have. Discard one card to finish.</div>`;
}

// Small deterministic jitter so the discard pile looks hand-thrown.
function jitter(c, n = 1) {
  let h = 0;
  for (const ch of c) h = (h * 33 + ch.charCodeAt(0)) % 9973;
  return ((h % 1000) / 1000 - 0.5) * n;
}

function tableHTML(g) {
  const me = mySeat(g);
  const myDraw = g.status === 'playing' && g.turn === me && g.phase === 'draw';
  const top = g.pile.length ? g.pile[g.pile.length - 1] : null;
  const pickReady = myDraw && top && canPickup(g, top);
  const depth = Math.min(6, Math.ceil((g.stockCount || 0) / 20));
  const stockLayers = Array.from({ length: depth }, (_, i) => `<span class="stock-layer" style="--i:${i}"></span>`).join('');
  const shown = g.pile.slice(-3);
  const pileCards = shown.map((c, i) => cardHTML(c, { data: false, style: `--rot:${jitter(c, 16).toFixed(1)}deg;--dx:${jitter(c + 'x', 8).toFixed(1)}px;--z:${i}`, fid: i === shown.length - 1 })).join('');
  const frozen = top && (E.isWild(top) || E.isThree(top));
  return `
  <section class="table">
    ${devAutoBtn(g)}
    <button class="stack stock ${myDraw ? 'ready' : ''}" data-act="draw" ${myDraw ? '' : 'disabled'} aria-label="Draw 2 from the stock, ${g.stockCount ?? 0} left">
      <span class="stack-cards">${stockLayers}${backHTML('stock-top')}</span>
      <span class="stack-label">${myDraw ? 'Draw 2' : `${g.stockCount ?? 0} left`}</span>
    </button>
    <button class="stack pile ${pickReady ? 'ready' : ''} ${frozen ? 'frozen' : ''}" data-act="pile" aria-label="Discard pile, ${g.pile.length} cards${top ? `, ${E.face(top)} on top` : ''}">
      <span class="stack-cards pile-cards">${pileCards || '<span class="pc empty"></span>'}</span>
      <span class="stack-label">${pickReady ? 'Pick up' : frozen ? `Frozen · ${g.pile.length}` : `Pile · ${g.pile.length}`}</span>
    </button>
  </section>${devPileHTML(g)}`;
}

// Developer: the next two cards of the draw pile, shown under the table.
function devPileHTML(g) {
  if (!S.isAdmin || !S.settings.devPile || g.status !== 'playing') return '';
  const p = S.devPileCards;
  const cards = p && p.gid === g.id ? p.cards : null;
  return `<div class="dev-next"><span>Next draw</span>${cards ? (cards.length ? cards.map((c) => cardHTML(c, { data: false, mini: true, fid: false })).join('') : '<em>empty</em>') : '<em>…</em>'}</div>`;
}

// ---------------------------------------------------------------------------
// Auto play (developer accounts only): plans each of my turns with full knowledge of the
// game, waits for my approval, then plays it at a human pace.
// ---------------------------------------------------------------------------
function devAutoBtn(g) {
  if (!S.isAdmin || mySeat(g) < 0 || g.status === 'over' || g.status === 'ended') return '';
  const on = !!S.devAuto[g.id];
  const label = S.devAutoRun && S.devAutoRun.gid === g.id ? 'Stop' : on ? 'Auto on' : 'Auto';
  return `<button class="auto-btn ${on ? 'on' : ''}" data-act="devAuto" aria-pressed="${on}">${label}</button>`;
}

let devAutoTimer = null;
function devAutoSoon(ms = 700) { clearTimeout(devAutoTimer); devAutoTimer = setTimeout(devAutoTick, ms); }

async function devAutoTick() {
  const g = S.game;
  if (!S.isAdmin || !g || g.missing || !S.devAuto[g.id] || S.devAutoRun || S.devAutoBusy) return;
  const me = mySeat(g);
  const myTurn = g.status === 'playing' && g.turn === me;
  if (!myTurn) {
    if (S.devAutoSkip === g.id) S.devAutoSkip = null;
    if (S.devAutoPlan && S.devAutoPlan.gid === g.id) {
      S.devAutoPlan = null;
      if (S.sheet && S.sheet.type === 'autoPlan') { S.sheet = null; render(); }
    }
    return;
  }
  if (S.devAutoSkip === g.id) return;
  if (S.devAutoPlan && S.devAutoPlan.gid === g.id && S.devAutoPlan.seq === g.seq) return;
  if (S.sheet && S.sheet.type !== 'autoPlan') return; // don't cover another sheet
  S.devAutoBusy = true;
  try {
    const full = await B(g.id).devFullState(g.id);
    const now = S.game;
    if (!full || !now || now.id !== g.id || full.g.seq !== now.seq) { devAutoSoon(); return; }
    await wait(30); // let the screen paint before thinking
    const plan = planAutoTurn(full, me, S.settings.devAutoLevel || 'high');
    if (!plan) { S.devAutoSkip = g.id; toast('Auto has no plan for this turn. Play it yourself.'); return; }
    if (!S.game || S.game.seq !== plan.seq) { devAutoSoon(); return; }
    S.devAutoPlan = { ...plan, gid: g.id };
    S.sheet = { type: 'autoPlan' };
    render();
  } catch (e) {
    console.warn('auto plan failed', e);
    S.devAutoSkip = g.id;
    toast('Auto couldn’t plan this turn. Play it yourself.', 'error');
  } finally {
    S.devAutoBusy = false;
  }
}

function autoPlanSheet() {
  const p = S.devAutoPlan;
  const g = S.game;
  if (!p || !g) return '<div class="sheet-grab"></div><p class="muted">Thinking…</p>';
  const lv = LEVELS[S.settings.devAutoLevel || 'high'] || LEVELS.high;
  const chosen = p.discards.find((d) => d.card === p.discard);
  const first = p.steps[0];
  const steps = [];
  if (first && (first.type === 'draw' || first.type === 'pickup')) steps.push(p.reasons[0]);
  for (const l of p.meldLines) steps.push(l.charAt(0).toUpperCase() + l.slice(1));
  if (p.goesOut) steps.push('Go out and end the round.');
  return `
    <div class="sheet-grab"></div>
    <h2>Auto’s plan <span class="muted sm">${esc(lv.label)}</span></h2>
    <ol class="auto-steps">${steps.map((t) => `<li>${esc(t)}</li>`).join('')}${p.discard ? `<li>Discard ${esc(E.face(p.discard))}.</li>` : ''}</ol>
    ${p.reasons[1] ? `<p class="muted sm">${esc(p.reasons[1])}</p>` : ''}
    ${p.discard ? `
    <h3 class="sheet-sub">Discard</h3>
    <div class="auto-discards">${p.discards.map((d) => `<button class="auto-dc ${d.card === p.discard ? 'on' : ''}" data-act="autoDiscard" data-v="${esc(d.card)}" aria-pressed="${d.card === p.discard}">${cardHTML(d.card, { data: false, mini: true, fid: false })}</button>`).join('')}</div>
    <p class="muted sm">${chosen ? esc(chosen.after) : ''}</p>` : ''}
    <button class="btn primary wide" data-act="autoApprove">Approve and play</button>
    <button class="btn ghost wide" data-act="autoSkip">I’ll play this turn</button>`;
}

// A human-looking pause: mostly in range, now and then a longer think.
const humanPause = (lo, hi) => lo + Math.random() * (hi - lo) + (Math.random() < 0.15 ? 1500 + Math.random() * 2500 : 0);

async function runAutoPlan() {
  const p = S.devAutoPlan;
  const g = S.game;
  if (!p || !g || p.gid !== g.id) return;
  if (g.seq !== p.seq) { S.devAutoPlan = null; S.sheet = null; render(); devAutoSoon(100); return; }
  S.sheet = null;
  S.sel.clear();
  const steps = [...p.steps, ...(p.discard ? [{ type: 'discard', card: p.discard }] : [])];
  const run = { gid: g.id, stop: false };
  S.devAutoRun = run;
  render();
  try {
    for (const a of steps) {
      const pause = a.type === 'draw' || a.type === 'pickup' ? humanPause(1300, 3400) : a.type === 'discard' ? humanPause(1800, 4200) : humanPause(1100, 2900);
      await wait(pause);
      if (run.stop || !S.game || S.game.id !== run.gid) { toast('Auto stopped. Finish this turn yourself.'); break; }
      const ok = await act(a, { quiet: true });
      if (!ok) { toast('Auto stopped. Finish this turn yourself.', 'error'); break; }
    }
  } finally {
    S.devAutoRun = null;
    S.devAutoPlan = null;
    render();
  }
}

function devPileWatch() {
  const g = S.game;
  if (!S.isAdmin || !S.settings.devPile || !g || !g.id || g.missing) return;
  const seq = g.seq;
  B(g.id).peekStock(g.id).then((st) => {
    S.devPileCards = { gid: g.id, seq, cards: (st || []).slice(-2).reverse() };
    render();
  }).catch(() => {});
}

// The two naturals that would pick up the pile: the selected pair if it matches,
// otherwise the first two matching naturals in the hand. Null if there aren't two.
function pickupPair(g, top) {
  if (!top || E.isWild(top) || E.isThree(top)) return null;
  const match = (c) => !E.isWild(c) && E.rank(c) === E.rank(top);
  const sel = [...S.sel];
  if (sel.length === 2 && sel.every(match)) return sel;
  const mine = S.hand ? S.hand.hand.filter(match) : [];
  return mine.length >= 2 ? mine.slice(0, 2) : null;
}
const canPickup = (g, top) => !!pickupPair(g, top);

function meldAccepts(m, sel) {
  if (!sel.length) return false;
  if (sel.some(E.isThree)) return false;
  if (sel.filter((c) => !E.isWild(c)).some((c) => E.rank(c) !== m.r)) return false;
  if (E.isBook(m) && E.isClean(m) && sel.some(E.isWild)) return false;
  try { E.checkMeld([...m.cards, ...sel], { isNew: false }); return true; } catch { return false; }
}

function meldHTML(m, { target = false, dim = false, staged = false, changed = false } = {}) {
  const wilds = m.cards.filter(E.isWild).length;
  const book = E.isBook(m);
  const clean = !wilds;
  const sub = book ? `${clean ? 'Clean' : 'Dirty'} book` : `${m.cards.length} of 7`;
  const wildLine = !book && wilds ? `<span class="meld-sub">${wilds} wild</span>` : '';
  const cls = ['meld', book ? (clean ? 'book clean' : 'book dirty') : '', target ? 'target' : '', dim ? 'dim' : '', staged ? 'staged' : '', changed ? 'changed' : ''].filter(Boolean).join(' ');
  // Show one card for the meld: its most recent natural card.
  const naturals = m.cards.filter((c) => !E.isWild(c));
  const face = naturals[naturals.length - 1] || m.cards[m.cards.length - 1];
  return `<button class="${cls}" data-act="meld" data-id="${m.id}" aria-label="${E.rankName(m.r)}, ${m.cards.length} cards${wilds ? `, ${wilds} wild` : ''}, ${sub}">
    <span class="top-card">${cardHTML(face, { data: false, mini: true })}<span class="count">${m.cards.length}</span></span>
    <span class="meld-meta"><span class="meld-r">${E.rankName(m.r)}</span><span class="meld-sub">${sub}</span>${wildLine}</span>
    ${book ? `<span class="ribbon">${clean ? 'Clean' : 'Dirty'}</span>` : `<span class="meld-bar"><i style="width:${Math.min(100, (m.cards.length / 7) * 100)}%"></i></span>`}
    ${changed ? '<span class="meld-new">New</span>' : ''}
  </button>`;
}

function teamHTML(g, ti, mine) {
  const t = g.teams[ti];
  const me = mySeat(g);
  const names = t.seats.map((s) => (s === me ? 'You' : firstName(nameOf(g, s))));
  const label = mine ? (t.seats.length > 1 ? `You & ${names.filter((n) => n !== 'You').join(' & ')}` : 'Your table') : names.join(' & ');
  const req = E.requirements(t);
  const onTable = t.melds.reduce((a, m) => a + E.meldPoints(m.cards), 0);
  const myPlay = g.status === 'playing' && g.turn === me && g.phase === 'play';
  const sel = [...S.sel];
  const canAddHere = mine && myPlay && t.down && sel.length;
  const melds = [...t.melds].sort((a, b) => (E.isBook(b) - E.isBook(a)) || a.id - b.id);
  const lt = g.lastTurn;
  const changedIds = g.status === 'playing' && lt && lt.seat !== me && t.seats.includes(lt.seat) ? lt.melds || [] : [];
  const meldsHTML = melds.length
    ? melds.map((m) => meldHTML(m, { target: canAddHere && meldAccepts(m, sel), dim: canAddHere && !meldAccepts(m, sel), changed: changedIds.includes(m.id) })).join('')
    : `<p class="empty sm">${t.down ? 'No melds yet.' : 'Hasn’t gone down yet.'}</p>`;
  let staged = '';
  if (mine && g.status === 'playing' && g.turn === me && g.turnState.staged.length) {
    const pts = E.stagedPoints(g);
    const min = g.mins[g.round];
    const canAddStaged = myPlay && sel.length;
    staged = `
    <div class="staged">
      <div class="staged-head">
        <strong>Going down</strong>
        <span class="staged-pts ${pts >= min ? 'ok' : ''}">${pts} / ${min}</span>
      </div>
      <div class="staged-bar"><i style="width:${Math.min(100, (pts / min) * 100)}%"></i></div>
      <div class="melds">${g.turnState.staged.map((m) => meldHTML(m, { staged: true, target: canAddStaged && meldAccepts(m, sel), dim: canAddStaged && !meldAccepts(m, sel) })).join('')}</div>
      <p class="hint">Tap a staged meld with nothing selected to take it back.${g.turnState.pickup ? ' <button class="link" data-act="cancelPickup">Put the pile back</button>' : ''}</p>
    </div>`;
  }
  return `
  <section class="team ${mine ? 'mine' : ''}" style="--team:${SEAT_COLORS[ti % 4]}">
    <header class="team-head">
      <h2><span class="seat-dot"></span><span class="team-name">${esc(label)}</span>${g.status === 'playing' ? `<span class="team-where">${t.seats.map((st) => (t.seats.length > 1 ? `<span class="tw">${esc(st === me ? 'You' : firstName(nameOf(g, st)))} ${whereTag(g.counts[st])}</span>` : whereTag(g.counts[st]))).join('')}</span>` : ''}</h2>
      <span class="pill quiet">${onTable} on table${g.totals[ti] ? ` · ${g.totals[ti]} total` : ''}</span>
    </header>
    <div class="reqs">
      <span class="req ${req.sevens ? 'ok' : ''}" title="Doesn’t count toward clean or dirty">${req.sevens ? '✓' : '○'} 7s book</span>
      <span class="req ${req.clean >= 2 ? 'ok' : ''}">Clean ${Math.min(req.clean, 2)}/2</span>
      <span class="req ${req.dirty >= 2 ? 'ok' : ''}">Dirty ${Math.min(req.dirty, 2)}/2</span>
      ${t.down ? '<span class="req ok down">Down</span>' : ''}
    </div>
    ${staged}
    <div class="melds">${meldsHTML}</div>
  </section>`;
}

function logHTML(g) {
  const items = (g.log || []).slice(S.isAdmin && S.settings.devLog ? -14 : -5).reverse().map((e) => {
    const who = e.s == null ? '' : `<b>${esc(displayName(g, e.s))}</b> `;
    return `<li>${who}${esc(e.t)}</li>`;
  }).join('');
  return `<section class="log"><h3>Recent</h3><ol>${items}</ol></section>`;
}

// The hand, fanned like real cards (or a tidy grid, from settings).
function handHTML(cards, where, fits) {
  if (!cards.length) return '<div class="hand"><span class="muted">No cards</span></div>';
  const opts = (c) => ({ sel: S.sel.has(c), fresh: S.fresh.has(c), hint: fits(c) });
  if (S.settings.layout === 'grid') {
    return `<div class="hand grid" role="group" aria-label="${where}">${cards.map((c) => cardHTML(c, opts(c))).join('')}</div>`;
  }
  const full = Math.min(viewW() || 375, 640) - 32;
  const cw = Math.max(52, Math.min(66, full / 6.2));
  const margin = cw * 0.22; // room for the outer cards' tilt
  const avail = full - margin * 2;
  const minStep = 20;
  const perRow = Math.max(1, Math.floor((avail - cw) / minStep) + 1);
  const rows = Math.ceil(cards.length / perRow);
  const per = Math.ceil(cards.length / rows);
  const rowH = cw * 1.42 + 14;
  let html = '';
  for (let r = 0; r < rows; r++) {
    const row = cards.slice(r * per, (r + 1) * per);
    const n = row.length;
    const step = n > 1 ? Math.min(cw * 0.7, (avail - cw) / (n - 1)) : 0;
    const width = cw + step * (n - 1);
    const x0 = margin + (avail - width) / 2;
    const spread = Math.min(2.2, 22 / Math.max(n, 1));
    row.forEach((c, i) => {
      const k = n > 1 ? (i - (n - 1) / 2) / ((n - 1) / 2) : 0;
      const style = `--x:${(x0 + i * step).toFixed(1)}px;--y:${(r * rowH + k * k * 9).toFixed(1)}px;--r:${((i - (n - 1) / 2) * spread).toFixed(2)}deg;--cw:${cw.toFixed(1)}px;z-index:${r * 40 + i + 1}`;
      html += cardHTML(c, { ...opts(c), style });
    });
  }
  return `<div class="hand fan" role="group" aria-label="${where}" style="height:${(rows * rowH + 16).toFixed(0)}px">${html}</div>`;
}

function dockHTML(g) {
  const me = mySeat(g);
  const h = S.hand;
  if (g.status === 'spinning' || !h) return '';
  const myTurn = g.status === 'playing' && g.turn === me;
  const cards = E.sortCards(h.hand);
  const sel = [...S.sel];
  const where = h.inFoot ? 'Your foot' : 'Your hand';
  const footNote = h.inFoot ? '' : `<span class="foot-wait">${backHTML()} Foot · ${h.foot.length}</span>`;
  const handPts = cards.reduce((a, c) => a + E.penalty(c), 0);
  const myTeam = g.teams[E.teamIndexOf(g, me)];
  const hintOn = myTurn && g.phase === 'play' && myTeam.down;
  const fits = (c) => hintOn && !E.isWild(c) && !E.isThree(c) && myTeam.melds.some((m) => m.r === E.rank(c) && meldAccepts(m, [c]));

  let actions = '';
  if (myTurn && g.phase === 'draw') {
    const top = g.pile[g.pile.length - 1];
    const pick = top && canPickup(g, top);
    actions = `
      <button class="btn primary" data-act="draw">Draw 2</button>
      <button class="btn" data-act="pickup" ${pick ? '' : 'disabled'}>${top && !E.isWild(top) && !E.isThree(top) ? (pick ? 'Pick up pile' : `Need 2 ${E.rankName(E.rank(top))}`) : 'Can’t pick up'}</button>`;
  } else if (myTurn && g.phase === 'play') {
    actions = `
      <button class="btn" data-act="newMeld" ${sel.length >= 3 ? '' : 'disabled'}>New meld${sel.length ? ` (${sel.length})` : ''}</button>
      <button class="btn primary" data-act="discard" ${sel.length === 1 ? '' : 'disabled'}>Discard${sel.length === 1 ? ` ${E.face(sel[0])}` : ''}</button>`;
  } else if (g.status === 'playing') {
    actions = `<span class="dock-wait">${esc(firstName(nameOf(g, g.turn)))} is playing</span>`;
  }
  const selPts = sel.reduce((a, c) => a + E.value(c), 0);
  return `
  <div class="dock">
    <div class="dock-head">
      <strong>${where} · ${cards.length}</strong>
      ${sel.length ? `<button class="link" data-act="clearSel">Clear ${sel.length} · ${selPts} pts</button>` : `<span class="muted sm">−${handPts} if caught</span>`}
      ${footNote}
    </div>
    ${handHTML(cards, where, fits)}
    ${actions ? `<div class="dock-actions">${actions}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// Overlays: spin wheel and round results
// ---------------------------------------------------------------------------
function renderOverlay() {
  const g = S.route.name === 'game' && S.user ? S.game : null;
  if (S.spin && S.spin.phase === 'spinning') return; // don't disturb a spinning wheel
  let layer = null;
  if (g && !g.missing && mySeat(g) >= 0) {
    const me = mySeat(g);
    const showSpin = g.status === 'spinning' || (S.spin && S.spin.gameId === g.id && S.spin.round === g.round && S.spin.phase === 'result');
    if (showSpin) layer = overlayLayer(`spin:${g.id}:${g.round}`, 'spin-card', 'spin-title', spinOverlay(g, me));
    else if ((g.status === 'roundEnd' || g.status === 'over') && S.dismissedRound[g.id] !== g.results.length) {
      layer = overlayLayer(`res:${g.id}:${g.results.length}`, 'results-card', 'res-title', resultsOverlay(g));
    }
  }
  const changed = setLayer('overlay', layer);
  document.body.classList.toggle('has-overlay', !!layer);
  if (changed && layer && g) {
    const v = g.spins && g.spins[mySeat(g)];
    const wheel = $('#overlay .wheel');
    if (wheel && v !== undefined) restOn(wheel, v);
  }
}

function overlayLayer(key, cls, labelledBy, inner) {
  return {
    key,
    shell: `<div class="overlay-backdrop"></div><div class="overlay-card ${cls}" role="dialog" aria-modal="true" aria-labelledby="${labelledBy}" data-body></div>`,
    inner,
  };
}

function spinOverlay(g, me) {
  const mine = g.spins[me];
  const local = S.spin && S.spin.gameId === g.id && S.spin.round === g.round ? S.spin : null;
  const value = local ? local.value : mine;
  const others = g.players.map((uid, s) => `
    <li class="${g.spins[s] !== undefined ? 'done' : ''}">
      <span>${esc(s === me ? 'You' : firstName(nameOf(g, s)))}</span>
      <b>${g.spins[s] === undefined ? 'Waiting' : g.spins[s] === E.SPIN_TARGET ? `${g.spins[s]} ★` : g.spins[s]}</b>
    </li>`).join('');
  let body;
  if (value === undefined) {
    body = `<button class="btn primary big wide" data-act="spin">Spin</button>`;
  } else {
    const perfect = value === E.SPIN_TARGET;
    const waiting = g.status === 'spinning';
    const demoNext = isDemo() && waiting ? g.players.find((u, s) => g.spins[s] === undefined) : null;
    body = `
      <div class="spin-result ${perfect ? 'perfect' : ''}">
        <div class="spin-num">${value}</div>
        <div>${perfect ? `Perfect grab! <b>+${E.SPIN_BONUS}</b> for your team.` : `You grabbed ${value}. You needed exactly ${E.SPIN_TARGET}.`}</div>
      </div>
      ${waiting
        ? `<p class="muted center">Dealing once everyone has spun…</p>${nextGameHTML(g)}${demoNext ? `<button class="btn wide" data-act="demoSwitch" data-id="${esc(demoNext)}">Spin as ${esc(firstName(g.names[demoNext]))} (demo)</button>` : ''}`
        : `<button class="btn primary big wide" data-act="closeSpin">See my cards</button>`}`;
  }
  return `
    <h2 id="spin-title">Round ${g.round + 1}: grab your cards</h2>
    <p class="muted">You need ${E.SPIN_TARGET}: an 11-card hand and an 11-card foot. Land on exactly ${E.SPIN_TARGET} for a +${E.SPIN_BONUS} bonus.</p>
    ${wheelSVG()}
    ${body}
    <ul class="spin-list">${others}</ul>
    <div class="center-links"><button class="link center-link" data-act="goHome">Back to games</button><button class="link center-link" data-act="endGame" data-id="${esc(g.id)}">End this game</button></div>`;
}

function teamNameFor(g, ti) {
  const me = mySeat(g);
  return g.teams[ti].seats.map((s) => (s === me ? 'You' : firstName(nameOf(g, s)))).join(' & ');
}

function teamHeads(g) {
  return g.teams.map((_, ti) => `<th style="--team:${SEAT_COLORS[ti % 4]}"><span class="seat-dot"></span>${esc(teamNameFor(g, ti))}</th>`).join('');
}

// One round's line-by-line breakdown.
function roundBreakdown(g, res, { withTotals = true } = {}) {
  const n = (v) => Number(v).toLocaleString();
  const row = (label, key, neg = false) => `<tr><td>${label}</td>${res.rows.map((r) => `<td>${r[key] ? (neg ? `−${n(r[key])}` : n(r[key])) : '—'}</td>`).join('')}</tr>`;
  return `
    <div class="table-wrap"><table class="score">
      <thead><tr><th></th>${teamHeads(g)}</tr></thead>
      <tbody>
        <tr><td>Books</td>${res.rows.map((r) => `<td>${r.bookPts ? n(r.bookPts) : '—'}<small>${r.clean} clean · ${r.dirty} dirty</small></td>`).join('')}</tr>
        ${row('Cards on table', 'cardPts')}
        ${row('Going out', 'out')}
        ${row('Perfect grab', 'spin')}
        ${row('Cards left', 'penalty', true)}
        <tr class="sum"><td>Round ${res.round + 1}</td>${res.rows.map((r) => `<td>${n(r.total)}</td>`).join('')}</tr>
        ${withTotals ? `<tr class="sum total"><td>Game total</td>${g.totals.map((t) => `<td>${n(t)}</td>`).join('')}</tr>` : ''}
      </tbody>
    </table></div>`;
}

const outLine = (g, res) => {
  if (res.out == null) return 'The draw pile ran out, so nobody went out.';
  const left = res.stockLeft != null ? ` with ${res.stockLeft} card${res.stockLeft === 1 ? '' : 's'} still in the draw pile` : '';
  return `${esc(displayName(g, res.out))} went out${left}: a 7s book, 2 clean and 2 dirty books, and every card played.`;
};

// Round-by-round summary: every round's total for each side, then the final tally.
function gameSummary(g) {
  const rows = g.results.map((res) => {
    const best = Math.max(...res.rows.map((r) => r.total));
    return `<tr><td>Round ${res.round + 1} <small>needed ${g.mins[res.round]}</small></td>${res.rows.map((r) => `<td class="${r.total === best ? 'lead' : ''}">${r.total.toLocaleString()}</td>`).join('')}</tr>`;
  }).join('');
  const top = Math.max(...g.totals);
  return `
    <div class="table-wrap"><table class="score summary">
      <thead><tr><th></th>${teamHeads(g)}</tr></thead>
      <tbody>
        ${rows}
        <tr class="sum total"><td>Final</td>${g.totals.map((t) => `<td class="${t === top ? 'lead' : ''}">${t.toLocaleString()}</td>`).join('')}</tr>
      </tbody>
    </table></div>`;
}

function roundDetails(g) {
  return g.results.map((res) => `
    <details class="round-detail">
      <summary>Round ${res.round + 1} details <span class="muted">${res.out == null ? 'Draw pile ran out' : `${esc(displayName(g, res.out))} went out`}</span></summary>
      ${roundBreakdown(g, res, { withTotals: false })}
    </details>`).join('');
}

function rematchButton(g) {
  if (g.status !== 'over') return '';
  return g.rematch
    ? `<button class="btn primary big wide" data-act="openGame" data-id="${esc(g.rematch)}">Join the rematch</button>`
    : `<button class="btn primary big wide" data-act="rematch">Rematch</button>`;
}

function resultsOverlay(g) {
  const res = g.results[g.results.length - 1];
  if (g.status === 'over') {
    const sorted = [...g.totals].sort((a, b) => b - a);
    const margin = sorted.length > 1 ? sorted[0] - sorted[1] : 0;
    return `
      <div class="trophy" aria-hidden="true">🏆</div>
      <h2 id="res-title">${esc(finalLine(g))}</h2>
      <p class="muted">${margin ? `Won by ${margin.toLocaleString()} points after 4 rounds.` : 'A tie after 4 rounds!'}</p>
      ${(() => { const grp = historyGroups().find((x) => x.key === matchupKey(g)); return grp && grp.games.length > 1 ? `<button class="h2h-line" data-act="history" data-id="${esc(grp.key)}">Your record ${esc(grp.label)}: <b>${grp.w}–${grp.l}${grp.t ? `–${grp.t}` : ''}</b> over ${grp.games.length} games</button>` : ''; })()}
      ${scoreChart(g)}
      ${gameSummary(g)}
      <div class="details-list">${roundDetails(g)}</div>
      ${rematchButton(g)}
      <button class="btn ghost wide" data-act="goHome">Back to games</button>`;
  }
  return `
    <h2 id="res-title">Round ${res.round + 1} complete</h2>
    <p class="muted">${outLine(g, res)}</p>
    ${roundBreakdown(g, res)}
    <button class="btn primary big wide" data-act="nextRound">Start round ${res.round + 2}</button>
    <button class="btn ghost wide" data-act="closeResults">Look at the table</button>`;
}

// ---------------------------------------------------------------------------
// Sheets (bottom drawers)
// ---------------------------------------------------------------------------
function sheetLayer(sh) {
  let inner = '';
  if (sh.type === 'pin') inner = pinSheet(sh);
  else if (sh.type === 'menu') inner = menuSheet();
  else if (sh.type === 'scores') inner = scoresSheet();
  else if (sh.type === 'meld') inner = meldSheet(sh);
  else if (sh.type === 'ios') inner = iosSheet();
  else if (sh.type === 'confirm') inner = confirmSheet(sh);
  else if (sh.type === 'pushTest') inner = pushTestSheet(sh);
  else if (sh.type === 'sameRank') inner = sameRankSheet(sh);
  else if (sh.type === 'pickupConfirm') inner = pickupConfirmSheet(sh);
  else if (sh.type === 'rules') inner = rulesSheet();
  else if (sh.type === 'settings') inner = settingsSheet(sh);
  else if (sh.type === 'gameMenu') inner = gameMenuSheet();
  else if (sh.type === 'history') inner = historySheet(sh);
  else if (sh.type === 'rowMenu') inner = rowMenuSheet(sh);
  else if (sh.type === 'stats') inner = statsSheet();
  else if (sh.type === 'peek' && S.isAdmin) inner = peekSheet(sh);
  else if (sh.type === 'devInfo' && S.isAdmin) inner = devInfoSheet(sh);
  else if (sh.type === 'devTools' && S.isAdmin) inner = devToolsSheet();
  else if (sh.type === 'autoPlan' && S.isAdmin) inner = autoPlanSheet();
  else if (sh.type === 'devGames' && S.isAdmin) inner = devGamesSheet(sh);
  else if (sh.type === 'devPlayers' && S.isAdmin) inner = devPlayersSheet(sh);
  return {
    key: `${sh.type}:${sh.mode || ''}:${sh.profileId || ''}`,
    shell: '<div class="sheet-backdrop" data-act="closeSheet"></div><div class="sheet" role="dialog" aria-modal="true" data-body></div>',
    inner,
  };
}

function pinPad(sh) {
  const dots = [0, 1, 2, 3].map((i) => `<span class="dot ${i < sh.pin.length ? 'on' : ''}"></span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  return `
    <div class="pin-dots ${sh.error ? 'shake' : ''}" aria-live="polite">${dots}</div>
    <p class="pin-error">${esc(sh.error || '')}</p>
    <div class="keypad">${keys.map((k) => (k === '' ? '<span></span>' : `<button class="key" data-act="pinKey" data-k="${k}" aria-label="${k === '⌫' ? 'Delete' : k}" ${sh.busy ? 'disabled' : ''}>${k}</button>`)).join('')}</div>`;
}

function pinSheet(sh) {
  // modes: signin | create | change
  let title = '', sub = '', top = '';
  if (sh.mode === 'signin') {
    const p = S.profiles.find((x) => x.id === sh.profileId);
    top = `<span class="avatar lg" style="--hue:${hueFor(sh.profileId)}">${esc(initials(p && p.name))}</span>`;
    title = p ? p.name : '';
    sub = 'Enter your 4-digit PIN';
  } else if (sh.mode === 'create') {
    if (sh.step === 'name') {
      return `
      <div class="sheet-grab"></div>
      <h2>New player</h2>
      <p class="muted">Use the name your friends know you by.</p>
      <label class="field"><span>Your name</span>
        <input id="newName" type="text" autocomplete="given-name" maxlength="24" value="${esc(sh.name || '')}" placeholder="Name" autofocus enterkeyhint="next">
      </label>
      <p class="pin-error">${esc(sh.error || '')}</p>
      <button class="btn primary big wide" data-act="nameNext">Next</button>`;
    }
    title = sh.step === 'pin' ? 'Choose a PIN' : 'Enter it again';
    sub = sh.step === 'pin' ? `You’ll use this to sign in as ${esc(sh.name)}.` : 'Just to be sure.';
  } else if (sh.mode === 'change') {
    title = { old: 'Current PIN', pin: 'New PIN', confirm: 'Confirm new PIN' }[sh.step];
    sub = sh.step === 'old' ? 'Enter your current PIN first.' : '4 digits';
  }
  return `
    <div class="sheet-grab"></div>
    <div class="pin-head">${top}<h2>${esc(title)}</h2><p class="muted">${sub}</p></div>
    ${pinPad(sh)}`;
}

function menuSheet() {
  const p = S.backend.push;
  const pushLine = isDemo() || p.disabled
    ? ''
    : S.pushStatus === 'on'
      ? '<button class="menu-item" data-act="disablePush">🔔 Turn alerts are on<small>Tap to turn them off on this device</small></button><button class="menu-item" data-act="testPush">📨 Send a test notification<small>Checks alerts on your devices</small></button>'
      : `<button class="menu-item" data-act="enablePush" ${p.supported ? '' : 'disabled'}>🔔 Turn on turn alerts${p.supported ? '' : `<small>${esc(p.reason)}</small>`}</button>`;
  return `
    <div class="sheet-grab"></div>
    <div class="menu-who"><span class="avatar" style="--hue:${hueFor(S.user.profileId)}">${esc(initials(S.user.name))}</span><div><strong>${esc(S.user.name)}</strong><span class="muted sm">${isDemo() ? 'Demo mode' : 'Signed in'}</span></div></div>
    ${pushLine}
    ${!isStandalone() ? `<button class="menu-item" data-act="${S.installEvt ? 'install' : 'iosInstall'}">⤓ Add to Home Screen</button>` : ''}
    <button class="menu-item" data-act="settings">🂠 Table &amp; cards<small>Felt color, card backs, sound, hand layout</small></button>
    <button class="menu-item" data-act="stats">📈 Your stats</button>
    <button class="menu-item" data-act="historyMenu">🏆 History<small>Head-to-head records against the people you play</small></button>
    <button class="menu-item" data-act="getLatest">🔄 Get the latest version<small>Reloads the app with the newest update${S.appVersion ? ` · you have version ${esc(S.appVersion)}` : ''}</small></button>
    <button class="menu-item" data-act="changePin">🔑 Change my PIN</button>
    <button class="menu-item" data-act="signOut">⇄ Switch player</button>
    ${isDemo() ? '<button class="menu-item danger" data-act="resetDemo">Reset demo data</button>' : ''}
    <button class="btn ghost wide" data-act="closeSheet">Close</button>`;
}

function scoresSheet() {
  const g = S.game;
  const rows = [0, 1, 2, 3].map((r) => {
    const res = g.results.find((x) => x.round === r);
    const best = res ? Math.max(...res.rows.map((x) => x.total)) : null;
    return `<tr class="${r === g.round && g.status !== 'over' ? 'current' : ''}"><td>Round ${r + 1} <small>needed ${g.mins[r]}</small></td>${g.teams.map((_, ti) => `<td class="${res && res.rows[ti].total === best ? 'lead' : ''}">${res ? res.rows[ti].total.toLocaleString() : '—'}</td>`).join('')}</tr>`;
  }).join('');
  const canDelete = g.createdBy === S.user.uid;
  return `
    <div class="sheet-grab"></div>
    <h2>Scores</h2>
    <div class="table-wrap"><table class="score summary">
      <thead><tr><th></th>${teamHeads(g)}</tr></thead>
      <tbody>${rows}<tr class="sum total"><td>Total</td>${g.totals.map((t) => `<td>${t.toLocaleString()}</td>`).join('')}</tr></tbody>
    </table></div>
    ${g.results.length ? `<div class="details-list">${roundDetails(g)}</div>` : ''}
    <p class="muted sm">Clean book 500 · Dirty book 300 · Going out 100 · Perfect grab 100</p>
    ${rematchButton(g)}
    ${canDelete ? '<button class="btn ghost danger wide" data-act="deleteGame">Delete this game</button>' : ''}
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function settingsSheet(sh = {}) {
  const st = S.settings;
  const gid = currentGameId();
  const scope = gid ? sh.scope || 'game' : 'all';
  const cur = scope === 'game' ? themeFor(gid) : { felt: st.felt, back: st.back };
  const hasOverride = gid && st.perGame && st.perGame[gid] && (st.perGame[gid].felt || st.perGame[gid].back);
  const sw = (list, active, act, kind) => list.map((x) => `
    <button class="swatch ${kind}-${x.id} ${active === x.id ? 'on' : ''}" data-act="${act}" data-v="${x.id}" aria-pressed="${active === x.id}">
      <span class="swatch-art">${kind === 'back' ? `<span class="pc back mini-back" data-back-preview="${x.id}"><span class="back-art"></span></span>` : ''}</span>
      <span class="swatch-name">${x.name}</span>
    </button>`).join('');
  return `
    <div class="sheet-grab"></div>
    <h2>Table &amp; cards</h2>
    ${gid ? `
    <div class="seg scope-seg" role="radiogroup" aria-label="Apply to">
      <button class="${scope === 'game' ? 'on' : ''}" data-act="setScope" data-v="game" role="radio" aria-checked="${scope === 'game'}">This game</button>
      <button class="${scope === 'all' ? 'on' : ''}" data-act="setScope" data-v="all" role="radio" aria-checked="${scope === 'all'}">All games</button>
    </div>` : ''}
    <h3 class="sheet-sub">Felt</h3>
    <div class="swatches">${sw(FELTS, cur.felt, 'setFelt', 'felt')}</div>
    <h3 class="sheet-sub">Card backs</h3>
    <div class="swatches">${sw(BACKS, cur.back, 'setBack', 'back')}</div>
    ${scope === 'game' && hasOverride ? '<button class="link" data-act="resetGameTheme">Use my usual table for this game</button>' : ''}
    <h3 class="sheet-sub">Your hand</h3>
    <div class="seg" role="radiogroup">
      <button class="${st.layout === 'fan' ? 'on' : ''}" data-act="setLayout" data-v="fan" role="radio" aria-checked="${st.layout === 'fan'}">Fanned</button>
      <button class="${st.layout === 'grid' ? 'on' : ''}" data-act="setLayout" data-v="grid" role="radio" aria-checked="${st.layout === 'grid'}">Grid</button>
    </div>
    <button class="menu-item toggle" data-act="toggleSound" role="switch" aria-checked="${st.sound}">
      <span>Sound effects</span><span class="switch ${st.sound ? 'on' : ''}"><i></i></span>
    </button>
    <p class="muted sm">Saved on this device. Tip: double-tap a card to select every card of that rank.</p>
    ${S.isAdmin ? devSection() : ''}
    <button class="btn wide" data-act="closeSheet">Done</button>`;
}

// ---------------------------------------------------------------------------
// Developer tools (only for accounts the server lists as admins)
// ---------------------------------------------------------------------------
function devSection() {
  return `
    <h3 class="sheet-sub">Developer</h3>
    <button class="menu-item" data-act="devTools">🛠 Developer tools<small>Only on your account. Card peeking, game inspector, practice tools</small></button>`;
}

const DEV_SHEETS = new Set(['devTools', 'devInfo', 'devGames', 'devGame', 'devPlayers', 'peek']);
const DEV_RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2', 'JK'];

// Stop live listeners that belong to a developer sheet once it's closed.
function devCleanup() {
  const t = S.sheet && S.sheet.type;
  if (S.devSubs && S.devSubs.type !== t) { S.devSubs.list.forEach((f) => f && f()); S.devSubs = null; }
}
function devSub(type, ...unsubs) {
  if (!S.devSubs || S.devSubs.type !== type) { devCleanup(); S.devSubs = { type, list: [] }; }
  S.devSubs.list.push(...unsubs);
}

const devToggle = (act, on, label, sub) => `
  <button class="menu-item toggle" data-act="${act}" role="switch" aria-checked="${on}">
    <span>${label}<small>${sub}</small></span><span class="switch ${on ? 'on' : ''}"><i></i></span>
  </button>`;

function devToolsSheet() {
  const g = S.game && currentGameId() ? S.game : null;
  const practice = g && g.practice;
  const st = S.settings;
  return `
    <div class="sheet-grab"></div>
    <h2>Developer tools</h2>
    <p class="muted sm">Only your account sees these. The server checks it, so no one else can turn them on.</p>
    <h3 class="sheet-sub">While playing</h3>
    ${devToggle('toggleDevPeek', !!st.devPeek, 'Show players’ cards', 'Tap a player’s name in a game to see their hand and foot.')}
    ${devToggle('toggleDevPile', !!st.devPile, 'Show the next draw', 'Puts the next two cards of the draw pile under it on the table.')}
    ${devToggle('toggleDevLog', !!st.devLog, 'Longer game log', 'Shows every recent move in the game, not just the last turn.')}
    ${g ? '<button class="menu-item" data-act="devInfo">🔎 This game<small>ID, draw pile order, every hand, raw data</small></button>' : ''}
    <h3 class="sheet-sub">Auto play</h3>
    <p class="muted sm">Tap Auto next to the draw pile in a game. On each of your turns it plans the whole turn using every hand and the real draw order, waits for your OK, then plays it at a human pace.</p>
    <div class="seg seg4" role="radiogroup" aria-label="Auto accuracy">${Object.entries(LEVELS).map(([k, v]) => `<button class="${(st.devAutoLevel || 'high') === k ? 'on' : ''}" data-act="setAutoLevel" data-v="${k}" role="radio" aria-checked="${(st.devAutoLevel || 'high') === k}">${v.label}</button>`).join('')}</div>
    <p class="muted sm">${esc({ low: 'About as good as Rook. Plenty of ordinary choices.', medium: 'Usually smart, with the odd slip.', mediumHigh: 'Strong. Wins most games, but not every move is the best one.', high: 'The best move every time.' }[st.devAutoLevel || 'high'])}</p>
    ${practice ? `
    <h3 class="sheet-sub">Practice game</h3>
    ${devToggle('toggleBotPause', !!S.devBotPaused, 'Pause Rook', 'Rook waits until you turn this off.')}
    <div class="dev-label">Give me a card</div>
    <div class="dev-ranks">${DEV_RANKS.map((r) => `<button class="dev-chip" data-act="devGive" data-v="${r}">${r === 'JK' ? 'Joker' : r}</button>`).join('')}</div>
    <div class="dev-label">Put on top of the draw pile</div>
    <div class="dev-ranks">${DEV_RANKS.map((r) => `<button class="dev-chip" data-act="devStack" data-v="${r}">${r === 'JK' ? 'Joker' : r}</button>`).join('')}</div>
    <button class="menu-item" data-act="devToFoot">🦶 Jump to my foot<small>Picks up your foot now, keeping your melds</small></button>
    <button class="menu-item" data-act="devEndRound">⏭ End this round now<small>Scores the round as it stands, no one goes out</small></button>` : ''}
    <h3 class="sheet-sub">Everyone</h3>
    <button class="menu-item" data-act="devGames">🗂 All games<small>Every online game, live: who’s playing, scores, cards</small></button>
    <button class="menu-item" data-act="devPlayers">👥 Players<small>Every profile, when it was made, games played</small></button>
    <h3 class="sheet-sub">This device</h3>
    <button class="menu-item" data-act="devCopyReport">📋 Copy debug report<small>App version, device, sign-in state</small></button>
    <button class="menu-item" data-act="devRefresh">🔄 Load the newest version<small>Clears this device’s saved app files and reloads</small></button>
    <p class="muted sm">App version: ${esc(S.devVersion || '…')}</p>
    <button class="btn wide" data-act="closeSheet">Done</button>`;
}

function peekSheet(sh) {
  const g = S.game;
  if (!g) return '<div class="sheet-grab"></div><p>No game open.</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const name = nameOf(g, sh.seat);
  const p = S.peek;
  const row = (cards) => `<div class="peek-cards">${E.sortCards([...cards]).map((c) => cardHTML(c, { data: false, small: true, fid: false })).join('')}</div>`;
  let body;
  if (!p || p.loading) body = '<p class="muted">Loading…</p>';
  else if (p.error) body = `<p class="muted">Can’t read this hand (${esc(p.error.code || p.error.message || 'error')}).</p>`;
  else if (!p.hand) body = '<p class="muted">No cards dealt yet.</p>';
  else {
    const h = p.hand;
    body = `
      <h3 class="sheet-sub">${h.inFoot ? 'Foot (playing)' : 'Hand'} · ${h.hand.length}</h3>${row(h.hand)}
      ${h.inFoot ? '' : `<h3 class="sheet-sub">Foot · ${(h.foot || []).length}</h3>${row(h.foot || [])}`}`;
  }
  return `
    <div class="sheet-grab"></div>
    <h2>${esc(firstName(name))}’s cards</h2>
    ${body}
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function handsHTML(g, hands) {
  return g.players.map((uid, s) => {
    const h = hands[uid];
    const name = esc(firstName(nameOf(g, s)));
    if (h === undefined) return `<div class="dev-hand"><strong>${name}</strong><p class="muted sm">Loading…</p></div>`;
    if (!h) return `<div class="dev-hand"><strong>${name}</strong><p class="muted sm">No cards.</p></div>`;
    const row = (cards) => `<div class="peek-cards">${E.sortCards([...cards]).map((c) => cardHTML(c, { data: false, mini: true, fid: false })).join('')}</div>`;
    return `<div class="dev-hand"><strong>${name}</strong> <span class="muted sm">${h.inFoot ? 'in foot' : 'in hand'} · ${h.hand.length}${h.inFoot ? '' : ` + foot ${(h.foot || []).length}`}</span>${row(h.hand)}${h.inFoot ? '' : `<div class="muted sm">Foot</div>${row(h.foot || [])}`}</div>`;
  }).join('');
}

function gameFacts(g) {
  const updated = g.updatedAt ? new Date(g.updatedAt).toLocaleString() : '?';
  return `
    <table class="dev-table">
      <tr><th>Game ID</th><td><code>${esc(g.id)}</code></td></tr>
      <tr><th>Status</th><td>${esc(g.status)} · round ${(g.round || 0) + 1} of ${g.mins ? g.mins.length : 4}${g.phase && g.status === 'playing' ? ` · ${esc(g.phase)}` : ''}</td></tr>
      <tr><th>Turn</th><td>${g.status === 'playing' ? `${esc(firstName(nameOf(g, g.turn)))} (seat ${g.turn})` : '—'}</td></tr>
      <tr><th>Scores</th><td>${g.teams.map((_, ti) => `${esc(teamNameFor(g, ti))}: ${(g.totals && g.totals[ti]) || 0}`).join('<br>')}</td></tr>
      <tr><th>Draw pile</th><td>${g.stockCount ?? '?'} cards · discard pile ${(g.pile || []).length}</td></tr>
      <tr><th>Moves saved</th><td>${g.seq ?? '?'} · last ${esc(updated)}</td></tr>
    </table>`;
}

function devInfoSheet(sh) {
  const g = sh.gid ? (sh.game || null) : S.game;
  if (!g) return '<div class="sheet-grab"></div><p class="muted">Loading…</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const next = (sh.stock || []).slice(-10).reverse();
  const log = (g.log || []).slice().reverse();
  const back = sh.gid ? '<button class="btn ghost wide" data-act="devGames">Back to all games</button>' : '<button class="btn ghost wide" data-act="devTools">Back to developer tools</button>';
  const mySeatHere = S.user ? g.players.indexOf(S.user.uid) : -1;
  return `
    <div class="sheet-grab"></div>
    <h2>${esc(g.name || 'Game')} <span class="muted sm">${g.players.map((_, s) => esc(firstName(nameOf(g, s)))).join(', ')}</span></h2>
    ${gameFacts(g)}
    ${sh.gid && mySeatHere >= 0 ? `<button class="menu-item" data-act="openGame" data-id="${esc(g.id)}">Open this game</button>` : ''}
    <h3 class="sheet-sub">Everyone’s cards</h3>
    ${handsHTML(g, sh.hands || {})}
    <h3 class="sheet-sub">Next off the draw pile</h3>
    ${sh.stock == null ? '<p class="muted">Loading…</p>' : next.length ? `<div class="peek-cards">${next.map((c) => cardHTML(c, { data: false, mini: true, fid: false })).join('')}</div>` : '<p class="muted">Empty.</p>'}
    <h3 class="sheet-sub">Recent moves</h3>
    <ol class="dev-log">${log.map((l) => `<li><strong>${l.s == null ? 'Table' : esc(firstName(nameOf(g, l.s)))}</strong> ${esc(l.t)}</li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ol>
    <button class="menu-item" data-act="devCopy">📋 Copy game data<small>The game as JSON, for debugging</small></button>
    ${back}
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function devGamesSheet(sh) {
  const list = sh.games;
  let body;
  if (list === undefined) body = '<p class="muted">Loading…</p>';
  else if (list === null) body = '<p class="muted">Can’t list games. Check that the security rules with developer access are published.</p>';
  else {
    const order = { playing: 0, spinning: 1, roundEnd: 2, over: 3, ended: 4 };
    const rows = [...list].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || (b.updatedAt || 0) - (a.updatedAt || 0));
    body = rows.map((g) => `
      <button class="menu-item dev-game" data-act="devGame" data-id="${esc(g.id)}">
        <span>${g.players.map((_, s) => esc(firstName(nameOf(g, s)))).join(', ')}</span>
        <small>${esc(g.status)} · round ${(g.round || 0) + 1} · ${(g.totals || []).join(' – ') || '0'} · ${g.updatedAt ? esc(new Date(g.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : ''}</small>
      </button>`).join('') || '<p class="muted">No games yet.</p>';
  }
  return `
    <div class="sheet-grab"></div>
    <h2>All games${list ? ` <span class="count">${list.length}</span>` : ''}</h2>
    ${body}
    <button class="btn ghost wide" data-act="devTools">Back to developer tools</button>
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function devPlayersSheet(sh) {
  const games = sh.games || [];
  const rows = (S.profiles || []).map((p) => {
    const n = games.filter((g) => g.players.includes(p.uid)).length;
    const live = games.filter((g) => g.players.includes(p.uid) && (g.status === 'playing' || g.status === 'spinning')).length;
    return `<tr><td><strong>${esc(p.name)}</strong><br><code>${esc(p.id)}</code></td><td>${p.createdAt ? esc(new Date(p.createdAt).toLocaleDateString()) : '—'}</td><td>${n}${live ? ` (${live} live)` : ''}</td></tr>`;
  }).join('');
  return `
    <div class="sheet-grab"></div>
    <h2>Players <span class="count">${(S.profiles || []).length}</span></h2>
    <table class="dev-table dev-players"><tr><th>Name</th><th>Joined</th><th>Games</th></tr>${rows}</table>
    <button class="btn ghost wide" data-act="devTools">Back to developer tools</button>
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

// Watch every hand (and the draw pile) of a game for the inspector.
function devWatchGameDetail(sh, g) {
  const be = B(g.id);
  sh.hands = sh.hands || {};
  const unsubs = g.players.map((uid) => be.watchHand(g.id, uid, (h) => { sh.hands[uid] = h; if (S.sheet === sh) render(); }));
  devSub(sh.type, ...unsubs);
  be.peekStock(g.id).then((st) => { sh.stock = st; if (S.sheet === sh) render(); }).catch(() => { sh.stock = []; if (S.sheet === sh) render(); });
}

function rowMenuSheet(sh) {
  const g = S.games.find((x) => x.id === sh.gid);
  if (!g) return '<div class="sheet-grab"></div><p>That game is gone.</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const live = g.status !== 'over' && g.status !== 'ended';
  const mine = g.createdBy === (S.user && S.user.uid) || g.practice;
  return `
    <div class="sheet-grab"></div>
    <h2>${esc(gameTitle(g))}</h2>
    <button class="menu-item" data-act="openGame" data-id="${esc(g.id)}">▶︎ Open game</button>
    ${live ? `<button class="menu-item danger" data-act="endGame" data-id="${esc(g.id)}">⏹ End this game<small>Ends it for everyone. It won’t count in anyone’s history.</small></button>` : ''}
    ${mine ? `<button class="menu-item danger" data-act="deleteGame" data-id="${esc(g.id)}">🗑 Delete game<small>Removes it completely, including from history.</small></button>` : ''}
    <button class="btn wide" data-act="closeSheet">Cancel</button>`;
}

function gameMenuSheet() {
  return `
    <div class="sheet-grab"></div>
    <h2>Table options</h2>
    <button class="menu-item" data-act="tableTheme">🎨 Table &amp; cards<small>Felt and card backs for this game or all games, hand layout, sound</small></button>
    <button class="menu-item" data-act="rules">📖 House rules</button>
    ${S.game && S.game.status !== 'over' && S.game.status !== 'ended' ? `<button class="menu-item danger" data-act="endGame" data-id="${esc(S.game.id)}">⏹ End this game<small>Ends it for everyone. It won’t count in anyone’s history.</small></button>` : ''}
    <button class="menu-item toggle" data-act="toggleSound" role="switch" aria-checked="${S.settings.sound}">
      <span>🔊 Sound effects</span><span class="switch ${S.settings.sound ? 'on' : ''}"><i></i></span>
    </button>
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function statsSheet() {
  const finished = S.games.filter((g) => g.status === 'over' && !g.practice && g.winners);
  const rec = record();
  let best = null, total = 0, grabs = 0, books = 0, outs = 0, rounds = 0;
  for (const g of finished) {
    const me = mySeat(g);
    const ti = E.teamIndexOf(g, me);
    total += g.totals[ti];
    for (const res of g.results) {
      const row = res.rows[ti];
      rounds++;
      if (!best || row.total > best.total) best = { total: row.total, round: res.round };
      grabs += Math.round((row.spin || 0) / 100);
      books += (row.clean || 0) + (row.dirty || 0);
      if (res.out === me) outs++;
    }
  }
  const avg = finished.length ? Math.round(total / finished.length) : 0;
  const practice = S.games.filter((g) => g.practice && g.status === 'over');
  const pw = practice.filter((g) => (g.winners || []).includes(E.teamIndexOf(g, mySeat(g)))).length;
  const tile = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  return `
    <div class="sheet-grab"></div>
    <h2>Your stats</h2>
    ${finished.length ? `
    <div class="stats">
      ${tile(`${rec.w}–${rec.l}${rec.t ? `–${rec.t}` : ''}`, 'Wins–losses')}
      ${tile(finished.length ? `${Math.round((rec.w / finished.length) * 100)}%` : '—', 'Win rate')}
      ${tile(avg.toLocaleString(), 'Average final score')}
      ${tile(best ? best.total.toLocaleString() : '—', 'Best round')}
      ${tile(books, 'Books made')}
      ${tile(outs, 'Times you went out')}
      ${tile(grabs, 'Perfect grabs')}
      ${tile(rounds, 'Rounds played')}
    </div>` : '<p class="muted">Finish a game against your friends to start your stats.</p>'}
    ${practice.length ? `<p class="muted sm">Practice vs computer: ${pw} won of ${practice.length} (not counted above).</p>` : ''}
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

// Running score by round, one line per side.
function scoreChart(g) {
  if (!g.results.length) return '';
  const series = g.teams.map((_, ti) => {
    let run = 0;
    return [0, ...g.results.map((r) => (run += r.rows[ti].total))];
  });
  const all = series.flat();
  const lo = Math.min(0, ...all), hi = Math.max(...all, 1);
  const W = 300, H = 120, P = 18;
  const x = (i) => P + (i * (W - P * 2)) / Math.max(1, g.results.length);
  const y = (v) => H - P - ((v - lo) / (hi - lo || 1)) * (H - P * 2);
  const lines = series.map((pts, ti) => {
    const d = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const dots = pts.slice(1).map((v, i) => `<circle cx="${x(i + 1).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.2"/>`).join('');
    return `<g class="series" style="--c:${SEAT_COLORS[ti % 4]}"><path d="${d}"/>${dots}</g>`;
  }).join('');
  const labels = g.results.map((r, i) => `<text x="${x(i + 1).toFixed(1)}" y="${H - 3}">R${r.round + 1}</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Running score by round">
    <line class="axis" x1="${P}" x2="${W - P}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>${lines}${labels}</svg>`;
}

function rulesSheet() {
  return `
    <div class="sheet-grab"></div>
    <h2>House rules</h2>
    <div class="rules-sheet">${rulesList()}</div>
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function meldSheet(sh) {
  const g = S.game;
  const ti = sh.team;
  const m = sh.staged ? g.turnState.staged.find((x) => x.id === sh.id) : g.teams[ti] && g.teams[ti].melds.find((x) => x.id === sh.id);
  if (!m) return '<div class="sheet-grab"></div><p>That meld is gone.</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const wilds = m.cards.filter(E.isWild).length;
  // Quick add: your natural cards of this rank, if this meld is yours to add to right now.
  const me = mySeat(g);
  const myTi = E.teamIndexOf(g, me);
  const myPlay = g.status === 'playing' && g.turn === me && g.phase === 'play';
  const mineNow = myPlay && (sh.staged || (ti === myTi && g.teams[myTi].down));
  const matches = mineNow && S.hand ? S.hand.hand.filter((c) => !E.isWild(c) && E.rank(c) === m.r) : [];
  return `
    <div class="sheet-grab"></div>
    <h2>${E.rankName(m.r)} <span class="muted">· ${m.cards.length} cards</span></h2>
    <p class="muted">${E.isBook(m) ? `${E.isClean(m) ? 'Clean' : 'Dirty'} book.` : `${7 - m.cards.length} more to make a book.`} ${wilds} wild${wilds === 1 ? '' : 's'}${(() => { const room = m.cards.length - wilds - 1 - wilds; return room > 0 ? ` (room for ${room} more)` : ' (no room for more)'; })()} · ${E.meldPoints(m.cards)} pts</p>
    <div class="meld-cards">${m.cards.map((c) => cardHTML(c, { data: false, small: true })).join('')}</div>
    ${matches.length ? `<button class="btn primary wide" data-act="quickAdd" data-id="${m.id}">Add your ${matches.length} ${matches.length === 1 ? E.rankName(m.r).replace(/s$/, '') : E.rankName(m.r)}</button>` : ''}
    <button class="btn wide" data-act="closeSheet">Close</button>`;
}

function iosSheet() {
  return `
    <div class="sheet-grab"></div>
    <h2>Add to Home Screen</h2>
    <ol class="steps">
      <li>Open this page in <b>Safari</b>.</li>
      <li>Tap the <b>Share</b> button <span class="ios-share" aria-hidden="true">⬆︎</span> at the bottom of the screen.</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
      <li>Open Hand &amp; Foot from your home screen, then turn on turn alerts from the menu.</li>
    </ol>
    <p class="muted sm">On Android, use the browser menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>.</p>
    <button class="btn primary wide" data-act="closeSheet">Got it</button>`;
}

// The team's unfinished meld of a rank that the current player could add to, if any.
function openMeldFor(g, r, pickup) {
  if (!g || !r) return null;
  const me = mySeat(g);
  if (me < 0) return null;
  const t = g.teams[E.teamIndexOf(g, me)];
  if (pickup && !t.down) return null; // a pickup before going down always starts its own meld
  const pool = t.down ? t.melds : (g.turnState?.staged || []);
  return E.openMeldOf(pool, r);
}

async function doPickup(g, naturals, target) {
  const n = Math.min(7, g.pile.length);
  const ok = await act(target != null ? { type: 'pickup', naturals, target } : { type: 'pickup', naturals });
  if (ok) { S.sel.clear(); toast(`Picked up ${n} cards`, 'good'); }
  return ok;
}

function pickupConfirmSheet(sh) {
  const g = S.game;
  const top = g && g.pile[g.pile.length - 1];
  if (!g || !top) return '<div class="sheet-grab"></div><p class="muted">The pile is empty.</p><button class="btn wide" data-act="closeSheet">Close</button>';
  const taken = g.pile.slice(-E.PICKUP_COUNT).reverse();
  const rn = E.rankName(E.rank(top));
  const me = mySeat(g);
  const team = g.teams[E.teamIndexOf(g, me)];
  const open = team.down ? E.openMeldOf(team.melds, E.rank(top)) : null;
  const where = open ? `go on your ${rn}` : 'start a new meld';
  const downNote = team.down ? '' : `<p class="muted sm">Your team isn’t down yet, so you’ll need ${E.minFor(g)} points in melds this turn. If you can’t make it, you can put the pile back.</p>`;
  return `
    <div class="sheet-grab"></div>
    <h2>Pick up the pile?</h2>
    <p class="muted">You’ll take ${taken.length === 1 ? 'the top card' : `the top ${taken.length} cards`}. The ${esc(E.face(top))} and your two ${esc(rn)} (${esc(sh.pair.map(E.face).join(' '))}) ${where}${taken.length > 1 ? `, and the other ${taken.length - 1} go into your hand` : ''}.</p>
    <div class="peek-cards">${taken.map((c) => cardHTML(c, { data: false, small: true, fid: false })).join('')}</div>
    ${downNote}
    <button class="btn primary wide" data-act="pickupGo">Pick up ${taken.length} ${taken.length === 1 ? 'card' : 'cards'}</button>
    <button class="btn ghost wide" data-act="drawInstead">Draw 2 instead</button>
    <button class="btn ghost wide" data-act="closeSheet">Cancel</button>`;
}

function sameRankSheet(sh) {
  const rn = E.rankName(sh.r);
  const what = sh.kind === 'pickup' ? 'The pile’s top card and your two' : `These ${sh.cards.length === 1 ? 'card' : 'cards'}`;
  return `
    <div class="sheet-grab"></div>
    <h2>You already have ${esc(rn)} going</h2>
    <p class="muted">Your team’s ${esc(rn)} meld has ${sh.n} of 7. ${esc(what)} can go on it, or start a separate ${esc(rn)} meld.</p>
    <button class="btn primary wide" data-act="sameRankJoin">Add to the ${esc(rn)} meld</button>
    <button class="btn ghost wide" data-act="sameRankSeparate">Start a separate meld</button>
    <button class="btn ghost wide" data-act="closeSheet">Cancel</button>`;
}

// What the test notification found, one line per kind of device.
function pushTestSheet(sh) {
  const r = sh.result;
  const line = (label, x, none) => {
    if (!x) return '';
    if (x.error) return `<li><strong>${label}:</strong> ${esc(x.error)}</li>`;
    if (!x.devices) return none ? `<li><strong>${label}:</strong> ${esc(none)}</li>` : '';
    if (x.sent && !x.failed) return `<li><strong>${label}:</strong> sent to ${x.sent} ${x.sent === 1 ? 'device' : 'devices'}. It should arrive within a few seconds.</li>`;
    const why = (x.help && x.help.length ? x.help : x.errors || []).filter(Boolean);
    return `<li><strong>${label}:</strong> ${x.sent ? `sent to ${x.sent}, ` : ''}${x.failed} didn’t go through${why.length ? `: ${esc([...new Set(why)].map((w) => w.replace(/\.$/, '')).join('; '))}` : ''}.</li>`;
  };
  let body;
  if (!r) body = '<p class="muted">Sending…</p>';
  else if (r.failed && typeof r.failed === 'string') body = `<p class="muted">${esc(r.failed)}</p>`;
  else {
    body = `<ul class="push-test">${line('This browser', r.web, 'not registered. Turn alerts off and on again here.')}${line('iPhone app', r.ios, '')}</ul>
      <p class="muted sm">If nothing arrives, check your phone’s Settings → Notifications → Hand & Foot, and that Focus or Do Not Disturb isn’t on.</p>`;
  }
  return `
    <div class="sheet-grab"></div>
    <h2>Test notification</h2>
    ${body}
    <button class="btn wide" data-act="closeSheet">Done</button>`;
}

function confirmSheet(sh) {
  return `
    <div class="sheet-grab"></div>
    <h2>${esc(sh.title)}</h2>
    <p class="muted">${esc(sh.body)}</p>
    <button class="btn primary ${sh.danger ? 'danger-fill' : ''} wide" data-act="confirmYes">${esc(sh.yes)}</button>
    <button class="btn ghost wide" data-act="closeSheet">Cancel</button>`;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
async function act(action, { quiet = false } = {}) {
  if (S.busy) return false;
  S.busy = true;
  document.body.classList.add('busy');
  try {
    await B(S.game.id).act(S.game.id, action);
    return true;
  } catch (e) {
    if (!quiet) { toast(friendly(e), 'error'); sfx.error(); }
    if (navigator.vibrate) navigator.vibrate(60);
    return false;
  } finally {
    S.busy = false;
    document.body.classList.remove('busy');
  }
}

async function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const a = el.dataset.act;
  const id = el.dataset.id;
  const g = S.game;
  switch (a) {
    // --- navigation
    case 'goHome': S.spin = null; go('#/'); break;
    case 'goNew': go('#/new'); break;
    case 'openGame': go(`#/g/${id}`); break;
    case 'menu': S.sheet = { type: 'menu' }; render(); break;
    case 'closeSheet':
      if (S.sheet && S.sheet.type === 'autoPlan') { S.devAutoSkip = S.game && S.game.id; S.devAutoPlan = null; }
      S.sheet = null; render(); if (S.isAdmin) devAutoSoon(400); break;
    case 'scores': S.sheet = { type: 'scores' }; render(); break;
    case 'iosInstall': S.sheet = { type: 'ios' }; render(); break;
    case 'dismissInstall': localStorage.setItem('hf-install-dismissed', '1'); render(); break;
    case 'install':
      if (S.installEvt) { S.installEvt.prompt(); await S.installEvt.userChoice.catch(() => {}); S.installEvt = null; S.sheet = null; render(); }
      break;

    // --- profiles
    case 'pickProfile': S.sheet = { type: 'pin', mode: 'signin', profileId: id, pin: '' }; render(); break;
    case 'newPlayer': S.sheet = { type: 'pin', mode: 'create', step: 'name', name: '', pin: '' }; render(); focusSoon('#newName'); break;
    case 'nameNext': nameNext(); break;
    case 'pinKey': pinKey(el.dataset.k); break;
    case 'changePin': S.sheet = { type: 'pin', mode: 'change', step: 'old', pin: '' }; render(); break;
    case 'signOut': S.sheet = null; closeGame(); await S.backend.signOut(); location.hash = '#/'; break;
    case 'resetDemo':
      S.sheet = { type: 'confirm', title: 'Reset demo data?', body: 'This deletes every demo player and game on this device.', yes: 'Reset', danger: true, then: 'resetDemo' };
      render(); break;
    case 'testPush': {
      S.sheet = { type: 'pushTest', result: null };
      render();
      const sh = S.sheet;
      try { sh.result = await S.backend.push.test(); } catch (err) { sh.result = { failed: friendly(err) }; }
      if (S.sheet === sh) render();
      break;
    }
    case 'disablePush':
      try { S.pushStatus = await S.backend.push.disable(); toast('Turn alerts are off on this device'); } catch (err) { toast(friendly(err), 'error'); }
      S.sheet = null; refreshPush(); break;
    case 'enablePush':
      try { S.pushStatus = await S.backend.push.enable(); toast('Turn alerts are on', 'good'); } catch (err) { toast(friendly(err), 'error'); }
      S.sheet = null; refreshPush(); break;

    // --- new game
    case 'ngSize': S.newGame.size = Number(el.dataset.v); S.newGame.picks = S.newGame.picks.slice(0, S.newGame.size - 1); S.newGame.partner = null; render(); break;
    case 'ngMode': S.newGame.mode = el.dataset.v; render(); break;
    case 'pickPlayer': {
      const ng = S.newGame;
      if (ng.picks.includes(id)) { ng.picks = ng.picks.filter((x) => x !== id); if (ng.partner === id) ng.partner = null; }
      else if (ng.picks.length < ng.size - 1) ng.picks.push(id);
      else if (ng.size === 2) ng.picks = [id];
      else toast(`You’ve already picked ${ng.size - 1} players.`);
      render(); break;
    }
    case 'pickPartner': S.newGame.partner = id; render(); break;
    case 'createGame': createGame(); break;

    // --- game
    case 'card': {
      const c = el.dataset.card;
      const now = Date.now();
      const dbl = S.lastTap && S.lastTap.c === c && now - S.lastTap.t < 380;
      S.lastTap = { c, t: now };
      if (dbl && !E.isWild(c) && S.hand) {
        // Double-tap: select every natural card of this rank.
        S.hand.hand.filter((x) => !E.isWild(x) && E.rank(x) === E.rank(c)).forEach((x) => S.sel.add(x));
        S.lastTap = null;
      } else if (S.sel.has(c)) S.sel.delete(c); else S.sel.add(c);
      sfx.select();
      S.fresh = new Set();
      render(); break;
    }
    case 'clearSel': S.sel.clear(); render(); break;
    case 'draw': if (await act({ type: 'draw' })) S.sel.clear(); render(); break;
    case 'pile':
    case 'pickup': {
      const me = mySeat(g);
      const top = g.pile[g.pile.length - 1];
      if (!(g.status === 'playing' && g.turn === me && g.phase === 'draw')) {
        if (a === 'pile' && top) toast(`Top of the pile: ${E.face(top)} · ${g.pile.length} cards`);
        break;
      }
      if (!top) { toast('The pile is empty. Tap the draw pile to draw 2.'); break; }
      const pair = pickupPair(g, top);
      if (!pair) {
        toast(E.isWild(top) || E.isThree(top)
          ? `The pile is frozen: you can’t pick it up with a ${E.isThree(top) ? '3' : 'wild card'} on top. Tap the draw pile to draw 2.`
          : `To pick up the pile you need two natural ${E.rankName(E.rank(top))} in your hand. Tap the draw pile to draw 2.`, 'error');
        break;
      }
      S.sheet = { type: 'pickupConfirm', pair };
      render(); break;
    }
    case 'pickupGo': {
      const sh = S.sheet;
      const top = g && g.pile[g.pile.length - 1];
      if (!sh || sh.type !== 'pickupConfirm' || !top) { S.sheet = null; render(); break; }
      S.sheet = null;
      const open = openMeldFor(g, E.rank(top), true);
      if (open) { S.sheet = { type: 'sameRank', kind: 'pickup', r: E.rank(top), meldId: open.id, n: open.cards.length, cards: sh.pair }; render(); break; }
      await doPickup(g, sh.pair, null);
      render(); break;
    }
    case 'drawInstead': S.sheet = null; render(); await (async () => { if (await act({ type: 'draw' })) S.sel.clear(); })(); render(); break;
    case 'newMeld': {
      const sel = [...S.sel];
      const nat = sel.filter((c) => !E.isWild(c));
      const r = nat.length && nat.every((c) => E.rank(c) === E.rank(nat[0])) ? E.rank(nat[0]) : null;
      const open = r && openMeldFor(S.game, r, false);
      if (open) { S.sheet = { type: 'sameRank', kind: 'meld', r, meldId: open.id, n: open.cards.length, cards: sel }; render(); break; }
      if (await act({ type: 'meld', cards: sel })) S.sel.clear();
      render(); break;
    }
    case 'sameRankJoin':
    case 'sameRankSeparate': {
      const sh = S.sheet;
      S.sheet = null;
      if (!sh || sh.type !== 'sameRank') { render(); break; }
      const target = a === 'sameRankJoin' ? sh.meldId : null;
      if (sh.kind === 'pickup') await doPickup(S.game, sh.cards, target);
      else if (await act(target != null ? { type: 'meld', cards: sh.cards, target } : { type: 'meld', cards: sh.cards })) S.sel.clear();
      render(); break;
    }
    case 'meld': onMeldTap(Number(id)); break;
    case 'discard': {
      const c = [...S.sel][0];
      if (await act({ type: 'discard', card: c })) S.sel.clear();
      render(); break;
    }
    case 'practice': startPractice(); break;
    case 'settings': S.sheet = { type: 'settings', scope: 'all' }; render(); break;
    case 'stats': S.sheet = { type: 'stats' }; render(); break;
    case 'setFelt': setTheme('felt', el.dataset.v, S.sheet && S.sheet.scope); render(); break;
    case 'setBack': setTheme('back', el.dataset.v, S.sheet && S.sheet.scope); render(); break;
    case 'setScope': if (S.sheet) S.sheet.scope = el.dataset.v; render(); break;
    case 'resetGameTheme': {
      const gid = currentGameId();
      if (gid && S.settings.perGame) { const pg = { ...S.settings.perGame }; delete pg[gid]; S.settings.perGame = pg; saveSettings(); }
      render(); break;
    }
    case 'history': S.sheet = { type: 'history', key: id }; render(); break;
    case 'historyMenu': {
      const grp = historyGroups()[0];
      S.sheet = grp ? { type: 'history', key: grp.key } : null;
      if (!grp) toast('Finish a game to start your history.');
      render(); break;
    }
    case 'gameMenu': S.sheet = { type: 'gameMenu' }; render(); break;
    case 'tableTheme': S.sheet = { type: 'settings', scope: 'game' }; render(); break;
    case 'setLayout': S.settings.layout = el.dataset.v; saveSettings(); render(); break;
    case 'toggleDevPeek': if (S.isAdmin) { S.settings.devPeek = !S.settings.devPeek; saveSettings(); } render(); break;
    case 'peek': {
      const g = S.game;
      const seat = Number(el.dataset.seatPeek);
      if (!S.isAdmin || !g || Number.isNaN(seat)) break;
      if (S.peek && S.peek.unsub) S.peek.unsub();
      S.sheet = { type: 'peek', seat };
      S.peek = { loading: true };
      const peekObj = S.peek;
      peekObj.unsub = B(g.id).watchHand(g.id, g.players[seat], (hand, err) => {
        if (S.peek !== peekObj) return;
        Object.assign(peekObj, { loading: false, hand, error: err || null });
        if (S.sheet && S.sheet.type === 'peek') render();
      });
      render(); break;
    }
    case 'devTools': {
      if (!S.isAdmin) break;
      S.sheet = { type: 'devTools' };
      if (!S.devVersion) appVersion().then((v) => { S.devVersion = v ? `version ${v}` : 'not cached'; if (S.sheet && S.sheet.type === 'devTools') render(); });
      render(); break;
    }
    case 'toggleDevPile': if (S.isAdmin) { S.settings.devPile = !S.settings.devPile; saveSettings(); devPileWatch(); } render(); break;
    case 'devAuto': {
      if (!S.isAdmin || !g) break;
      if (S.devAutoRun) { S.devAutoRun.stop = true; render(); break; }
      S.devAuto[g.id] = !S.devAuto[g.id];
      S.devAutoSkip = null;
      S.devAutoPlan = null;
      if (S.sheet && S.sheet.type === 'autoPlan') S.sheet = null;
      render();
      if (S.devAuto[g.id]) devAutoSoon(50);
      break;
    }
    case 'autoApprove': if (S.isAdmin) runAutoPlan(); break;
    case 'autoSkip': S.devAutoSkip = S.game && S.game.id; S.devAutoPlan = null; S.sheet = null; render(); break;
    case 'autoDiscard': if (S.devAutoPlan) { S.devAutoPlan.discard = el.dataset.v; render(); } break;
    case 'setAutoLevel': if (S.isAdmin && LEVELS[el.dataset.v]) { S.settings.devAutoLevel = el.dataset.v; saveSettings(); render(); } break;
    case 'toggleDevLog': if (S.isAdmin) { S.settings.devLog = !S.settings.devLog; saveSettings(); } render(); break;
    case 'toggleBotPause': {
      if (!S.isAdmin) break;
      S.devBotPaused = !S.devBotPaused;
      render();
      if (!S.devBotPaused && S.game && S.game.practice) driveBot(S.game.id);
      break;
    }
    case 'devGive': case 'devStack': case 'devToFoot': case 'devEndRound': {
      if (!S.isAdmin || !S.game || !S.game.practice) break;
      const kind = { devGive: 'giveCard', devStack: 'stackTop', devToFoot: 'toFoot', devEndRound: 'endRound' }[a];
      try {
        await S.practice.devEdit(S.game.id, kind, { rank: el.dataset.v });
        const v = el.dataset.v;
        const what = v === 'JK' ? 'a Joker' : `${['A', '8'].includes(v) ? 'an' : 'a'} ${v}`;
        toast({ giveCard: `Added ${what} to your hand`, stackTop: `Next draw: ${what}`, toFoot: 'You’re in your foot', endRound: 'Round ended' }[kind], 'good');
        if (kind === 'endRound' || kind === 'toFoot') S.sheet = null;
        if (kind === 'stackTop') devPileWatch();
      } catch (err) { toast(friendly(err), 'error'); }
      render(); break;
    }
    case 'devInfo': {
      const g = S.game;
      if (!S.isAdmin || !g) break;
      const sh = { type: 'devInfo', stock: null, hands: {} };
      S.sheet = sh;
      render();
      devWatchGameDetail(sh, g);
      break;
    }
    case 'devGames': {
      if (!S.isAdmin) break;
      const sh = { type: 'devGames', games: undefined };
      S.sheet = sh;
      render();
      if (S.backend.adminWatchGames) devSub('devGames', S.backend.adminWatchGames((list) => { sh.games = list; if (S.sheet === sh) render(); }));
      else sh.games = S.remoteGames || [];
      render(); break;
    }
    case 'devGame': {
      if (!S.isAdmin || !id) break;
      const sh = { type: 'devInfo', gid: id, game: null, stock: null, hands: {} };
      S.sheet = sh;
      render();
      let started = false;
      const be = isPracticeId(id) ? S.practice : S.backend;
      const watchFn = be.adminWatchGame ? be.adminWatchGame.bind(be) : be.watchGame.bind(be);
      devSub('devInfo', watchFn(id, (gm) => {
        sh.game = gm;
        if (gm && !started) { started = true; devWatchGameDetail(sh, gm); }
        if (S.sheet === sh) render();
      }));
      break;
    }
    case 'devPlayers': {
      if (!S.isAdmin) break;
      const sh = { type: 'devPlayers', games: [] };
      S.sheet = sh;
      if (S.backend.adminWatchGames) devSub('devPlayers', S.backend.adminWatchGames((list) => { sh.games = list || []; if (S.sheet === sh) render(); }));
      render(); break;
    }
    case 'devCopyReport': {
      if (!S.isAdmin) break;
      const rep = { version: S.devVersion, standalone: isStandalone(), userAgent: navigator.userAgent, user: S.user && { name: S.user.name, uid: S.user.uid }, backend: S.backend.kind || 'firebase', route: location.hash, time: new Date().toString(), screen: `${innerWidth}x${innerHeight}@${devicePixelRatio}` };
      try { await navigator.clipboard.writeText(JSON.stringify(rep, null, 2)); toast('Debug report copied', 'good'); } catch { toast('Couldn’t copy on this device.', 'error'); }
      break;
    }
    case 'devRefresh': if (S.isAdmin) getLatestVersion(); break;
    case 'getLatest': getLatestVersion(); break;
    case 'devCopy': {
      const cg = (S.sheet && S.sheet.gid && S.sheet.game) || S.game;
      if (!S.isAdmin || !cg) break;
      try { await navigator.clipboard.writeText(JSON.stringify(cg, null, 2)); toast('Game data copied', 'good'); } catch { toast('Couldn’t copy on this device.', 'error'); }
      break;
    }
    case 'toggleSound': S.settings.sound = !S.settings.sound; saveSettings(); if (S.settings.sound) sfx.book(); render(); break;
    case 'toggleReact': S.reactOpen = !S.reactOpen; render(); break;
    case 'react': {
      S.reactOpen = false;
      render();
      act({ type: 'react', emoji: el.dataset.e }, { quiet: true });
      break;
    }
    case 'rules': S.sheet = { type: 'rules' }; render(); break;
    case 'toggleFinished': S.showFinished = !S.showFinished; render(); break;
    case 'quickAdd': {
      const m = Number(id);
      const sheetMeld = S.sheet;
      const ti = E.teamIndexOf(g, mySeat(g));
      const pool = sheetMeld && sheetMeld.staged ? g.turnState.staged : g.teams[ti].melds;
      const meld = pool.find((x) => x.id === m);
      const cards = meld ? S.hand.hand.filter((c) => !E.isWild(c) && E.rank(c) === meld.r) : [];
      S.sheet = null;
      if (cards.length && await act({ type: 'meld', cards, target: m })) S.sel.clear();
      render(); break;
    }
    case 'rematch': {
      const old = g;
      el.disabled = true;
      try {
        const newId = await B(old.id).createGame({ players: old.players, names: old.names, mode: old.mode });
        await B(old.id).act(old.id, { type: 'setRematch', id: newId });
        await new Promise((r) => setTimeout(r, 400));
        const winner = (S.game && S.game.rematch) || newId;
        if (winner !== newId) await B(old.id).deleteGame(newId).catch(() => {});
        S.sheet = null;
        go(`#/g/${winner}`);
      } catch (err) {
        toast(friendly(err), 'error');
        el.disabled = false;
      }
      break;
    }
    case 'cancelPickup': if (await act({ type: 'cancelPickup' })) S.sel.clear(); render(); break;
    case 'spin': doSpin(); break;
    case 'closeSpin': S.spin = null; render(); break;
    case 'nextRound': S.dismissedRound[g.id] = g.results.length; await act({ type: 'nextRound' }); render(); break;
    case 'closeResults': S.dismissedRound[g.id] = g.results.length; render(); break;
    case 'showRound': delete S.dismissedRound[g.id]; render(); break;
    case 'demoSwitch': S.spin = null; await S.backend.demoSwitchTo(id); break;
    case 'deleteGame':
      S.sheet = { type: 'confirm', title: 'Delete this game?', body: 'Everyone in the game loses it. This can’t be undone.', yes: 'Delete game', danger: true, then: 'deleteGame', gid: id || (g && g.id) };
      render(); break;
    case 'endGame':
      S.sheet = { type: 'confirm', title: 'End this game?', body: 'It ends for everyone and drops off Your games. It won’t count toward anyone’s record.', yes: 'End game', danger: true, then: 'endGame', gid: id || (g && g.id) };
      render(); break;
    case 'rowMenu': S.sheet = { type: 'rowMenu', gid: id }; render(); break;
    case 'confirmYes': {
      const sh0 = S.sheet;
      const then = S.sheet && S.sheet.then;
      S.sheet = null;
      const tgid = sh0 && sh0.gid;
      if (then === 'deleteGame' && tgid) { if (S.game && S.game.id === tgid) closeGame(); go('#/'); await B(tgid).deleteGame(tgid).catch((err) => toast(friendly(err), 'error')); }
      if (then === 'endGame' && tgid) {
        try {
          await B(tgid).act(tgid, { type: 'endGame' });
          if (S.game && S.game.id === tgid) { S.spin = null; go('#/'); }
          toast('Game ended');
        } catch (err) { toast(friendly(err), 'error'); }
      }
      if (then === 'resetDemo') { try { localStorage.removeItem('hf-demo-v1'); sessionStorage.clear(); } catch { /* ignore */ } location.reload(); }
      render(); break;
    }
    default: break;
  }
}

function onMeldTap(meldId) {
  const g = S.game;
  const me = mySeat(g);
  const ti = E.teamIndexOf(g, me);
  const t = g.teams[ti];
  const myPlay = g.status === 'playing' && g.turn === me && g.phase === 'play';
  const staged = g.turnState.staged.find((m) => m.id === meldId);
  const own = staged || (t.melds.find((m) => m.id === meldId));
  if (myPlay && S.sel.size && own && (staged || t.down)) {
    act({ type: 'meld', cards: [...S.sel], target: meldId }).then((ok) => { if (ok) S.sel.clear(); render(); });
    return;
  }
  if (myPlay && staged && !S.sel.size && !staged.locked) {
    act({ type: 'unstage', meldId }).then(() => render());
    return;
  }
  const teamIdx = g.teams.findIndex((x) => x.melds.some((m) => m.id === meldId));
  S.sheet = { type: 'meld', id: meldId, team: teamIdx >= 0 ? teamIdx : ti, staged: !!staged };
  render();
}

async function doSpin() {
  const g = S.game;
  const value = E.randomSpin();
  S.spin = { gameId: g.id, round: g.round, value, phase: 'spinning' };
  const wheel = $('#overlay .wheel');
  const btn = $('#overlay [data-act="spin"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Spinning…'; }
  // Ratchet clicks that slow down with the wheel.
  let tickAt = 0;
  let gap = 34;
  const ticks = [];
  while (tickAt < 4000 && !reducedMotion()) { ticks.push(setTimeout(() => sfx.tick(Math.max(0.12, 0.4 - tickAt / 12000)), tickAt)); tickAt += gap; gap *= 1.075; }
  const [ok] = await Promise.all([act({ type: 'spin', value }), wheel ? spinTo(wheel, value, { reduced: reducedMotion() }) : Promise.resolve()]);
  ticks.forEach(clearTimeout);
  if (!ok) { S.spin = null; render(); return; }
  S.spin.phase = 'result';
  if (value === E.SPIN_TARGET) {
    if (navigator.vibrate) navigator.vibrate([40, 60, 40, 60, 120]);
    sfx.jackpot();
    confetti({ count: 120, gold: true });
  } else sfx.card();
  regionCache.delete('overlay');
  render();
  const w = $('#overlay .wheel');
  if (w) restOn(w, value);
}

function focusSoon(sel) { setTimeout(() => { const el = $(sel); if (el) el.focus(); }, 60); }

function onInput(e) {
  if (e.target.id === 'newName' && S.sheet) { S.sheet.name = e.target.value; regionCache.delete('sheet'); }
}

function onKey(e) {
  if (S.sheet && S.sheet.type === 'pin' && S.sheet.step !== 'name') {
    if (/^\d$/.test(e.key)) { pinKey(e.key); e.preventDefault(); }
    else if (e.key === 'Backspace') { pinKey('⌫'); e.preventDefault(); }
  }
  if (e.key === 'Enter' && e.target.id === 'newName') nameNext();
  if (e.key === 'Escape' && S.sheet) { S.sheet = null; render(); }
}

function nameNext() {
  const sh = S.sheet;
  const inp = $('#newName');
  const name = cleanName(inp ? inp.value : sh.name);
  if (!name) { sh.error = 'Enter your name.'; render(); return; }
  if (S.profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) { sh.error = 'That name is already taken.'; render(); return; }
  Object.assign(sh, { name, step: 'pin', pin: '', error: '' });
  render();
}

async function pinKey(k) {
  const sh = S.sheet;
  if (!sh || sh.busy) return;
  if (k === '⌫') { sh.pin = sh.pin.slice(0, -1); sh.error = ''; render(); return; }
  if (sh.pin.length >= 4) return;
  sh.pin += k; sh.error = '';
  render();
  if (sh.pin.length < 4) return;
  const pin = sh.pin;
  const fail = (msg) => { sh.pin = ''; sh.error = msg; sh.busy = false; if (navigator.vibrate) navigator.vibrate(80); regionCache.delete('sheet'); render(); };
  if (sh.mode === 'signin') {
    sh.busy = true; render();
    try { await S.backend.signIn(sh.profileId, pin); S.sheet = null; render(); } catch (e) { fail(friendly(e)); }
  } else if (sh.mode === 'create') {
    if (sh.step === 'pin') { Object.assign(sh, { first: pin, pin: '', step: 'confirm' }); render(); return; }
    if (pin !== sh.first) { sh.step = 'pin'; fail('Those PINs didn’t match. Try again.'); return; }
    sh.busy = true; render();
    try { await S.backend.createProfile(sh.name, pin); S.sheet = null; render(); toast(`Welcome, ${firstName(sh.name)}!`, 'good'); } catch (e) { sh.step = 'name'; fail(friendly(e)); }
  } else if (sh.mode === 'change') {
    if (sh.step === 'old') { Object.assign(sh, { old: pin, pin: '', step: 'pin' }); render(); return; }
    if (sh.step === 'pin') { Object.assign(sh, { first: pin, pin: '', step: 'confirm' }); render(); return; }
    if (pin !== sh.first) { sh.step = 'pin'; fail('Those PINs didn’t match. Try again.'); return; }
    sh.busy = true; render();
    try { await S.backend.changePin(sh.old, pin); S.sheet = null; render(); toast('PIN changed', 'good'); } catch (e) { sh.step = 'old'; fail(friendly(e)); }
  }
}

async function createGame() {
  const ng = S.newGame;
  const me = S.user.uid;
  let players;
  if (ng.size === 4 && ng.mode === 'partners') {
    const opp = ng.picks.filter((u) => u !== ng.partner);
    players = [me, opp[0], ng.partner, opp[1]]; // seats 0 & 2 vs 1 & 3
  } else players = [me, ...ng.picks];
  const names = {};
  for (const uid of players) {
    const p = S.profiles.find((x) => x.uid === uid);
    names[uid] = uid === me ? S.user.name : (p ? p.name : 'Player');
  }
  try {
    const btn = $('[data-act="createGame"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
    const id = await S.backend.createGame({ players, names, mode: ng.mode });
    go(`#/g/${id}`);
  } catch (e) {
    toast(friendly(e), 'error');
    render();
  }
}

// ---------------------------------------------------------------------------
// Computer opponent (practice games)
// ---------------------------------------------------------------------------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function driveBot(gid) {
  if (S.botBusy[gid] || (S.isAdmin && S.devBotPaused)) return;
  const st = S.practice.fullState(gid);
  if (!st) return;
  const seat = st.g.players.indexOf(BOT_UID);
  if (seat < 0) return;
  const g = st.g;
  const botsMove = (g.status === 'spinning' && g.spins[seat] === undefined) || (g.status === 'playing' && g.turn === seat);
  if (!botsMove) return;
  S.botBusy[gid] = true;
  try {
    await wait(g.status === 'spinning' ? 900 : 1100);
    const fresh = S.practice.fullState(gid);
    if (!fresh) return;
    const plan = planTurn(fresh, seat);
    for (const a of plan) {
      if (S.isAdmin && S.devBotPaused) break;
      if (S.route.name !== 'game' || S.route.id !== gid) await wait(50); else await wait(a.type === 'discard' ? 750 : 650);
      try { await S.practice.actAs(gid, seat, a); } catch (e) { console.warn('bot move failed', a, e); break; }
    }
  } finally {
    S.botBusy[gid] = false;
  }
  // If it's somehow still the bot's move (e.g. a new round), go again.
  const after = S.practice.fullState(gid);
  if (after && ((after.g.status === 'playing' && after.g.turn === seat) || (after.g.status === 'spinning' && after.g.spins[seat] === undefined))) driveBot(gid);
}

async function startPractice() {
  const live = livePractice();
  if (live) { go(`#/g/${live.id}`); return; }
  const id = await S.practice.createGame({});
  go(`#/g/${id}`);
}

boot();

// Exposed for debugging in the console.
window.__hf = S;
