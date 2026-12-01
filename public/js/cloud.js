/*
 * Optional Google sign-in via Firebase (https://firebase.google.com). Everything
 * here is a no-op until CONFIG.firebase is filled in.
 *
 * Each signed-in visitor's progress is one Firestore document, users/{uid}:
 *   { lib: { "<discourse slug>": [position, listened, downloaded, updatedAtMs], … } }
 * Security rules (firebase/firestore.rules) let people read and write only their own.
 * One document per person keeps usage tiny: 1 read to load, 1 write per save.
 */
import { CONFIG } from './config.js';
import { library } from './library.js';

const SDK = 'https://www.gstatic.com/firebasejs/12.19.0';
const SYNC_MARK_MS = 1_500; // listened / downloaded changes
const SYNC_POSITION_MS = 60_000; // playback position while listening
const REFRESH_MS = 60_000; // re-read the account when the tab comes back, at most once a minute

let fb = null; // loaded SDK functions
let auth = null;
let db = null;
let user = null;
let known = false;
let status = 'off'; // off | signed-out | syncing | synced | error
let lastError = '';
let lastPull = 0;

const pending = new Set();
let flushTimer = null;
let flushAt = Infinity;
let flushing = false;
const subscribers = new Set();

const emit = () => subscribers.forEach((fn) => fn());
function setStatus(next, error = '') {
  status = next;
  lastError = error;
  emit();
}

export const cloud = {
  get enabled() {
    const c = CONFIG.firebase;
    return Boolean(c?.apiKey && c?.projectId && c?.appId);
  },
  get ready() {
    return Boolean(fb);
  },
  /** { id, name, email, photo } or null */
  get user() {
    return user;
  },
  get status() {
    return status;
  },
  get error() {
    return lastError;
  },
  onChange(fn) {
    subscribers.add(fn);
  },
  init,
  signIn,
  signOut,
  flush,
};

async function init() {
  if (!cloud.enabled) return;
  try {
    const [app, A, F] = await Promise.all([
      import(`${SDK}/firebase-app.js`),
      import(`${SDK}/firebase-auth.js`),
      import(`${SDK}/firebase-firestore-lite.js`),
    ]);
    const firebaseApp = app.initializeApp(CONFIG.firebase);
    auth = A.getAuth(firebaseApp);
    db = F.getFirestore(firebaseApp);
    fb = { ...A, doc: F.doc, getDoc: F.getDoc, setDoc: F.setDoc };
    // Resolves once Firebase knows whether this browser is already signed in.
    await new Promise((resolve) => {
      A.onAuthStateChanged(auth, (u) => {
        handleUser(u);
        resolve();
      });
    });
  } catch (err) {
    console.warn('Sign-in is unavailable:', err);
    setStatus('error', 'Sign-in is unavailable right now.');
    return;
  }

  library.onChange((key, kind) => {
    if (!user || !key) return;
    pending.add(key);
    schedule(kind === 'position' ? SYNC_POSITION_MS : SYNC_MARK_MS);
  });
  window.addEventListener('pagehide', () => flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
    else if (user && Date.now() - lastPull > REFRESH_MS) pull(); // pick up changes from other devices
  });
}

function handleUser(u) {
  const next = u ? { id: u.uid, name: u.displayName || '', email: u.email || '', photo: u.photoURL || '' } : null;
  if (known && next?.id === user?.id) return;
  known = true;
  user = next;
  if (!user) {
    pending.clear();
    setStatus('signed-out');
    return;
  }
  pull();
}

const userDoc = () => fb.doc(db, 'users', user.id);

/** Read the account's progress, merge it with this browser's, upload what's newer here. */
async function pull() {
  const uid = user?.id;
  if (!uid) return;
  lastPull = Date.now();
  setStatus('syncing');
  try {
    const snap = await fb.getDoc(userDoc());
    if (user?.id !== uid) return; // signed out meanwhile
    const lib = (snap.exists() && snap.data().lib) || {};
    const remote = {};
    for (const [key, v] of Object.entries(lib)) {
      if (Array.isArray(v)) remote[key] = { p: Number(v[0]) || 0, l: Boolean(v[1]), d: Boolean(v[2]), u: Number(v[3]) || 0 };
    }
    for (const [key, entry] of library.entries()) {
      if (!remote[key] || entry.u > remote[key].u) pending.add(key);
    }
    library.merge(remote);
    if (pending.size) await flush();
    else setStatus('synced');
  } catch (err) {
    console.warn('Sync failed:', err);
    setStatus('error', "Couldn't sync. Will retry.");
    setTimeout(() => user?.id === uid && pull(), 30_000);
  }
}

function schedule(ms) {
  const at = Date.now() + ms;
  if (flushTimer && flushAt <= at) return;
  clearTimeout(flushTimer);
  flushAt = at;
  flushTimer = setTimeout(flush, ms);
}

async function flush() {
  clearTimeout(flushTimer);
  flushTimer = null;
  flushAt = Infinity;
  if (!user || !pending.size || flushing) return;
  flushing = true;
  const keys = [...pending];
  pending.clear();
  const lib = {};
  for (const key of keys) {
    const e = library.get(key);
    lib[key] = [e.p | 0, e.l ? 1 : 0, e.d ? 1 : 0, e.u || Date.now()];
  }
  try {
    // merge: only these discourses change; everything else in the document stays.
    await fb.setDoc(userDoc(), { lib, updatedAt: Date.now() }, { merge: true });
    setStatus('synced');
  } catch (err) {
    console.warn('Sync failed:', err);
    keys.forEach((k) => pending.add(k));
    setStatus('error', "Couldn't sync. Will retry.");
    schedule(30_000);
  } finally {
    flushing = false;
    if (pending.size && !flushTimer) schedule(2_000);
  }
}

/** Opens Google's sign-in window. Throws Firebase errors (err.code) for the caller to explain. */
async function signIn() {
  const provider = new fb.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await fb.signInWithPopup(auth, provider); // onAuthStateChanged takes it from here
}

async function signOut() {
  await flush();
  await fb.signOut(auth);
  library.clear(); // the account keeps the data; don't leave it on a shared device
}
