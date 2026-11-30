import { AppError, all, body, json, numberValue, run, stmt, secured, today, errorResponse } from './common.js';
import { verifyAccess, webUser } from './auth.js';
import { report, listCampaigns, listUpdates, saveChannel, dailyRows, saveDaily, saveUpdate,
  deleteUpdate, saveCampaign, setCampaignVisibility } from './data.js';

const pageNumber = url => numberValue(Number(url.searchParams.get('page') ?? 0), 10_000);
const canRead = role => role === 'owner' || role === 'approved';

async function api(request, env, url, user) {
  const path = url.pathname;
  if (request.method === 'POST' && (request.headers.get('Origin') !== url.origin
    || request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
    throw new AppError(403, 'İşleme yalnızca panel üzerinden izin verilir.');
  }
  const db = env.DB;
  if (path === '/api/session' && request.method === 'GET') {
    return json({ ...user, today: today(), telegram: user.role === 'owner' && env.TELEGRAM_ENABLED === 'true' });
  }
  if (path === '/api/access' && request.method === 'POST') {
    if (user.role !== 'new' && user.role !== 'pending') throw new AppError(403, 'Bu hesap için yeni talep oluşturulamaz.');
    await run(db, "INSERT INTO people(medium, identity, label) VALUES ('web', ?, ?) ON CONFLICT DO NOTHING", user.email, user.email);
    return json({ ok: true });
  }

  if (!canRead(user.role)) throw new AppError(403, 'Verileri görmek için hesap onayı gerekiyor.');

  if (request.method === 'GET') {
    if (path === '/api/report') return json(await report(db, url));
    if (path === '/api/campaigns') return json(await listCampaigns(db, {
      archived: url.searchParams.get('archive') === '1', page: pageNumber(url),
    }));
    if (path === '/api/updates') return json(await listUpdates(db, pageNumber(url)));
    if (path === '/api/channels') {
      const where = user.role === 'owner' ? '' : ' WHERE active = 1 OR EXISTS (SELECT 1 FROM daily WHERE channel_id = channels.id)';
      return json(await all(db, 'SELECT id, name, active FROM channels' + where + ' ORDER BY name'));
    }
  }

  if (!path.startsWith('/api/admin/')) throw new AppError(404, 'Sayfa bulunamadı.');
  if (user.role !== 'owner') throw new AppError(403, 'Bu işlem yalnızca uygulama sahibine açıktır.');
  if (request.method === 'GET') {
    if (path === '/api/admin/daily') return json(await dailyRows(db, url.searchParams.get('day')));
    if (path === '/api/admin/people') {
      const rows = await all(db, `SELECT * FROM people
        ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, requested_at DESC, identity
        LIMIT 31 OFFSET ?`, pageNumber(url) * 30);
      return json({ items: rows.slice(0, 30), hasMore: rows.length > 30 });
    }
    if (path === '/api/admin/telegram') {
      return json(await all(db, 'SELECT state, COUNT(*) AS count FROM outbox GROUP BY state'));
    }
  }

  if (request.method === 'POST') {
    const data = await body(request);
    if (path === '/api/admin/daily') return json(await saveDaily(db, data));
    if (path === '/api/admin/channel') return json(await saveChannel(db, data));
    if (path === '/api/admin/update') return json(await saveUpdate(db, data));
    if (path === '/api/admin/update/delete') return json(await deleteUpdate(db, data.id));
    if (path === '/api/admin/campaign') return json(await saveCampaign(db, data, env.TELEGRAM_ENABLED === 'true'));
    if (path === '/api/admin/campaign/visibility') return json(await setCampaignVisibility(db, data));
    if (path === '/api/admin/people') {
      if (!['web', 'telegram'].includes(data.medium) || !['approved', 'denied'].includes(data.status)
        || typeof data.identity !== 'string' || data.identity.length > 254) throw new AppError(400, 'Geçersiz erişim işlemi.');
      const update = stmt(db, 'UPDATE people SET status = ? WHERE medium = ? AND identity = ?', data.status, data.medium, data.identity);
      const [result] = data.medium === 'telegram' && data.status === 'denied' ? await db.batch([update,
        stmt(db, "UPDATE outbox SET state = 'cancelled' WHERE recipient = ? AND state = 'queued'", data.identity),
      ]) : [await update.run()];
      if (!result.meta.changes) throw new AppError(404, 'Erişim talebi bulunamadı.');
      return json({ ok: true });
    }
  }
  throw new AppError(404, 'Sayfa bulunamadı.');
}

export function createApp(verify = verifyAccess) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      try {
        if (request.method === 'GET' && ['/app.js', '/styles.css'].includes(url.pathname)) {
          return secured(await env.ASSETS.fetch(request));
        }
        const user = await webUser(request, env, verify);
        if (url.pathname.startsWith('/api/')) return secured(await api(request, env, url, user));
        if (url.pathname === '/' && request.method === 'GET') return secured(await env.ASSETS.fetch(request));
        throw new AppError(404, 'Sayfa bulunamadı.');
      } catch (error) {
        return secured(errorResponse(error));
      }
    },
  };
}

export default createApp();
