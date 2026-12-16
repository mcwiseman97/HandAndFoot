// Practice games against the computer. Saved only on this device, and work offline.
import * as E from './engine.js';
import { clone, FriendlyError } from './util.js';
import { BOT_UID, BOT_NAME } from './bot.js';

const KEY = 'hf-practice-v1';
let mem = null;

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* storage unavailable */ }
  return mem || { games: {}, hands: {}, stock: {}, tally: {} };
}
function write(s) {
  mem = s;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* memory only */ }
  for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } }
}
const listeners = new Set();
const watch = (fn) => { listeners.add(fn); fn(); return () => listeners.delete(fn); };

export const isPracticeId = (id) => typeof id === 'string' && id.startsWith('p-');

export function createPracticeBackend(getUser) {
  const api = {
    kind: 'practice',
    watchMyGames(uid, cb) {
      return watch(() => cb(Object.values(read().games).filter((g) => g.players.includes(uid)).map(clone)));
    },
    async createGame({ players, names }) {
      const me = getUser();
      const s = read();
      const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const ps = players || [me.uid, BOT_UID];
      const ns = names || { [me.uid]: me.name, [BOT_UID]: BOT_NAME };
      s.games[id] = { ...E.createGame({ id, name: 'Practice', players: ps, names: ns, mode: 'solo', createdBy: me.uid }), practice: true };
      s.hands[id] = {}; s.stock[id] = []; s.tally[id] = {};
      write(s);
      return id;
    },
    async deleteGame(id) {
      const s = read();
      delete s.games[id]; delete s.hands[id]; delete s.stock[id]; delete s.tally[id];
      write(s);
    },
    watchGame(id, cb) {
      return watch(() => { const s = read(); cb(s.games[id] ? clone(s.games[id]) : null); });
    },
    watchHand(id, uid, cb) {
      return watch(() => { const s = read(); cb(s.hands[id] && s.hands[id][uid] ? clone(s.hands[id][uid]) : null); });
    },
    // Full state, for the computer player's planning.
    fullState(id) {
      const s = read();
      const g = s.games[id];
      if (!g) return null;
      const hands = {};
      g.players.forEach((uid, i) => { if (s.hands[id][uid]) hands[i] = s.hands[id][uid]; });
      return clone({ g, hands, stock: s.stock[id] || [], tally: s.tally[id] || {} });
    },
    async actAs(id, seat, action) {
      const s = read();
      const g = s.games[id];
      if (!g) throw new FriendlyError('That game no longer exists.');
      const hands = {};
      g.players.forEach((uid, i) => { if (s.hands[id][uid]) hands[i] = s.hands[id][uid]; });
      const { state, touched } = E.apply({ g, hands, stock: s.stock[id] || [], tally: s.tally[id] || {} }, seat, action);
      s.games[id] = state.g;
      for (const st of touched.hands) s.hands[id][g.players[st]] = state.hands[st];
      if (touched.stock) s.stock[id] = state.stock;
      if (touched.tally) s.tally[id] = state.tally;
      write(s);
    },
    async act(id, action) {
      const s = read();
      const g = s.games[id];
      if (!g) throw new FriendlyError('That game no longer exists.');
      return api.actAs(id, g.players.indexOf(getUser().uid), action);
    },
  };
  return api;
}
