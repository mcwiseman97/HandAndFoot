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

export function createPracticeBackend(getUser, sync = null) {
  let unsubSync = null;
  const push = (id) => {
    const me = getUser();
    if (!sync || !me) return;
    const s = read();
    const g = s.games[id];
    if (!g) { sync.remove(me.uid, id); return; }
    sync.save(me.uid, id, {
      state: JSON.stringify({ g, hands: s.hands[id], stock: s.stock[id], tally: s.tally[id] }),
      seq: g.seq || 0,
      updatedAt: g.updatedAt || Date.now(),
    });
  };
  const api = {
    // Start syncing this player's practice games with their account.
    startSync(uid) {
      if (unsubSync) unsubSync();
      unsubSync = null;
      if (!sync || !uid) return;
      let first = true;
      unsubSync = sync.watch(uid, (docs) => {
        const s = read();
        let changed = false;
        const remoteIds = new Set();
        for (const d of docs) {
          remoteIds.add(d.id);
          let data;
          try { data = JSON.parse(d.state); } catch { continue; }
          const local = s.games[d.id];
          if (!local || (local.seq || 0) < (d.seq || 0)) {
            s.games[d.id] = data.g; s.hands[d.id] = data.hands || {}; s.stock[d.id] = data.stock || []; s.tally[d.id] = data.tally || {};
            changed = true;
          }
        }
        if (first) {
          // Upload any practice games this device has that the account doesn't yet.
          for (const g of Object.values(s.games)) if (g.players.includes(uid) && !remoteIds.has(g.id)) push(g.id);
          first = false;
        }
        if (changed) write(s);
      });
    },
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
      push(id);
      return id;
    },
    async deleteGame(id) {
      const s = read();
      delete s.games[id]; delete s.hands[id]; delete s.stock[id]; delete s.tally[id];
      write(s);
      push(id);
    },
    watchGame(id, cb) {
      return watch(() => { const s = read(); cb(s.games[id] ? clone(s.games[id]) : null); });
    },
    async devFullState(id) { return api.fullState(id); },
    async peekStock(id) { const s = read(); return (s && s.stock[id]) || []; },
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
      push(id);
    },
    // Developer tools for practice games (only offered to developer accounts).
    async devEdit(id, kind, arg = {}) {
      const s = read();
      const g = s.games[id];
      if (!g) throw new FriendlyError('That game no longer exists.');
      const me = getUser();
      const seat = g.players.indexOf(me.uid);
      const myHand = s.hands[id][me.uid];
      const suits = ['S', 'H', 'D', 'C'];
      s.devN = (s.devN || 9000) + 1;
      const make = (r) => (r === 'JK' ? `JK-X-${s.devN}` : `${r}-${suits[s.devN % 4]}-${s.devN}`);
      const recount = () => {
        g.players.forEach((uid, st) => {
          const h = s.hands[id][uid];
          if (!h) return;
          g.counts[st] = { hand: h.hand.length, foot: h.foot.length, inFoot: !!h.inFoot };
          s.tally[id] = s.tally[id] || {};
          s.tally[id][st] = [...h.hand, ...h.foot].reduce((a, c) => a + E.penalty(c), 0);
        });
      };
      if (g.status !== 'playing' && kind !== 'endRound') throw new FriendlyError('Only while a round is being played.');
      if (kind === 'giveCard') {
        if (!myHand) throw new FriendlyError('No hand dealt yet.');
        myHand.hand.push(make(arg.rank));
      } else if (kind === 'stackTop') {
        s.stock[id] = [...(s.stock[id] || []), make(arg.rank)];
      } else if (kind === 'toFoot') {
        if (!myHand || myHand.inFoot) throw new FriendlyError('You’re already in your foot.');
        myHand.hand = [...myHand.foot];
        myHand.foot = [];
        myHand.inFoot = true;
      } else if (kind === 'endRound') {
        if (g.status !== 'playing') throw new FriendlyError('No round is being played.');
        recount();
        E.scoreRound({ g, hands: {}, stock: s.stock[id] || [], tally: s.tally[id] || {} }, null);
      } else {
        throw new FriendlyError('Unknown tool.');
      }
      if (kind !== 'endRound') recount();
      g.stockCount = (s.stock[id] || []).length;
      g.seq = (g.seq || 0) + 1;
      g.updatedAt = Date.now();
      write(s);
      push(id);
      return seat;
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
