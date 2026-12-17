// A computer opponent for practice games. It plans a whole turn by simulating moves with
// the rules engine, so it can never make an illegal play.
import * as E from './engine.js';

export const tryApply = (st, seat, action, rng) => {
  try {
    return E.apply(st, seat, action, rng).state;
  } catch (e) {
    if (e && e.name === 'RuleError') return null;
    throw e;
  }
};

const naturalsOf = (hand, r) => hand.filter((c) => !E.isWild(c) && E.rank(c) === r);
const wildsOf = (hand) => hand.filter(E.isWild);

function rankCounts(hand) {
  const m = new Map();
  for (const c of hand) {
    if (E.isWild(c) || E.isThree(c)) continue;
    m.set(E.rank(c), (m.get(E.rank(c)) || 0) + 1);
  }
  return m;
}

// Lay down melds, add to melds, and (when the team can) work toward going out.
// The bot keeps one unfinished meld per rank: cards of a rank it already has going join it.
export function joinOpen(state, seat, a) {
  const g = state.g;
  const team = g.teams[E.teamIndexOf(g, seat)];
  if (a.type === 'pickup' && a.target == null && team.down) {
    const top = g.pile[g.pile.length - 1];
    const open = top && E.openMeldOf(team.melds, E.rank(top));
    return open ? { ...a, target: open.id } : a;
  }
  if (a.type === 'meld' && a.target == null) {
    const nat = a.cards.filter((c) => !E.isWild(c));
    const r = nat.length && nat.every((c) => E.rank(c) === E.rank(nat[0])) ? E.rank(nat[0]) : null;
    const pool = team.down ? team.melds : (g.turnState?.staged || []);
    const open = r && E.openMeldOf(pool, r);
    return open ? { ...a, target: open.id } : a;
  }
  return a;
}

export function playGreedy(start, seat, rng) {
  let cur = start;
  const actions = [];
  const step = (a0) => {
    const a = joinOpen(cur, seat, a0);
    const next = tryApply(cur, seat, a, rng);
    if (!next) return false;
    cur = next;
    actions.push(a);
    return true;
  };
  for (let guard = 0; guard < 60; guard++) {
    const g = cur.g;
    if (g.status !== 'playing' || g.turn !== seat || g.phase !== 'play') break;
    const ti = E.teamIndexOf(g, seat);
    const team = g.teams[ti];
    const hand = cur.hands[seat].hand;

    if (!team.down) {
      // Plan a set of new melds worth at least the round minimum.
      const min = E.minFor(g);
      const plan = [];
      let pts = E.stagedPoints(g);
      const counts = [...rankCounts(hand).entries()].sort((a, b) => E.value(`${b[0]}-S-0`) * b[1] - E.value(`${a[0]}-S-0`) * a[1]);
      const used = new Set();
      for (const [r, n] of counts) {
        if (n >= 3) {
          const cards = naturalsOf(hand, r);
          plan.push(cards);
          cards.forEach((c) => used.add(c));
          pts += E.meldPoints(cards);
        }
      }
      let wilds = wildsOf(hand);
      if (pts < min) {
        for (const [r, n] of counts) {
          if (n === 2 && wilds.length && pts < min) {
            const cards = [...naturalsOf(hand, r), wilds[0]];
            wilds = wilds.slice(1);
            plan.push(cards);
            pts += E.meldPoints(cards);
          }
        }
      }
      if (pts < min) {
        // Boost existing planned melds with spare wilds.
        for (const cards of plan) {
          while (wilds.length && pts < min) {
            const nat = cards.filter((c) => !E.isWild(c)).length;
            const w = cards.length - nat;
            if (w + 1 >= nat || w + 1 > E.MAX_WILDS) break;
            cards.push(wilds[0]);
            pts += E.value(wilds[0]);
            wilds = wilds.slice(1);
          }
        }
      }
      if (pts < min || !plan.length) break;
      let ok = true;
      for (const cards of plan) if (!step({ type: 'meld', cards })) { ok = false; break; }
      if (!ok || !cur.g.teams[ti].down) {
        // Couldn't make it work: take back anything staged.
        for (const m of [...(cur.g.turnState.staged || [])]) if (!m.locked) step({ type: 'unstage', meldId: m.id });
        break;
      }
      continue;
    }

    let progress = false;
    // 1. Natural cards onto existing melds (open melds first).
    const melds = [...team.melds].sort((a, b) => E.isBook(a) - E.isBook(b));
    for (const c of hand) {
      if (E.isWild(c) || E.isThree(c)) continue;
      const target = melds.find((m) => m.r === E.rank(c));
      if (target && step({ type: 'meld', cards: [c], target: target.id })) { progress = true; break; }
    }
    if (progress) continue;
    // 2. New melds from three or more naturals.
    for (const [r, n] of rankCounts(hand)) {
      if (n >= 3 && step({ type: 'meld', cards: naturalsOf(hand, r) })) { progress = true; break; }
    }
    if (progress) continue;
    // 3. Wild cards to finish books (dirty ones, or ones close to done).
    const wilds = wildsOf(hand);
    if (wilds.length) {
      const req = E.requirements(team);
      const open = team.melds.filter((m) => !E.isBook(m)).sort((a, b) => b.cards.length - a.cards.length);
      for (const m of open) {
        const need = E.BOOK_SIZE - m.cards.length;
        const dirtyAlready = !E.isClean(m);
        const wantDirty = req.dirty < 2 || m.r === '7' || dirtyAlready;
        if (need <= wilds.length && wantDirty) {
          if (step({ type: 'meld', cards: wilds.slice(0, need), target: m.id })) { progress = true; break; }
        }
      }
      if (!progress && hand.length > 5) {
        // Pair + wild makes a new meld when the hand is getting big.
        for (const [r, n] of rankCounts(hand)) {
          if (n === 2 && step({ type: 'meld', cards: [...naturalsOf(hand, r), wilds[0]] })) { progress = true; break; }
        }
      }
      if (!progress && E.requirements(team).met && cur.hands[seat].inFoot) {
        // Going out: dump wilds anywhere they fit.
        for (const m of team.melds) {
          if (step({ type: 'meld', cards: [wilds[0]], target: m.id })) { progress = true; break; }
        }
      }
    }
    if (!progress) break;
  }
  return { state: cur, actions };
}

