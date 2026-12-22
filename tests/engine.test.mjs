import assert from 'node:assert/strict';
import test from 'node:test';
import * as E from '../js/engine.js';

// Seeded RNG so tests are repeatable.
function rng(seed = 1) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
}

function startGame(n = 2, seed = 7) {
  const players = Array.from({ length: n }, (_, i) => `u${i}`);
  const names = Object.fromEntries(players.map((p, i) => [p, `P${i}`]));
  let state = { g: E.createGame({ id: 'g1', players, names, createdBy: 'u0' }), hands: {}, stock: [], tally: {} };
  const r = rng(seed);
  for (let s = 0; s < n; s++) state = E.apply(state, s, { type: 'spin', value: s === 0 ? 22 : 20 }, r).state;
  return state;
}

// Helper: force a hand for a seat.
const setHand = (state, seat, hand, extra = {}) => {
  state.hands[seat] = { hand, foot: extra.foot ?? ['K-S-900'], inFoot: !!extra.inFoot };
  return state;
};

test('spinning deals 11 + 11 to everyone once all have spun', () => {
  const st = startGame(4);
  assert.equal(st.g.status, 'playing');
  for (let s = 0; s < 4; s++) {
    assert.equal(st.hands[s].hand.length, 11);
    assert.equal(st.hands[s].foot.length, 11);
  }
  assert.equal(st.g.pile.length, 1);
  assert.equal(st.stock.length + 4 * 22 + 1, 4 * 54);
  assert.equal(st.g.stockCount, st.stock.length);
  assert.equal(st.g.teams.length, 2);
  assert.deepEqual(st.g.teams[0].seats, [0, 2]);
});

test('every game uses four decks, for 2 or 4 players', () => {
  for (const n of [2, 4]) {
    const st = startGame(n);
    const inPlay = st.stock.length + n * 22 + st.g.pile.length;
    assert.equal(inPlay, 4 * 54, `${n} players`);
  }
});

test('the round only ends early when someone goes out, and records cards left in the stock', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [book(1, '7'), book(2, 'K'), book(3, 'Q'), book(4, 'J', true), book(5, '9', true)];
  setHand(st, 0, ['5-S-1'], { inFoot: true, foot: [] });
  const r = E.apply(st, 0, { type: 'discard', card: '5-S-1' }).state;
  assert.equal(r.g.results[0].out, 0);
  assert.equal(r.g.results[0].stockLeft, st.stock.length);
});

test('cannot spin twice, and values must be on the wheel', () => {
  const players = ['a', 'b'];
  let state = { g: E.createGame({ id: 'x', players, names: { a: 'A', b: 'B' } }), hands: {}, stock: [], tally: {} };
  state = E.apply(state, 0, { type: 'spin', value: 21 }).state;
  assert.throws(() => E.apply(state, 0, { type: 'spin', value: 22 }), /already spun/);
  assert.throws(() => E.apply(state, 1, { type: 'spin', value: 99 }), /isn’t on the wheel/);
});

test('draw takes two from the stock and only on your turn', () => {
  let st = startGame(2);
  assert.throws(() => E.apply(st, 1, { type: 'draw' }), /not your turn/);
  const before = st.stock.length;
  st = E.apply(st, 0, { type: 'draw' }).state;
  assert.equal(st.hands[0].hand.length, 13);
  assert.equal(st.stock.length, before - 2);
  assert.equal(st.g.phase, 'play');
  assert.throws(() => E.apply(st, 0, { type: 'draw' }), /already drawn/);
});

