export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function today() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts();
  const value = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [value.year, value.month, value.day].join('-');
}

export function dayOffset(day, amount) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && value >= '2000-01-01' && value <= '2199-12-31'
    && Number.isFinite(Date.parse(value)) && dayOffset(value, 0) === value;
}

export function dayValue(value) {
  if (!validDay(value)) throw new AppError(400, 'Geçerli bir tarih girin.');
  return value;
}

export function textValue(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new AppError(400, label + ' alanı zorunludur ve en çok ' + max + ' karakter olabilir.');
  }
  return value.trim();
}

export function numberValue(value, max = 1_000_000_000, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AppError(400, 'Sayı alanlarından biri izin verilen aralığın dışında.');
  }
  return value;
}

export function boolValue(value) {
  if (typeof value !== 'boolean') throw new AppError(400, 'Geçerli bir seçim yapın.');
  return Number(value);
}

export async function body(request, max = 24_000) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    throw new AppError(415, 'JSON veri bekleniyor.');
  }
  if (!request.body || Number(request.headers.get('Content-Length')) > max) {
    throw new AppError(413, 'İstek boyutu sınırı aşıldı.');
  }
  const reader = request.body.getReader();
  let size = 0;
  let raw = '';
  const decoder = new TextDecoder();
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new AppError(413, 'İstek boyutu sınırı aşıldı.');
    }
    raw += decoder.decode(chunk.value, { stream: true });
  }
  try {
    const data = JSON.parse(raw + decoder.decode());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new AppError(400, 'İstek verisi okunamadı.');
  }
}

export const stmt = (db, sql, ...params) => {
  const statement = db.prepare(sql);
  return params.length ? statement.bind(...params) : statement;
};
export const all = async (db, sql, ...params) => (await stmt(db, sql, ...params).all()).results;
export const first = (db, sql, ...params) => stmt(db, sql, ...params).first();
export const run = (db, sql, ...params) => stmt(db, sql, ...params).run();

export function campaignState(item, date) {
  if (item.archived) return 'Arşiv';
  if (date > item.ends) return 'Tamamlandı';
  if (date < item.starts) return 'Planlanan';
  return 'Aktif';
}

export function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function secured(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, headers });
}

export function errorResponse(error) {
  if (error instanceof AppError) return json({ error: error.message }, error.status);
  console.error('VOLTESA request failed', error?.name || 'Error');
  return json({ error: 'İşlem tamamlanamadı. Biraz sonra yeniden deneyin.' }, 500);
}
