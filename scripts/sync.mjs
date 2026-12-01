#!/usr/bin/env node
/**
 * Builds public/data/catalog.json from oshoworld.com's public audio API.
 *
 * Only metadata is saved (titles, durations, MP3 links). The audio itself is
 * never downloaded: the website plays and downloads every file straight from
 * oshoworld.com.
 *
 *   node scripts/sync.mjs
 *
 * If a series fails to load, its tracks from the previous catalog.json are
 * kept, so one flaky run never wipes data from the site.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanTrackTitle } from '../public/js/shared.js';

const ORIGIN = 'https://oshoworld.com';
const API = `${ORIGIN}/api/server/audio`;
const LANGS = { english: 'en', hindi: 'hi' };
const CONCURRENCY = 4; // be gentle with their server
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'catalog.json');
const NO_IMAGE = /no_image/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'osho-discourse-index/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= tries) throw new Error(`${url}: ${err.message}`);
      await sleep(1000 * 2 ** attempt);
    }
  }
}

/** Absolute, properly encoded URL (keeps existing %XX escapes). */
const absUrl = (path) => (path ? new URL(path, ORIGIN).href : null);
const image = (path) => (!path || NO_IMAGE.test(path) ? null : absUrl(path.startsWith('/') ? path : `/${path}`));
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function loadPrevious() {
  try {
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  const started = Date.now();
  const prev = await loadPrevious();
  const previous = new Map((prev?.series ?? []).map((s) => [s.id, s.tracks]));
  const series = [];
  const masters = [];

  for (const [apiLang, lang] of Object.entries(LANGS)) {
    const cat = await getJSON(`${API}/catalog/${apiLang}`);
    const seriesMasters = new Map();
    for (const m of cat.masters ?? []) {
      masters.push({ id: m._id, lang, title: clean(m.title), slug: m.slug });
      for (const sid of m.series_list ?? []) {
        if (!seriesMasters.has(sid)) seriesMasters.set(sid, []);
        seriesMasters.get(sid).push(m._id);
      }
    }
    for (const s of cat.series ?? []) {
      series.push({
        id: s._id,
        lang,
        title: clean(s.title),
        slug: s.slug,
        image: image(s.image),
        parent: s.parent_series_id ?? null,
        isGroup: 'countSeries' in s,
        count: s.count ?? 0,
        masters: seriesMasters.get(s._id) ?? [],
        tracks: [],
      });
    }
    console.log(`${apiLang}: ${cat.series?.length ?? 0} series, ${cat.masters?.length ?? 0} masters`);
  }

  const withAudio = series.filter((s) => !s.isGroup);
  let done = 0;
  const failed = [];
  await mapLimit(withAudio, CONCURRENCY, async (s) => {
    try {
      const list = await getJSON(`${API}/get-all-audios-list/${s.id}`);
      const seen = new Set();
      s.tracks = (Array.isArray(list) ? list : [])
        .filter((a) => a.file && !seen.has(a.file) && seen.add(a.file)) // their data lists a few files twice
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        // [title, duration, mp3 url, oshoworld page slug]
        .map((a) => [cleanTrackTitle(clean(a.title)), a.duration || '', absUrl(a.file), a.slug || '']);
    } catch (err) {
      failed.push(`${s.title}: ${err.message}`);
      s.tracks = previous.get(s.id) ?? [];
    }
    s.count = s.tracks.length;
    if (++done % 25 === 0 || done === withAudio.length) {
      process.stdout.write(`\r  tracks: ${done}/${withAudio.length} series`);
    }
  });
  process.stdout.write('\n');

  // Group series ("Geeta Darshan") get their count from their children.
  for (const g of series.filter((s) => s.isGroup)) {
    g.count = series.filter((s) => s.parent === g.id).reduce((n, s) => n + s.count, 0);
  }

  const total = series.reduce((n, s) => n + s.tracks.length, 0);
  if (total === 0) throw new Error('No tracks fetched — refusing to overwrite catalog.json');

  const body = JSON.stringify({ masters, series });
  if (prev && JSON.stringify({ masters: prev.masters, series: prev.series }) === body) {
    console.log(`No changes: ${series.length} series / ${total} discourses`);
    return;
  }

  const catalog = { updatedAt: new Date().toISOString(), source: ORIGIN, masters, series };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(`${OUT}.tmp`, JSON.stringify(catalog));
  await rename(`${OUT}.tmp`, OUT);

  console.log(`Saved ${series.length} series / ${total} discourses in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  if (failed.length) {
    console.warn(`${failed.length} series failed (kept previous data):\n  ${failed.join('\n  ')}`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
