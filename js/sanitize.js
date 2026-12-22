// Game data from the server, cleaned before anything draws it.
//
// Any seated player can write a game document directly (the rules engine runs in each
// player's app), so a tampered document must never reach the page as HTML. Everything is
// checked against the shapes js/engine.js produces: cards must look like cards, ranks must
// be ranks, numbers must be numbers, and labels are limited to known values. Anything else
// is dropped or replaced with a safe default.
import { RANKS, REACTIONS } from './engine.js';

const CARD_RE = /^(?:(?:A|[2-9]|10|J|Q|K)-[SHDC]|JK-X)-\d{1,4}$/;
const MELD_RANKS = new Set(RANKS.filter((r) => r !== '2' && r !== '3'));
const STATUS = new Set(['spinning', 'playing', 'roundEnd', 'over', 'ended']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const isCard = (c) => typeof c === 'string' && CARD_RE.test(c);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const int = (v, d = 0) => Math.trunc(num(v, d));
const optInt = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
const text = (v, max = 160) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const cards = (v) => arr(v).filter(isCard);
const ints = (v) => arr(v).map((x) => optInt(x)).filter((x) => x !== null);
const id = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : '');

function meld(m) {
  const o = obj(m);
  const out = { id: int(o.id), r: MELD_RANKS.has(o.r) ? o.r : '4', cards: cards(o.cards) };
  if (o.locked) out.locked = true;
  return out;
}

function seatMap(v, fn) {
  const out = {};
  for (const [k, x] of Object.entries(obj(v))) if (/^\d$/.test(k)) out[k] = fn(x);
  return out;
}

export function cleanGame(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw;
  const players = arr(g.players).map((p) => text(p, 128)).filter(Boolean);
  const names = {};
  for (const p of players) names[p] = text(obj(g.names)[p], 24) || 'Player';
  const teams = arr(g.teams).map((t) => ({
    seats: ints(obj(t).seats).filter((s) => s >= 0 && s < players.length),
    melds: arr(obj(t).melds).map(meld),
    down: !!obj(t).down,
  }));
  const ts = obj(g.turnState);
  const pickup = ts.pickup && typeof ts.pickup === 'object' ? { taken: cards(ts.pickup.taken), naturals: cards(ts.pickup.naturals) } : null;
  const lt = g.lastTurn && typeof g.lastTurn === 'object'
    ? { seat: optInt(g.lastTurn.seat), melds: ints(g.lastTurn.melds), lines: arr(g.lastTurn.lines).map((l) => text(l)).slice(-20) }
    : null;
  const out = {
    id: id(g.id), name: text(g.name, 40) || 'Hand & Foot', createdBy: text(g.createdBy, 128),
    createdAt: num(g.createdAt), updatedAt: num(g.updatedAt),
    players, names,
    mode: g.mode === 'partners' ? 'partners' : 'solo',
    teams,
    status: STATUS.has(g.status) ? g.status : 'ended',
    round: Math.max(0, Math.min(3, int(g.round))),
    mins: arr(g.mins).length ? arr(g.mins).map((m) => int(m)) : [50, 90, 120, 150],
    spins: seatMap(g.spins, (v) => int(v)),
    turn: Math.max(0, Math.min(Math.max(0, players.length - 1), int(g.turn))),
    phase: g.phase === 'play' ? 'play' : 'draw',
    pile: cards(g.pile),
    stockCount: Math.max(0, int(g.stockCount)),
    counts: seatMap(g.counts, (c) => ({ hand: Math.max(0, int(obj(c).hand)), foot: Math.max(0, int(obj(c).foot)), inFoot: !!obj(c).inFoot })),
    turnState: { staged: arr(ts.staged).map(meld), pickup, touched: ints(ts.touched), lines: arr(ts.lines).map((l) => text(l)).slice(-20) },
    lastTurn: lt,
    results: arr(g.results).map((r) => ({
      round: int(obj(r).round), out: optInt(obj(r).out), stockLeft: optInt(obj(r).stockLeft),
      rows: arr(obj(r).rows).map((w) => {
        const o = obj(w);
        return { clean: int(o.clean), dirty: int(o.dirty), bookPts: int(o.bookPts), cardPts: int(o.cardPts), out: int(o.out), spin: int(o.spin), penalty: int(o.penalty), total: int(o.total) };
      }),
    })),
    totals: teams.map((_, i) => int(arr(g.totals)[i])),
    log: arr(g.log).map((e) => ({ s: optInt(obj(e).s), t: text(obj(e).t) })).slice(-20),
    seq: int(g.seq),
    nextMeldId: int(g.nextMeldId, 1),
  };
  if (Array.isArray(g.winners)) out.winners = ints(g.winners);
  if (g.rematch) out.rematch = id(g.rematch) || undefined;
  if (g.endedBy !== undefined && g.endedBy !== null) out.endedBy = optInt(g.endedBy);
  if (g.reaction && REACTIONS.includes(g.reaction.e)) out.reaction = { s: int(g.reaction.s), e: g.reaction.e, n: int(g.reaction.n) };
  if (g.practice) out.practice = true;
  return out;
}

export function cleanHand(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return { hand: cards(raw.hand), foot: cards(raw.foot), inFoot: !!raw.inFoot };
}

// A profile name is shown everywhere; only plain names are allowed (the rules agree).
export function cleanProfile(p) {
  const o = obj(p);
  const name = text(o.name, 24);
  if (!/^[A-Za-z0-9][A-Za-z0-9 .'’-]*$/.test(name)) return null;
  return { ...o, name, uid: text(o.uid, 128) };
}
