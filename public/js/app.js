/*
 * Discourse Library: a static front-end over oshoworld.com's audio archive.
 *
 * Metadata (titles, durations, MP3 links) comes from data/catalog.json, which
 * scripts/sync.mjs builds. No audio is hosted here: every discourse streams
 * and downloads directly from oshoworld.com.
 */
import { CONFIG } from './config.js';
import { library } from './library.js';
import { cloud } from './cloud.js';
import {
  esc, nf, plural, seriesCount, LANG_NAME, seriesHref, masterHref,
  parseDur, fmtTime, fmtHours, splitTitle, norm, hueFor, ICON, artHTML, coverHTML,
} from './shared.js';

/* ================= helpers ================= */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable: just not remembered */
    }
  },
};

/* ================= data ================= */

const DB = {
  series: [],
  byId: new Map(),
  bySlug: new Map(),
  masters: [],
  masterBySlug: new Map(),
  tracks: [],
  trackByKey: new Map(),
  updatedAt: null,
};

async function loadData() {
  const res = await fetch('/data/catalog.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  DB.updatedAt = raw.updatedAt;

  const masterById = new Map();
  for (const m of raw.masters) {
    const master = { ...m, ...splitTitle(m.title), series: [] };
    masterById.set(m.id, master);
    DB.masters.push(master);
    if (!DB.masterBySlug.has(m.slug)) DB.masterBySlug.set(m.slug, master);
  }

  for (const r of raw.series) {
    const s = {
      id: r.id,
      lang: r.lang,
      slug: r.slug,
      title: r.title,
      ...splitTitle(r.title),
      image: r.image,
      parent: r.parent,
      isGroup: r.isGroup,
      masters: r.masters.map((id) => masterById.get(id)).filter(Boolean),
      children: [],
      hue: hueFor(r.title),
    };
    s.tracks = r.tracks.map(([title, dur, url, slug], i) => ({ s, i, title, dur, url, slug, secs: parseDur(dur) }));
    s.count = s.tracks.length;
    s.seconds = s.tracks.reduce((n, t) => n + t.secs, 0);
    DB.series.push(s);
    DB.byId.set(s.id, s);
    DB.bySlug.set(s.slug, s);
  }

  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  DB.series.sort((a, b) => collator.compare(a.main, b.main));

  for (const s of DB.series) {
    const parent = s.parent && DB.byId.get(s.parent);
    if (parent) parent.children.push(s);
    for (const m of s.masters) m.series.push(s);
  }
  for (const g of DB.series.filter((s) => s.isGroup)) {
    g.count = g.children.reduce((n, c) => n + c.count, 0);
    g.seconds = g.children.reduce((n, c) => n + c.seconds, 0);
    if (!g.image) g.image = g.children.find((c) => c.image)?.image ?? null;
  }
  DB.masters = DB.masters.filter((m) => m.series.length);

  for (const s of DB.series) {
    const first = s.main.trim().charAt(0).toUpperCase();
    s.letter = /[A-Z]/.test(first) ? first : '#';
    s.titleHay = ` ${norm(s.title)} `;
    s.hay = ` ${norm([s.title, ...s.masters.map((m) => m.title)].join(' '))} `;
    for (const t of s.tracks) {
      // Stable id for progress: oshoworld's discourse slug (unique in their catalog).
      let key = t.slug || t.url;
      if (DB.trackByKey.has(key)) key = `${key}@${s.slug}`;
      t.key = key;
      t.hay = ` ${norm(`${t.title} ${s.main} ${s.alt}`)} `;
      DB.trackByKey.set(key, t);
      DB.tracks.push(t);
    }
  }
}

/* ================= state ================= */

const state = {
  lang: store.get('lang', 'all'),
  sort: store.get('sort', 'az'),
  limit: CONFIG.pageSize,
  allSeries: false,
  allMasters: false,
  letter: null, // A–Z filter on the home page's series list
};
const MASTER_PREVIEW = 16;
const inLang = (x) => state.lang === 'all' || x.lang === state.lang;

/** Discourses started but not finished, most recent first (across devices when signed in). */
function inProgress() {
  return library
    .entries()
    .filter(([, e]) => e.p > 0 && !e.l)
    .sort((a, b) => b[1].u - a[1].u)
    .map(([key]) => DB.trackByKey.get(key))
    .filter(Boolean);
}

/* ================= search ================= */

function runSearch(query) {
  const q = norm(query);
  const tokens = q.split(' ').filter(Boolean);
  if (!tokens.length) return { series: [], tracks: [] };

  const score = (hay) => {
    let sc = 0;
    for (const tok of tokens) {
      if (hay.includes(` ${tok} `)) sc += 3;
      else if (/^\d+$/.test(tok)) return 0; // numbers must match a whole number
      else if (hay.includes(` ${tok}`)) sc += 2;
      else if (hay.includes(tok)) sc += 1;
      else return 0;
    }
    if (hay.startsWith(` ${q}`)) sc += 4;
    else if (hay.includes(` ${q}`)) sc += 2;
    return sc;
  };
  const rank = (items, scoreOf) =>
    items
      .map((item, i) => [scoreOf(item), i, item])
      .filter((r) => r[0] > 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .map((r) => r[2]);

  // A series whose own title matches beats one that only matches by its master/theme.
  const seriesScore = (s) => {
    const own = score(s.titleHay);
    return own ? own + 20 : score(s.hay);
  };
  return {
    series: rank(DB.series.filter(inLang), seriesScore),
    tracks: rank(DB.tracks.filter((t) => inLang(t.s)), (t) => score(t.hay)),
  };
}

/* ================= templates ================= */


function cardHTML(s) {
  const bits = [s.isGroup ? plural(s.children.length, 'volume') : plural(s.count, 'discourse')];
  if (state.lang === 'all') bits.push(LANG_NAME[s.lang]);
  const done = s.isGroup ? 0 : s.tracks.filter((t) => library.get(t.key).l).length;
  const pct = done ? Math.round((done / s.count) * 100) : 0;
  return `<a class="card" href="${seriesHref(s)}">
    <div class="cover">${artHTML(s)}${pct ? `<span class="cover-progress" aria-hidden="true"><i style="width:${pct}%"></i></span>` : ''}</div>
    <div>
      <h3 class="card-title">${esc(s.main)}</h3>
      ${s.alt ? `<p class="card-alt" lang="hi">${esc(s.alt)}</p>` : ''}
      <p class="card-meta">${bits.join(' · ')}${done ? ` · <span class="card-done">${done === s.count ? 'Finished' : `${done}/${s.count} heard`}</span>` : ''}</p>
    </div>
  </a>`;
}
const gridHTML = (list) => `<div class="grid">${list.map(cardHTML).join('')}</div>`;

function langSegHTML() {
  const b = (v, label, extra = '') =>
    `<button type="button" data-lang="${v}" aria-pressed="${state.lang === v}"${extra}>${label}</button>`;
  return `<div class="seg" role="group" aria-label="Language">${b('all', 'All')}${b('en', 'English')}${b('hi', 'हिन्दी', ' lang="hi"')}</div>`;
}

const downloadHref = (t) => (CONFIG.downloadMode === 'page' && t.slug ? `${CONFIG.source}/${t.slug}` : t.url);
function fileName(t) {
  const last = t.url.split('/').pop();
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
function downloadAttrs(t) {
  const dl = CONFIG.downloadMode === 'direct' ? ` download="${esc(fileName(t))}"` : '';
  return `href="${esc(downloadHref(t))}"${dl} target="_blank" rel="noopener" data-dl="${esc(t.key)}"`;
}

function trackHTML(t, { showSeries = false } = {}) {
  const e = library.get(t.key);
  const k = esc(t.key);
  const title = esc(t.title);
  const pct = !e.l && e.p && t.secs ? Math.min(100, (e.p / t.secs) * 100) : 0;

  const meta = [];
  if (showSeries) {
    meta.push(`<a class="track-series" href="${seriesHref(t.s)}">${esc(t.s.main)}${t.s.alt ? ` · <span lang="hi">${esc(t.s.alt)}</span>` : ''}</a>`);
  }
  if (e.l) meta.push(`<span class="badge badge-done">${ICON.check}Listened</span>`);
  else if (pct > 1) meta.push(`<span class="badge badge-progress">${fmtHours(t.secs - e.p)} left</span>`);
  if (e.d) meta.push(`<span class="badge badge-dl">${ICON.download}Downloaded</span>`);

  return `<li class="track${e.l ? ' is-listened' : ''}" data-key="${k}"${showSeries ? ' data-show-series' : ''}>
    <button class="track-play" type="button" data-play="${k}" aria-label="Play ${title}">
      <span class="num">${t.i + 1}</span><span class="ico">${ICON.play}</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
    </button>
    <div class="track-main">
      <span class="track-title">${title}</span>
      ${meta.length ? `<span class="track-meta">${meta.join('')}</span>` : ''}
    </div>
    <span class="track-dur">${fmtTime(t.secs)}</span>
    <button class="icon-btn mark hide-sm${e.l ? ' is-on' : ''}" type="button" data-mark="${k}" aria-pressed="${e.l}"
      aria-label="Listened: ${title}" title="${e.l ? 'Listened · click to undo' : 'Mark as listened'}">${ICON.checkCircle}</button>
    <a class="icon-btn dl${e.d ? ' is-on' : ''}" ${downloadAttrs(t)} aria-label="Download ${title}" title="${e.d ? 'Downloaded · download again' : 'Download MP3'}">${ICON.download}</a>
    <button class="icon-btn more-btn" type="button" data-menu="${k}" aria-haspopup="menu" aria-expanded="false" aria-label="More options: ${title}">${ICON.more}</button>
    ${pct > 1 ? `<span class="track-progress" aria-hidden="true"><i style="width:${pct.toFixed(1)}%"></i></span>` : ''}
  </li>`;
}
const tracksHTML = (list, opts) => `<ol class="tracks">${list.map((t) => trackHTML(t, opts)).join('')}</ol>`;

const backHTML = `<a class="back" href="/" data-action="nav-back">${ICON.back}Back</a>`;

function syncLineHTML() {
  if (!cloud.enabled) return '<p class="sync-line">Saved in this browser.</p>';
  if (!cloud.user) {
    return `<p class="sync-line">Saved in this browser only. <button class="link-btn" type="button" data-action="signin">Sign in with Google</button> to keep it safe and in sync across your devices.</p>`;
  }
  const label = { syncing: 'Syncing…', synced: 'Synced', error: cloud.error || "Couldn't sync" }[cloud.status] ?? '';
  return `<p class="sync-line"><span class="sync-dot is-${cloud.status}" aria-hidden="true"></span>${esc(label)} · ${esc(cloud.user.email || 'your account')}</p>`;
}

/* ================= views ================= */

function viewHome() {
  document.title = CONFIG.siteName;
  const visible = DB.series.filter((s) => inLang(s) && !s.parent);
  const perLetter = new Map();
  for (const s of visible) perLetter.set(s.letter, (perLetter.get(s.letter) ?? 0) + 1);
  if (state.letter && !perLetter.has(state.letter)) state.letter = null; // e.g. after switching language
  const filtered = state.letter ? visible.filter((s) => s.letter === state.letter) : visible;
  const series = state.sort === 'long' ? [...filtered].sort((a, b) => b.count - a.count) : filtered;
  const letters = [...(perLetter.has('#') ? ['#'] : []), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const azBar = `
    <div class="az" role="group" aria-label="Show series starting with a letter">
      <button type="button" data-letter="" aria-pressed="${!state.letter}">All</button>
      ${letters.map((l) => {
        const n = perLetter.get(l);
        return `<button type="button" data-letter="${l}" aria-pressed="${state.letter === l}"${n ? ` title="${seriesCount(n)}"` : ' disabled'}>${l}</button>`;
      }).join('')}
    </div>`;
  const tracks = DB.tracks.filter((t) => inLang(t.s));
  const hours = Math.round(tracks.reduce((n, t) => n + t.secs, 0) / 3600);
  const masters = DB.masters.filter(inLang);
  const half = MASTER_PREVIEW / 2;
  const preview =
    state.lang === 'all'
      ? [...masters.filter((m) => m.lang === 'en').slice(0, half), ...masters.filter((m) => m.lang === 'hi').slice(0, half)]
      : masters.slice(0, MASTER_PREVIEW);
  const shownMasters = state.allMasters ? masters : preview;
  const resume = inProgress();
  const returning = library.entries().length > 0;

  const hero = returning
    ? `<section class="hero hero-compact">
        <h1>Welcome back.</h1>
        <p class="lede">Pick up where you left off, or find something new.</p>
      </section>`
    : `<section class="hero">
        <p class="eyebrow">Osho · audio discourses</p>
        <h1>Every discourse, in <em>one quiet place.</em></h1>
        <p class="lede">Search, stream and download Osho's talks in English and Hindi. Every file plays straight from the oshoworld.com archive.</p>
        <div class="stats">
          <div class="stat"><b>${nf.format(tracks.length)}</b><span>discourses</span></div>
          <div class="stat"><b>${nf.format(visible.length)}</b><span>series</span></div>
          <div class="stat"><b>${nf.format(hours)}</b><span>hours of audio</span></div>
        </div>
      </section>`;

  return `
    ${hero}
    ${resume.length ? `
      <section class="section">
        <div class="section-head"><h2>Continue listening</h2>${resume.length > 4 ? `<a class="see-all" href="/library/progress">See all ${resume.length}</a>` : ''}</div>
        ${tracksHTML(resume.slice(0, 4), { showSeries: true })}
      </section>` : ''}

    ${showInstallCard() ? installCardHTML() : ''}

    <div class="filterbar"><span class="filter-label">Show</span>${langSegHTML()}</div>

    ${masters.length ? `
      <section class="section">
        <div class="section-head"><h2>Explore by master &amp; theme</h2></div>
        <div class="chips">${shownMasters.map((m) => `
          <a class="chip" href="${masterHref(m)}">${esc(m.main)}${m.alt ? ` <span lang="hi" class="muted">${esc(m.alt)}</span>` : ''} <small>${m.series.length}</small></a>`).join('')}
          ${shownMasters.length < masters.length ? `<button class="chip chip-more" type="button" data-action="all-masters">+ ${masters.length - shownMasters.length} more</button>` : ''}
        </div>
      </section>` : ''}

    <section class="section" id="all-series">
      <div class="section-head">
        <h2>${state.letter ? `Series · ${state.letter}` : 'All series'} <span class="count">${nf.format(series.length)}</span></h2>
        <div class="seg" role="group" aria-label="Sort series">
          <button type="button" data-sort="az" aria-pressed="${state.sort === 'az'}">A–Z</button>
          <button type="button" data-sort="long" aria-pressed="${state.sort === 'long'}">Longest</button>
        </div>
      </div>
      ${azBar}
      ${gridHTML(series)}
    </section>`;
}

function viewSearch(q) {
  document.title = `${q} · ${CONFIG.siteName}`;
  const r = runSearch(q);
  const head = `
    <section class="results-head">
      <p class="eyebrow">Search</p>
      <h1>“${esc(q)}”</h1>
      <div class="results-sub"><p>${seriesCount(r.series.length)} · ${plural(r.tracks.length, 'discourse')}</p>${langSegHTML()}</div>
    </section>`;

  if (!r.series.length && !r.tracks.length) {
    return `${head}<div class="empty empty-sm">
      <p>Nothing found. Try fewer words or another spelling (Geeta / Gita, Kabir / कबीर).</p>
      ${state.lang !== 'all' ? '<p><button class="btn btn-ghost" type="button" data-lang="all">Search all languages</button></p>' : ''}
    </div>`;
  }
  const seriesShown = state.allSeries ? r.series : r.series.slice(0, 12);
  const tracksShown = r.tracks.slice(0, state.limit);
  return `${head}
    ${r.series.length ? `
      <section class="section">
        <div class="section-head"><h2>Series <span class="count">${nf.format(r.series.length)}</span></h2></div>
        ${gridHTML(seriesShown)}
        ${r.series.length > seriesShown.length ? `<div class="more"><button class="btn btn-ghost" type="button" data-action="all-series">Show all ${seriesCount(r.series.length)}</button></div>` : ''}
      </section>` : ''}
    ${r.tracks.length ? `
      <section class="section">
        <div class="section-head"><h2>Discourses <span class="count">${nf.format(r.tracks.length)}</span></h2></div>
        ${tracksHTML(tracksShown, { showSeries: true })}
        ${r.tracks.length > tracksShown.length ? '<div class="more"><button class="btn btn-ghost" type="button" data-action="more">Show more</button></div>' : ''}
      </section>` : ''}`;
}

function viewSeries(slug) {
  const s = DB.bySlug.get(slug);
  if (!s) return viewNotFound();
  document.title = `${s.main} · ${CONFIG.siteName}`;
  const parent = s.parent && DB.byId.get(s.parent);
  const meta = [LANG_NAME[s.lang], s.isGroup ? plural(s.children.length, 'volume') : null, plural(s.count, 'discourse'), s.seconds ? fmtHours(s.seconds) : null]
    .filter(Boolean)
    .join(' · ');
  const chips = [
    parent ? `<a class="chip" href="${seriesHref(parent)}">Part of ${esc(parent.main)}</a>` : '',
    ...s.masters.map((m) => `<a class="chip" href="${masterHref(m)}">${esc(m.main)}</a>`),
  ].join('');

  let play = '';
  let progress = '';
  if (!s.isGroup && s.count) {
    const rows = s.tracks.map((t) => [t, library.get(t.key)]);
    const listened = rows.filter(([, e]) => e.l).length;
    const downloaded = rows.filter(([, e]) => e.d).length;
    const resume = rows.filter(([, e]) => e.p > 0 && !e.l).sort((a, b) => b[1].u - a[1].u)[0]?.[0];
    const upNext = rows.find(([, e]) => !e.l)?.[0];
    const btn = (t, label) => `<button class="btn btn-primary" type="button" data-play="${esc(t.key)}">${ICON.play}${label}</button>`;
    if (resume) play = btn(resume, `Continue · ${esc(resume.title)}`);
    else if (upNext && listened) play = btn(upNext, `Play next · ${esc(upNext.title)}`);
    else if (upNext) play = btn(s.tracks[0], 'Play from the start');
    else play = btn(s.tracks[0], 'Play again from the start');

    const all = listened === s.count;
    progress = `
      <div class="series-progress">
        <div class="progress-bar" role="progressbar" aria-label="Listened" aria-valuemin="0" aria-valuemax="${s.count}" aria-valuenow="${listened}"><i style="width:${(listened / s.count) * 100}%"></i></div>
        <p><span><b>${listened}</b> of ${s.count} listened${downloaded ? ` · ${downloaded} downloaded` : ''}</span>
          <button class="link-btn" type="button" data-action="mark-all" data-series="${s.id}" data-value="${all ? 0 : 1}">${all ? 'Mark all as not listened' : 'Mark all as listened'}</button>
        </p>
      </div>`;
  }

  return `
    ${backHTML}
    <header class="series-hero">
      ${coverHTML(s)}
      <div>
        <p class="eyebrow">${s.isGroup ? 'Collection' : 'Series'}</p>
        <h1>${esc(s.main)}</h1>
        ${s.alt ? `<p class="alt" lang="hi">${esc(s.alt)}</p>` : ''}
        <p class="meta">${meta}</p>
        ${chips ? `<div class="chips">${chips}</div>` : ''}
        <div class="actions">
          ${play}
          <button class="btn btn-ghost" type="button" data-action="share-series" data-series="${s.id}">${ICON.share}Share</button>
          <a class="btn btn-ghost" href="${esc(`${CONFIG.source}/${s.slug}`)}" target="_blank" rel="noopener">View on oshoworld.com ${ICON.external}</a>
        </div>
      </div>
    </header>
    ${progress}
    ${s.isGroup ? gridHTML(s.children) : tracksHTML(s.tracks)}`;
}

function viewMaster(slug) {
  const m = DB.masterBySlug.get(slug);
  if (!m) return viewNotFound();
  document.title = `${m.main} · ${CONFIG.siteName}`;
  const count = m.series.reduce((n, s) => n + s.count, 0);
  return `
    ${backHTML}
    <section class="results-head">
      <p class="eyebrow">${LANG_NAME[m.lang]} · master &amp; theme</p>
      <h1>${esc(m.main)}${m.alt ? ` <span lang="hi" class="muted">${esc(m.alt)}</span>` : ''}</h1>
      <p>${seriesCount(m.series.length)} · ${plural(count, 'discourse')}</p>
    </section>
    <section class="section">${gridHTML(m.series)}</section>`;
}

const LIB_TABS = {
  progress: { label: 'In progress', empty: 'Discourses you start will appear here, so you can pick up right where you left off.' },
  listened: { label: 'Listened', empty: 'Discourses you finish, or mark as listened with the ✓ button, will appear here.' },
  downloaded: { label: 'Downloaded', empty: 'Discourses you download will appear here. You can also mark one as downloaded from its ⋯ menu.' },
};

function viewLibrary(tab) {
  if (!LIB_TABS[tab]) tab = 'progress';
  document.title = `My library · ${CONFIG.siteName}`;
  const all = library
    .entries()
    .map(([key, e]) => ({ t: DB.trackByKey.get(key), e }))
    .filter((x) => x.t)
    .sort((a, b) => b.e.u - a.e.u);
  const lists = {
    progress: all.filter((x) => x.e.p > 0 && !x.e.l),
    listened: all.filter((x) => x.e.l),
    downloaded: all.filter((x) => x.e.d),
  };
  const list = lists[tab].map((x) => x.t);
  const shown = list.slice(0, state.limit);
  return `
    <section class="results-head">
      <p class="eyebrow">Your progress</p>
      <h1>My library</h1>
      ${syncLineHTML()}
    </section>
    <nav class="tabs" aria-label="Library sections">
      ${Object.entries(LIB_TABS).map(([k, v]) => `<a class="tab" href="/library/${k}"${k === tab ? ' aria-current="page"' : ''}>${v.label}<span class="count">${lists[k].length}</span></a>`).join('')}
    </nav>
    <section class="section section-tight">
      ${list.length ? `${tracksHTML(shown, { showSeries: true })}
        ${list.length > shown.length ? '<div class="more"><button class="btn btn-ghost" type="button" data-action="more">Show more</button></div>' : ''}`
        : `<div class="empty empty-sm"><p>${LIB_TABS[tab].empty}</p><p><a class="btn btn-ghost" href="/">Browse discourses</a></p></div>`}
    </section>`;
}

function viewNotFound() {
  document.title = `Not found · ${CONFIG.siteName}`;
  return `<div class="empty"><h2>That page isn't here</h2><p><a class="btn btn-ghost" href="/">Back to the library</a></p></div>`;
}

/* ================= router ================= */

const view = $('#view');
const input = $('#q');

/** Pages: /   /search?q=…   /series/<slug>   /master/<slug>   /library/<tab> */
function parseRoute() {
  const [name = '', ...rest] = location.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  if (name === 'search') return { name, arg: new URLSearchParams(location.search).get('q') ?? '' };
  return { name, arg: rest.join('/') };
}

function render({ keepFocus = false } = {}) {
  closeMenu();
  let refocus = null;
  if (keepFocus && view.contains(document.activeElement)) {
    const a = document.activeElement;
    const attr = ['data-mark', 'data-menu', 'data-play', 'data-lang', 'data-sort', 'data-letter', 'data-action'].find((x) => a.hasAttribute(x));
    if (attr) refocus = `[${attr}="${CSS.escape(a.getAttribute(attr))}"]`;
  }

  const { name, arg } = parseRoute();
  let html;
  if (name === 'search' && arg.trim()) html = viewSearch(arg);
  else if (name === 'series') html = viewSeries(arg);
  else if (name === 'master') html = viewMaster(arg);
  else if (name === 'library') html = viewLibrary(arg);
  else if (name === '' || name === 'search') html = viewHome();
  else html = viewNotFound();
  view.innerHTML = html;

  if (refocus) view.querySelector(refocus)?.focus({ preventScroll: true });
  if (name !== 'search') input.value = '';
  else if (document.activeElement !== input) input.value = arg;
  $('#q-clear').hidden = !input.value;
  if (name === 'library') $('#nav-library').setAttribute('aria-current', 'page');
  else $('#nav-library').removeAttribute('aria-current');
  syncPlayingRows();
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render({ keepFocus: true });
  });
}

// Pages change without reloading (so audio keeps playing). Scroll positions are
// restored by us, because the page is re-rendered after Back/Forward.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
let navCount = 0;

function rememberScroll() {
  history.replaceState({ ...(history.state ?? {}), scroll: window.scrollY }, '');
}

/** Go to an address inside the site. */
function go(url, { replace = false } = {}) {
  const target = new URL(url, location.href);
  const path = target.pathname + target.search;
  if (path === location.pathname + location.search) {
    window.scrollTo(0, 0);
    return;
  }
  rememberScroll();
  if (replace) history.replaceState({}, '', path);
  else {
    history.pushState({}, '', path);
    navCount++;
  }
  showRoute(0);
}

function showRoute(scrollY) {
  state.limit = CONFIG.pageSize;
  state.allSeries = false;
  closeSheet({ restoreFocus: false });
  render();
  window.scrollTo(0, scrollY);
  openSharedMoment();
}
window.addEventListener('popstate', (e) => showRoute(e.state?.scroll ?? 0));

/** A plain left-click on a link to another page of this site. */
function isInternalLink(a, e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return false;
  return new URL(a.href, location.href).origin === location.origin;
}

let searchTimer;
input.addEventListener('input', () => {
  $('#q-clear').hidden = !input.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = input.value.trim();
    const onSearch = parseRoute().name === 'search';
    if (q) {
      const url = `/search?q=${encodeURIComponent(q)}`;
      if (onSearch) history.replaceState(history.state, '', url);
      else {
        rememberScroll();
        history.pushState({}, '', url);
        navCount++;
      }
    } else if (onSearch) {
      history.replaceState({}, '', '/');
    } else return;
    state.limit = CONFIG.pageSize;
    state.allSeries = false;
    render();
    if (!onSearch) window.scrollTo(0, 0);
  }, 140);
});
$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  input.blur(); // closes the on-screen keyboard on phones
});
$('#q-clear').addEventListener('click', () => {
  input.value = '';
  input.dispatchEvent(new Event('input'));
  input.focus();
});

