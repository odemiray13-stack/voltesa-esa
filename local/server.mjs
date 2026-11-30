import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { openDatabase } from './d1.mjs';
import { createApp } from '../src/app.js';
import { dayOffset, today, run } from '../src/common.js';

const port = Number(process.env.VOLTESA_PORT || 8787);
const origin = 'http://127.0.0.1:' + port;
const demo = process.argv.includes('--demo');
const db = openDatabase(demo ? ':memory:' : process.env.VOLTESA_LOCAL_DB || 'voltesa.local.sqlite');
const owner = 'sahip@example.test';
const viewer = 'izleyici@example.test';
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

if (demo) {
  const day = today();
  const sales = [18, 24, 16, 31, 28, 42, 35];
  for (const [index, total] of sales.entries()) {
    await run(db, 'INSERT INTO daily VALUES (1, ?, ?, ?, ?, ?, 1000)', dayOffset(day, index - 6), 738 + index * 15, 88 - index * 5, total, total * 94500);
  }
  await run(db, 'INSERT INTO updates(day, title, body) VALUES (?, ?, ?)', day, 'Yeni ürünler yayında', 'Trendyol kataloğuna 15 yeni ürün eklendi.');
  await run(db, 'INSERT INTO updates(day, title, body) VALUES (?, ?, ?)', dayOffset(day, -2), 'Ürün fotoğrafları güncellendi', 'Elektrik malzemeleri grubundaki görseller yenilendi.');
  await run(db, "INSERT INTO campaigns(channel_id, title, kind, description, starts, ends, request_id) VALUES (1, ?, 'İndirim', ?, ?, ?, ?)",
    'Seçili ürünlerde %15 indirim', 'Trendyol’da seçili elektrik malzemelerinde geçerli.', dayOffset(day, -2), dayOffset(day, 4), crypto.randomUUID());
  await run(db, "INSERT INTO people(medium, identity, label, status) VALUES ('web', ?, ?, 'approved')", viewer, viewer);
}

const app = createApp(request => {
  const cookie = request.headers.get('cookie') || '';
  return cookie.split(';').map(item => item.trim()).includes('voltesa-local=viewer') ? viewer : owner;
});

const env = {
  OWNER_EMAIL: owner,
  DB: db,
  ASSETS: {
    async fetch(request) {
      const asset = assets.get(new URL(request.url).pathname);
      if (!asset) return new Response(null, { status: 404 });
      const [file, mime] = asset;
      return new Response(await readFile(new URL('../public/' + file, import.meta.url)), { headers: { 'Content-Type': mime } });
    },
  },
};

const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.headers.host !== '127.0.0.1:' + port) {
      outgoing.writeHead(403).end('127.0.0.1 adresini kullanın.');
      return;
    }
    const url = new URL(incoming.url, origin);
    if (url.origin !== origin) {
      outgoing.writeHead(403).end();
      return;
    }
    const role = url.searchParams.get('local-role');
    if (url.pathname === '/' && ['owner', 'viewer'].includes(role)) {
      outgoing.writeHead(303, { Location: '/', 'Set-Cookie': 'voltesa-local=' + role + '; Path=/; HttpOnly; SameSite=Strict' }).end();
      return;
    }
    if (url.pathname === '/cdn-cgi/access/logout') {
      outgoing.writeHead(303, { Location: '/?local-role=viewer' }).end();
      return;
    }
    const request = new Request(url, {
      method: incoming.method,
      headers: incoming.headers,
      ...(!['GET', 'HEAD'].includes(incoming.method) ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}),
    });
    const response = await app.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
});

server.listen(port, '127.0.0.1', () => console.log('VOLTESA yerel önizleme: ' + origin + (demo ? ' (örnek veriler)' : '')));