test('meld validation: 3s, wild ratio, max wilds', () => {
  let st = startGame(2);
  st.g.teams[0].down = true;
  st.g.phase = 'play';
  setHand(st, 0, ['3-S-1', '3-C-2', '3-D-3', '8-S-4', '8-H-5', '2-C-6', 'JK-X-7', '9-S-8', '9-H-9', '9-D-10', '2-H-11', '2-S-12', 'JK-X-13', '9-C-14', '9-C-15']);
  assert.throws(() => E.apply(st, 0, { type: 'meld', cards: ['3-S-1', '3-C-2', '3-D-3'] }), /3s can’t/);
  assert.throws(() => E.apply(st, 0, { type: 'meld', cards: ['8-S-4', '2-C-6', 'JK-X-7'] }), /more natural/);
  assert.throws(() => E.apply(st, 0, { type: 'meld', cards: ['8-S-4', '8-H-5'] }), /at least 3/);
  const ok = E.apply(st, 0, { type: 'meld', cards: ['8-S-4', '8-H-5', '2-C-6'] }).state;
  assert.equal(ok.g.teams[0].melds.length, 1);
  // No fixed cap on wilds: only more naturals than wilds.
  assert.throws(
    () => E.apply(st, 0, { type: 'meld', cards: ['9-S-8', '9-H-9', '9-D-10', '9-C-14', '2-H-11', '2-S-12', 'JK-X-13', '2-C-6'] }),
    /more natural/,
  );
  const four = E.apply(st, 0, { type: 'meld', cards: ['9-S-8', '9-H-9', '9-D-10', '9-C-14', '9-C-15', '2-H-11', '2-S-12', 'JK-X-13', '2-C-6'] }).state;
  assert.equal(four.g.teams[0].melds[0].cards.length, 9, '5 naturals + 4 wilds is fine');
});

test('books can grow past 7 and a second meld of the same rank can be started', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [{ id: 50, r: '7', cards: ['7-S-1', '7-S-2', '7-S-3', '7-H-4', '7-H-5', '7-D-6', '7-D-7'] }];
  setHand(st, 0, ['7-C-8', '7-C-9', '7-C-10', '7-H-11', 'Q-S-12', '2-S-13']);
  // add one more natural to the finished clean book
  let r = E.apply(st, 0, { type: 'meld', cards: ['7-C-8'], target: 50 }).state;
  assert.equal(r.g.teams[0].melds[0].cards.length, 8);
  // start a whole new pile of 7s
  r = E.apply(r, 0, { type: 'meld', cards: ['7-C-9', '7-C-10', '7-H-11'] }).state;
  assert.equal(r.g.teams[0].melds.length, 2);
  assert.equal(r.g.teams[0].melds[1].r, '7');
  // wilds can't go on a clean book
  assert.throws(() => E.apply(r, 0, { type: 'meld', cards: ['2-S-13'], target: 50 }), /clean book/);
  // but can go on the open meld
  r = E.apply(r, 0, { type: 'meld', cards: ['2-S-13'], target: r.g.teams[0].melds[1].id }).state;
  assert.equal(r.g.teams[0].melds[1].cards.length, 4);
});

test('going down: staged melds commit once the minimum is reached', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  setHand(st, 0, ['K-S-1', 'K-H-2', 'K-D-3', 'A-S-4', 'A-H-5', 'A-D-6', '5-S-7', '9-S-8']);
  // 30 points: staged, not down
  st = E.apply(st, 0, { type: 'meld', cards: ['K-S-1', 'K-H-2', 'K-D-3'] }).state;
  assert.equal(st.g.teams[0].down, false);
  assert.equal(st.g.turnState.staged.length, 1);
  assert.throws(() => E.apply(st, 0, { type: 'discard', card: '9-S-8' }), /staged/);
  // take it back works
  const back = E.apply(st, 0, { type: 'unstage', meldId: st.g.turnState.staged[0].id }).state;
  assert.equal(back.hands[0].hand.length, 8);
  // add aces: 30 + 60 = 90 >= 50 -> down
  st = E.apply(st, 0, { type: 'meld', cards: ['A-S-4', 'A-H-5', 'A-D-6'] }).state;
  assert.equal(st.g.teams[0].down, true);
  assert.equal(st.g.teams[0].melds.length, 2);
  assert.equal(st.g.turnState.staged.length, 0);
  st = E.apply(st, 0, { type: 'discard', card: '9-S-8' }).state;
  assert.equal(st.g.turn, 1);
  assert.equal(st.g.pile.at(-1), '9-S-8');
});