/* ================= ⋯ menu ================= */

const menu = $('#menu');
let menuAnchor = null;
let menuScrollY = 0;

function openMenu(anchor, items) {
  if (menuAnchor === anchor) return closeMenu();
  closeMenu();
  menu.innerHTML = items
    .filter(Boolean)
    .map((it) => {
      if (it.sep) return '<div class="menu-sep" role="separator"></div>';
      if (it.header) return `<div class="menu-head">${esc(it.header)}</div>`;
      // A choice in a list (e.g. speeds): ticked when selected.
      const radio = it.checked !== undefined;
      const icon = radio ? `<span class="menu-check">${it.checked ? ICON.check : ''}</span>` : (it.icon ?? '');
      const inner = `${icon}<span>${esc(it.label)}</span>`;
      if (it.href) {
        return `<a class="menu-item" role="menuitem" href="${esc(it.href)}"${it.external ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`;
      }
      const attrs = [
        `data-menu-act="${it.act}"`,
        it.key ? `data-key="${esc(it.key)}"` : '',
        it.value !== undefined ? `data-value="${esc(it.value)}"` : '',
        radio ? `role="menuitemradio" aria-checked="${it.checked}"` : 'role="menuitem"',
      ].join(' ');
      return `<button class="menu-item" type="button" ${attrs}>${inner}</button>`;
    })
    .join('');
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = menu;
  const left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menuAnchor = anchor;
  menuScrollY = window.scrollY;
  anchor.setAttribute('aria-expanded', 'true');
  ($('.menu-item[aria-checked="true"]', menu) ?? $('.menu-item', menu))?.focus({ preventScroll: true });
}

