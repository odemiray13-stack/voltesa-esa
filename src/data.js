import { all, first, run, stmt, AppError, today, dayOffset, dayValue,
  numberValue, textValue, boolValue, campaignState } from './common.js';

const kinds = ['İndirim', 'Kupon', 'Ücretsiz kargo', 'Diğer'];
const currency = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
export const formatMoney = cents => currency.format(cents / 100);

export async function report(db, url) {
  const end = dayValue(url.searchParams.get('end') ?? today());
  const start = dayValue(url.searchParams.get('start') ?? dayOffset(end, -6));
  const channel = url.searchParams.has('channel') ? Number(url.searchParams.get('channel')) : 0;
  numberValue(channel);
  if (start > end || dayOffset(start, 365) < end) throw new AppError(400, 'Tarih aralığı en fazla 366 gün olabilir.');
  const filter = channel ? ' AND d.channel_id = ?' : '';
  const values = channel ? [channel] : [];
  const results = await db.batch([
    stmt(db, `SELECT c.id, c.name, c.active, d.day, d.uploaded, d.uploading, d.target
      FROM channels c LEFT JOIN daily d ON d.channel_id = c.id AND d.day =
      (SELECT MAX(s.day) FROM daily s WHERE s.channel_id = c.id AND s.day <= ?)
      WHERE (c.active = 1 OR d.day IS NOT NULL)${channel ? ' AND c.id = ?' : ''} ORDER BY c.name`, end, ...values),
    stmt(db, `SELECT d.channel_id, SUM(d.sales) AS sales, SUM(d.revenue) AS revenue FROM daily d
      WHERE d.day BETWEEN ? AND ?${filter} GROUP BY d.channel_id`, start, end, ...values),
    stmt(db, `SELECT d.day, SUM(d.sales) AS sales, SUM(d.revenue) AS revenue FROM daily d
      WHERE d.day BETWEEN ? AND ?${filter} GROUP BY d.day ORDER BY d.day`, start, end, ...values),
  ]);
  const sums = new Map(results[1].results.map(item => [item.channel_id, item]));
  const channels = results[0].results.map(row => ({
    ...row, sales: sums.get(row.id)?.sales || 0, revenue: sums.get(row.id)?.revenue || 0,
  }));
  const daily = new Map(results[2].results.map(item => [item.day, item]));
  const series = [];
  for (let day = start; day <= end; day = dayOffset(day, 1)) {
    series.push(daily.get(day) || { day, sales: null, revenue: null });
  }
  const totals = { uploaded: 0, uploading: 0, sales: 0, revenue: 0, target: 0 };
  for (const row of channels) for (const key of Object.keys(totals)) totals[key] += row[key] || 0;
  return { start, end, totals, channels, series, hasData: channels.some(row => row.day !== null) };
}

export async function listCampaigns(db, { archived = false, page = 0, date = today() } = {}) {
  const items = await all(db, `SELECT p.id, p.channel_id, p.title, p.kind, p.description, p.starts, p.ends,
    p.archived, c.name AS channel FROM campaigns p
    JOIN channels c ON c.id = p.channel_id WHERE p.deleted = 0 AND p.archived = ?
    ORDER BY CASE WHEN p.archived = 1 THEN 0 WHEN ? BETWEEN p.starts AND p.ends THEN 0
      WHEN p.starts > ? THEN 1 ELSE 2 END, p.ends DESC, p.id DESC LIMIT 31 OFFSET ?`, Number(archived), date, date, page * 30);
  return { hasMore: items.length > 30, items: items.slice(0, 30).map(item => ({ ...item, status: campaignState(item, date) })) };
}

export async function listUpdates(db, page) {
  const items = await all(db, 'SELECT * FROM updates ORDER BY day DESC, id DESC LIMIT 31 OFFSET ?', page * 30);
  return { items: items.slice(0, 30), hasMore: items.length > 30 };
}

async function ensureChannel(db, id) {
  numberValue(id, Number.MAX_SAFE_INTEGER, 1);
  const row = await first(db, 'SELECT * FROM channels WHERE id = ?', id);
  if (!row) throw new AppError(404, 'Satış kanalı bulunamadı.');
  return row;
}

export async function saveChannel(db, data) {
  const name = textValue(data.name, 80, 'Kanal adı');
  const active = boolValue(data.active);
  const key = name.normalize('NFC').toLocaleLowerCase('tr');
  try {
    if (data.id == null) {
      await run(db, 'INSERT INTO channels(name, name_key, active) VALUES (?, ?, ?)', name, key, active);
    } else {
      return await change(db, 'UPDATE channels SET name = ?, name_key = ?, active = ? WHERE id = ?', name, key, active, positiveId(data.id));
    }
  } catch (error) {
    if (String(error.message).includes('UNIQUE constraint failed: channels.name_key')) {
      throw new AppError(409, 'Bu kanal adı zaten kullanılıyor.');
    }
    throw error;
  }
  return { ok: true };
}

export async function dailyRows(db, day) {
  return all(db, `SELECT c.id AS channel_id, c.name, c.active, d.day, d.uploaded, d.uploading,
    d.sales, d.revenue, d.target FROM channels c
    LEFT JOIN daily d ON c.id = d.channel_id AND d.day = ?
    WHERE c.active = 1 OR d.day IS NOT NULL ORDER BY c.name`, dayValue(day));
}

