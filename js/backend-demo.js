// Demo backend: everything lives in this browser (localStorage), and each tab can be a
// different player (the signed-in player is kept per tab). Used automatically until
// Firebase is configured in js/config.js.
import * as E from './engine.js';
import { slugify, cleanName, validPin, clone, FriendlyError } from './util.js';

const KEY = 'hf-demo-v1';
const SESSION = 'hf-demo-session';
let memStore = null;
let memSession = null;

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* storage unavailable */ }
  return memStore;
}
function write(store) {
  memStore = store;
  try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* memory only */ }
  emit();
}
function seed() {
  let s = read();
  if (s) return s;
  s = { profiles: {}, games: {}, hands: {}, stock: {}, tally: {} };
  for (const name of ['Alex', 'Blair', 'Casey', 'Drew']) {
    const id = slugify(name);
    s.profiles[id] = { id, name, uid: `demo-${id}`, pin: '1234', createdAt: Date.now() };
  }
  write(s);
  return s;
}
const getSession = () => { try { return sessionStorage.getItem(SESSION); } catch { return memSession; } };
const setSession = (v) => {
  memSession = v;
  try { v ? sessionStorage.setItem(SESSION, v) : sessionStorage.removeItem(SESSION); } catch { /* memory only */ }
};

const listeners = new Set();
function emit() { for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } } }
function watch(fn) { listeners.add(fn); fn(); return () => listeners.delete(fn); }

let channel = null;
function broadcast() { try { channel && channel.postMessage('changed'); } catch { /* ignore */ } }

export function createDemoBackend() {
  let authCb = () => {};
  const currentUser = () => {
    const s = read() || seed();
    const id = getSession();
    const p = id && s.profiles[id];
    return p ? { uid: p.uid, profileId: p.id, name: p.name } : null;
  };

  const api = {
    kind: 'demo',
    async init() {
      seed();
      try {
        channel = new BroadcastChannel('hf-demo');
        channel.onmessage = () => emit();
      } catch { /* no BroadcastChannel */ }
      window.addEventListener('storage', (e) => { if (e.key === KEY) emit(); });
    },
    onAuth(cb) { authCb = cb; cb(currentUser()); return () => { authCb = () => {}; }; },
    watchProfiles(cb) {
      return watch(() => {
        const s = read() || seed();
        cb(Object.values(s.profiles).map(({ pin, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name)));
      });
    },
    async createProfile(name, pin) {
      name = cleanName(name);
      const id = slugify(name);
      if (!id) throw new FriendlyError('Enter a name.');
      if (!validPin(pin)) throw new FriendlyError('Your PIN needs 4 digits.');
      const s = read() || seed();
      if (s.profiles[id]) throw new FriendlyError('That name is already taken.');
      s.profiles[id] = { id, name, uid: `demo-${id}`, pin: String(pin), createdAt: Date.now() };
      write(s); broadcast();
      setSession(id); authCb(currentUser());
    },
    async signIn(profileId, pin) {
      const s = read() || seed();
      const p = s.profiles[profileId];
      if (!p) throw new FriendlyError('That player doesn’t exist.');
      if (p.pin !== String(pin)) throw new FriendlyError('That PIN doesn’t match.');
      setSession(profileId); authCb(currentUser());
    },
    async signOut() { setSession(null); authCb(null); },
    async changePin(oldPin, newPin) {
      const me = currentUser();
      const s = read();
      const p = s.profiles[me.profileId];
      if (p.pin !== String(oldPin)) throw new FriendlyError('Your current PIN doesn’t match.');
      if (!validPin(newPin)) throw new FriendlyError('Your new PIN needs 4 digits.');
      p.pin = String(newPin);
      write(s); broadcast();
    },
    // Demo-only: hop between seats without a PIN, to try a game on one device.
    async demoSwitchTo(uid) {
      const s = read();
      const p = Object.values(s.profiles).find((x) => x.uid === uid);
      if (p) { setSession(p.id); authCb(currentUser()); }
    },
    watchMyGames(uid, cb) {
      return watch(() => {
        const s = read() || seed();
        cb(Object.values(s.games).filter((g) => g.players.includes(uid)).map(clone));
      });
    },
    async createGame({ players, names, mode, name }) {
      const s = read();
      const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const me = currentUser();
      s.games[id] = E.createGame({ id, name, players, names, mode, createdBy: me.uid });
      s.hands[id] = {}; s.stock[id] = []; s.tally[id] = {};
      write(s); broadcast();
      return id;
    },
    async deleteGame(id) {
      const s = read();
      delete s.games[id]; delete s.hands[id]; delete s.stock[id]; delete s.tally[id];
      write(s); broadcast();
    },
    watchGame(id, cb) {
      return watch(() => { const s = read(); cb(s && s.games[id] ? clone(s.games[id]) : null); });
    },
    async devFullState(id) {
      const s = read();
      const g = s && s.games[id];
      if (!g) return null;
      const hands = {};
      g.players.forEach((uid, i) => { if (s.hands[id] && s.hands[id][uid]) hands[i] = s.hands[id][uid]; });
      return clone({ g, hands, stock: s.stock[id] || [], tally: s.tally[id] || {} });
    },
    async peekStock(id) { const s = read(); return (s && s.stock[id]) || []; },
    watchHand(id, uid, cb) {
      return watch(() => { const s = read(); cb(s && s.hands[id] && s.hands[id][uid] ? clone(s.hands[id][uid]) : null); });
    },
    async act(id, action) {
      const s = read();
      const g = s.games[id];
      if (!g) throw new FriendlyError('That game no longer exists.');
      const me = currentUser();
      const seat = g.players.indexOf(me.uid);
      const hands = {};
      g.players.forEach((uid, i) => { if (s.hands[id][uid]) hands[i] = s.hands[id][uid]; });
      const before = { g, hands: seat >= 0 && hands[seat] ? { [seat]: hands[seat] } : {}, stock: s.stock[id] || [], tally: s.tally[id] || {} };
      const { state, touched } = E.apply(before, seat, action);
      s.games[id] = state.g;
      for (const st of touched.hands) s.hands[id][g.players[st]] = state.hands[st];
      if (touched.stock) s.stock[id] = state.stock;
      if (touched.tally) s.tally[id] = state.tally;
      write(s); broadcast();
    },
    push: {
      supported: false,
      reason: 'Turn alerts work once the app is connected to Firebase (see the README).',
      async enable() { throw new FriendlyError(this.reason); },
      async status() { return 'unavailable'; },
    },
  };
  return api;
}