function closeMenu(restoreFocus = false) {
  if (menu.hidden) return;
  menu.hidden = true;
  menuAnchor?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) menuAnchor?.focus();
  menuAnchor = null;
}

function trackMenu(anchor, t) {
  const e = library.get(t.key);
  const onThisSeries = parseRoute().name === 'series' && parseRoute().arg === t.s.slug;
  openMenu(anchor, [
    { act: 'listened', key: t.key, icon: ICON.checkCircle, label: e.l ? 'Mark as not listened' : 'Mark as listened' },
    { act: 'downloaded', key: t.key, icon: ICON.download, label: e.d ? 'Remove “downloaded” mark' : 'Mark as downloaded' },
    e.p > 0 ? { act: 'restart', key: t.key, icon: ICON.restart, label: 'Clear progress' } : null,
    { act: 'share', key: t.key, icon: ICON.share, label: 'Share this discourse' },
    { sep: true },
    onThisSeries ? null : { href: seriesHref(t.s), icon: ICON.list, label: 'Go to series' },
    { href: `${CONFIG.source}/${t.slug}`, external: true, icon: ICON.external, label: 'Open on oshoworld.com' },
  ]);
}

function onMenuAction(act, key, value) {
  const t = key && DB.trackByKey.get(key);
  const e = t && library.get(t.key);
  switch (act) {
    case 'speed':
      setRate(Number(value));
      break;
    case 'share':
      shareTrack(t, P.t === t ? audio.currentTime : 0);
      break;
    case 'listened':
      library.setListened(t.key, !e.l);
      break;
    case 'downloaded':
      library.setDownloaded(t.key, !e.d);
      break;
    case 'restart':
      library.setPosition(t.key, 0);
      if (P.t === t) audio.currentTime = 0;
      scheduleRender();
      break;
    case 'sign-out':
      cloud
        .signOut()
        .then(() => toast('Signed out. Your progress is saved in your account.'))
        .catch((err) => toast(err.message || "Couldn't sign out."));
      break;
  }
}

