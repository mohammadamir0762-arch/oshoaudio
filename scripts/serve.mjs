#!/usr/bin/env node
/*
 * Tiny zero-dependency static server for local work.
 *
 *   npm run dev       serves public/ ; every page address falls back to index.html
 *   npm run preview   builds dist/ and serves it the way Vercel does
 *                     (/series/x → series/x.html, /search and /library → index.html,
 *                      anything else → 404.html)
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const spa = args.includes('--spa');
const dir = args.find((a) => !a.startsWith('--')) ?? 'public';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', dir);
const port = Number(process.env.PORT) || 5173;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function tryRead(path) {
  const file = resolve(join(root, path));
  if (file !== root && !file.startsWith(root + sep)) return null; // outside the folder
  try {
    return { file, body: await readFile(file) };
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/\/+$/, '') || '/';
  let status = 200;
  let hit = path === '/' ? await tryRead('index.html') : await tryRead(path);
  if (!hit && !extname(path)) hit = (await tryRead(`${path}.html`)) ?? (await tryRead(`${path}/index.html`));
  if (!hit && (spa || path === '/search' || path === '/library' || path.startsWith('/library/'))) hit = await tryRead('index.html');
  if (!hit) {
    status = 404;
    hit = await tryRead('404.html');
  }
  if (!hit) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(status, { 'Content-Type': types[extname(hit.file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(hit.body);
}).listen(port, () => console.log(`Serving ${dir}/ at http://localhost:${port}`));
