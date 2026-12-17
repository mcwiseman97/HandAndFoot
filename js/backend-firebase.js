// Firebase backend: Firestore keeps games in sync across phones, Firebase Auth keeps
// each player's PIN, and Firebase Cloud Messaging delivers "your turn" notifications.
import * as E from './engine.js';
import { slugify, cleanName, validPin, FriendlyError } from './util.js';

const V = '10.12.2';
const SDK = `https://www.gstatic.com/firebasejs/${V}`;

// Players sign in with name + 4-digit PIN. Firebase Auth needs an email and a 6+ character
// password, so both are derived from the player's name. No email is ever sent.
const emailFor = (profileId) => `${profileId}@players.example.com`;
const passwordFor = (profileId, pin) => `hf-${pin}-${profileId}`;

export async function createFirebaseBackend(config, vapidKey, { pushEnabled = true } = {}) {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`),
  ]);
  const app = initializeApp(config);
  const auth = A.getAuth(app);
  let db;
  try {
    db = F.initializeFirestore(app, {
      ignoreUndefinedProperties: true,
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
    });
  } catch {
    db = F.getFirestore(app);
  }
  const { doc, collection, query, where, onSnapshot, runTransaction, setDoc, getDoc, deleteDoc, writeBatch, arrayUnion } = F;

  let profile = null; // { uid, profileId, name }
  let pending = null; // name of a profile being created right now
  let authCb = () => {};

  async function loadProfile(user) {
    if (!user) return null;
    const pid = (user.email || '').split('@')[0];
    if (pending && pending.id === pid) return { uid: user.uid, profileId: pid, name: pending.name };
    const snap = await getDoc(doc(db, 'profiles', pid));
    const name = snap.exists() ? snap.data().name : pid;
    return { uid: user.uid, profileId: pid, name };
  }

  const api = {
    kind: 'firebase',
    async init() {},
    onAuth(cb) {
      authCb = cb;
      return A.onAuthStateChanged(auth, async (user) => {
        profile = await loadProfile(user).catch(() => null);
        cb(profile);
      });
    },
    watchProfiles(cb) {
      return onSnapshot(collection(db, 'profiles'), (qs) => {
        cb(qs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)));
      }, (err) => { console.error(err); cb([]); });
    },
    async createProfile(name, pin) {
      name = cleanName(name);
      const id = slugify(name);
      if (!id) throw new FriendlyError('Enter a name.');
      if (!validPin(pin)) throw new FriendlyError('Your PIN needs 4 digits.');
      const existing = await getDoc(doc(db, 'profiles', id));
      if (existing.exists()) throw new FriendlyError('That name is already taken.');
      pending = { id, name };
      try {
        const cred = await A.createUserWithEmailAndPassword(auth, emailFor(id), passwordFor(id, pin));
        await setDoc(doc(db, 'profiles', id), { name, uid: cred.user.uid, createdAt: Date.now() });
        profile = { uid: cred.user.uid, profileId: id, name };
        authCb(profile);
      } finally {
        pending = null;
      }
    },
    async signIn(profileId, pin) {
      await A.signInWithEmailAndPassword(auth, emailFor(profileId), passwordFor(profileId, pin));
    },
    async signOut() {
      await A.signOut(auth);
    },
    async changePin(oldPin, newPin) {
      if (!validPin(newPin)) throw new FriendlyError('Your new PIN needs 4 digits.');
      const user = auth.currentUser;
      const pid = profile.profileId;
      const cred = A.EmailAuthProvider.credential(emailFor(pid), passwordFor(pid, oldPin));
      try {
        await A.reauthenticateWithCredential(user, cred);
      } catch {
        throw new FriendlyError('Your current PIN doesn’t match.');
      }
      await A.updatePassword(user, passwordFor(pid, newPin));
    },
    watchMyGames(uid, cb) {
      const q = query(collection(db, 'games'), where('players', 'array-contains', uid));
      return onSnapshot(q, (qs) => cb(qs.docs.map((d) => d.data())), (err) => { console.error(err); cb([]); });
    },
    async createGame({ players, names, mode, name }) {
      const ref = doc(collection(db, 'games'));
      const g = E.createGame({ id: ref.id, name, players, names, mode, createdBy: profile.uid });
      const batch = writeBatch(db);
      batch.set(ref, g);
      batch.set(doc(db, 'games', ref.id, 'secret', 'stock'), { cards: [] });
      batch.set(doc(db, 'games', ref.id, 'secret', 'tally'), {});
      await batch.commit();
      return ref.id;
    },
    async deleteGame(id) {
      const snap = await getDoc(doc(db, 'games', id));
      if (!snap.exists()) return;
      const batch = writeBatch(db);
      for (const uid of snap.data().players) batch.delete(doc(db, 'games', id, 'hands', uid));
      batch.delete(doc(db, 'games', id, 'secret', 'stock'));
      batch.delete(doc(db, 'games', id, 'secret', 'tally'));
      await batch.commit();
      await deleteDoc(doc(db, 'games', id));
    },
    watchGame(id, cb) {
      return onSnapshot(doc(db, 'games', id), (s) => cb(s.exists() ? s.data() : null), (err) => { console.error(err); cb(null); });
    },
    watchHand(id, uid, cb) {
      return onSnapshot(doc(db, 'games', id, 'hands', uid), (s) => cb(s.exists() ? s.data() : null), (err) => console.error(err));
    },
    async act(id, action) {
      const uid = auth.currentUser && auth.currentUser.uid;
      if (!uid) throw new FriendlyError('Sign in again to keep playing.');
      // Decide random values (like the spin) once, outside the transaction, so a retry can't re-roll them.
      await runTransaction(db, async (tx) => {
        const gRef = doc(db, 'games', id);
        const hRef = doc(db, 'games', id, 'hands', uid);
        const sRef = doc(db, 'games', id, 'secret', 'stock');
        const tRef = doc(db, 'games', id, 'secret', 'tally');
        const [gs, hs, ss, ts] = await Promise.all([tx.get(gRef), tx.get(hRef), tx.get(sRef), tx.get(tRef)]);
        if (!gs.exists()) throw new FriendlyError('That game no longer exists.');
        const g = gs.data();
        const seat = g.players.indexOf(uid);
        const before = {
          g,
          hands: hs.exists() ? { [seat]: hs.data() } : {},
          stock: ss.exists() ? ss.data().cards || [] : [],
          tally: ts.exists() ? ts.data() : {},
        };
        const { state, touched } = E.apply(before, seat, action);
        tx.set(gRef, state.g);
        for (const st of touched.hands) tx.set(doc(db, 'games', id, 'hands', g.players[st]), state.hands[st]);
        if (touched.stock) tx.set(sRef, { cards: state.stock });
        if (touched.tally) tx.set(tRef, state.tally);
      });
    },
    // Practice games are kept in the player's own account so they follow them between
    // Safari, the home-screen app and other devices.
    practiceSync: {
      watch(uid, cb) {
        return onSnapshot(collection(db, 'practice', uid, 'games'), (qs) => {
          cb(qs.docs.map((d) => ({ id: d.id, ...d.data() })));
        }, (err) => console.warn('practice sync', err));
      },
      save(uid, id, data) { return setDoc(doc(db, 'practice', uid, 'games', id), data).catch((e) => console.warn('practice save', e)); },
      remove(uid, id) { return deleteDoc(doc(db, 'practice', uid, 'games', id)).catch((e) => console.warn('practice delete', e)); },
    },
    push: {
      supported: false,
      reason: '',
      async status() {
        if (!this.supported) return 'unavailable';
        if (Notification.permission === 'denied') return 'blocked';
        if (Notification.permission !== 'granted') return 'off';
        return localStorage.getItem('hf-push-token') ? 'on' : 'off';
      },
      async enable() {
        if (!this.supported) throw new FriendlyError(this.reason || 'Notifications aren’t supported here.');
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new FriendlyError('Notifications are blocked. Turn them on in your phone’s settings.');
        const M = await import(`${SDK}/firebase-messaging.js`);
        const messaging = M.getMessaging(app);
        const reg = await navigator.serviceWorker.ready;
        const token = await M.getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
        if (!token) throw new FriendlyError('Couldn’t register this device for notifications.');
        await setDoc(doc(db, 'pushTokens', auth.currentUser.uid), { tokens: arrayUnion(token), updatedAt: Date.now() }, { merge: true });
        localStorage.setItem('hf-push-token', token);
        return 'on';
      },
    },
  };

  // Work out whether push can work on this device.
  if (!pushEnabled) {
    api.push.disabled = true;
    api.push.reason = 'Turn alerts are turned off for this app.';
    return api;
  }
  try {
    const M = await import(`${SDK}/firebase-messaging.js`);
    const ok = await M.isSupported();
    const hasKey = vapidKey && !/PASTE/i.test(vapidKey);
    api.push.supported = ok && hasKey && 'serviceWorker' in navigator;
    if (!hasKey) api.push.reason = 'Add your VAPID key to js/config.js to turn on alerts.';
    else if (!ok) api.push.reason = isIOS() && !isStandalone()
      ? 'On iPhone, add this app to your Home Screen first, then turn on alerts from the app.'
      : 'This browser can’t receive notifications.';
  } catch {
    api.push.reason = 'Notifications aren’t available right now.';
  }
  return api;
}

export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