/* ================= player ================= */

const audio = $('#audio');
const sheet = $('#sheet');
const P = { t: null, pendingSeek: 0, dragging: false, lastSaved: 0 };
let rate = store.get('rate', 1);

const duration = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : P.t?.secs || 0);

function loadTrack(t, { autoplay = true, at = null } = {}) {
  if (!t) return;
  if (P.t && audio.currentTime && !audio.ended) library.setPosition(P.t.key, audio.currentTime);
  P.t = t;
  const e = library.get(t.key);
  if (at != null) P.pendingSeek = Math.max(0, Math.min(at, t.secs ? t.secs - 5 : at)); // a shared moment
  else P.pendingSeek = e.p > 5 && (!t.secs || e.p < t.secs - 20) ? e.p : 0;
  P.lastSaved = P.pendingSeek;

  audio.src = t.url;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;

  $('#player').hidden = false;
  document.body.classList.add('has-player');
  paintNowPlaying();
  setTimes(P.pendingSeek, t.secs);
  paintPlayState();
  store.set('last', t.key);
  setMediaSession(t);
  syncPlayingRows();
  if (autoplay) play();
}

function paintNowPlaying() {
  const t = P.t;
  if (!t) return;
  const s = t.s;
  $('#np-cover').innerHTML = artHTML(s);
  $('#np-title').textContent = t.title;
  $('#np-sub').textContent = [s.main, s.alt].filter(Boolean).join(' · ');
  $('#sheet-cover').innerHTML = `<div class="cover">${artHTML(s)}</div>`;
  $('#sheet-title').textContent = t.title;
  const link = $('#sheet-series');
  link.textContent = [s.main, s.alt].filter(Boolean).join(' · ');
  link.href = seriesHref(s);
  for (const a of $$('[data-player-dl]')) {
    a.href = downloadHref(t);
    a.dataset.dl = t.key;
    if (CONFIG.downloadMode === 'direct') a.setAttribute('download', fileName(t));
    a.setAttribute('aria-label', `Download ${t.title}`);
  }
  paintMarkButton();
}