// Which card to throw away: red 3s first, then black 3s, then lonely low cards. Never wilds if avoidable.
function discardOrder(st, seat) {
  const hand = st.hands[seat].hand;
  const g = st.g;
  const ti = E.teamIndexOf(g, seat);
  const counts = rankCounts(hand);
  const ours = new Set(g.teams[ti].melds.map((m) => m.r));
  const theirs = new Set(g.teams.filter((_, i) => i !== ti).flatMap((t) => t.melds.map((m) => m.r)));
  const score = (c) => {
    if (E.isThree(c)) return E.isRed(c) ? -2000 : -1000;
    if (E.isWild(c)) return 5000 + E.value(c);
    const r = E.rank(c);
    let s = (counts.get(r) || 0) * 40;
    if (ours.has(r)) s += 60;
    if (theirs.has(r)) s += 25; // don't feed the other side
    if (r === '7') s += 30;
    s -= E.value(c);
    return s;
  };
  return [...hand].sort((a, b) => score(a) - score(b));
}

// Plan the bot's whole turn. Returns the list of actions to perform in order.
export function planTurn(state, seat, rng = E.defaultRng) {
  const g = state.g;
  if (g.status === 'spinning') return g.spins[seat] === undefined ? [{ type: 'spin', value: E.randomSpin(rng) }] : [];
  if (g.status !== 'playing' || g.turn !== seat) return [];
  let cur = state;
  const actions = [];
  const step = (a0) => {
    const a = joinOpen(cur, seat, a0);
    const next = tryApply(cur, seat, a, rng);
    if (!next) return false;
    cur = next;
    actions.push(a);
    return true;
  };

  if (g.phase === 'draw') {
    let picked = false;
    const top = g.pile[g.pile.length - 1];
    const hand = cur.hands[seat].hand;
    if (top && !E.isWild(top) && !E.isThree(top) && g.pile.length >= 2) {
      const nat = naturalsOf(hand, E.rank(top));
      if (nat.length >= 2) {
        const pick = { type: 'pickup', naturals: nat.slice(0, 2) };
        const sim = tryApply(cur, seat, pick, rng);
        if (sim) {
          const after = playGreedy(sim, seat, rng);
          const ti = E.teamIndexOf(g, seat);
          if (after.state.g.teams[ti].down) {
            actions.push(pick, ...after.actions);
            cur = after.state;
            picked = true;
          }
        }
      }
    }
    if (!picked && !step({ type: 'draw' })) return actions;
    if (cur.g.status !== 'playing') return actions;
  }

  const res = playGreedy(cur, seat, rng);
  cur = res.state;
  actions.push(...res.actions);

  if (cur.g.status === 'playing' && cur.g.turn === seat && cur.g.phase === 'play') {
    for (const m of [...(cur.g.turnState.staged || [])]) if (!m.locked) step({ type: 'unstage', meldId: m.id });
    if (cur.g.turnState.pickup && cur.g.turnState.staged.length) step({ type: 'cancelPickup' });
    if (cur.g.phase === 'draw') { if (!step({ type: 'draw' })) return actions; }
    for (const c of discardOrder(cur, seat)) if (step({ type: 'discard', card: c })) break;
  }
  return actions;
}

export const BOT_UID = 'bot-rook';
export const BOT_NAME = 'Rook';
