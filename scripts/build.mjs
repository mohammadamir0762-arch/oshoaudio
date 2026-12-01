#!/usr/bin/env node
/**
 * Builds the deployable site into dist/ (Vercel runs this on every deploy):
 *
 *  - copies public/
 *  - writes a real HTML page for the home page, every series and every master,
 *    with its own title, description, link preview, structured data and the
 *    list of discourses, so search engines and WhatsApp previews see real
 *    content without running JavaScript. The website then takes over as usual.
 *  - writes sitemap.xml, robots.txt and 404.html
 *
 *   node scripts/build.mjs
 */
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../public/js/config.js';
import {
  esc, nf, plural, seriesCount, LANG_NAME, seriesHref, masterHref,
  parseDur, fmtTime, fmtHours, isoDuration, splitTitle, hueFor, ICON, coverHTML,
} from '../public/js/shared.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const OUT = join(ROOT, 'dist');
const SITE = (process.env.SITE_URL || CONFIG.siteUrl).replace(/\/+$/, '');
const NAME = CONFIG.siteName;

const catalog = JSON.parse(await readFile(join(PUBLIC, 'data/catalog.json'), 'utf8'));
const template = await readFile(join(PUBLIC, 'index.html'), 'utf8');
for (const marker of ['<title>', '<meta name="description"', '<!--seo-->', '<!--view-->', '<!--/view-->']) {
  if (!template.includes(marker)) throw new Error(`public/index.html is missing ${marker}`);
}

/* ---------- catalog, shaped like the website's ---------- */

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const masters = catalog.masters.map((m) => ({ ...m, ...splitTitle(m.title), series: [] }));
const masterById = new Map(masters.map((m) => [m.id, m]));

const series = catalog.series
  .map((r) => {
    const s = {
      id: r.id,
      lang: r.lang,
      slug: r.slug,
      title: r.title,
      ...splitTitle(r.title),
      image: r.image,
      parent: r.parent,
      isGroup: r.isGroup,
      hue: hueFor(r.title),
      masterList: r.masters.map((id) => masterById.get(id)).filter(Boolean),
      children: [],
      tracks: r.tracks.map(([title, dur, url, slug], i) => ({ i, title, secs: parseDur(dur), url, slug })),
    };
    s.count = s.tracks.length;
    s.seconds = s.tracks.reduce((n, t) => n + t.secs, 0);
    return s;
  })
  .sort((a, b) => collator.compare(a.main, b.main));

const byId = new Map(series.map((s) => [s.id, s]));
for (const s of series) {
  const parent = s.parent && byId.get(s.parent);
  if (parent) parent.children.push(s);
  for (const m of s.masterList) m.series.push(s);
}
for (const g of series.filter((s) => s.isGroup)) {
  g.count = g.children.reduce((n, c) => n + c.count, 0);
  g.seconds = g.children.reduce((n, c) => n + c.seconds, 0);
  if (!g.image) g.image = g.children.find((c) => c.image)?.image ?? null;
}
const liveMasters = masters.filter((m) => m.series.length);
const topSeries = series.filter((s) => !s.parent);
const allTracks = series.flatMap((s) => s.tracks);

/* ---------- page template ---------- */

function page({ path, title, description, image, body, jsonLd, index = true }) {
  const url = SITE + path;
  const head = [
    index ? `<link rel="canonical" href="${esc(url)}">` : '<meta name="robots" content="noindex">',
    `<meta property="og:site_name" content="${esc(NAME)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    image ? `<meta property="og:image" content="${esc(image)}">` : '',
    '<meta name="twitter:card" content="summary">',
    jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '',
  ]
    .filter(Boolean)
    .join('\n  ');
  // Function replacements, so "$" in titles is never treated as a pattern.
  return template
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${esc(description)}">`)
    .replace('<!--seo-->', () => head)
    .replace(/<!--view-->[\s\S]*?<!--\/view-->/, () => `<!--view-->${body}<!--/view-->`);
}

/* ---------- markup (same classes as the website, so nothing jumps when it takes over) ---------- */