function paintMarkButton() {
  const btn = $('[data-action="mark-current"]');
  const on = Boolean(P.t && library.get(P.t.key).l);
  btn.setAttribute('aria-pressed', String(on));
  btn.classList.toggle('is-on', on);
  btn.innerHTML = `${ICON.checkCircle}<span>${on ? 'Listened' : 'Mark listened'}</span>`;
}

function play() {
  if (!audio.src) return;
  const p = audio.play();
  p?.catch((err) => {
    if (err.name === 'NotAllowedError') paintPlayState();
    else if (err.name !== 'AbortError') toast("Couldn't start playback. Please try again.");
  });
}
function togglePlay() {
  if (!P.t) return;
  if (audio.paused) play();
  else audio.pause();
}
function skip(sec) {
  if (!P.t) return;
  const d = duration();
  audio.currentTime = Math.max(0, Math.min(d ? d - 1 : Infinity, (audio.currentTime || 0) + sec));
}
function prev() {
  if (!P.t) return;
  if (audio.currentTime > 5 || P.t.i === 0) audio.currentTime = 0;
  else loadTrack(P.t.s.tracks[P.t.i - 1]);
}
function next() {
  const t = P.t && P.t.s.tracks[P.t.i + 1];
  if (t) loadTrack(t);
}
function closePlayer() {
  if (P.t && audio.currentTime && !audio.ended) library.setPosition(P.t.key, audio.currentTime);
  closeSheet();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  P.t = null;
  setSleep('off');
  $('#player').hidden = true;
  document.body.classList.remove('has-player');
  store.set('last', null);
  syncPlayingRows();
}

function setTimes(cur, dur) {
  const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
  for (const el of $$('[data-time="cur"]')) el.textContent = fmtTime(cur);
  for (const el of $$('[data-time="dur"]')) el.textContent = fmtTime(dur);
  for (const el of $$('[data-time="left"]')) el.textContent = `-${fmtTime(Math.max(0, dur - cur))}`;
  for (const seek of $$('.seek')) {
    if (!P.dragging) seek.value = String(Math.round(pct * 10));
    seek.style.setProperty('--p', `${pct}%`);
  }
}

function paintPlayState() {
  const playing = !audio.paused;
  for (const b of $$('[data-action="toggle"]')) {
    b.innerHTML = playing ? ICON.pause : ICON.play;
    b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
const setLoading = (on) => $$('[data-action="toggle"]').forEach((b) => b.classList.toggle('is-loading', on));

let markedKey = null;
function syncPlayingRows() {
  const key = P.t?.key ?? null;
  if (markedKey && markedKey !== key) {
    for (const el of $$(`.track[data-key="${CSS.escape(markedKey)}"]`)) {
      el.classList.remove('is-current', 'is-playing');
      $('.ico', el).innerHTML = ICON.play;
    }
  }
  markedKey = key;
  if (!key) return;
  const playing = !audio.paused;
  for (const el of $$(`.track[data-key="${CSS.escape(key)}"]`)) {
    el.classList.add('is-current');
    el.classList.toggle('is-playing', playing);
    $('.ico', el).innerHTML = playing ? ICON.pause : ICON.play;
  }
}

function setMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: 'Osho',
      album: t.s.main,
      artwork: t.s.image ? [{ src: t.s.image, sizes: '512x768' }] : [],
    });
  } catch {
    /* unsupported */
  }
}
function setPositionState() {
  const d = duration();
  if (!d || !navigator.mediaSession?.setPositionState) return;
  try {
    navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, d) });
  } catch {
    /* ignore */
  }
}
if ('mediaSession' in navigator) {
  const handlers = {
    play: () => play(),
    pause: () => audio.pause(),
    previoustrack: () => prev(),
    nexttrack: () => next(),
    seekbackward: (d) => skip(-(d.seekOffset || 15)),
    seekforward: (d) => skip(d.seekOffset || 30),
    seekto: (d) => {
      audio.currentTime = d.seekTime;
    },
  };
  for (const [action, fn] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
    } catch {
      /* action not supported */
    }
  }
}

