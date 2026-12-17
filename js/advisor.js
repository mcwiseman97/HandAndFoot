// Auto-play planner for developer accounts. It sees everything (every hand, every foot and
// the real order of the draw pile), so instead of guessing it plays each option forward:
// how the draw or pickup turns out, which melds that allows, and, for every possible
// discard, what the next player would actually do with their real cards and real draw.
import * as E from './engine.js';
import { playGreedy, planTurn, tryApply } from './bot.js';

const rng = () => 0.5;
const naturalsOf = (hand, r) => hand.filter((c) => !E.isWild(c) && E.rank(c) === r);
const nameIn = (g, s) => ((g.names && g.names[g.players[s]]) || 'Player').split(' ')[0];
const faces = (cards) => cards.map(E.face).join(' ');

// How good the table is for a team: points laid down, books, and progress toward books.
function teamValue(g, ti) {
  const t = g.teams[ti];
  let v = t.down ? 60 : 0;
  for (const m of t.melds) {
    v += E.meldPoints(m.cards);
    if (E.isBook(m)) v += E.isClean(m) ? E.CLEAN_BOOK : E.DIRTY_BOOK;
    else v += (m.cards.length / E.BOOK_SIZE) ** 2 * (E.isClean(m) ? 260 : 180);
  }
  const req = E.requirements(t);
  if (req.met) v += 250;
  return v;
}

// Points a seat would lose if the round ended now (cards still in hand, plus an unplayed foot).
function seatCost(st, s) {
  const h = st.hands[s];
  if (!h) return 0;
  return [...h.hand, ...(h.inFoot ? [] : h.foot)].reduce((a, c) => a + E.penalty(c), 0);
}

// One number for "how far ahead is my team", from my seat's point of view.
export function evaluate(st, me) {
  const g = st.g;
  const myT = E.teamIndexOf(g, me);
  if (g.status === 'roundEnd' || g.status === 'over') {
    const last = g.results[g.results.length - 1];
    return last.rows.reduce((a, r, ti) => a + (ti === myT ? r.total : -r.total), 0) * 1.2;
  }
  let v = 0;
  g.teams.forEach((t, ti) => {
    const sign = ti === myT ? 1 : -1;
    v += sign * teamValue(g, ti);
    for (const s of t.seats) {
      v -= sign * seatCost(st, s) * 0.45;
      const h = st.hands[s];
      if (h && h.inFoot) v += sign * Math.max(0, 14 - h.hand.length) * 12; // closer to going out
    }
  });
  return v;
}

// Simulate the next player's turn after a discard and score the result.
// Play the game forward with everyone using the practice bot's strategy (and the real cards),
// for a few turns or until the round ends, then score it. The first opponent turn is kept
// for the "why" text.
// Accuracy levels: how far ahead it looks (in turns) and how often it settles for a
// good move instead of the best one (a higher "loose" value means more human mistakes).
export const LEVELS = {
  low: { label: 'Low', depth: 2, loose: 120 },
  medium: { label: 'Medium', depth: 10, loose: 90 },
  mediumHigh: { label: 'Medium-high', depth: 24, loose: 260 },
  high: { label: 'High', depth: 400, loose: 0 },
};

// Pick from scored options: the best one at "loose" 0, otherwise sometimes a close runner-up.
function choose(options, loose, random) {
  if (!loose || options.length < 2) return options[0];
  const best = options[0].score;
  const weights = options.map((o) => Math.exp((o.score - best) / loose));
  let r = random() * weights.reduce((a, w) => a + w, 0);
  for (let i = 0; i < options.length; i++) { r -= weights[i]; if (r <= 0) return options[i]; }
  return options[0];
}

function lookahead(afterDiscard, me, depth) {
  let cur = afterDiscard;
  let next = null;
  let lines = [];
  for (let t = 0; t < depth && cur.g.status === 'playing'; t++) {
    const seat = cur.g.turn;
    for (const a of planTurn(cur, seat, rng)) {
      const nx = tryApply(cur, seat, a, rng);
      if (!nx) break;
      cur = nx;
    }
    if (t === 0) {
      next = seat;
      const lt = cur.g.lastTurn;
      lines = lt && lt.seat === seat ? lt.lines || [] : (cur.g.log || []).filter((l) => l.s === seat).slice(-4).map((l) => l.t);
    }
    if (cur.g.status === 'playing' && cur.g.turn === seat) break; // stuck: stop
  }
  return { score: evaluate(cur, me), next, lines };
}

