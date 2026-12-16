import * as E from './engine.js';
import * as CONFIG from './config.js';
const { firebaseConfig, vapidKey } = CONFIG;
const pushEnabled = CONFIG.pushEnabled !== false;
import { esc, friendly, validPin, cleanName } from './util.js';
import { createDemoBackend } from './backend-demo.js';
import { wheelSVG, spinTo, restOn } from './wheel.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  backend: null,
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
};
let unsubGames = null, unsubGame = null, unsubHand = null, unsubProfiles = null;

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

function cardHTML(c, { sel = false, fresh = false, small = false, data = true, hint = false } = {}) {
  const r = E.rank(c);
  const s = E.suit(c);
  const joker = r === 'JK';
  const cls = ['pc', E.isRed(c) ? 'red' : 'black', joker ? 'joker' : '', E.isWild(c) ? 'wild' : '', sel ? 'sel' : '', fresh ? 'fresh' : '', small ? 'sm' : '', hint ? 'hint' : ''].filter(Boolean).join(' ');
  const label = joker ? 'Joker' : `${r} of ${{ S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' }[s]}`;
  const inner = `<span class="pc-r">${joker ? 'JK' : r}</span><span class="pc-s">${E.GLYPH[s]}</span>`;
  if (!data) return `<span class="${cls}" role="img" aria-label="${label}">${inner}</span>`;
  return `<button class="${cls}" data-act="card" data-card="${c}" aria-pressed="${sel}" aria-label="${label}">${inner}</button>`;
}

const backHTML = () => '<span class="pc back" aria-hidden="true"></span>';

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
async function boot() {
  const forceDemo = new URLSearchParams(location.search).has('demo');
  const configured = !forceDemo && firebaseConfig && firebaseConfig.apiKey && !/PASTE/i.test(firebaseConfig.apiKey);
  try {
    if (configured) {
      const { createFirebaseBackend } = await import('./backend-firebase.js');
      S.backend = await createFirebaseBackend(firebaseConfig, pushEnabled ? vapidKey : '', { pushEnabled });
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

  unsubProfiles = S.backend.watchProfiles((list) => { S.profiles = list; S.profilesLoaded = true; render(); });
  S.backend.onAuth((user) => {
    const changed = (S.user && S.user.uid) !== (user && user.uid);
    S.user = user;
    S.authReady = true;
    if (changed) {
      if (unsubGames) unsubGames();
      S.games = []; S.gamesLoaded = false;
      if (user) unsubGames = S.backend.watchMyGames(user.uid, onGames);
      openRoute();
      refreshPush();
    }
    render();
  });

  window.addEventListener('hashchange', () => openRoute());
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; render(); });
  window.addEventListener('appinstalled', () => { S.installEvt = null; render(); });
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  document.addEventListener('input', onInput);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateBadge(); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open' && e.data.url) location.hash = new URL(e.data.url, location.href).hash;
    });
  }
  render();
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
  if (h.startsWith('g/')) return { name: 'game', id: h.slice(2) };
  if (h === 'new') return { name: 'new' };
  return { name: 'home' };
}