audio.addEventListener('loadedmetadata', () => {
  if (P.pendingSeek) {
    audio.currentTime = P.pendingSeek;
    P.pendingSeek = 0;
  }
  setTimes(audio.currentTime, duration());
  setPositionState();
});
audio.addEventListener('timeupdate', () => {
  const t = P.t;
  if (!t || P.pendingSeek) return;
  const d = duration();
  setTimes(audio.currentTime, d);
  if (Math.abs(audio.currentTime - P.lastSaved) >= 5) {
    P.lastSaved = audio.currentTime;
    library.setPosition(t.key, audio.currentTime);
  }
  // Count it as listened once 95% has been heard.
  if (d && audio.currentTime >= d * 0.95 && !library.get(t.key).l) library.setListened(t.key, true);
});
audio.addEventListener('play', () => {
  paintPlayState();
  syncPlayingRows();
});
audio.addEventListener('pause', () => {
  paintPlayState();
  syncPlayingRows();
  setLoading(false);
  if (P.t && audio.currentTime && !audio.ended) library.setPosition(P.t.key, audio.currentTime);
});
audio.addEventListener('waiting', () => setLoading(true));
audio.addEventListener('playing', () => {
  setLoading(false);
  setPositionState();
});
audio.addEventListener('ratechange', setPositionState);
audio.addEventListener('ended', () => {
  const t = P.t;
  if (!t) return;
  library.setPosition(t.key, 0);
  library.setListened(t.key, true);
  if (sleep.mode === 'end') {
    setSleep('off');
    toast('Sleep timer: stopped at the end of the discourse.');
    return;
  }
  next();
});
audio.addEventListener('error', () => {
  if (!P.t || !audio.getAttribute('src')) return;
  setLoading(false);
  paintPlayState();
  toast("Couldn't load this discourse from oshoworld.com. Please try again in a moment.");
});

for (const seek of $$('.seek')) {
  seek.addEventListener('input', () => {
    P.dragging = true;
    const t = (Number(seek.value) / 1000) * duration();
    for (const el of $$('[data-time="cur"]')) el.textContent = fmtTime(t);
    for (const s of $$('.seek')) s.style.setProperty('--p', `${Number(seek.value) / 10}%`);
  });
  seek.addEventListener('change', () => {
    const d = duration();
    const t = (Number(seek.value) / 1000) * d;
    P.dragging = false;
    if (!P.t || !d) return;
    if (audio.readyState === 0) {
      P.pendingSeek = t;
      play();
    } else audio.currentTime = t;
  });
}

function setRate(value) {
  if (!Number.isFinite(value) || value <= 0) return;
  rate = value;
  audio.playbackRate = rate;
  audio.defaultPlaybackRate = rate;
  paintSpeed();
  store.set('rate', rate);
}
function speedMenu(anchor) {
  openMenu(anchor, [
    { header: 'Playback speed' },
    ...CONFIG.speeds.map((v) => ({ act: 'speed', value: v, label: v === 1 ? '1× · Normal' : `${v}×`, checked: v === rate })),
  ]);
}
function paintSpeed() {
  for (const b of $$('[data-action="speed"]')) {
    b.innerHTML = `<span>${rate}×</span>${ICON.chevronDown}`;
    b.setAttribute('aria-label', `Playback speed: ${rate}×`);
  }
}

window.addEventListener('pagehide', () => {
  if (P.t && audio.currentTime && !audio.ended) library.setPosition(P.t.key, audio.currentTime);
});

/* ---------- sleep timer ---------- */

const sleep = { mode: 'off', until: 0, timer: null, tick: null };
const sleepSelect = $('#sleep');
for (const o of sleepSelect.options) o.dataset.label = o.textContent;

function setSleep(mode) {
  clearTimeout(sleep.timer);
  clearInterval(sleep.tick);
  sleep.mode = mode;
  sleep.until = 0;
  if (/^\d+$/.test(mode)) {
    const ms = Number(mode) * 60_000;
    sleep.until = Date.now() + ms;
    sleep.timer = setTimeout(() => {
      audio.pause();
      setSleep('off');
      toast('Sleep timer: playback paused.');
    }, ms);
    sleep.tick = setInterval(paintSleep, 15_000);
  }
  paintSleep();
}
function paintSleep() {
  const left = sleep.until ? Math.max(1, Math.ceil((sleep.until - Date.now()) / 60_000)) : 0;
  sleepSelect.value = sleep.mode;
  for (const o of sleepSelect.options) o.textContent = o.selected && left ? `${left} min left` : o.dataset.label;
  sleepSelect.closest('.pill').classList.toggle('is-on', sleep.mode !== 'off');
  const badge = $('#sleep-badge');
  const label = sleep.mode === 'end' ? 'End' : left ? `${left}m` : '';
  badge.hidden = !label;
  badge.innerHTML = label ? `${ICON.moon}<span>${label}</span>` : '';
  badge.title = label ? 'Sleep timer on' : '';
}
sleepSelect.addEventListener('change', () => {
  setSleep(sleepSelect.value);
  if (sleep.mode !== 'off') toast(sleep.mode === 'end' ? 'Will stop at the end of this discourse.' : `Will pause in ${sleep.mode} minutes.`);
});

/* ---------- "Now playing" sheet ---------- */

let sheetReturn = null;
let sheetTimer = null;
function openSheet() {
  if (!P.t) return;
  clearTimeout(sheetTimer);
  sheetReturn = document.activeElement;
  sheet.hidden = false;
  requestAnimationFrame(() => sheet.classList.add('open'));
  for (const el of [$('#topbar'), view, $('#footer'), $('#player')]) el.inert = true;
  document.body.classList.add('sheet-open');
  $('[data-action="sheet-close"]', sheet).focus();
}
function closeSheet({ restoreFocus = true } = {}) {
  if (sheet.hidden) return;
  sheet.classList.remove('open');
  for (const el of [$('#topbar'), view, $('#footer'), $('#player')]) el.inert = false;
  document.body.classList.remove('sheet-open');
  sheetTimer = setTimeout(() => (sheet.hidden = true), 220);
  if (restoreFocus) sheetReturn?.focus?.();
}
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) closeSheet();
});

/* ================= sign-in ================= */

const SIGN_IN_ERRORS = {
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.',
  'auth/network-request-failed': "Couldn't reach Google. Check your connection and try again.",
  'auth/unauthorized-domain':
    "This website address isn't allowed to sign in yet. Add it in Firebase → Authentication → Settings → Authorized domains.",
  'auth/operation-not-allowed': 'Google sign-in is not switched on yet. Enable it in Firebase → Authentication → Sign-in method.',
};

async function signIn() {
  if (!cloud.ready) {
    toast('Sign-in is still loading. Try again in a moment.');
    return;
  }
  // No "already signing in" guard: if someone closes the Google window and taps again,
  // Firebase cancels the old attempt itself and opens a fresh window.
  try {
    await cloud.signIn();
  } catch (err) {
    const code = err?.code || '';
    // Closing the Google window, or starting over, is a normal choice, not an error.
    if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
      console.warn(err);
      toast(SIGN_IN_ERRORS[code] || "Couldn't sign in. Please try again.");
    }
  }
}

const accountBtn = $('#account');
function paintAccount() {
  if (!cloud.enabled) {
    accountBtn.hidden = true;
    return;
  }
  accountBtn.hidden = false;
  const u = cloud.user;
  if (!u) {
    accountBtn.className = 'account-btn';
    accountBtn.innerHTML = `${ICON.google}<span>Sign in</span>`;
    accountBtn.setAttribute('aria-label', 'Sign in with Google');
    accountBtn.removeAttribute('aria-haspopup');
    accountBtn.removeAttribute('aria-expanded');
    return;
  }
  const name = u.name || u.email || 'Account';
  const initial = esc((name.trim()[0] || '?').toUpperCase());
  accountBtn.className = 'account-btn is-user';
  accountBtn.dataset.initial = initial;
  accountBtn.innerHTML = u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : initial;
  accountBtn.setAttribute('aria-label', `Account: ${name}`);
  accountBtn.setAttribute('aria-haspopup', 'menu');
  accountBtn.setAttribute('aria-expanded', 'false');
}
accountBtn.addEventListener('click', () => {
  if (!cloud.user) return signIn();
  openMenu(accountBtn, [
    { header: [cloud.user.name, cloud.user.email].filter(Boolean).join(' · ') || 'Signed in' },
    { href: '/library', icon: ICON.library, label: 'My library' },
    { act: 'sign-out', icon: ICON.signOut, label: 'Sign out' },
  ]);
});