// Melds for the rest of the turn, then the best discard.
function finishTurn(start, me, cfg, random) {
  const res = playGreedy(start, me, rng);
  let cur = res.state;
  const actions = [...res.actions];
  const step = (a) => { const nx = tryApply(cur, me, a, rng); if (!nx) return false; cur = nx; actions.push(a); return true; };
  const g = cur.g;
  if (g.status !== 'playing' || g.turn !== me) {
    return { actions, state: cur, score: evaluate(cur, me), discard: null, options: [] };
  }
  // Same clean-up as the practice bot: take back staged melds that didn't get the team down.
  for (const m of [...(cur.g.turnState.staged || [])]) if (!m.locked) step({ type: 'unstage', meldId: m.id });
  if (cur.g.turnState.pickup && cur.g.turnState.staged.length) return null; // pickup didn't work out
  const hand = cur.hands[me].hand;
  const options = [];
  for (const c of [...new Set(hand)]) {
    const after = tryApply(cur, me, { type: 'discard', card: c }, rng);
    if (!after) continue;
    const la = lookahead(after, me, cfg.depth);
    options.push({ card: c, score: la.score, next: la.next, nextLines: la.lines, state: after });
  }
  if (!options.length) return null;
  options.sort((a, b) => b.score - a.score);
  const pick = choose(options, cfg.loose, random);
  return { actions, state: cur, score: pick.score, discard: pick.card, options: [pick, ...options.filter((o) => o !== pick)] };
}

// Plan my whole turn. state = { g, hands (every seat), stock (real order), tally }.
export function planAutoTurn(state, me, level = 'high', random = Math.random) {
  const cfg = LEVELS[level] || LEVELS.high;
  const g = state.g;
  if (g.status !== 'playing' || g.turn !== me) return null;
  const tries = [];
  if (g.phase === 'draw') {
    const drawn = tryApply(state, me, { type: 'draw' }, rng);
    if (drawn) {
      const got = drawn.hands[me].hand.filter((c) => !state.hands[me].hand.includes(c));
      const fin = drawn.g.status === 'playing' ? finishTurn(drawn, me, cfg, random) : { actions: [], state: drawn, score: evaluate(drawn, me), discard: null, options: [] };
      if (fin) tries.push({ first: { type: 'draw' }, why: got.length ? `Draw 2: you’ll get ${faces(got)}.` : 'Draw: the draw pile is empty, so the round ends.', ...fin });
    }
    const top = g.pile[g.pile.length - 1];
    const nat = top ? naturalsOf(state.hands[me].hand, E.rank(top)) : [];
    if (top && nat.length >= 2 && !E.isWild(top) && !E.isThree(top)) {
      const team = g.teams[E.teamIndexOf(g, me)];
      const open = team.down ? E.openMeldOf(team.melds, E.rank(top)) : null;
      const pick = { type: 'pickup', naturals: nat.slice(0, 2), ...(open ? { target: open.id } : {}) };
      const picked = tryApply(state, me, pick, rng);
      if (picked) {
        const fin = finishTurn(picked, me, cfg, random);
        const taken = g.pile.slice(-E.PICKUP_COUNT);
        if (fin && fin.state.g.teams[E.teamIndexOf(g, me)].down) {
          tries.push({ first: pick, why: `Pick up the pile with your two ${E.rankName(E.rank(top))}: ${taken.length} cards (${faces(taken)}).`, ...fin });
        }
      }
    }
  } else {
    const fin = finishTurn(state, me, cfg, random);
    if (fin) tries.push({ first: null, why: 'You’ve already drawn this turn.', ...fin });
  }
  if (!tries.length) return null;
  tries.sort((a, b) => b.score - a.score);
  const best = choose(tries, cfg.loose, random);
  const alt = tries.find((t) => t !== best);
  const steps = [...(best.first ? [best.first] : []), ...best.actions];
  const meldLines = (best.state.g.turnState && best.state.g.turnState.lines ? best.state.g.turnState.lines : []).filter((t) => !/^drew|^picked up/.test(t)).map(clean);
  const reasons = [best.why];
  if (alt) {
    const d = Math.round(best.score - alt.score);
    const other = alt.first && alt.first.type === 'pickup' ? 'Picking up the pile' : 'Drawing';
    reasons.push(d >= 0 ? `${other} instead works out about ${d} points worse for your team.` : `${other} would be about ${-d} points better, but this level doesn’t always find the best move.`);
  }
  // Explain the discard: what the next player does after it, and why other cards are worse.
  const discards = (best.options || []).slice(0, 5).map((o) => ({
    card: o.card,
    score: Math.round(o.score),
    after: o.next == null ? 'The round ends.' : `Next, ${nameIn(g, o.next)} ${describe(o.nextLines)}.`,
  }));
  return {
    steps,
    meldLines,
    reasons,
    discard: best.discard,
    discards,
    goesOut: !best.discard && best.state.g.status !== 'playing',
    score: Math.round(best.score),
    seq: g.seq,
  };
}

const clean = (t) => t.replace(/ \(staged\)/g, '');
function describe(lines) {
  const keep = (lines || []).map(clean).filter((t) => !/^drew 2/.test(t) && !/^discarded/.test(t));
  if (!keep.length) return 'just draws and discards';
  const list = keep.slice(0, 3);
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0];
}