function openRoute() {
  S.route = parseRoute();
  S.sheet = null;
  const wantGame = S.user && S.route.name === 'game' ? S.route.id : null;
  if (!wantGame || (S.game && S.game.id !== wantGame)) closeGame();
  if (wantGame && !unsubGame) {
    S.sel.clear();
    unsubGame = S.backend.watchGame(wantGame, (g) => {
      const prev = S.game;
      S.game = g ? { ...g, id: g.id || wantGame } : { missing: true, id: wantGame };
      if (g && prev && !prev.missing) noticeChanges(prev, S.game);
      else if (g) showReaction(S.game);
      render();
    });
    unsubHand = S.backend.watchHand(wantGame, S.user.uid, (h) => {
      if (h && S.hand) {
        const before = new Set([...S.hand.hand]);
        const added = h.hand.filter((c) => !before.has(c));
        if (added.length && added.length <= 8 && h.inFoot === S.hand.inFoot) S.fresh = new Set(added);
        else if (h.inFoot !== S.hand.inFoot) S.fresh = new Set();
      }
      S.hand = h;
      for (const c of [...S.sel]) if (!h || !h.hand.includes(c)) S.sel.delete(c);
      render();
    });
  }
  if (S.route.name === 'new') resetNewGame();
  render();
  window.scrollTo(0, 0);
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

function noticeChanges(prev, g) {
  const me = mySeat(g);
  if (g.status === 'playing' && g.turn === me && (prev.turn !== me || prev.status !== 'playing')) {
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    toast('Your turn', 'good');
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
        if (ti === myTi) { confetti({ count: kind === 'clean' ? 90 : 60, gold: kind === 'clean' }); toast(`${kind === 'clean' ? 'Clean' : 'Dirty'} book of ${E.rankName(m.r)}!`, 'good'); }
        else toast(`${teamLabel(g, ti)} closed a ${kind} book of ${E.rankName(m.r)}`);
      }
    }
  });
  // Round or game finished.
  if ((g.status === 'roundEnd' || g.status === 'over') && prev.status === 'playing') {
    const res = g.results[g.results.length - 1];
    const best = Math.max(...res.rows.map((r) => r.total));
    const won = g.status === 'over' ? (g.winners || []).includes(myTi) : res.rows[myTi].total === best;
    if (won) confetti({ count: g.status === 'over' ? 220 : 140, gold: true });
  }
  showReaction(g);
}

function showReaction(g) {
  const r = g.reaction;
  if (S.seenReaction[g.id] === undefined) { S.seenReaction[g.id] = r ? r.n : 0; return; }
  if (!r) return;
  if (r.n <= S.seenReaction[g.id]) return;
  S.seenReaction[g.id] = r.n;
  S.bubbles[r.s] = { e: r.e, until: Date.now() + 3200 };
  if (r.s !== mySeat(g) && navigator.vibrate) navigator.vibrate(20);
  setTimeout(() => render(), 3300);
}

const teamLabel = (g, ti) => g.teams[ti].seats.map((s) => displayName(g, s)).join(' & ');

