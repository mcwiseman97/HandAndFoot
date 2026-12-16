// Sends push notifications when it's someone's turn.
// Deploy with: firebase deploy --only functions   (needs the Blaze plan)
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();
const db = getFirestore();

// The address of your GitHub Pages site, e.g. https://yourname.github.io/HandAndFoot/
const APP_URL = defineString('APP_URL', {
  description: 'Public URL of the Hand & Foot site (ends with /)',
  default: 'https://mcwiseman97.github.io/HandAndFoot/',
});

const first = (name) => String(name || 'Someone').split(' ')[0];
const others = (g, uid) => g.players.filter((u) => u !== uid).map((u) => first(g.names[u])).join(', ');

async function notify(uids, g, gameId, { title, body }) {
  const base = APP_URL.value().replace(/\/?$/, '/');
  const jobs = uids.map(async (uid) => {
    const ref = db.doc(`pushTokens/${uid}`);
    const snap = await ref.get();
    const tokens = (snap.exists && snap.get('tokens')) || [];
    if (!tokens.length) return;
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      data: {
        title,
        body: `${body} · with ${others(g, uid)}`,
        url: `${base}#/g/${gameId}`,
        tag: `game-${gameId}`,
      },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } },
    });
    const dead = [];
    res.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-argument') dead.push(tokens[i]);
    });
    if (dead.length) await ref.update({ tokens: FieldValue.arrayRemove(...dead) });
  });
  await Promise.all(jobs);
}

exports.onGameCreated = onDocumentCreated('games/{gameId}', async (event) => {
  const g = event.data && event.data.data();
  if (!g) return;
  const host = first(g.names[g.createdBy]);
  await notify(g.players.filter((u) => u !== g.createdBy), g, event.params.gameId, {
    title: 'New Hand & Foot game',
    body: `${host} started a game. Spin to grab your cards`,
  });
});

exports.onGameUpdated = onDocumentUpdated('games/{gameId}', async (event) => {
  const before = event.data.before.data();
  const after = event.data.after.data();
  if (!before || !after) return;
  const id = event.params.gameId;
  const last = (after.log || [])[after.log.length - 1];
  const lastLine = last && last.s != null ? `${first(after.names[after.players[last.s]])} ${last.t}` : '';

  try {
    // A new round started: everyone spins.
    if (after.status === 'spinning' && before.status !== 'spinning') {
      await notify(after.players, after, id, { title: `Round ${after.round + 1}`, body: 'Spin to grab your cards' });
      return;
    }
    // It became someone's turn.
    if (after.status === 'playing' && (before.status !== 'playing' || before.turn !== after.turn)) {
      const uid = after.players[after.turn];
      await notify([uid], after, id, { title: 'Your turn', body: lastLine || 'Your turn in Hand & Foot' });
      return;
    }
    // Round or game finished.
    if ((after.status === 'roundEnd' || after.status === 'over') && before.status === 'playing') {
      const res = after.results[after.results.length - 1];
      const outUid = res && res.out != null ? after.players[res.out] : null;
      const who = outUid ? `${first(after.names[outUid])} went out` : 'The stock ran out';
      await notify(after.players.filter((u) => u !== outUid), after, id, {
        title: after.status === 'over' ? 'Game over' : `Round ${after.round + 1} is over`,
        body: `${who}. See the scores`,
      });
    }
  } catch (err) {
    logger.error('notify failed', err);
  }
});