test('pickup: needs two matching naturals, takes top 7, not a wild or 3', () => {
  let st = startGame(2);
  st.g.teams[0].down = true;
  st.g.pile = ['4-S-1', '5-S-2', '6-S-3', '7-S-4', '8-S-5', '9-S-6', '10-S-7', 'J-S-8', 'Q-S-9'];
  setHand(st, 0, ['Q-H-10', 'Q-D-11', '5-C-12']);
  assert.throws(() => E.apply(st, 0, { type: 'pickup', naturals: ['Q-H-10'] }), /two natural/);
  const r = E.apply(st, 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'] }).state;
  assert.equal(r.g.pile.length, 2);
  assert.deepEqual(r.g.pile, ['4-S-1', '5-S-2']);
  assert.equal(r.hands[0].hand.length, 1 + 6);
  assert.equal(r.g.teams[0].melds[0].cards.length, 3);
  st.g.pile = ['4-S-1', '2-S-2'];
  assert.throws(() => E.apply(st, 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'] }), /wild/);
  st.g.pile = ['4-S-1', '3-S-2'];
  assert.throws(() => E.apply(st, 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'] }), /3 is on top/);
});

test('pickup before going down is staged and can be put back', () => {
  let st = startGame(2);
  st.g.pile = ['4-S-1', '5-S-2', '6-S-3', 'Q-S-9'];
  setHand(st, 0, ['Q-H-10', 'Q-D-11', '5-C-12']);
  let r = E.apply(st, 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'] }).state;
  assert.equal(r.g.teams[0].down, false);
  assert.equal(r.g.turnState.staged[0].locked, true);
  assert.throws(() => E.apply(r, 0, { type: 'unstage', meldId: r.g.turnState.staged[0].id }), /stays put/);
  r = E.apply(r, 0, { type: 'cancelPickup' }).state;
  assert.deepEqual(r.g.pile, ['4-S-1', '5-S-2', '6-S-3', 'Q-S-9']);
  assert.equal(r.g.phase, 'draw');
  assert.equal(r.hands[0].hand.length, 3);
});

test('discarding the last hand card picks up the foot and ends the turn', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  setHand(st, 0, ['9-S-1'], { foot: ['4-S-2', '4-H-3'] });
  st = E.apply(st, 0, { type: 'discard', card: '9-S-1' }).state;
  assert.equal(st.hands[0].inFoot, true);
  assert.deepEqual(st.hands[0].hand, ['4-S-2', '4-H-3']);
  assert.equal(st.g.turn, 1);
  assert.equal(st.g.counts[0].inFoot, true);
});

test('melding out of your hand picks up the foot and you keep playing', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  setHand(st, 0, ['9-S-1', '9-H-2', '9-D-3'], { foot: ['4-S-2', '4-H-3'] });
  st = E.apply(st, 0, { type: 'meld', cards: ['9-S-1', '9-H-2', '9-D-3'] }).state;
  assert.equal(st.hands[0].inFoot, true);
  assert.equal(st.g.turn, 0);
  assert.equal(st.g.phase, 'play');
});

test('cannot go out without the required books', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  setHand(st, 0, ['9-S-1'], { inFoot: true, foot: [] });
  assert.throws(() => E.apply(st, 0, { type: 'discard', card: '9-S-1' }), /needs a 7s book/);
});

test('in the foot you cannot meld down to one card before your books are done', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [{ id: 60, r: '6', cards: ['6-S-1', '6-H-2', '6-D-3'] }];
  setHand(st, 0, ['6-C-4', '5-S-5'], { inFoot: true, foot: [] });
  assert.throws(() => E.apply(st, 0, { type: 'meld', cards: ['6-C-4'], target: 60 }), /Keep at least 2 cards/);
  // with 3 cards it's fine to meld one
  setHand(st, 0, ['6-C-4', '5-S-5', '9-S-6'], { inFoot: true, foot: [] });
  const r = E.apply(st, 0, { type: 'meld', cards: ['6-C-4'], target: 60 }).state;
  assert.equal(r.hands[0].hand.length, 2);
});

const book = (id, r, wild = false) => ({ id, r, cards: Array.from({ length: 7 }, (_, i) => (wild && i === 0 ? `2-S-${id}${i}` : `${r}-H-${id}${i}`)) });

test('requirements: 7s book plus 2 clean and 2 dirty', () => {
  const team = { melds: [book(1, '7'), book(2, 'K'), book(3, 'Q'), book(4, 'J', true), book(5, '9', true)] };
  assert.equal(E.requirements(team).met, true);
  const noSevens = { melds: [book(2, 'K'), book(3, 'Q'), book(4, 'J', true), book(5, '9', true)] };
  assert.equal(E.requirements(noSevens).met, false);
  // 7s books never count toward the clean/dirty books, even a second one
  const twoSevens = { melds: [book(1, '7', true), book(2, '7'), book(3, 'Q'), book(4, 'J', true), book(5, '9', true)] };
  const r = E.requirements(twoSevens);
  assert.equal(r.clean, 1);
  assert.equal(r.met, false);
  const enough = { melds: [book(1, '7', true), book(2, '7'), book(3, 'Q'), book(6, 'K'), book(4, 'J', true), book(5, '9', true)] };
  assert.equal(E.requirements(enough).met, true);
});

test('going out scores books, cards, bonus, spin bonus and penalties', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [book(1, '7'), book(2, 'K'), book(3, 'Q'), book(4, 'J', true), book(5, '9', true)];
  setHand(st, 0, ['5-S-1'], { inFoot: true, foot: [] });
  // seat 1 holds a red 3 and a joker
  st.hands[1] = { hand: ['3-H-1', 'JK-X-2'], foot: [], inFoot: true };
  st.tally[1] = 350;
  const r = E.apply(st, 0, { type: 'discard', card: '5-S-1' }).state;
  assert.equal(r.g.status, 'roundEnd');
  const row = r.g.results[0].rows[0];
  assert.equal(row.clean, 3);
  assert.equal(row.dirty, 2);
  assert.equal(row.bookPts, 3 * 500 + 2 * 300);
  assert.equal(row.out, 100);
  assert.equal(row.spin, 100); // seat 0 spun 22
  assert.equal(row.penalty, 0);
  const opp = r.g.results[0].rows[1];
  assert.equal(opp.penalty, 350);
  assert.equal(opp.spin, 0);
  assert.equal(r.g.totals[1], -350);
  // next round
  const n = E.apply(r, 1, { type: 'nextRound' }).state;
  assert.equal(n.g.round, 1);
  assert.equal(n.g.status, 'spinning');
});

test('the last turn records which melds changed and what happened', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [{ id: 70, r: 'K', cards: ['K-S-1', 'K-H-2', 'K-D-3'] }];
  setHand(st, 0, ['K-C-4', '9-S-5', '9-H-6', '9-D-7', '4-S-8']);
  st = E.apply(st, 0, { type: 'meld', cards: ['K-C-4'], target: 70 }).state;
  st = E.apply(st, 0, { type: 'meld', cards: ['9-S-5', '9-H-6', '9-D-7'] }).state;
  st = E.apply(st, 0, { type: 'discard', card: '4-S-8' }).state;
  assert.equal(st.g.lastTurn.seat, 0);
  assert.equal(st.g.lastTurn.melds.length, 2);
  assert.ok(st.g.lastTurn.lines.some((l) => /discarded/.test(l)));
  assert.deepEqual(st.g.turnState.touched, []);
});