// Lightweight confetti on a temporary canvas.
function confetti({ count = 100, gold = false } = {}) {
  if (reducedMotion()) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  const colors = gold ? ['#e8b64c', '#f4cf74', '#fbf8f1', '#c4182f', '#6fd39a'] : ['#fbf8f1', '#6cc3f2', '#e8b64c', '#b79cff'];
  const parts = Array.from({ length: count }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3,
    y: innerHeight * 0.35,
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
    ctx.clearRect(0, 0, innerWidth, innerHeight);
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

function onGames(list) {
  const prev = new Map(S.games.map((g) => [g.id, g]));
  S.games = list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  S.gamesLoaded = true;
  for (const g of S.games) {
    const p = prev.get(g.id);
    const me = mySeat(g);
    if (p && S.route.name !== 'game' && isMyMove(g) && !isMyMove(p)) {
      toast(g.status === 'spinning' ? `Time to spin in ${gameTitle(g)}` : `Your turn in ${gameTitle(g)}`, 'good');
    }
    void me;
  }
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
  const n = S.games.filter(isMyMove).length;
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
function render() {
  if (!S.backend || !S.authReady) {
    setRegion('app', `<div class="center-screen"><div class="spinner" aria-label="Loading"></div></div>`);
    return;
  }
  let html;
  if (!S.user) html = whoView();
  else if (S.route.name === 'new') html = newGameView();
  else if (S.route.name === 'game') html = gameView();
  else html = homeView();
  document.body.dataset.view = !S.user ? 'who' : S.route.name;
  setRegion('app', html);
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
  const active = S.games.filter((g) => g.status !== 'over');
  const done = S.games.filter((g) => g.status === 'over');
  const games = S.gamesLoaded
    ? active.length
      ? active.map(gameRowHTML).join('')
      : `<p class="empty">${done.length ? 'No games in progress.' : 'No games yet. Start one and invite your crew.'}</p>`
    : '<div class="spinner sm"></div>';
  const rec = record();
  const finished = done.length ? `
    <section class="panel">
      <button class="panel-toggle" data-act="toggleFinished" aria-expanded="${S.showFinished}">
        <h2>Finished games <span class="count">${done.length}</span></h2>
        <span class="record">${rec.w}–${rec.l}${rec.t ? `–${rec.t}` : ''} record</span>
      </button>
      ${S.showFinished ? `<div class="game-list">${done.map(gameRowHTML).join('')}</div>` : ''}
    </section>` : '';
  return `
  <header class="topbar">
    <div class="brand"><span class="brand-mark">♠</span> Hand &amp; Foot</div>
    <button class="avatar-btn" data-act="menu" aria-label="Account menu">
      <span class="avatar" style="--hue:${hueFor(S.user.profileId)}">${esc(initials(S.user.name))}</span>
    </button>
  </header>
  <main class="screen home">
    <h1 class="hello">Hi, ${esc(firstName(S.user.name))}</h1>
    ${isDemo() ? demoNote() : ''}
    ${installCardHTML()}
    ${alertsCardHTML()}
    <button class="btn primary big wide" data-act="goNew">New game</button>
    <section class="panel">
      <h2>Your games</h2>
      <div class="game-list">${games}</div>
    </section>
    ${finished}
    ${rulesHTML()}
  </main>`;
}

function record() {
  const r = { w: 0, l: 0, t: 0 };
  for (const g of S.games) {
    if (g.status !== 'over' || !g.winners) continue;
    const ti = E.teamIndexOf(g, mySeat(g));
    if (!g.winners.includes(ti)) r.l++;
    else if (g.winners.length > 1) r.t++;
    else r.w++;
  }
  return r;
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
  const style = g.mode === 'partners' ? 'Partners' : `${g.players.length} players`;
  return `
  <button class="game-row ${cls}" data-act="openGame" data-id="${esc(g.id)}">
    <span class="gr-main">
      <span class="gr-title">${esc(gameTitle(g))}</span>
      <span class="gr-sub">${style} · ${g.status === 'over' ? 'Final' : `Round ${g.round + 1} of 4`} · ${date}</span>
    </span>
    <span class="gr-status ${cls}">${esc(status)}</span>
  </button>`;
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
      <li>11-card hand and 11-card foot each. One more deck than players, jokers in.</li>
      <li>Before each round, spin the wheel to “grab” your cards. Land on exactly 22 for +100.</li>
      <li>Four rounds. You need 50, 90, 120, then 150 points to go down.</li>
      <li>On your turn, draw 2 from the stock, or pick up the top 7 cards of the pile with two natural cards that match the top card. You can’t pick up a wild or a 3.</li>
      <li>Melds start with at least 3 cards of one rank and must have more natural cards than wilds. Wilds are 2s and jokers, max 3 per meld. A meld becomes a book at 7 cards.</li>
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
      <button class="btn primary big wide" data-act="createGame" ${ready ? '' : 'disabled'}>${ready ? 'Start game' : `Pick ${need - ng.picks.length || ''} ${need - ng.picks.length === 1 ? 'player' : 'players'}${ng.size === 4 && ng.mode === 'partners' && ng.picks.length === need ? 'your partner' : ''}`.replace(/Pick 0 players/, 'Pick ')}</button>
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
      <span>Go down: ${g.mins[g.round]} · ${g.stockCount ?? 0} in stock</span>
    </div>
    <button class="icon-btn sm" data-act="toggleReact" aria-label="Send a reaction" aria-expanded="${!!S.reactOpen}">😊</button>
    <button class="icon-btn sm" data-act="rules" aria-label="House rules">?</button>
    <button class="pill" data-act="scores">Scores</button>
  </header>
  ${S.reactOpen ? `<div class="react-bar" role="toolbar" aria-label="Reactions">${E.REACTIONS.map((e) => `<button data-act="react" data-e="${e}" aria-label="Send ${e}">${e}</button>`).join('')}</div>` : ''}`;

  const seats = `<div class="seats" style="grid-template-columns:repeat(${g.players.length}, minmax(0, 1fr))">${g.players.map((uid, s) => seatChip(g, s)).join('')}</div>`;

  const teamOrder = [myTeamIdx, ...g.teams.map((_, i) => i).filter((i) => i !== myTeamIdx)];
  const teams = teamOrder.map((ti) => teamHTML(g, ti, ti === myTeamIdx)).join('');

  return `
  ${header}
  <main class="screen game ${myTurn ? 'my-turn' : ''}">
    ${seats}
    ${statusBanner(g)}
    ${tableHTML(g)}
    ${teams}
    ${logHTML(g)}
  </main>
  ${dockHTML(g)}`;
}

function seatChip(g, s) {
  const c = g.counts[s];
  const me = mySeat(g);
  const active = (g.status === 'playing' && g.turn === s) || (g.status === 'spinning' && g.spins[s] === undefined);
  const team = E.teamIndexOf(g, s);
  let sub = '—';
  if (c) sub = c.inFoot ? `Foot · ${c.hand}` : `Hand · ${c.hand}`;
  if (g.status === 'spinning') sub = g.spins[s] === undefined ? 'Spinning…' : `Grabbed ${g.spins[s]}`;
  const bubble = S.bubbles[s] && S.bubbles[s].until > Date.now() ? `<span class="bubble" aria-live="polite">${S.bubbles[s].e}</span>` : '';
  return `<div class="seat ${active ? 'active' : ''} ${s === me ? 'me' : ''}" style="--team:${SEAT_COLORS[team % 4]}">
    ${bubble}
    <span class="seat-dot"></span>
    <span class="seat-name">${esc(s === me ? 'You' : firstName(nameOf(g, s)))}</span>
    <span class="seat-sub ${c && c.inFoot ? 'in-foot' : ''}">${esc(sub)}</span>
  </div>`;
}

function statusBanner(g) {
  const me = mySeat(g);
  if (g.status === 'spinning') return `<div class="banner">Spin the wheel to grab your cards for round ${g.round + 1}.</div>`;
  if (g.status === 'roundEnd') return `<div class="banner">Round ${g.round + 1} is over. <button class="link" data-act="showRound">See scores</button></div>`;
  if (g.status === 'over') return `<div class="banner good">${esc(finalLine(g))} <button class="link" data-act="showRound">See scores</button></div>`;
  if (g.turn !== me) {
    const demoBtn = isDemo() ? ` <button class="link" data-act="demoSwitch" data-id="${esc(g.players[g.turn])}">Play as ${esc(firstName(nameOf(g, g.turn)))}</button>` : '';
    return `<div class="banner">Waiting for ${esc(firstName(nameOf(g, g.turn)))}…${demoBtn}</div>`;
  }
  const team = g.teams[E.teamIndexOf(g, me)];
  const lt = g.lastTurn;
  const recap = g.phase === 'draw' && lt && lt.seat !== me && lt.lines && lt.lines.length
    ? `<div class="recap"><b>${esc(firstName(nameOf(g, lt.seat)))}</b> ${esc(lt.lines.join(' · '))}</div>` : '';
  const ready = E.requirements(team).met && S.hand && S.hand.inFoot;
  if (g.phase === 'draw') return `<div class="banner mine">${recap}<strong>Your turn.</strong> Draw 2, or select two matching cards and tap the pile.</div>`;
  if (ready) return `<div class="banner good"><strong>You can go out!</strong> Your team has all its books. Play or discard every card left in your foot to end the round.</div>`;
  if (!team.down) return `<div class="banner mine"><strong>Your turn.</strong> Lay down ${g.mins[g.round]}+ points to go down, or discard to end your turn.</div>`;
  return `<div class="banner mine"><strong>Your turn.</strong> Tap cards, then a meld to add them. Cards with a gold dot fit a meld you already have. Discard one card to finish.</div>`;
}

function tableHTML(g) {
  const me = mySeat(g);
  const myDraw = g.status === 'playing' && g.turn === me && g.phase === 'draw';
  const top = g.pile.length ? g.pile[g.pile.length - 1] : null;
  const pickReady = myDraw && top && canPickup(g, top);
  return `
  <section class="table">
    <button class="stack stock ${myDraw ? 'ready' : ''}" data-act="draw" ${myDraw ? '' : 'disabled'} aria-label="Draw 2 from the stock">
      <span class="stack-cards">${backHTML()}</span>
      <span class="stack-label">${myDraw ? 'Draw 2' : `${g.stockCount ?? 0} left`}</span>
    </button>
    <button class="stack pile ${pickReady ? 'ready' : ''}" data-act="pile" aria-label="Discard pile, ${g.pile.length} cards">
      <span class="stack-cards">${top ? cardHTML(top, { data: false }) : '<span class="pc empty"></span>'}</span>
      <span class="stack-label">${pickReady ? 'Pick up' : `Pile · ${g.pile.length}`}</span>
    </button>
  </section>`;
}

function canPickup(g, top) {
  if (E.isWild(top) || E.isThree(top)) return false;
  const sel = [...S.sel];
  return sel.length === 2 && sel.every((c) => !E.isWild(c) && E.rank(c) === E.rank(top));
}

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
  const sub = book ? `${clean ? 'Clean' : 'Dirty'} book${m.cards.length > 7 ? ` · ${m.cards.length}` : ''}` : `${m.cards.length}/7${wilds ? ` · ${wilds} wild` : ''}`;
  const cls = ['meld', book ? (clean ? 'book clean' : 'book dirty') : '', target ? 'target' : '', dim ? 'dim' : '', staged ? 'staged' : '', changed ? 'changed' : ''].filter(Boolean).join(' ');
  return `<button class="${cls}" data-act="meld" data-id="${m.id}" aria-label="${E.rankName(m.r)}, ${sub}">
    <span class="meld-top"><span class="meld-r">${m.r}</span><span class="meld-n">×${m.cards.length}</span></span>
    <span class="meld-sub">${sub}</span>
    ${book ? `<span class="meld-seal">${clean ? '★' : '●'}</span>` : ''}
    ${changed ? '<span class="meld-new">New</span>' : ''}
    ${!book ? `<span class="meld-bar"><i style="width:${Math.min(100, (m.cards.length / 7) * 100)}%"></i></span>` : ''}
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
      <h2><span class="seat-dot"></span>${esc(label)}</h2>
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
  const items = (g.log || []).slice(-5).reverse().map((e) => {
    const who = e.s == null ? '' : `<b>${esc(displayName(g, e.s))}</b> `;
    return `<li>${who}${esc(e.t)}</li>`;
  }).join('');
  return `<section class="log"><h3>Recent</h3><ol>${items}</ol></section>`;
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
      ${sel.length ? `<button class="link" data-act="clearSel">Clear ${sel.length} selected (${selPts} pts)</button>` : `<span class="muted sm">−${handPts} if caught holding</span>`}
      ${footNote}
    </div>
    <div class="hand" role="group" aria-label="${where}">${cards.map((c) => cardHTML(c, { sel: S.sel.has(c), fresh: S.fresh.has(c), hint: fits(c) })).join('') || '<span class="muted">No cards</span>'}</div>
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
        ? `<p class="muted center">Dealing once everyone has spun…</p>${demoNext ? `<button class="btn wide" data-act="demoSwitch" data-id="${esc(demoNext)}">Spin as ${esc(firstName(g.names[demoNext]))} (demo)</button>` : ''}`
        : `<button class="btn primary big wide" data-act="closeSpin">See my cards</button>`}`;
  }
  return `
    <h2 id="spin-title">Round ${g.round + 1}: grab your cards</h2>
    <p class="muted">You need ${E.SPIN_TARGET}: an 11-card hand and an 11-card foot. Land on exactly ${E.SPIN_TARGET} for a +${E.SPIN_BONUS} bonus.</p>
    ${wheelSVG()}
    ${body}
    <ul class="spin-list">${others}</ul>
    <button class="link center-link" data-act="goHome">Back to games</button>`;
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

const outLine = (g, res) => (res.out == null ? 'Nobody went out (the stock ran out).' : `${esc(displayName(g, res.out))} went out.`);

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
      <summary>Round ${res.round + 1} details <span class="muted">${outLine(g, res)}</span></summary>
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
  else if (sh.type === 'rules') inner = rulesSheet();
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
      ? '<div class="menu-item static">🔔 Turn alerts are on</div>'
      : `<button class="menu-item" data-act="enablePush" ${p.supported ? '' : 'disabled'}>🔔 Turn on turn alerts${p.supported ? '' : `<small>${esc(p.reason)}</small>`}</button>`;
  return `
    <div class="sheet-grab"></div>
    <div class="menu-who"><span class="avatar" style="--hue:${hueFor(S.user.profileId)}">${esc(initials(S.user.name))}</span><div><strong>${esc(S.user.name)}</strong><span class="muted sm">${isDemo() ? 'Demo mode' : 'Signed in'}</span></div></div>
    ${pushLine}
    ${!isStandalone() ? `<button class="menu-item" data-act="${S.installEvt ? 'install' : 'iosInstall'}">⤓ Add to Home Screen</button>` : ''}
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
    <p class="muted">${E.isBook(m) ? `${E.isClean(m) ? 'Clean' : 'Dirty'} book.` : `${7 - m.cards.length} more to make a book.`} ${wilds} of ${E.MAX_WILDS} wilds used · ${E.meldPoints(m.cards)} pts</p>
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
    await S.backend.act(S.game.id, action);
    return true;
  } catch (e) {
    if (!quiet) toast(friendly(e), 'error');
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
    case 'closeSheet': S.sheet = null; render(); break;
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
      if (S.sel.has(c)) S.sel.delete(c); else S.sel.add(c);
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
      if (!top) { toast('The pile is empty.'); break; }
      if (!canPickup(g, top)) {
        toast(E.isWild(top) || E.isThree(top) ? `You can’t pick up a ${E.isThree(top) ? '3' : 'wild'}.` : `Select two natural ${E.rankName(E.rank(top))} first.`, 'error');
        break;
      }
      if (await act({ type: 'pickup', naturals: [...S.sel] })) { S.sel.clear(); toast(`Picked up ${Math.min(7, g.pile.length)} cards`, 'good'); }
      render(); break;
    }
    case 'newMeld': if (await act({ type: 'meld', cards: [...S.sel] })) S.sel.clear(); render(); break;
    case 'meld': onMeldTap(Number(id)); break;
    case 'discard': {
      const c = [...S.sel][0];
      if (await act({ type: 'discard', card: c })) S.sel.clear();
      render(); break;
    }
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
        const newId = await S.backend.createGame({ players: old.players, names: old.names, mode: old.mode });
        await S.backend.act(old.id, { type: 'setRematch', id: newId });
        await new Promise((r) => setTimeout(r, 400));
        const winner = (S.game && S.game.rematch) || newId;
        if (winner !== newId) await S.backend.deleteGame(newId).catch(() => {});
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
      S.sheet = { type: 'confirm', title: 'Delete this game?', body: 'Everyone in the game loses it. This can’t be undone.', yes: 'Delete game', danger: true, then: 'deleteGame' };
      render(); break;
    case 'confirmYes': {
      const then = S.sheet && S.sheet.then;
      S.sheet = null;
      if (then === 'deleteGame') { const gid = g.id; closeGame(); go('#/'); await S.backend.deleteGame(gid).catch((err) => toast(friendly(err), 'error')); }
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
  const [ok] = await Promise.all([act({ type: 'spin', value }), wheel ? spinTo(wheel, value, { reduced: reducedMotion() }) : Promise.resolve()]);
  if (!ok) { S.spin = null; render(); return; }
  S.spin.phase = 'result';
  if (value === E.SPIN_TARGET && navigator.vibrate) navigator.vibrate([40, 60, 40, 60, 120]);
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

boot();

// Exposed for debugging in the console.
window.__hf = S;