export async function saveDaily(db, data) {
  const day = dayValue(data.day);
  if (day > today()) throw new AppError(400, 'Gelecek bir güne veri girilemez.');
  if (!Array.isArray(data.rows) || !data.rows.length || data.rows.length > 100) {
    throw new AppError(400, 'Bir seferde 1–100 kanal satırı kaydedilebilir.');
  }
  const seen = new Set();
  const rows = data.rows.map(row => {
    const id = numberValue(row?.channel_id, Number.MAX_SAFE_INTEGER, 1);
    if (seen.has(id)) throw new AppError(400, 'Aynı kanal iki kez gönderilemez.');
    seen.add(id);
    return [id, day, numberValue(row.uploaded), numberValue(row.uploading), numberValue(row.sales),
      numberValue(row.revenue, 100_000_000_000), numberValue(row.target)];
  });
  const allowed = new Set((await dailyRows(db, day)).map(row => row.channel_id));
  if (rows.some(([id]) => !allowed.has(id))) throw new AppError(400, 'Satırlardan biri kullanılamayan bir kanala ait.');
  const statements = [];
  for (let i = 0; i < rows.length; i += 14) {
    const group = rows.slice(i, i + 14);
    statements.push(stmt(db, `INSERT INTO daily(channel_id, day, uploaded, uploading, sales, revenue, target)
      VALUES ${group.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
      ON CONFLICT(channel_id, day) DO UPDATE SET uploaded = excluded.uploaded, uploading = excluded.uploading,
      sales = excluded.sales, revenue = excluded.revenue, target = excluded.target`, ...group.flat()));
  }
  await db.batch(statements);
  return { saved: rows.length };
}

export async function saveUpdate(db, data) {
  const values = [dayValue(data.day), textValue(data.title, 120, 'Başlık'), textValue(data.body, 2_000, 'Gelişme')];
  if (values[0] > today()) throw new AppError(400, 'Gelecek bir güne gelişme eklenemez.');
  if (data.id == null) await run(db, 'INSERT INTO updates(day, title, body) VALUES (?, ?, ?)', ...values);
  else await change(db, 'UPDATE updates SET day = ?, title = ?, body = ? WHERE id = ?', ...values, positiveId(data.id));
  return { ok: true };
}

const positiveId = value => numberValue(value, Number.MAX_SAFE_INTEGER, 1);
async function change(db, sql, ...params) {
  const result = await run(db, sql, ...params);
  if (!result.meta.changes) throw new AppError(404, 'Kayıt bulunamadı.');
  return { ok: true };
}

export const deleteUpdate = (db, id) => change(db, 'DELETE FROM updates WHERE id = ?', positiveId(id));

export async function saveCampaign(db, data, telegramEnabled) {
  const channel = await ensureChannel(db, data.channel_id);
  const title = textValue(data.title, 120, 'Kampanya adı');
  const kind = data.kind;
  if (!kinds.includes(kind)) throw new AppError(400, 'Kampanya türünü seçin.');
  const description = textValue(data.description, 1_500, 'Açıklama');
  const starts = dayValue(data.starts);
  const ends = dayValue(data.ends);
  if (ends < starts) throw new AppError(400, 'Bitiş tarihi başlangıçtan önce olamaz.');
  const notify = boolValue(data.notify ?? false);
  const values = [channel.id, title, kind, description, starts, ends];
  if (data.id != null) {
    if (notify) throw new AppError(400, 'Telegram duyurusu yalnızca ilk yayında seçilebilir.');
    return change(db, `UPDATE campaigns SET channel_id = ?, title = ?, kind = ?, description = ?, starts = ?, ends = ?
      WHERE id = ? AND deleted = 0`, ...values, positiveId(data.id));
  }
  if (!channel.active) throw new AppError(400, 'Yeni kampanyalar aktif bir kanalda yayınlanabilir.');
  if (notify && !telegramEnabled) throw new AppError(409, 'Telegram duyuruları yapılandırılmamış.');
  if (typeof data.request_id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.request_id)) {
    throw new AppError(400, 'Yayın isteği kimliği geçersiz.');
  }
  if (notify && ends < today()) throw new AppError(400, 'Bitiş tarihi geçmiş kampanyalar duyurulamaz.');
  const message = notify ? ['📢 VOLTESA · Yeni kampanya', title, channel.name + ' · ' + kind,
    starts + ' – ' + ends, '', description].join('\n') : null;
  const [, result] = await db.batch([
    stmt(db, `INSERT INTO campaigns(channel_id, title, kind, description, starts, ends, request_id, notification)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING`, ...values, data.request_id, message),
    stmt(db, `SELECT COUNT(*) AS count FROM outbox o JOIN campaigns p ON p.id = o.campaign_id WHERE p.request_id = ?`, data.request_id),
  ]);
  return { ok: true, queued: result.results[0].count };
}

export async function setCampaignVisibility(db, data) {
  const id = positiveId(data.id);
  if (data.action === 'restore') return change(db, 'UPDATE campaigns SET archived = 0 WHERE id = ? AND deleted = 0', id);
  if (!['archive', 'delete'].includes(data.action)) throw new AppError(400, 'Geçersiz kampanya işlemi.');
  const column = data.action === 'delete' ? 'deleted' : 'archived';
  const [result] = await db.batch([
    stmt(db, `UPDATE campaigns SET ${column} = 1 WHERE id = ? AND deleted = 0`, id),
    stmt(db, "UPDATE outbox SET state = 'cancelled' WHERE campaign_id = ? AND state = 'queued'", id),
  ]);
  if (!result.meta.changes) throw new AppError(404, 'Kampanya bulunamadı.');
  return { ok: true };
}