const downloadHref = (t) => (CONFIG.downloadMode === 'page' && t.slug ? `${CONFIG.source}/${t.slug}` : t.url);
const card = (s) => `<a class="card" href="${seriesHref(s)}">${coverHTML(s)}<div>
    <h3 class="card-title">${esc(s.main)}</h3>
    ${s.alt ? `<p class="card-alt" lang="hi">${esc(s.alt)}</p>` : ''}
    <p class="card-meta">${s.isGroup ? plural(s.children.length, 'volume') : plural(s.count, 'discourse')} · ${LANG_NAME[s.lang]}</p>
  </div></a>`;
const grid = (list) => `<div class="grid">${list.map(card).join('')}</div>`;
const chip = (m) =>
  `<a class="chip" href="${masterHref(m)}">${esc(m.main)}${m.alt ? ` <span lang="hi" class="muted">${esc(m.alt)}</span>` : ''} <small>${m.series.length}</small></a>`;
const trackRow = (t) => `<li class="track">
    <span class="track-play"><span class="num">${t.i + 1}</span></span>
    <div class="track-main"><span class="track-title">${esc(t.title)}</span></div>
    <span class="track-dur">${fmtTime(t.secs)}</span>
    <a class="icon-btn dl" href="${esc(downloadHref(t))}" target="_blank" rel="noopener" aria-label="Download ${esc(t.title)}">${ICON.download}</a>
  </li>`;
const back = `<a class="back" href="/">${ICON.back}All series</a>`;
const named = (x) => (x.alt ? `${x.main} (${x.alt})` : x.main);
const crumbs = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE + path })),
});

/* ---------- pages ---------- */

function homePage() {
  const hours = Math.round(allTracks.reduce((n, t) => n + t.secs, 0) / 3600);
  const body = `
    <section class="hero">
      <p class="eyebrow">Osho · audio discourses</p>
      <h1>Every discourse, in <em>one quiet place.</em></h1>
      <p class="lede">Search, stream and download Osho's talks in English and Hindi. Every file plays straight from the oshoworld.com archive.</p>
      <div class="stats">
        <div class="stat"><b>${nf.format(allTracks.length)}</b><span>discourses</span></div>
        <div class="stat"><b>${nf.format(topSeries.length)}</b><span>series</span></div>
        <div class="stat"><b>${nf.format(hours)}</b><span>hours of audio</span></div>
      </div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Explore by master &amp; theme</h2></div>
      <div class="chips">${liveMasters.map(chip).join('')}</div>
    </section>
    <section class="section" id="all-series">
      <div class="section-head"><h2>All series <span class="count">${nf.format(topSeries.length)}</span></h2></div>
      ${grid(topSeries)}
    </section>`;
  return page({
    path: '/',
    title: `${NAME} · Osho audio discourses in English & Hindi`,
    description: `Search, stream and download ${nf.format(allTracks.length)} Osho audio discourses in English and Hindi. Free, no sign-up. Every talk plays from the oshoworld.com archive.`,
    body,
    jsonLd: { '@context': 'https://schema.org', '@type': 'WebSite', name: NAME, url: `${SITE}/`, inLanguage: ['en', 'hi'] },
  });
}

