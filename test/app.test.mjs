import assert from 'node:assert/strict';
import { test } from 'node:test';
import app, { createApp } from '../src/app.js';
import { AppError, dayOffset, today } from '../src/common.js';
import { openDatabase } from '../local/d1.mjs';

const base = 'https://panel.example';
const owner = 'sahip@example.test';
const viewer = 'izleyici@example.test';

function setup(t, vars = {}) {
  const DB = openDatabase();
  t.after(() => DB.close());
  const env = {
    DB, OWNER_EMAIL: owner, ...vars,
    ASSETS: { fetch: async () => new Response('<!doctype html>') },
  };
  const worker = createApp(request => {
    const email = request.headers.get('identity-for-test');
    if (!email) throw new AppError(401, 'Giriş gerekiyor.');
    return email;
  });
  const request = (path, { identity = owner, data, origin = base, extra = {} } = {}) => worker.fetch(new Request(base + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...(identity ? { 'identity-for-test': identity } : {}), Origin: origin, 'Content-Type': 'application/json', ...extra },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), env);
  const post = (path, data, other) => request('/api/admin/' + path, { ...other, data });
  const get = async (path, identity = owner) => {
    const response = await request('/api/' + path, { identity });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  return { DB, request, get, post };
}

test('production has no development identity or header fallback', async () => {
  const request = new Request(base + '/api/session', { headers: { 'identity-for-test': owner, 'Cf-Access-Authenticated-User-Email': owner } });
  const response = await app.fetch(request, { ACCESS_AUD: 'configured-aud', ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', OWNER_EMAIL: owner });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('web identity requests access, owner approves, viewer can read and revocation applies immediately', async t => {
  const { request, get, post } = setup(t);
  assert.equal((await request('/api/report', { identity: null })).status, 401);
  assert.equal((await request('/api/campaigns', { identity: viewer })).status, 403);
  assert.equal((await get('session', viewer)).role, 'new');
  assert.equal((await request('/api/access', { identity: viewer, data: {} })).status, 200);
  assert.equal((await request('/api/access', { identity: viewer, data: {} })).status, 200);
  assert.equal((await get('session', viewer)).role, 'pending');
  assert.equal((await get('admin/people')).items.length, 1);
  assert.equal((await post('people', { medium: 'web', identity: viewer, status: 'approved' })).status, 200);
  assert.equal((await get('session', viewer)).role, 'approved');
  assert.equal((await get('channels', viewer))[0].name, 'Trendyol');
  for (const path of ['report', 'campaigns', 'updates']) await get(path, viewer);
  for (const path of ['daily', 'people', 'telegram']) {
    assert.equal((await request('/api/admin/' + path, { identity: viewer })).status, 403);
  }
  for (const path of ['daily', 'channel', 'campaign', 'campaign/visibility', 'update', 'update/delete', 'people']) {
    assert.equal((await post(path, {}, { identity: viewer })).status, 403);
  }
  await post('people', { medium: 'web', identity: viewer, status: 'denied' });
  assert.equal((await get('session', viewer)).role, 'denied');
  assert.equal((await request('/api/report', { identity: viewer })).status, 403);
  assert.equal((await request('/api/access', { identity: viewer, data: {} })).status, 403);
});

test('owner writes require the same origin, JSON and a bounded body', async t => {
  const { post, request } = setup(t);
  const data = { name: 'Yeni kanal', active: true };
  assert.equal((await post('channel', data, { origin: 'https://foreign.example' })).status, 403);
  assert.equal((await post('channel', data, { origin: '' })).status, 403);
  assert.equal((await post('channel', data, { extra: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await post('channel', data, { extra: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await post('channel', { name: 'a'.repeat(25_000), active: true })).status, 413);
  assert.equal((await request('/')).headers.get('x-frame-options'), 'DENY');
});

test('Trendyol is the only starting channel and concurrent duplicates are rejected', async t => {
  const { get, post } = setup(t);
  assert.deepEqual((await get('channels')).map(row => row.name), ['Trendyol']);
  const responses = await Promise.all(['Mağaza', 'MAĞAZA'].map(name => post('channel', { name, active: true })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const channels = await get('channels');
  assert.equal(channels.length, 2);
  assert.equal((await post('channel', { id: 1, name: 'Trendyol', active: false })).status, 200);
  assert.equal((await get('admin/daily?day=' + today())).length, 1);
});

const row = (channel_id, uploaded = 160, sales = 4, revenue = 120099) => ({
  channel_id, uploaded, uploading: 12, sales, revenue, target: 200,
});

test('bulk entry validates every row, upserts by channel and day, and preserves historical reports', async t => {
  const { get, post } = setup(t);
  const end = today();
  const start = dayOffset(end, -2);
  const middle = dayOffset(end, -1);
  await post('channel', { name: 'İkinci kanal', active: true });
  const second = (await get('channels')).find(item => item.id !== 1).id;
  assert.equal((await post('daily', { day: start, rows: [row(1), row(999)] })).status, 400);
  assert.equal((await get('admin/daily?day=' + start)).find(item => item.channel_id === 1).day, null);
  assert.equal((await post('daily', { day: start, rows: [row(1), row(1)] })).status, 400);
  assert.equal((await post('daily', { day: '2025-02-30', rows: [row(1)] })).status, 400);
  assert.equal((await post('daily', { day: dayOffset(end, 1), rows: [row(1)] })).status, 400);
  assert.equal((await post('daily', { day: start, rows: [row(1), row(second, 40, 2, 115)] })).status, 200);
  await post('daily', { day: start, rows: [row(1, 160, 7, 120001)] });
  await post('daily', { day: end, rows: [row(1, 170, 3, 999)] });
  await post('channel', { id: second, name: 'İkinci kanal', active: false });
  const report = await get('report?start=' + start + '&end=' + end);
  assert.deepEqual(report.totals, { uploaded: 210, uploading: 24, sales: 12, revenue: 121115, target: 400 });
  assert.deepEqual(report.series[1], { day: middle, sales: null, revenue: null });
  const selected = await get('report?start=' + start + '&end=' + middle + '&channel=1');
  assert.equal(selected.channels.length, 1);
  assert.equal(selected.totals.uploaded, 160);
  assert.equal(selected.totals.sales, 7);
  assert.equal((await post('daily', { day: end, rows: [row(second)] })).status, 400);
  assert.equal((await post('daily', { day: start, rows: [row(second)] })).status, 200);
});

test('batch boundary accepts 100 channels without exceeding 100 parameters per statement', async t => {
  const { get, post, DB } = setup(t);
  for (let i = 2; i <= 100; i++) DB.prepare('INSERT INTO channels(id, name, name_key) VALUES (?, ?, ?)').bind(i, 'Kanal ' + i, 'kanal ' + i).run();
  const rows = Array.from({ length: 100 }, (_, index) => row(index + 1));
  const response = await post('daily', { day: today(), rows });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).saved, 100);
  assert.equal((await get('report')).totals.sales, 400);
});

test('campaign publishing is idempotent and supports date status, edits, archive, restore and deletion', async t => {
  const { post, get } = setup(t);
  const date = today();
  const data = { channel_id: 1, title: '<indirim>', kind: 'Kupon', description: '10 TL', starts: date, ends: date, request_id: crypto.randomUUID() };
  assert.equal((await post('campaign', { ...data, notify: true })).status, 409);
  assert.equal((await post('campaign', { ...data, ends: dayOffset(date, -1) })).status, 400);
  const creations = await Promise.all([post('campaign', data), post('campaign', data)]);
  assert.deepEqual(creations.map(response => response.status), [200, 200]);
  const items = (await get('campaigns')).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'Aktif');
  assert.equal(items[0].title, data.title);
  assert.equal(Object.hasOwn(items[0], 'request_id'), false);
  const id = items[0].id;
  await post('campaign', { ...data, id, title: 'Bitti', starts: dayOffset(date, -3), ends: dayOffset(date, -1) });
  assert.equal((await get('campaigns')).items[0].status, 'Tamamlandı');
  await post('campaign', { ...data, id, starts: dayOffset(date, 1), ends: dayOffset(date, 2) });
  assert.equal((await get('campaigns')).items[0].status, 'Planlanan');
  await post('campaign/visibility', { id, action: 'archive' });
  assert.equal((await get('campaigns')).items.length, 0);
  assert.equal((await get('campaigns?archive=1')).items[0].status, 'Arşiv');
  await post('campaign/visibility', { id, action: 'restore' });
  assert.equal((await get('campaigns')).items.length, 1);
  await post('campaign/visibility', { id, action: 'delete' });
  assert.equal((await get('campaigns')).items.length, 0);
  assert.equal((await post('campaign', { ...data, id })).status, 404);
});

test('owner can add, edit and delete project updates and approved viewers can read them', async t => {
  const { get, post } = setup(t);
  const data = { day: today(), title: 'Ürünler yayında', body: '25 ürün eklendi.' };
  assert.equal((await post('update', data)).status, 200);
  const item = (await get('updates')).items[0];
  assert.equal(item.title, data.title);
  await post('update', { ...data, id: item.id, body: '26 ürün eklendi.' });
  assert.equal((await get('updates')).items[0].body, '26 ürün eklendi.');
  await post('update/delete', { id: item.id });
  assert.deepEqual((await get('updates')).items, []);
});
