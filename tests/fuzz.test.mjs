// Random-move fuzzer: thousands of random (often illegal) moves. Every state reached must
// keep all 216 cards exactly once, keep every meld legal, and only let a team go down or go
// out when the rules allow. Longer run: node tests/fuzz.test.mjs <seed> <games>
import test from 'node:test';
import * as E from '../js/engine.js';
let seed = Number(process.argv[2] || 7);
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
function allCards(st) {
  const out = [...st.stock, ...st.g.pile];
  for (const h of Object.values(st.hands)) out.push(...h.hand, ...h.foot);
  for (const t of st.g.teams) for (const m of t.melds) out.push(...m.cards);
  for (const m of st.g.turnState?.staged || []) out.push(...m.cards);
  return out;
}
function check(st, where) {
  if (st.g.status !== 'playing') return;
  const cards = allCards(st);
  const uniq = new Set(cards);
  if (cards.length !== 216 || uniq.size !== 216) throw new Error(`${where}: ${cards.length} cards, ${uniq.size} unique`);
  for (const [s, h] of Object.entries(st.hands)) {
    const c = st.g.counts[s];
    if (c && (c.hand !== h.hand.length || c.foot !== h.foot.length)) throw new Error(`${where}: counts out of sync for seat ${s}`);
  }
  if (st.g.stockCount !== st.stock.length) throw new Error(`${where}: stockCount ${st.g.stockCount} vs ${st.stock.length}`);
  for (const t of st.g.teams) for (const m of [...t.melds]) {
    try { E.checkMeld(m.cards, { isNew: false }); } catch (e) { throw new Error(`${where}: invalid meld ${m.cards.join(' ')}: ${e.message}`); }
    if (m.cards.length < 3) throw new Error(`${where}: meld under 3 cards`);
    if (E.meldRank(m.cards) !== m.r) throw new Error(`${where}: meld rank mismatch`);
  }
}
function checkTransition(before, after, seat, a, where) {
  const ti = E.teamIndexOf(before.g, seat);
  if (!before.g.teams[ti].down && after.g.teams[ti]?.down && after.g.round === before.g.round) {
    const pts = after.g.teams[ti].melds.reduce((x, m) => x + E.meldPoints(m.cards), 0);
    if (pts < before.g.mins[before.g.round]) throw new Error(`${where}: went down with ${pts} < ${before.g.mins[before.g.round]}`);
  }
  const res = after.g.results.length > before.g.results.length ? after.g.results[after.g.results.length - 1] : null;
  if (res && res.out != null) {
    const t = before.g.teams[E.teamIndexOf(before.g, res.out)];
    // requirements judged on the table as it stood when they went out
    const tAfter = { melds: [...t.melds] };
    if (!E.requirements(after.g.teams[E.teamIndexOf(after.g, res.out)] && { melds: [] }) && false) {}
  }
  const h = after.hands[seat];
  if (after.g.status === 'playing' && h && h.inFoot && h.hand.length === 1 && a.type !== 'discard' && after.g.turn === seat
      && !E.requirements(after.g.teams[ti]).met) throw new Error(`${where}: left with 1 card in foot without books`);
}
function candidates(st) {
  const g = st.g, seat = g.turn, h = st.hands[seat];
  const acts = [];
  if (g.phase === 'draw') {
    acts.push({ type: 'draw' });
    const top = g.pile[g.pile.length - 1];
    if (top) {
      const m = h.hand.filter((c) => !E.isWild(c) && E.rank(c) === E.rank(top));
      if (m.length >= 2) {
        acts.push({ type: 'pickup', naturals: m.slice(0, 2) });
        const ti = E.teamIndexOf(g, seat);
        for (const md of g.teams[ti].melds) acts.push({ type: 'pickup', naturals: m.slice(0, 2), target: md.id });
      }
    }
    return acts;
  }
  const byRank = {};
  for (const c of h.hand) (byRank[E.rank(c)] ||= []).push(c);
  const wilds = h.hand.filter(E.isWild);
  for (const [r, cs] of Object.entries(byRank)) {
    if (r === '2' || r === 'JK') continue;
    if (cs.length >= 2) acts.push({ type: 'meld', cards: [...cs, ...wilds.slice(0, Math.max(0, cs.length - 1))].slice(0, 3 + Math.floor(rnd() * 4)) });
    if (cs.length >= 3) acts.push({ type: 'meld', cards: cs });
    const ti = E.teamIndexOf(g, seat);
    const pool = g.teams[ti].down ? g.teams[ti].melds : g.turnState.staged;
    for (const md of pool) {
      acts.push({ type: 'meld', cards: [pick(cs)], target: md.id });
      if (wilds.length) acts.push({ type: 'meld', cards: [wilds[0]], target: md.id });
    }
  }
  for (const m of g.turnState.staged) acts.push({ type: 'unstage', meldId: m.id });
  if (g.turnState.pickup) { acts.push({ type: 'cancelPickup' }); acts.push({ type: 'cancelPickup' }); }
  for (let i = 0; i < 3; i++) acts.push({ type: 'discard', card: pick(h.hand) || 'x' });
  return acts;
}
test('random play keeps every card and every rule', () => {
let games = 0, moves = 0, rejected = 0, rounds = 0;
const N = Number(process.argv[3] || 8);
for (let gi = 0; gi < N; gi++) {
  const n = rnd() < 0.5 ? 2 : 4;
  const players = Array.from({ length: n }, (_, i) => `p${i}`);
  let st = { g: E.createGame({ id: 'g', players, names: Object.fromEntries(players.map((p) => [p, p])), createdBy: 'p0', mode: rnd() < 0.5 ? 'partners' : 'solo' }), hands: {}, stock: [], tally: {} };
  let guard = 0;
  while (st.g.status !== 'over' && guard++ < 6000) {
    const g = st.g;
    if (g.status === 'spinning') {
      for (let s = 0; s < n; s++) if (g.spins[s] === undefined) st = E.apply(st, s, { type: 'spin', value: pick(E.SPIN_VALUES) }, rnd).state;
      check(st, 'deal');
      continue;
    }
    if (g.status === 'roundEnd') { rounds++; st = E.apply(st, 0, { type: 'nextRound' }).state; continue; }
    const a = pick(candidates(st));
    try {
      const before = st, seat = g.turn;
      st = E.apply(st, g.turn, a, rnd).state; moves++;
      check(st, `${a.type} (game ${gi}, move ${moves})`);
      checkTransition(before, st, seat, a, `${a.type} (game ${gi}, move ${moves})`);
      if (st.g.results.length > before.g.results.length) {
        const res = st.g.results[st.g.results.length - 1];
        if (res.out != null) {
          // going out: the team had its books on the table at the moment of the last play
          const ti = E.teamIndexOf(before.g, res.out);
          const melds = before.g.teams[ti].melds.map((m) => ({ ...m }));
          if (a.type === 'meld' && a.target != null) { const m = melds.find((x) => x.id === a.target); if (m) m.cards = [...m.cards, ...a.cards]; }
          else if (a.type === 'meld') melds.push({ r: E.meldRank(a.cards), cards: a.cards });
          if (!E.requirements({ melds }).met) throw new Error(`went out without books (game ${gi})`);
        }
        const sum = res.rows.reduce((x, r) => x + r.total, 0);
        if (!Number.isFinite(sum)) throw new Error('bad score');
      }
    }
    catch (e) { if (e.name !== 'RuleError') throw e; rejected++; }
  }
  games++;
}
console.log(`# fuzz:  ${games} games, ${rounds} round ends, ${moves} moves applied, ${rejected} rejected`);
});
