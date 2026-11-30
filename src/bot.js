import { AppError, all, body, first, json, run, today, campaignState, errorResponse } from './common.js';
import { formatMoney, report } from './data.js';

async function equalSecret(left, right) {
  if (!left || !right || left.length > 256 || right.length > 256) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([left, right].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const aa = new Uint8Array(a);
  const bb = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

async function send(env, id, text, request) {
  const response = await request('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: id, text: text.slice(0, 4000), protect_content: true }),
  });
  const result = await response.json();
  const retryAfter = Number(result.parameters?.retry_after);
  return {
    ok: response.ok && result.ok === true,
    permanent: response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status),
    delay: Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(86_400, retryAfter) : 0,
  };
}

async function reply(env, update, request) {
  const message = update.message;
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.from?.id)
    || message.from.id <= 0 || message.chat.id !== message.from.id || typeof message.text !== 'string') return;
  const command = message.text.trim().split(/\s+/, 1)[0].toLowerCase();
  if (!['/start', '/durum', '/ozet', '/kampanyalar'].includes(command)) return;
  const id = String(message.from.id);
  const db = env.DB;
  let person = await first(db, "SELECT status FROM people WHERE medium = 'telegram' AND identity = ?", id);
  if (!person && command === '/start') {
    const name = [message.from.first_name, message.from.last_name].filter(value => typeof value === 'string').join(' ');
    const label = (name.trim() || 'Telegram hesabı').slice(0, 100);
    await run(db, "INSERT INTO people(medium, identity, label) VALUES ('telegram', ?, ?) ON CONFLICT DO NOTHING", id, label);
    person = await first(db, "SELECT status FROM people WHERE medium = 'telegram' AND identity = ?", id);
  }
  let text;
  if (person?.status === 'approved') {
    if (command === '/ozet') {
      const date = today();
      const url = new URL('https://local.invalid/?start=' + date + '&end=' + date);
      const data = await report(db, url);
      const t = data.totals;
      text = data.hasData
        ? ['VOLTESA · ' + date, 'Yüklenen ürün: ' + t.uploaded, 'Yüklenmekte: ' + t.uploading,
          'Günlük satış: ' + t.sales, 'Günlük ciro: ' + formatMoney(t.revenue), 'Ürün hedefi: ' + t.target].join('\n')
        : 'Henüz günlük veri girilmedi.';
    } else if (command === '/kampanyalar') {
      const date = today();
      const items = await all(db, `SELECT p.*, c.name AS channel FROM campaigns p JOIN channels c ON c.id = p.channel_id
        WHERE p.deleted = 0 AND p.archived = 0 AND p.ends >= ? ORDER BY p.starts, p.id LIMIT 8`, date);
      text = items.length ? ['VOLTESA · Kampanyalar', ...items.map(item => [
        item.title + ' · ' + item.channel, item.starts + ' – ' + item.ends + ' · ' + campaignState(item, date),
      ].join('\n'))].join('\n\n') : 'Aktif veya planlanan kampanya bulunmuyor.';
    } else {
      text = 'Erişiminiz onaylı. /ozet ile günlük sonuçlara, /kampanyalar ile kampanyalara ulaşabilirsiniz.';
    }
  } else {
    text = person?.status === 'denied' ? 'Bu hesabın erişimi kapalı.'
      : person ? 'Erişim talebiniz yönetici onayı bekliyor. Telegram kimliğiniz: ' + id
        : 'Erişim talebi oluşturmak için /start yazın.';
  }
  // User commands are interactive. A Telegram-side error can be retried by sending the command again.
  await send(env, id, text, request);
}

export async function deliver(env, request = fetch, now = Math.floor(Date.now() / 1_000)) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return;
  const lease = crypto.randomUUID();
  const db = env.DB;
  const jobs = await all(db, `UPDATE outbox SET lease = ?, next_at = ?
    WHERE id IN (SELECT id FROM outbox WHERE state = 'queued' AND next_at <= ? ORDER BY next_at, id LIMIT 6)
    RETURNING id, recipient, message, attempts, campaign_id`, lease, now + 300, now);
  await Promise.all(jobs.map(async job => {
    const eligible = await first(db, `SELECT 1 FROM people p JOIN campaigns c ON c.id = ?
      WHERE p.medium = 'telegram' AND p.identity = ? AND p.status = 'approved'
      AND c.deleted = 0 AND c.archived = 0 AND c.ends >= ?`, job.campaign_id, job.recipient, today());
    if (!eligible) {
      await run(db, "UPDATE outbox SET state = 'cancelled', lease = NULL WHERE id = ? AND lease = ?", job.id, lease);
      return;
    }
    let attempt;
    try {
      attempt = await send(env, job.recipient, job.message, request);
    } catch {
      attempt = { ok: false };
    }
    const count = job.attempts + 1;
    const state = attempt.ok ? 'sent' : attempt.permanent || count >= 5 ? 'failed' : 'queued';
    const retry = now + Math.max(60 * 2 ** count, attempt.delay || 0);
    await run(db, "UPDATE outbox SET lease = NULL, state = ?, attempts = ?, next_at = ? WHERE id = ? AND lease = ? AND state = 'queued'",
      state, count, retry, job.id, lease);
  }));
}

export function createBot(requestTelegram = fetch) {
  return {
    async fetch(request, env) {
      try {
        if (new URL(request.url).pathname !== '/telegram/webhook' || request.method !== 'POST') {
          throw new AppError(404, 'Sayfa bulunamadı.');
        }
        if (!env.TELEGRAM_BOT_TOKEN || !await equalSecret(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.TELEGRAM_WEBHOOK_SECRET)) {
          throw new AppError(403, 'Webhook erişimi reddedildi.');
        }
        const update = await body(request, 24_000);
        try {
          await reply(env, update, requestTelegram);
        } catch (error) {
          if (!(error instanceof TypeError || error?.name === 'TimeoutError')) throw error;
        }
        return json({ ok: true });
      } catch (error) {
        return errorResponse(error);
      }
    },
    async scheduled(_controller, env) {
      await deliver(env, requestTelegram);
    },
  };
}

export default createBot();