test('reactions and rematch links', () => {
  let st = startGame(2);
  const before = st.g.updatedAt;
  st = E.apply(st, 1, { type: 'react', emoji: '🔥' }).state;
  assert.deepEqual([st.g.reaction.s, st.g.reaction.e, st.g.reaction.n], [1, '🔥', 1]);
  assert.throws(() => E.apply(st, 1, { type: 'react', emoji: 'x' }), /isn’t available/);
  assert.throws(() => E.apply(st, 0, { type: 'setRematch', id: 'abc' }), /isn’t over/);
  st.g.status = 'over';
  st = E.apply(st, 0, { type: 'setRematch', id: 'abc' }).state;
  st = E.apply(st, 1, { type: 'setRematch', id: 'zzz' }).state;
  assert.equal(st.g.rematch, 'abc');
  void before;
});

test('any player can end a game early', () => {
  let st = startGame(2);
  st = E.apply(st, 1, { type: 'endGame' }).state;
  assert.equal(st.g.status, 'ended');
  assert.equal(st.g.endedBy, 1);
  assert.throws(() => E.apply(st, 0, { type: 'draw' }), /isn’t in play/);
  assert.throws(() => E.apply(st, 0, { type: 'endGame' }), /already finished/);
  // works while spinning too
  const players = ['a', 'b'];
  let sp = { g: E.createGame({ id: 'y', players, names: { a: 'A', b: 'B' } }), hands: {}, stock: [], tally: {} };
  sp = E.apply(sp, 0, { type: 'endGame' }).state;
  assert.equal(sp.g.status, 'ended');
});