let authSettled = false; // true once we know whether this browser was already signed in
let lastUserId = null;
cloud.onChange(() => {
  paintAccount();
  const id = cloud.user?.id ?? null;
  if (authSettled && id && id !== lastUserId) {
    toast(`Signed in as ${cloud.user.name || cloud.user.email}. Your progress is now saved to your account.`);
  }
  lastUserId = id;
  if (parseRoute().name === 'library') scheduleRender();
});

/* ================= sharing ================= */

/** /series/<slug>?d=<discourse number>&t=<seconds>: opens that discourse at that moment. */
function shareUrl(t, at = 0) {
  const url = new URL(seriesHref(t.s), location.origin);
  url.searchParams.set('d', String(t.i + 1));
  if (at >= 5) url.searchParams.set('t', String(Math.floor(at)));
  return url.href;
}

function shareTrack(t, at = 0) {
  const from = at >= 5 ? ` from ${fmtTime(at)}` : '';
  shareLink({ title: t.title, text: `Listen to Osho: "${t.title}"${from}`, url: shareUrl(t, at) });
}

/** Phone share sheet (WhatsApp etc.) when available, otherwise copy the link. */
async function shareLink({ title, text, url }) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('Link copied. Paste it into WhatsApp, a message or anywhere.');
  } catch {
    toast(url, null, 12000);
  }
}

/** Someone opened a shared link: load that discourse at that moment and offer to play. */
function openSharedMoment() {
  const { name, arg } = parseRoute();
  const params = new URLSearchParams(location.search);
  if (name !== 'series' || !params.has('d')) return;
  history.replaceState(history.state, '', location.pathname); // don't re-open it on Back/refresh
  const t = DB.bySlug.get(arg)?.tracks[Number(params.get('d')) - 1];
  if (!t) return;
  const at = Math.max(0, Number(params.get('t')) || 0);
  loadTrack(t, { autoplay: false, at });
  requestAnimationFrame(() =>
    $(`.track[data-key="${CSS.escape(t.key)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
  );
  toast(`Shared with you: ${t.title}${at >= 5 ? `, from ${fmtTime(at)}` : ''}`, { label: 'Play', run: () => play() }, 20000);
}

/* ================= install as an app ================= */

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installPrompt = null; // Android/Chrome's install dialog, saved for our button

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  scheduleRender();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  store.set('installDismissedAt', Date.now());
  scheduleRender();
  toast('Installed. Open Discourse Library from your home screen.');
});

/** Offer the app to visitors who come back or have started listening; not on every first visit. */
function showInstallCard() {
  if (isStandalone() || !(installPrompt || isIOS)) return false;
  if (Date.now() - store.get('installDismissedAt', 0) < 30 * 864e5) return false; // asked again after 30 days
  return store.get('visits', 0) >= 2 || library.entries().length > 0;
}

function installCardHTML() {
  const how = isIOS
    ? `Tap the <b>Share</b> button <span class="inline-icon">${ICON.share}</span>, then <b>Add to Home Screen</b>. It opens full-screen, like an app, and keeps your progress safe.`
    : 'Open it from your home screen in one tap, full-screen like an app.';
  return `<aside class="install-card">
    <img class="install-icon" src="/icons/icon-192.png" alt="" width="48" height="48">
    <div class="install-text"><b>Get the app</b><span>${how}</span></div>
    ${installPrompt ? '<button class="btn btn-primary" type="button" data-action="install">Install</button>' : ''}
    <button class="icon-btn" type="button" data-action="install-dismiss" aria-label="Not now">${ICON.close}</button>
  </aside>`;
}

async function installApp() {
  if (!installPrompt) return installInfo();
  installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice;
  installPrompt = null;
  if (outcome === 'dismissed') store.set('installDismissedAt', Date.now());
  scheduleRender();
}

function installInfo() {
  if (isStandalone()) return toast("You're already using the app.");
  if (installPrompt) return installApp();
  toast(
    isIOS
      ? 'Tap the Share button (the square with an arrow), then "Add to Home Screen". Works in Safari and Chrome.'
      : 'In your browser menu (⋮), choose "Install app" or "Add to Home screen".',
    null,
    9000,
  );
}

/* ================= global events ================= */

function playKey(key) {
  const t = DB.trackByKey.get(key);
  if (!t) return;
  if (P.t === t) togglePlay();
  else loadTrack(t);
}

function setLang(lang) {
  if (lang === state.lang) return;
  state.lang = lang;
  store.set('lang', lang);
  state.limit = CONFIG.pageSize;
  state.allSeries = false;
  render({ keepFocus: true });
}

function downloadHint() {
  if (store.get('dlHintSeen', false)) return;
  store.set('dlHintSeen', true);
  toast(
    CONFIG.downloadMode === 'page'
      ? "Opening this discourse on oshoworld.com. Use their Download button to save it."
      : 'The MP3 opens from oshoworld.com in a new tab. Use the Download (or ⋮) button there to save it.',
    null,
    9000,
  );
}

document.addEventListener('click', (e) => {
  const el = e.target;

  if (!menu.hidden && !menu.contains(el) && !el.closest('[aria-haspopup="menu"]')) closeMenu();

  const menuItem = el.closest('[data-menu-act]');
  if (menuItem) {
    closeMenu(true);
    onMenuAction(menuItem.dataset.menuAct, menuItem.dataset.key, menuItem.dataset.value);
    return;
  }
  // Links to other pages of this site switch in place, without a reload, so playback continues.
  const link = el.closest('a[href]');
  if (link && !link.matches('[data-action="nav-back"]') && isInternalLink(link, e)) {
    e.preventDefault();
    closeMenu();
    go(link.getAttribute('href'));
    return;
  }
  if (el.closest('.menu a')) return closeMenu();

  const dl = el.closest('[data-dl]');
  if (dl) {
    library.setDownloaded(dl.dataset.dl, true);
    downloadHint();
    return; // let the link open
  }
  const playBtn = el.closest('[data-play]');
  if (playBtn) {
    e.preventDefault();
    return playKey(playBtn.dataset.play);
  }
  const mark = el.closest('[data-mark]');
  if (mark) {
    const key = mark.dataset.mark;
    return library.setListened(key, !library.get(key).l);
  }
  const more = el.closest('[data-menu]');
  if (more) {
    const t = DB.trackByKey.get(more.dataset.menu);
    if (t) trackMenu(more, t);
    return;
  }
  const langBtn = el.closest('[data-lang]');
  if (langBtn) return setLang(langBtn.dataset.lang);
  const sortBtn = el.closest('[data-sort]');
  if (sortBtn) {
    state.sort = sortBtn.dataset.sort;
    store.set('sort', state.sort);
    return render({ keepFocus: true });
  }
  const letterBtn = el.closest('[data-letter]');
  if (letterBtn) {
    state.letter = letterBtn.dataset.letter || null;
    render({ keepFocus: true });
    $('#all-series')?.scrollIntoView({ block: 'start' }); // jump to the list
    return;
  }

  const act = el.closest('[data-action]');
  if (act) {
    switch (act.dataset.action) {
      case 'toggle': return togglePlay();
      case 'prev': return prev();
      case 'next': return next();
      case 'rew': return skip(-15);
      case 'fwd': return skip(30);
      case 'speed': return speedMenu(act);
      case 'close': return closePlayer();
      case 'sheet-open': return openSheet();
      case 'sheet-close': return closeSheet();
      case 'mark-current':
        if (P.t) library.setListened(P.t.key, !library.get(P.t.key).l);
        return;
      case 'share-current':
        if (P.t) shareTrack(P.t, audio.currentTime);
        return;
      case 'share-series': {
        const s = DB.byId.get(act.dataset.series);
        if (s) shareLink({ title: s.main, text: `Osho's discourses: "${s.main}"${s.alt ? ` (${s.alt})` : ''}, ${plural(s.count, 'talk')}`, url: location.origin + seriesHref(s) });
        return;
      }
      case 'install': return installApp();
      case 'install-info': return installInfo();
      case 'install-dismiss':
        store.set('installDismissedAt', Date.now());
        return render({ keepFocus: true });
      case 'signin': return signIn();
      case 'more':
        state.limit += CONFIG.pageSize;
        return render({ keepFocus: true });
      case 'all-series':
        state.allSeries = true;
        return render();
      case 'all-masters':
        state.allMasters = true;
        return render();
      case 'mark-all': {
        const s = DB.byId.get(act.dataset.series);
        if (!s) return;
        const value = act.dataset.value === '1';
        const before = s.tracks.map((t) => [t.key, library.get(t.key).l]);
        s.tracks.forEach((t) => library.setListened(t.key, value));
        toast(value ? `Marked ${plural(s.count, 'discourse')} as listened.` : 'Cleared the listened marks.', {
          label: 'Undo',
          run: () => before.forEach(([k, l]) => library.setListened(k, l)),
        });
        return;
      }
      case 'nav-back':
        e.preventDefault();
        if (navCount > 0) history.back();
        else go('/');
        return;
    }
  }

  const row = el.closest('.track');
  if (row && !el.closest('a, button')) playKey(row.dataset.key);
});

