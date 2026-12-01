/*
 * Per-discourse progress: playback position, "listened" and "downloaded".
 * Always saved in this browser; cloud.js mirrors it to the visitor's account
 * when they are signed in. Each record carries its own timestamp (u), so the
 * newer copy wins when two devices disagree.
 */

const STORAGE_KEY = 'library.v1';
const EMPTY = Object.freeze({ p: 0, l: false, d: false, u: 0 });

function readStored() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

let data = readStored();
const listeners = new Set();
let saveTimer = null;

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage unavailable (private mode, blocked): progress lasts for this visit only */
  }
}
function save() {
  if (!saveTimer) saveTimer = setTimeout(saveNow, 400);
}
window.addEventListener('pagehide', () => saveTimer && saveNow());

function notify(key, kind) {
  for (const fn of listeners) fn(key, kind);
}

function update(key, patch, kind) {
  data[key] = { ...(data[key] ?? EMPTY), ...patch, u: Date.now() };
  save();
  notify(key, kind);
}

export const library = {
  get: (key) => data[key] ?? EMPTY,
  entries: () => Object.entries(data),

  setPosition(key, seconds) {
    const p = Math.max(0, Math.floor(seconds || 0));
    if ((data[key]?.p ?? 0) !== p) update(key, { p }, 'position');
  },
  setListened(key, listened) {
    if ((data[key]?.l ?? false) !== Boolean(listened)) update(key, { l: Boolean(listened) }, 'mark');
  },
  setDownloaded(key, downloaded) {
    if ((data[key]?.d ?? false) !== Boolean(downloaded)) update(key, { d: Boolean(downloaded) }, 'mark');
  },

  /** Records from the cloud; each replaces the local one only if it is newer. */
  merge(records) {
    let changed = false;
    for (const [key, r] of Object.entries(records)) {
      if (!data[key] || r.u > data[key].u) {
        data[key] = r;
        changed = true;
      }
    }
    if (changed) {
      saveNow();
      notify(null, 'merge');
    }
  },

  clear() {
    data = {};
    saveNow();
    notify(null, 'clear');
  },

  /** fn(key, kind): kind is 'position' | 'mark' | 'merge' | 'clear' */
  onChange(fn) {
    listeners.add(fn);
  },
};
