/*
 * Pure helpers shared by the website (js/app.js) and the page generator
 * (scripts/build.mjs), so both produce the same titles, covers and markup.
 * No DOM access here: this file also runs in Node.
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const nf = new Intl.NumberFormat('en');
export const plural = (n, word) => `${nf.format(n)} ${word}${n === 1 ? '' : 's'}`;
export const seriesCount = (n) => `${nf.format(n)} series`;
export const LANG_NAME = { en: 'English', hi: 'Hindi' };

/* Page addresses */
export const seriesHref = (s) => `/series/${encodeURIComponent(s.slug)}`;
export const masterHref = (m) => `/master/${encodeURIComponent(m.slug)}`;

/* Durations */
export const parseDur = (s) => String(s || '').split(':').reduce((acc, p) => acc * 60 + (Number(p) || 0), 0);
export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
export function fmtHours(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.max(h ? 0 : 1, Math.round((sec % 3600) / 60));
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
/** 5869 → "PT1H37M49S" (for search engines) */
export function isoDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s || (!h && !m) ? `${s}S` : ''}`;
}

/** "Anahad Mein Bisram (अनहद में बिसराम) #1-10" → { main: "Anahad Mein Bisram", alt: "अनहद में बिसराम" } */
export function splitTitle(title) {
  let main = String(title)
    .replace(/\s*#\s*[\d\s,&-]+$/, '') // "# 1-10"
    .replace(/\s+0\d*\s*-\s*\d+$/, '') // "01-127"
    .trim();
  let alt = '';
  // Hindi name in brackets, possibly nested: "Dariyadas (दरियादास (बिहारवाले))"
  const m =
    main.match(/^(.*?)\s*\((.*[ऀ-ॿ].*)\)$/) ??
    main.match(/^(.*?)\s*\(([^()]*[ऀ-ॿ][^()]*)\)\s*(.*)$/);
  if (m) {
    main = `${m[1]} ${m[3] ?? ''}`.trim();
    alt = m[2].trim();
  }
  return { main: main || title, alt };
}

/** Some discourse titles in oshoworld's data are file names: "OSHO-Agyat_Ki_Aur_02" → "Agyat Ki Aur 02". */
export function cleanTrackTitle(title) {
  const t = String(title ?? '').trim();
  if (!/_|^OSHO[-_]/i.test(t)) return t;
  return t.replace(/^OSHO[-_\s]+/i, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || t;
}

/** Lowercase, strip Latin accents and punctuation, drop leading zeros ("01" → "1"). */
export function norm(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .replace(/(^| )0+(?=\d)/g, '$1')
    .trim();
}

const HUES = [356, 12, 26, 38, 158, 186, 212, 236, 268, 318];
export function hueFor(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

/* Icons */
const stroke = (d, w = 1.8) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6Z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5.5v13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path fill="currentColor" d="M18.5 6.3v11.4a1 1 0 0 1-1.55.83l-8.4-5.7a1 1 0 0 1 0-1.66l8.4-5.7a1 1 0 0 1 1.55.83Z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5.5v13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path fill="currentColor" d="M5.5 6.3v11.4a1 1 0 0 0 1.55.83l8.4-5.7a1 1 0 0 0 0-1.66l-8.4-5.7A1 1 0 0 0 5.5 6.3Z"/></svg>',
  rew: stroke('<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5"/><path d="M4 3.5v4h4"/><text x="12.4" y="15.3" text-anchor="middle" font-size="7.2" font-weight="700" font-family="Inter, sans-serif" fill="currentColor" stroke="none">15</text>', 1.7),
  fwd: stroke('<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5"/><path d="M20 3.5v4h-4"/><text x="11.6" y="15.3" text-anchor="middle" font-size="7.2" font-weight="700" font-family="Inter, sans-serif" fill="currentColor" stroke="none">30</text>', 1.7),
  restart: stroke('<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5"/><path d="M4 3.5v4h4"/>'),
  download: stroke('<path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 19.5h14"/>'),
  check: stroke('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 2.2),
  checkCircle: stroke('<circle cx="12" cy="12" r="8.5"/><path d="m8.4 12.3 2.5 2.5 4.8-5"/>'),
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></svg>',
  close: stroke('<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>'),
  back: stroke('<path d="M15 18l-6-6 6-6"/>', 2),
  chevronDown: stroke('<path d="m6 9 6 6 6-6"/>', 2),
  external: stroke('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
  list: stroke('<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.5" cy="6.5" r=".6" fill="currentColor"/><circle cx="4.5" cy="12" r=".6" fill="currentColor"/><circle cx="4.5" cy="17.5" r=".6" fill="currentColor"/>'),
  library: stroke('<path d="M6.5 4h11a1 1 0 0 1 1 1v15l-6.5-4-6.5 4V5a1 1 0 0 1 1-1Z"/>'),
  share: stroke('<path d="M12 14.5V3.5"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M6 11.5H5.5A1.5 1.5 0 0 0 4 13v6a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-6a1.5 1.5 0 0 0-1.5-1.5H18"/>'),
  signOut: stroke('<path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14"/><path d="M10 16.5 5.5 12 10 7.5"/><path d="M5.5 12H15"/>'),
  moon: stroke('<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>'),
  sun: stroke('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>'),
  google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.81Z"/><path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.13 0-5.78-2.11-6.72-4.95H1.27v3.1A12 12 0 0 0 12 24Z"/><path fill="#FBBC05" d="M5.28 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.27a12 12 0 0 0 0 10.78l4.01-3.1Z"/><path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44A11.97 11.97 0 0 0 12 0 12 12 0 0 0 1.27 6.61l4.01 3.1C6.22 6.88 8.87 4.77 12 4.77Z"/></svg>',
};

/** Generated artwork, with the real cover image on top when there is one.
 *  `s` needs: lang, main, alt, hue, image. */
export function artHTML(s) {
  const art = `<div class="art" style="--h:${s.hue}" aria-hidden="true">
      <span class="art-tag">${s.lang === 'hi' ? 'Hindi' : 'English'}</span>
      <span class="art-title">${esc(s.main)}</span>
      ${s.alt ? `<span class="art-alt" lang="hi">${esc(s.alt)}</span>` : '<span></span>'}
    </div>`;
  const img = s.image ? `<img src="${esc(s.image)}" alt="" loading="lazy" decoding="async">` : '';
  return art + img;
}
export const coverHTML = (s) => `<div class="cover">${artHTML(s)}</div>`;
