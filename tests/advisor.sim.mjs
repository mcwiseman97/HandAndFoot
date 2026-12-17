// Auto-play (full information) vs the practice bot: legality, finishing turns, win rate.
// Run by hand: node tests/advisor.sim.mjs (takes a minute or two).
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { planTurn } from '../js/bot.js';
import { planAutoTurn } from '../js/advisor.js';

function rng(seed = 1) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
}

function play(seed, n, autoSeats) {
  const R = rng(seed);
  const players = Array.from({ length: n }, (_, i) => `p${i}`);
  const names = Object.fromEntries(players.map((p) => [p, p]));
  let st = { g: E.createGame({ id: 'x', players, names, mode: n === 4 ? 'partners' : 'solo' }), hands: {}, stock: [], tally: {} };
  let turns = 0, ms = 0, autoTurns = 0;
  while (st.g.status !== 'over') {
    if (st.g.status === 'roundEnd') { st = E.apply(st, 0, { type: 'nextRound' }, R).state; continue; }
    if (st.g.status === 'spinning') { for (let s = 0; s < n; s++) for (const a of planTurn(st, s, R)) st = E.apply(st, s, a, R).state; continue; }
    const seat = st.g.turn;
    const before = { turn: seat, round: st.g.round };
    let plan;
    if (autoSeats.includes(seat)) {
      const t0 = performance.now();
      const p = planAutoTurn(st, seat);
      ms = Math.max(ms, performance.now() - t0);
      autoTurns++;
      assert.ok(p, `seed ${seed}: no auto plan`);
      plan = [...p.steps, ...(p.discard ? [{ type: 'discard', card: p.discard }] : [])];
    } else plan = planTurn(st, seat, R);
    for (const a of plan) st = E.apply(st, seat, a, R).state; // throws if illegal
    assert.ok(st.g.turn !== before.turn || st.g.status !== 'playing' || st.g.round !== before.round, `seed ${seed}: turn not finished`);
    assert.ok(++turns < 5000);
  }
  return { totals: st.g.totals, ms, autoTurns };
}

let wins = 0, games = 0, margin = 0, worst = 0;
for (let seed = 1; seed <= 4; seed++) {
  const r = play(seed, 2, [0]);
  games++; if (r.totals[0] > r.totals[1]) wins++; margin += r.totals[0] - r.totals[1]; worst = Math.max(worst, r.ms);
}
console.log(`2-player: auto won ${wins}/${games}, average margin ${Math.round(margin / games)}, slowest plan ${Math.round(worst)} ms`);
let w4 = 0, g4 = 0;
for (let seed = 200; seed <= 201; seed++) {
  const r = play(seed, 4, [0]);
  g4++; if (r.totals[0] > r.totals[1]) w4++; worst = Math.max(worst, r.ms);
}
console.log(`4-player (auto in seat 0, Rook partner): won ${w4}/${g4}, slowest plan ${Math.round(worst)} ms`);
