// Game data is cleaned before it's drawn: real games pass through unchanged, tampered
// ones lose anything that isn't a card, a rank, a number or a known label.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { planTurn } from '../js/bot.js';
import { cleanGame, cleanHand, cleanProfile, isCard } from '../js/sanitize.js';

function playSome(n, steps) {
  const players = Array.from({ length: n }, (_, i) => `u${i}`);
  let st = { g: E.createGame({ id: 'game1', players, names: Object.fromEntries(players.map((p, i) => [p, `P${i}`])), createdBy: 'u0', mode: 'partners' }), hands: {}, stock: [], tally: {} };
  for (let s = 0; s < n; s++) st = E.apply(st, s, { type: 'spin', value: 22 }).state;
  for (let i = 0; i < steps && st.g.status === 'playing'; i++) {
    for (const a of planTurn(st, st.g.turn)) st = E.apply(st, st.g.turn, a).state;
  }
  return st;
}

test('real games pass through unchanged', () => {
  for (const n of [2, 4]) {
    const st = playSome(n, 30);
    const g = JSON.parse(JSON.stringify(st.g));
    assert.deepEqual(JSON.parse(JSON.stringify(cleanGame(g))), g);
    for (const h of Object.values(st.hands)) assert.deepEqual(cleanHand(h), h);
  }
});

test('tampered games lose their markup', () => {
  const st = playSome(2, 5);
  const bad = '"><img src=x onerror=alert(1)>';
  const g = JSON.parse(JSON.stringify(st.g));
  g.pile.push(bad);
  g.teams[0].melds.push({ id: bad, r: bad, cards: ['K-S-1', bad] });
  g.totals[0] = bad;
  g.round = bad;
  g.status = bad;
  g.reaction = { s: 0, e: bad, n: 9 };
  g.rematch = bad;
  g.results = [{ round: bad, out: bad, rows: [{ total: bad }] }];
  const c = cleanGame(g);
  const text = JSON.stringify(c);
  assert.ok(!text.includes('<img'), text);
  assert.equal(c.reaction, undefined);
  assert.equal(c.rematch, undefined);
  assert.equal(c.status, 'ended');
  assert.equal(typeof c.totals[0], 'number');
  assert.ok(c.pile.every(isCard));
  assert.equal(cleanHand({ hand: ['A-S-1', bad], foot: [], inFoot: 1 }).hand.length, 1);
  assert.equal(cleanProfile({ name: bad, uid: 'x' }), null);
  assert.equal(cleanProfile({ name: 'Maddy', uid: 'x' }).name, 'Maddy');
});
