import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../local/d1.mjs';
import { createBot, deliver } from '../src/bot.js';
import { first, run, dayOffset, today } from '../src/common.js';
import { saveCampaign, saveDaily, setCampaignVisibility } from '../src/data.js';

function setup(t, simulate = () => Response.json({ ok: true })) {
  const DB = openDatabase();
  t.after(() => DB.close());
  const env = { DB, TELEGRAM_BOT_TOKEN: 'synthetic-only', TELEGRAM_WEBHOOK_SECRET: 'test-only-secret' };
  const messages = [];
  const telegram = async (url, request) => {
    assert.equal(new URL(url).origin, 'https://api.telegram.org');
    assert.equal(request.redirect, 'manual');
    const data = JSON.parse(request.body);
    assert.equal(data.protect_content, true);
    messages.push(data);
    return simulate();
  };
  const bot = createBot(telegram);
  const send = (text, { id = 101, type = 'private', secret = env.TELEGRAM_WEBHOOK_SECRET } = {}) => bot.fetch(new Request('https://bot.example/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({ message: { chat: { type, id }, from: { id, first_name: 'Test' }, text } }),
  }), env);
  return { env, DB, send, messages, telegram };
}

async function addPerson(db, id, status = 'approved') {
  await run(db, "INSERT INTO people(medium, identity, label, status) VALUES ('telegram', ?, 'Test', ?)", id, status);
}

function campaign(title = 'Kampanya') {
  return { channel_id: 1, title, kind: 'İndirim', description: '<örnek>', starts: today(),
    ends: dayOffset(today(), 2), request_id: crypto.randomUUID(), notify: true };
}

test('webhook requires its secret and ignores group traffic', async t => {
  const { send, messages, DB } = setup(t);
  assert.equal((await send('/start', { secret: 'wrong' })).status, 403);
  const group = await send('/start', { type: 'group' });
  assert.equal(group.status, 200);
  assert.deepEqual(await group.json(), { ok: true });
  assert.equal(await first(DB, 'SELECT * FROM people'), null);
  assert.equal(messages.length, 0);
});

test('Telegram approval gates reads against the same database as the web panel', async t => {
  const { send, messages, DB } = setup(t);
  const reply = async command => {
    const response = await send(command);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.method, 'sendMessage');
    assert.equal(data.chat_id, 101);
    assert.equal(data.protect_content, true);
    return data.text;
  };
  assert.match(await reply('/ozet'), /start/);
  assert.match(await reply('/start'), /onayı bekliyor/);
  assert.doesNotMatch(await reply('/ozet'), /Günlük satış/);
  await run(DB, "UPDATE people SET status = 'approved'");
  await saveDaily(DB, { day: today(), rows: [{ channel_id: 1, uploaded: 5, uploading: 3, sales: 19, revenue: 12600, target: 50 }] });
  await saveCampaign(DB, { ...campaign('Ortak kampanya'), notify: false }, true);
  assert.match(await reply('/ozet'), /Günlük satış: 19/);
  assert.match(await reply('/kampanyalar'), /Ortak kampanya/);
  await run(DB, "UPDATE people SET status = 'denied'");
  assert.equal(await reply('/ozet'), 'Bu hesabın erişimi kapalı.');
  assert.equal(messages.length, 0);
});

test('announcements are opt-in, claimed once and cancelled for revoked or archived recipients', async t => {
  const { DB, env, messages, telegram } = setup(t);
  await addPerson(DB, '101');
  await addPerson(DB, '102', 'pending');
  await addPerson(DB, '103');
  await saveCampaign(DB, { ...campaign('Sessiz'), notify: false }, true);
  const active = campaign('Duyuru');
  assert.equal((await saveCampaign(DB, active, true)).queued, 2);
  assert.equal((await saveCampaign(DB, active, true)).queued, 2);
  await run(DB, "UPDATE people SET status = 'denied' WHERE identity = '103'");
  await saveCampaign(DB, campaign('Arşive taşınacak'), true);
  const archived = await first(DB, "SELECT id FROM campaigns WHERE title = 'Arşive taşınacak'");
  await setCampaignVisibility(DB, { id: archived.id, action: 'archive' });
  await Promise.all([deliver(env, telegram, 1_000), deliver(env, telegram, 1_000)]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].chat_id, 101);
  assert.match(messages[0].text, /Duyuru/);
  assert.equal((await first(DB, "SELECT COUNT(*) AS total FROM outbox WHERE state = 'cancelled'")).total, 2);
});

test('Telegram rate limits defer retry and irreversible errors end delivery', async t => {
  const responses = [Response.json({ ok: false, parameters: { retry_after: 180 } }, { status: 429 }),
    Response.json({ ok: false }, { status: 403 })];
  const { DB, env, telegram, messages } = setup(t, () => responses.shift());
  await addPerson(DB, '101');
  await saveCampaign(DB, campaign(), true);
  await deliver(env, telegram, 1_000);
  let row = await first(DB, 'SELECT state, attempts, next_at FROM outbox');
  assert.deepEqual({ ...row }, { state: 'queued', attempts: 1, next_at: 1180 });
  await deliver(env, telegram, 1_179);
  assert.equal(messages.length, 1);
  await deliver(env, telegram, 1_180);
  row = await first(DB, 'SELECT state, attempts FROM outbox');
  assert.deepEqual({ ...row }, { state: 'failed', attempts: 2 });
});

test('a Telegram redirect leaves an announcement queued and does not report delivery', async t => {
  const { DB, env, telegram, messages } = setup(t, () => Response.redirect('https://example.invalid'));
  await addPerson(DB, '101');
  await saveCampaign(DB, campaign(), true);
  await deliver(env, telegram, 1_000);
  assert.equal(messages.length, 1);
  const row = await first(DB, 'SELECT state, attempts, next_at FROM outbox');
  assert.deepEqual({ ...row }, { state: 'queued', attempts: 1, next_at: 1120 });
});