test('empty stock ends the round', () => {
  let st = startGame(2);
  st.stock = [];
  const r = E.apply(st, 0, { type: 'draw' }).state;
  assert.equal(r.g.status, 'roundEnd');
  assert.equal(r.g.results[0].out, null);
});

test('game over after round 4', () => {
  let st = startGame(2);
  st.g.round = 3;
  st.stock = [];
  const r = E.apply(st, 0, { type: 'draw' }).state;
  assert.equal(r.g.status, 'over');
  assert.ok(Array.isArray(r.g.winners));
});

test('random full games never break invariants (fuzz)', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const n = seed % 2 ? 2 : 4;
    const R = rng(seed * 31);
    let st = startGame(n, seed);
    const total = E.DECKS * 54;
    let steps = 0;
    while (st.g.status === 'playing' && steps < 3000) {
      steps++;
      const seat = st.g.turn;
      const h = st.hands[seat];
      try {
        if (st.g.phase === 'draw') {
          st = E.apply(st, seat, { type: 'draw' }, R).state;
          continue;
        }
        // try to meld groups of 3+ naturals
        const groups = {};
        for (const c of h.hand) if (!E.isWild(c) && !E.isThree(c)) (groups[E.rank(c)] ||= []).push(c);
        let did = false;
        for (const [r, cs] of Object.entries(groups)) {
          const team = st.g.teams[E.teamIndexOf(st.g, seat)];
          const pool = team.down ? team.melds : st.g.turnState.staged;
          const target = pool.find((m) => m.r === r);
          try {
            if (target) { st = E.apply(st, seat, { type: 'meld', cards: cs, target: target.id }, R).state; did = true; break; }
            if (cs.length >= 3) { st = E.apply(st, seat, { type: 'meld', cards: cs }, R).state; did = true; break; }
          } catch (e) { if (!(e instanceof E.RuleError)) throw e; }
        }
        if (did) continue;
        // clear staged if we can't go down
        for (const m of [...st.g.turnState.staged]) st = E.apply(st, seat, { type: 'unstage', meldId: m.id }, R).state;
        const hh = st.hands[seat].hand;
        st = E.apply(st, seat, { type: 'discard', card: hh[Math.floor(R() * hh.length)] }, R).state;
      } catch (e) {
        if (!(e instanceof E.RuleError)) throw e;
        // stuck (e.g. last foot card without books): discard something else or break
        break;
      }
      // conservation of cards
      const inHands = Object.values(st.hands).reduce((a, x) => a + x.hand.length + x.foot.length, 0);
      const inMelds = st.g.teams.reduce((a, t) => a + t.melds.reduce((b, m) => b + m.cards.length, 0), 0)
        + st.g.turnState.staged.reduce((b, m) => b + m.cards.length, 0);
      assert.equal(inHands + inMelds + st.g.pile.length + st.stock.length, total, `seed ${seed} step ${steps}`);
      for (const t of st.g.teams) for (const m of t.melds) E.checkMeld(m.cards, { isNew: false });
    }
  }
});