function seriesPage(s) {
  const parent = s.parent && byId.get(s.parent);
  const lang = LANG_NAME[s.lang];
  const meta = [lang, s.isGroup ? plural(s.children.length, 'volume') : null, plural(s.count, 'discourse'), s.seconds ? fmtHours(s.seconds) : null]
    .filter(Boolean)
    .join(' · ');
  const chips = [
    parent ? `<a class="chip" href="${seriesHref(parent)}">Part of ${esc(parent.main)}</a>` : '',
    ...s.masterList.map((m) => `<a class="chip" href="${masterHref(m)}">${esc(m.main)}</a>`),
  ].join('');
  const body = `
    ${back}
    <header class="series-hero">
      ${coverHTML(s)}
      <div>
        <p class="eyebrow">${s.isGroup ? 'Collection' : 'Series'}</p>
        <h1>${esc(s.main)}</h1>
        ${s.alt ? `<p class="alt" lang="hi">${esc(s.alt)}</p>` : ''}
        <p class="meta">${meta}</p>
        ${chips ? `<div class="chips">${chips}</div>` : ''}
        <div class="actions">
          <a class="btn btn-ghost" href="${esc(`${CONFIG.source}/${s.slug}`)}" target="_blank" rel="noopener">View on oshoworld.com ${ICON.external}</a>
        </div>
      </div>
    </header>
    ${s.isGroup ? grid(s.children) : `<ol class="tracks">${s.tracks.map(trackRow).join('')}</ol>`}`;

  const path = seriesHref(s);
  const what = s.isGroup ? `${plural(s.children.length, 'volume')}, ${plural(s.count, 'discourse')}` : plural(s.count, 'discourse');
  return page({
    path,
    title: `${named(s)} · Osho ${lang} discourses · ${NAME}`,
    description: `Listen to Osho's "${named(s)}" in ${lang}: ${what}, ${fmtHours(s.seconds)} of audio. Stream or download free, with resume and sleep timer. Audio from oshoworld.com.`,
    image: s.image,
    body,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CreativeWorkSeries',
          name: s.main,
          ...(s.alt ? { alternateName: s.alt } : {}),
          url: SITE + path,
          inLanguage: s.lang,
          ...(s.image ? { image: s.image } : {}),
          author: { '@type': 'Person', name: 'Osho' },
          hasPart: s.isGroup
            ? s.children.map((c) => ({ '@type': 'CreativeWorkSeries', name: c.main, url: SITE + seriesHref(c) }))
            : s.tracks.map((t) => ({ '@type': 'AudioObject', name: t.title, duration: isoDuration(t.secs), contentUrl: t.url, encodingFormat: 'audio/mpeg' })),
        },
        crumbs([[NAME, '/'], ...(parent ? [[parent.main, seriesHref(parent)]] : []), [s.main, path]]),
      ],
    },
  });
}

function masterPage(m) {
  const lang = LANG_NAME[m.lang];
  const count = m.series.reduce((n, s) => n + s.count, 0);
  const body = `
    ${back}
    <section class="results-head">
      <p class="eyebrow">${lang} · master &amp; theme</p>
      <h1>${esc(m.main)}${m.alt ? ` <span lang="hi" class="muted">${esc(m.alt)}</span>` : ''}</h1>
      <p>${seriesCount(m.series.length)} · ${plural(count, 'discourse')}</p>
    </section>
    <section class="section">${grid(m.series)}</section>`;
  const path = masterHref(m);
  return page({
    path,
    title: `${named(m)} · Osho ${lang} discourses · ${NAME}`,
    description: `${seriesCount(m.series.length)} of Osho's ${lang} discourses on ${named(m)}: ${plural(count, 'talk')} to stream or download free. Audio from oshoworld.com.`,
    image: m.series.find((s) => s.image)?.image,
    body,
    jsonLd: { '@context': 'https://schema.org', ...crumbs([[NAME, '/'], [m.main, path]]) },
  });
}

/* ---------- write dist/ ---------- */

await rm(OUT, { recursive: true, force: true });
await cp(PUBLIC, OUT, { recursive: true });
await mkdir(join(OUT, 'series'), { recursive: true });
await mkdir(join(OUT, 'master'), { recursive: true });

await writeFile(join(OUT, 'index.html'), homePage());
for (const s of series) await writeFile(join(OUT, 'series', `${s.slug}.html`), seriesPage(s));
for (const m of liveMasters) await writeFile(join(OUT, 'master', `${m.slug}.html`), masterPage(m));
await writeFile(
  join(OUT, '404.html'),
  page({
    path: '/404',
    title: `Page not found · ${NAME}`,
    description: 'This page does not exist.',
    body: '<div class="loading" aria-live="polite"><span class="spinner"></span> Loading…</div>',
    index: false,
  }),
);

const lastmod = (catalog.updatedAt || new Date().toISOString()).slice(0, 10);
const urls = ['/', ...series.map(seriesHref), ...liveMasters.map(masterHref)];
await writeFile(
  join(OUT, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${esc(SITE + u)}</loc><lastmod>${lastmod}</lastmod></url>`)
    .join('\n')}\n</urlset>\n`,
);
await writeFile(
  join(OUT, 'robots.txt'),
  `User-agent: *\nAllow: /\nDisallow: /search\nDisallow: /library\n\nSitemap: ${SITE}/sitemap.xml\n`,
);

console.log(`Built dist/ for ${SITE}: home, ${series.length} series, ${liveMasters.length} masters, sitemap with ${urls.length} pages.`);