document.addEventListener('keydown', (e) => {
  if (!menu.hidden) {
    const items = $$('.menu-item', menu);
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      return closeMenu(true);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n]?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'Tab') closeMenu();
  }
  if (e.key === 'Escape' && !sheet.hidden) return closeSheet();

  const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if (e.key === '/' && !typing) {
    e.preventDefault();
    closeSheet({ restoreFocus: false });
    input.focus();
    input.select();
  } else if (e.key === 'Escape' && e.target === input) {
    input.value = '';
    input.dispatchEvent(new Event('input'));
    input.blur();
  } else if (!typing && P.t && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === ' ' && !e.target.closest('button, a')) {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowLeft') skip(-10);
    else if (e.key === 'ArrowRight') skip(10);
  }
});

window.addEventListener('resize', () => closeMenu());
// The menu is pinned to the screen, so close it once the page really scrolls away from it
// (ignoring small nudges such as a phone's address bar hiding).
window.addEventListener('scroll', () => Math.abs(window.scrollY - menuScrollY) > 40 && closeMenu(), { passive: true });

// A cover image that fails to load falls back to the generated artwork behind it.
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    if (img.closest('.cover, .np-cover')) img.remove();
    else if (img.closest('.account-btn')) img.replaceWith(img.closest('.account-btn').dataset.initial || '?');
  },
  true,
);

library.onChange((key, kind) => {
  if (kind === 'position') return;
  scheduleRender();
  paintMarkButton();
});

/* ---------- toast ---------- */

const toastEl = $('#toast');
let toastTimer;
function toast(msg, action = null, ms = 5000) {
  toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-btn" type="button">${esc(action.label)}</button>` : ''}`;
  if (action) {
    $('.toast-btn', toastEl).addEventListener('click', () => {
      action.run();
      toastEl.classList.remove('show');
    });
  }
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), action ? Math.max(ms, 7000) : ms);
}

/* ================= theme ================= */

const themeBtn = $('#theme');
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const effectiveTheme = () => document.documentElement.dataset.theme || (darkQuery.matches ? 'dark' : 'light');
function paintThemeBtn() {
  const dark = effectiveTheme() === 'dark';
  themeBtn.innerHTML = dark ? ICON.sun : ICON.moon;
  themeBtn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
}
themeBtn.addEventListener('click', () => {
  const nextTheme = effectiveTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = nextTheme;
  store.set('theme', nextTheme);
  paintThemeBtn();
});
darkQuery.addEventListener('change', paintThemeBtn);

/* ================= boot ================= */

// Links from before real addresses existed ("…/#/series/x") move to the real address.
if (location.hash.startsWith('#/')) {
  const [name = '', ...rest] = location.hash.slice(2).split('/');
  const arg = rest.join('/');
  history.replaceState({}, '', name === 'search' ? `/search?q=${arg}` : `/${[name, arg].filter(Boolean).join('/')}`);
}

// Keep jumps (e.g. A–Z) from landing under the sticky header, whose height differs on phones.
const topbar = $('#topbar');
new ResizeObserver(() => {
  document.documentElement.style.scrollPaddingTop = `${topbar.offsetHeight + 12}px`;
}).observe(topbar);

function paintStaticIcons() {
  const set = (sel, html) => $$(sel).forEach((el) => (el.innerHTML = html));
  set('[data-action="prev"]', ICON.prev);
  set('[data-action="next"]', ICON.next);
  set('[data-action="rew"]', ICON.rew);
  set('[data-action="fwd"]', ICON.fwd);
  set('[data-action="close"]', ICON.close);
  set('[data-action="sheet-close"]', ICON.chevronDown);
  set('.player [data-player-dl]', ICON.download);
  set('.sheet [data-player-dl]', `${ICON.download}<span>Download</span>`);
  set('[data-action="share-current"]', `${ICON.share}<span>Share</span>`);
  $('#sleep-icon').innerHTML = ICON.moon;
  $('#q-clear').innerHTML = ICON.close;
  $('#nav-library').innerHTML = `${ICON.library}<span class="nav-label">Library</span>`;
  $('#nav-library').setAttribute('aria-label', 'My library');
}

// Count visits (once per browser session) so the "Get the app" card only shows to returning listeners.
try {
  if (!sessionStorage.getItem('visitCounted')) {
    sessionStorage.setItem('visitCounted', '1');
    store.set('visits', store.get('visits', 0) + 1);
  }
} catch {
  /* storage unavailable */
}

// Lets the site open fast (and offline) once installed. Audio always streams from oshoworld.com.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Offline support unavailable:', err)));
}

paintStaticIcons();
paintThemeBtn();
paintSpeed();
paintPlayState();
paintMarkButton();
paintAccount();

(async () => {
  const cloudInit = cloud.init().catch((err) => {
    console.warn(err);
    return null;
  });
  try {
    await loadData();
  } catch (err) {
    view.innerHTML = `<div class="empty"><h2>Couldn't load the library</h2><p>${esc(err.message)}. Please refresh the page.</p></div>`;
    return;
  }
  const updated = DB.updatedAt ? new Date(DB.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  $('#updated').textContent = `${nf.format(DB.tracks.length)} discourses${updated ? ` · catalog updated ${updated}` : ''}`;

  render();
  const last = DB.trackByKey.get(store.get('last', null));
  if (last) loadTrack(last, { autoplay: false });
  openSharedMoment(); // a shared link wins over the last-played discourse

  await cloudInit;
  authSettled = true;
})();
