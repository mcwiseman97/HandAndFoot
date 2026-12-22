// Security rules checks, run against Firebase's local emulator (Java needed):
//
//   npm i -D firebase-tools @firebase/rules-unit-testing firebase
//   npx firebase emulators:exec --only firestore --project demo-hf "node tests/rules.emulator.mjs"
//
// Run it before `firebase deploy --only firestore:rules`.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, getDoc, writeBatch } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-hf',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
const as = (uid, name) => env.authenticatedContext(uid, { email: `${name}@players.example.com` }).firestore();
const game = (over = {}) => ({
  id: 'g1', name: 'Hand & Foot', createdBy: 'alice', players: ['alice', 'bob'], names: { alice: 'Alice', bob: 'Bob' },
  mode: 'solo', status: 'spinning', round: 0, spins: {}, teams: [], ...over,
});
let passed = 0;
const check = async (label, p) => { await p; passed++; console.log('ok', label); };

await env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), 'profiles/alice'), { name: 'Alice', uid: 'alice' });
});
const alice = as('alice', 'alice'), bob = as('bob', 'bob'), eve = as('eve', 'eve');

await check('profile name can’t change', assertFails(updateDoc(doc(alice, 'profiles/alice'), { name: '<img>' })));
await check('profile other fields can', assertSucceeds(updateDoc(doc(alice, 'profiles/alice'), { createdAt: 1 })));

await check('create a game', assertSucceeds((() => {
  const b = writeBatch(alice);
  b.set(doc(alice, 'games/g1'), game());
  b.set(doc(alice, 'games/g1/secret/stock'), { cards: [] });
  b.set(doc(alice, 'games/g1/secret/tally'), {});
  return b.commit();
})()));
await check('can’t create a 3-player game', assertFails(setDoc(doc(alice, 'games/g2'), game({ id: 'g2', players: ['alice', 'bob', 'eve'] }))));
await check('outsider can’t read', assertFails(getDoc(doc(eve, 'games/g1'))));

// The last spin deals every hand in one transaction.
await check('deal writes every hand', assertSucceeds((() => {
  const b = writeBatch(bob);
  b.update(doc(bob, 'games/g1'), { status: 'playing', spins: { 0: 20, 1: 22 } });
  b.set(doc(bob, 'games/g1/hands/alice'), { hand: ['A-S-1'], foot: [], inFoot: false });
  b.set(doc(bob, 'games/g1/hands/bob'), { hand: ['K-S-2'], foot: [], inFoot: false });
  b.set(doc(bob, 'games/g1/secret/stock'), { cards: ['4-S-3'] });
  return b.commit();
})()));
await check('own hand during play', assertSucceeds((() => {
  const b = writeBatch(bob);
  b.update(doc(bob, 'games/g1'), { seq: 2 });
  b.set(doc(bob, 'games/g1/hands/bob'), { hand: ['K-S-2', '4-S-3'], foot: [], inFoot: false });
  return b.commit();
})()));
await check('someone else’s hand during play', assertFails((() => {
  const b = writeBatch(bob);
  b.update(doc(bob, 'games/g1'), { seq: 3 });
  b.set(doc(bob, 'games/g1/hands/alice'), { hand: [], foot: [], inFoot: false });
  return b.commit();
})()));
await check('can’t rename players in a game', assertFails(updateDoc(doc(bob, 'games/g1'), { names: { alice: 'X', bob: 'Bob' } })));
await check('can’t change creator', assertFails(updateDoc(doc(bob, 'games/g1'), { createdBy: 'bob' })));
await check('can’t set a strange status', assertFails(updateDoc(doc(bob, 'games/g1'), { status: '<b>' })));
await check('only the creator deletes the stock', assertFails(deleteDoc(doc(bob, 'games/g1/secret/stock'))));
await check('creator deletes hands', assertSucceeds(deleteDoc(doc(alice, 'games/g1/hands/bob'))));
await check('creator deletes the game', assertSucceeds(deleteDoc(doc(alice, 'games/g1'))));

await env.cleanup();
assert.ok(passed > 0);
console.log(`\nAll ${passed} rules checks passed.`);