test('a separate meld of the same rank is allowed; a target joins the open one', () => {
  let st = startGame(2);
  st.g.phase = 'play';
  st.g.teams[0].down = true;
  st.g.teams[0].melds = [{ id: 50, r: '10', cards: ['10-H-1', '10-D-2', '10-C-3'] }];
  setHand(st, 0, ['10-S-4', '10-H-5', '2-C-7', '10-D-6', '10-S-8', '10-C-9', '5-C-10']);
  let r = E.apply(st, 0, { type: 'meld', cards: ['10-S-4', '10-H-5', '2-C-7'], target: 50 }).state;
  assert.equal(r.g.teams[0].melds.length, 1);
  assert.equal(r.g.teams[0].melds[0].cards.length, 6);
  r = E.apply(r, 0, { type: 'meld', cards: ['10-D-6', '10-S-8', '10-C-9'] }).state;
  assert.equal(r.g.teams[0].melds.length, 2, 'player chose a separate 10s meld');
  assert.equal(E.openMeldOf(r.g.teams[0].melds, '10').id, 50);
});

test('pickup can join the unfinished meld of that rank, or start its own', () => {
  const base = () => {
    const st = startGame(2);
    st.g.teams[0].down = true;
    st.g.teams[0].melds = [{ id: 60, r: 'Q', cards: ['Q-S-1', 'Q-C-2', 'Q-D-3'] }];
    st.g.pile = ['4-S-4', 'Q-S-9'];
    setHand(st, 0, ['Q-H-10', 'Q-D-11', '5-C-12']);
    return st;
  };
  const joined = E.apply(base(), 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'], target: 60 }).state;
  assert.equal(joined.g.teams[0].melds.length, 1);
  assert.equal(joined.g.teams[0].melds[0].cards.length, 6);
  const apart = E.apply(base(), 0, { type: 'pickup', naturals: ['Q-H-10', 'Q-D-11'] }).state;
  assert.equal(apart.g.teams[0].melds.length, 2);
});

test('putting the pile back returns cards added to the pile meld', () => {
  let st = { g: E.createGame({ id: 'x', players: ['a', 'b'], names: { a: 'A', b: 'B' }, createdBy: 'a', mode: 'solo' }), hands: {}, stock: [], tally: {} };
  st = E.apply(st, 0, { type: 'spin', value: 20 }).state;
  st = E.apply(st, 1, { type: 'spin', value: 20 }).state;
  st.g.round = 3; st.g.turn = 0; st.g.phase = 'draw';
  st.g.pile = ['4-S-900', '5-H-901', '9-C-902', 'Q-D-903', 'K-H-904'];
  st.hands[0] = { hand: ['K-S-1', 'K-C-2', 'K-D-3', '2-C-4', '7-H-5', '8-H-6'], foot: st.hands[0].foot, inFoot: false };
  st = E.apply(st, 0, { type: 'pickup', naturals: ['K-S-1', 'K-C-2'] }).state;
  const id = st.g.turnState.staged[0].id;
  st = E.apply(st, 0, { type: 'meld', cards: ['K-D-3', '2-C-4'], target: id }).state;
  st = E.apply(st, 0, { type: 'cancelPickup' }).state;
  assert.deepEqual([...st.hands[0].hand].sort(), ['2-C-4', '7-H-5', '8-H-6', 'K-C-2', 'K-D-3', 'K-S-1']);
  assert.deepEqual(st.g.pile, ['4-S-900', '5-H-901', '9-C-902', 'Q-D-903', 'K-H-904']);
  assert.equal(st.g.phase, 'draw');
});
