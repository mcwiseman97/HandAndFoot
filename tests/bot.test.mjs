import assert from 'node:assert/strict';
import test from 'node:test';
import * as E from '../js/engine.js';
import { planTurn } from '../js/bot.js';

function rng(seed = 1) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
}

function playFullGame(seed, n) {
  const R = rng(seed);
  const players = Array.from({ length: n }, (_, i) => `b${i}`);
  const names = Object.fromEntries(players.map((p) => [p, p]));
  let st = { g: E.createGame({ id: 'x', players, names, mode: n === 4 ? 'partners' : 'solo' }), hands: {}, stock: [], tally: {} };
  let turns = 0;
  const outs = [];
  while (st.g.status !== 'over') {
    if (st.g.status === 'roundEnd') {
      outs.push(st.g.results.at(-1).out);
      st = E.apply(st, 0, { type: 'nextRound' }, R).state;
      continue;
    }
    if (st.g.status === 'spinning') {
      for (let s = 0; s < n; s++) for (const a of planTurn(st, s, R)) st = E.apply(st, s, a, R).state;
      continue;
    }
    const seat = st.g.turn;
    const before = { turn: st.g.turn, seq: st.g.seq, round: st.g.round, status: st.g.status };
    const plan = planTurn(st, seat, R);
    assert.ok(plan.length > 0, `seed ${seed}: empty plan`);
    for (const a of plan) st = E.apply(st, seat, a, R).state;
    const advanced = st.g.turn !== before.turn || st.g.status !== 'playing' || st.g.round !== before.round;
    assert.ok(advanced, `seed ${seed}: turn didn't finish (${JSON.stringify(plan.map((a) => a.type))})`);
    // card conservation
    const total = (n + 1) * 54;
    const inHands = Object.values(st.hands).reduce((a, x) => a + x.hand.length + x.foot.length, 0);
    const inMelds = st.g.teams.reduce((a, t) => a + t.melds.reduce((b, m) => b + m.cards.length, 0), 0);
    if (st.g.status === 'playing') assert.equal(inHands + inMelds + st.g.pile.length + st.stock.length, total, `seed ${seed}`);
    turns++;
    assert.ok(turns < 5000, 'game too long');
  }
  outs.push(st.g.results.at(-1).out);
  return { turns, outs, totals: st.g.totals };
}

test('bots play complete 2-player games without getting stuck', () => {
  let wentOut = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const r = playFullGame(seed, 2);
    wentOut += r.outs.filter((o) => o != null).length;
  }
  // The bot should be able to actually finish rounds, not just run out the stock.
  assert.ok(wentOut > 10, `bots went out only ${wentOut} times`);
});

test('bots play complete 4-player partner games', () => {
  for (let seed = 100; seed <= 108; seed++) playFullGame(seed, 4);
});
