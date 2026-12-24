// Firebase backend: Firestore keeps games in sync across phones, Firebase Auth keeps
// each player's PIN, and Firebase Cloud Messaging delivers "your turn" notifications.
import * as E from './engine.js';
import { slugify, cleanName, validPin, FriendlyError } from './util.js';
import { cleanGame, cleanHand, cleanProfile } from './sanitize.js';

const V = '10.12.2';
const SDK = `https://www.gstatic.com/firebasejs/${V}`;

// Players sign in with name + 4-digit PIN. Firebase Auth needs an email and a 6+ character
// password, so both are derived from the player's name. No email is ever sent.
// Names nobody else can register, in any spacing or punctuation (the security rules agree).
const RESERVED = ['michael'];
const emailFor = (profileId) => `${profileId}@players.example.com`;
const passwordFor = (profileId, pin) => `hf-${pin}-${profileId}`;

export async function createFirebaseBackend(config, vapidKey, { pushEnabled = true, notifyUrl = '', notifyIosUrl = '', appCheckSiteKey = '' } = {}) {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`),
  ]);
  const app = initializeApp(config);
  // App Check (optional): with a reCAPTCHA Enterprise site key set in config.js, Firebase only
  // answers this website and the iPhone app, which stops scripts from guessing PINs.
  if (appCheckSiteKey) {
    try {
      const AC = await import(`${SDK}/firebase-app-check.js`);
      AC.initializeAppCheck(app, { provider: new AC.ReCaptchaEnterpriseProvider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
    } catch (e) { console.warn('App Check unavailable', e); }
  }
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
  const { doc, collection, query, where, onSnapshot, runTransaction, setDoc, getDoc, deleteDoc, writeBatch, arrayUnion, arrayRemove } = F;

  // Tell the notification workers (web and iPhone) something happened in a game. They work
  // out who to tell and make sure each moment is only announced once, so it's fine to call
  // often. Both are told at once, with one retry if the network hiccups.
  let pingTimer = null;
  function pingNotify(gameId) {
    const urls = [notifyUrl, notifyIosUrl].filter(Boolean);
    if (!urls.length || !auth.currentUser) return;
    clearTimeout(pingTimer);
    pingTimer = setTimeout(async () => {
      let token;
      try { token = await auth.currentUser.getIdToken(); } catch (e) { console.warn('notify', e); return; }
      const send = async (url, tries = 2) => {
        try {
          const res = await fetch(`${url.replace(/\/$/, '')}/notify`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ gameId }),
            keepalive: true,
          });
          if (res.status >= 500 && tries > 1) throw new Error(`notify ${res.status}`);
        } catch (e) {
          if (tries > 1) { await new Promise((r) => setTimeout(r, 1000)); return send(url, tries - 1); }
          console.warn('notify', e);
        }
      };
      await Promise.all(urls.map((u) => send(u)));
    }, 400);
  }

  let profile = null; // { uid, profileId, name }
  let pending = null; // name of a profile being created right now
  let creating = false; // blocks a second tap on Create while the first is still running
  let authCb = () => {};
  let authNotice = '';

  // A sign-in only counts if it is the account the profile belongs to. Anything else
  // (an extra account made for the same name) has none of the player's games.
  async function profileOwner(pid) {
    const snap = await F.getDocFromServer(doc(db, 'profiles', pid)).catch(() => getDoc(doc(db, 'profiles', pid)));
    return snap.exists() ? snap.data() : null;
  }

  async function loadProfile(user) {
    if (!user) return null;
    const pid = (user.email || '').split('@')[0];
    if (pending && pending.id === pid) return { uid: user.uid, profileId: pid, name: pending.name };
    const owner = await profileOwner(pid);
    if (owner && owner.uid && owner.uid !== user.uid) {
      // Signed in to an extra account for a name that belongs to someone else: remove it.
      authNotice = `Tap ${owner.name} and enter your PIN to get back to your games.`;
      await user.delete().catch(() => A.signOut(auth).catch(() => {}));
      return null;
    }
    return { uid: user.uid, profileId: pid, name: owner ? owner.name : pid };
  }

  const api = {
    kind: 'firebase',
    async init() {},
    takeAuthNotice() { const n = authNotice; authNotice = ''; return n; },
    onAuth(cb) {
      authCb = cb;
      return A.onAuthStateChanged(auth, async (user) => {
        profile = await loadProfile(user).catch(() => null);
        cb(profile);
      });
    },
    watchProfiles(cb) {
      return onSnapshot(collection(db, 'profiles'), (qs) => {
        cb(qs.docs.map((d) => cleanProfile({ ...d.data(), id: d.id })).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)));
      }, (err) => { console.error(err); cb([]); });
    },
    async createProfile(name, pin) {
      name = cleanName(name);
      const id = slugify(name);
      if (!id) throw new FriendlyError('Enter a name.');
      if (!validPin(pin)) throw new FriendlyError('Your PIN needs 4 digits.');
      if (!/^[A-Za-z0-9][A-Za-z0-9 .'’-]*$/.test(name)) throw new FriendlyError('Use plain letters and numbers for your name.');
      if (RESERVED.includes(id)) throw new FriendlyError('That name is already taken.');
      if (creating) throw new FriendlyError('Still setting up your profile…');
      creating = true;
      try {
        // Ask the server, never the phone's cache: a freshly installed app has an empty cache
        // and would wrongly think the name is free.
        let existing;
        try {
          existing = await F.getDocFromServer(doc(db, 'profiles', id));
        } catch {
          throw new FriendlyError('Can’t reach the game server. Check your connection and try again.');
        }
        if (existing.exists()) {
          throw new FriendlyError(`${existing.data().name} is already on the list. Go back, tap the name and enter your PIN.`);
        }
        pending = { id, name };
        let cred;
        try {
          cred = await A.createUserWithEmailAndPassword(auth, emailFor(id), passwordFor(id, pin));
        } catch (e) {
          if (e && e.code === 'auth/email-already-in-use') {
            throw new FriendlyError(`${name} is already on the list. Go back, tap the name and enter your PIN.`);
          }
          throw e;
        }
        try {
          await setDoc(doc(db, 'profiles', id), { name, uid: cred.user.uid, createdAt: Date.now() });
        } catch {
          // Someone else owns this name: remove the account we just made so it can't shadow theirs.
          await cred.user.delete().catch(() => A.signOut(auth).catch(() => {}));
          throw new FriendlyError(`${name} is already on the list. Go back, tap the name and enter your PIN.`);
        }
        profile = { uid: cred.user.uid, profileId: id, name };
        authCb(profile);
      } finally {
        pending = null;
        creating = false;
      }
    },
    async signIn(profileId, pin) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const cred = await A.signInWithEmailAndPassword(auth, emailFor(profileId), passwordFor(profileId, pin));
        const owner = await profileOwner(profileId).catch(() => null);
        if (!owner || !owner.uid || owner.uid === cred.user.uid) return;
        // This is an extra account made for a name that already belongs to someone. It owns
        // nothing, so remove it and sign in again, which reaches the real account.
        authNotice = '';
        const removed = await cred.user.delete().then(() => true).catch(() => false);
        if (!removed) await A.signOut(auth).catch(() => {});
        if (!removed || attempt === 1) {
          throw new FriendlyError('This name has a second sign-in that doesn’t match its games. Ask whoever set up the app to remove it.');
        }
      }
    },
    // "I'm looking at the app right now": the notification worker skips anyone seen in the
    // last minute, so nobody gets a lock-screen alert for a game that's already on screen.
    setPresence(visible) {
      if (!auth.currentUser) return;
      setDoc(doc(db, 'presence', auth.currentUser.uid), { visibleAt: visible ? Date.now() : 0 }).catch(() => {});
    },
    async signOut() {
      if (auth.currentUser) await setDoc(doc(db, 'presence', auth.currentUser.uid), { visibleAt: 0 }).catch(() => {});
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
      return onSnapshot(q, (qs) => cb(qs.docs.map((d) => cleanGame({ ...d.data(), id: d.id })).filter(Boolean)), (err) => { console.error(err); cb([]); });
    },
    async createGame({ players, names, mode, name }) {
      const ref = doc(collection(db, 'games'));
      const g = E.createGame({ id: ref.id, name, players, names, mode, createdBy: profile.uid });
      const batch = writeBatch(db);
      batch.set(ref, g);
      batch.set(doc(db, 'games', ref.id, 'secret', 'stock'), { cards: [] });
      batch.set(doc(db, 'games', ref.id, 'secret', 'tally'), {});
      await batch.commit();
      pingNotify(ref.id);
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
      return onSnapshot(doc(db, 'games', id), (s) => cb(s.exists() ? cleanGame({ ...s.data(), id }) : null), (err) => { console.error(err); cb(null); });
    },
    // Developer tools: true only for accounts listed in /admins (readable by that account only).
    async checkAdmin(uid) {
      try { return (await getDoc(doc(db, 'admins', uid))).exists(); } catch { return false; }
    },
    // Every game in the database (the security rules only allow this for developer accounts).
    adminWatchGames(cb) {
      return onSnapshot(collection(db, 'games'), (qs) => cb(qs.docs.map((d) => cleanGame({ ...d.data(), id: d.id })).filter(Boolean)), (err) => { console.error(err); cb(null, err); });
    },
    adminWatchGame(id, cb) {
      return onSnapshot(doc(db, 'games', id), (d) => cb(d.exists() ? cleanGame({ ...d.data(), id }) : null), (err) => { console.error(err); cb(null, err); });
    },
    // Everything about a game, straight from the server (developer accounts only).
    async devFullState(id) {
      const gs = await F.getDocFromServer(doc(db, 'games', id));
      if (!gs.exists()) return null;
      const g = { ...gs.data(), id };
      const hands = {};
      await Promise.all(g.players.map(async (uid, i) => {
        const h = await F.getDocFromServer(doc(db, 'games', id, 'hands', uid));
        if (h.exists()) hands[i] = h.data();
      }));
      const [st, ta] = await Promise.all([
        F.getDocFromServer(doc(db, 'games', id, 'secret', 'stock')),
        F.getDocFromServer(doc(db, 'games', id, 'secret', 'tally')),
      ]);
      return { g, hands, stock: st.exists() ? st.data().cards || [] : [], tally: ta.exists() ? ta.data() : {} };
    },
    async peekStock(id) {
      const snap = await getDoc(doc(db, 'games', id, 'secret', 'stock'));
      return snap.exists() ? snap.data().cards || [] : [];
    },
    watchHand(id, uid, cb) {
      return onSnapshot(doc(db, 'games', id, 'hands', uid), (s) => cb(s.exists() ? cleanHand(s.data()) : null), (err) => { console.error(err); cb(null, err); });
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
      if (action.type !== 'react') pingNotify(id);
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
      // Browser registrations get replaced from time to time (Safari especially). Each time
      // the app opens, ask Firebase for this device's current one and keep the saved copy in
      // step, so notifications don't go to a registration that's no longer in use.
      async refresh({ force = false } = {}) {
        if (!this.supported || !auth.currentUser) return;
        if (Notification.permission !== 'granted' || !localStorage.getItem('hf-push-token')) return;
        const last = Number(localStorage.getItem('hf-push-checked') || 0);
        if (!force && Date.now() - last < 30 * 60 * 1000) return;
        localStorage.setItem('hf-push-checked', String(Date.now()));
        try {
          const M = await import(`${SDK}/firebase-messaging.js`);
          const reg = await navigator.serviceWorker.ready;
          const token = await M.getToken(M.getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
          if (!token) return;
          const old = localStorage.getItem('hf-push-token');
          const ref = doc(db, 'pushTokens', auth.currentUser.uid);
          await setDoc(ref, { tokens: arrayUnion(token), updatedAt: Date.now() }, { merge: true });
          if (old && old !== token) await setDoc(ref, { tokens: arrayRemove(old) }, { merge: true });
          localStorage.setItem('hf-push-token', token);
        } catch (e) { console.warn('push refresh', e); }
      },
      // Ask both notification services to send a test to this account's own devices, right
      // now. Each answers with how many devices it tried and what Firebase said.
      async test() {
        if (!auth.currentUser) throw new FriendlyError('Sign in first.');
        await this.refresh({ force: true });
        const token = await auth.currentUser.getIdToken();
        const ask = async (url) => {
          if (!url) return null;
          try {
            const res = await fetch(`${url.replace(/\/$/, '')}/test`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
            if (res.status === 404) return { error: 'This notification service hasn’t been updated yet.' };
            if (!res.ok) return { error: `The notification service answered ${res.status}.` };
            return await res.json();
          } catch { return { error: 'Couldn’t reach the notification service.' }; }
        };
        const [web, ios] = await Promise.all([ask(notifyUrl), ask(notifyIosUrl)]);
        return { web, ios };
      },
      async disable() {
        const token = localStorage.getItem('hf-push-token');
        if (token && auth.currentUser) {
          await setDoc(doc(db, 'pushTokens', auth.currentUser.uid), { tokens: arrayRemove(token), updatedAt: Date.now() }, { merge: true });
        }
        try {
          const M = await import(`${SDK}/firebase-messaging.js`);
          await M.deleteToken(M.getMessaging(app));
        } catch { /* already gone */ }
        localStorage.removeItem('hf-push-token');
        return 'off';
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
