import { AppError, first } from './common.js';

const keyCache = new Map();
const keyRequests = new Map();
const cacheDuration = 5 * 60_000;
const deny = () => new AppError(401, 'Devam etmek için Cloudflare Access üzerinden giriş yapın.');

function decode(value) {
  if (!/^[\w-]+$/.test(value)) throw deny();
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

async function publicKeys(issuer, fetchKeys) {
  const cached = keyCache.get(issuer);
  if (cached && cached.expires > Date.now()) return cached.keys;
  let request = keyRequests.get(issuer);
  if (!request) {
    request = (async () => {
      const response = await fetchKeys(issuer + '/cdn-cgi/access/certs', { redirect: 'error' });
      if (!response.ok) throw deny();
      const { keys } = await response.json();
      if (!Array.isArray(keys)) throw deny();
      keyCache.set(issuer, { keys, expires: Date.now() + cacheDuration });
      return keys;
    })();
    keyRequests.set(issuer, request);
  }
  try {
    return await request;
  } finally {
    if (keyRequests.get(issuer) === request) keyRequests.delete(issuer);
  }
}

export async function verifyAccess(request, env, fetchKeys = fetch) {
  const domain = env.ACCESS_TEAM_DOMAIN;
  const audience = env.ACCESS_AUD;
  if (!/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(domain || '') || !audience || !env.OWNER_EMAIL) {
    throw new AppError(503, 'Uygulama erişim ayarları henüz tamamlanmadı.');
  }
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 12_000) throw deny();
  const issuer = 'https://' + domain;

  try {
    const decoder = new TextDecoder();
    const header = JSON.parse(decoder.decode(decode(parts[0])));
    const claims = JSON.parse(decoder.decode(decode(parts[1])));
    const now = Date.now() / 1000;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid
      || claims.iss !== issuer || !Array.isArray(claims.aud) || !claims.aud.includes(audience)
      || !Number.isFinite(claims.exp) || claims.exp <= now
      || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now))
      || typeof claims.sub !== 'string' || !claims.sub
      || typeof claims.email !== 'string' || claims.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(claims.email)) {
      throw deny();
    }

    const keys = await publicKeys(issuer, fetchKeys);
    const jwk = keys.find(key => key.kid === header.kid && key.kty === 'RSA'
      && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
    if (!jwk) throw deny();
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
    const valid = await crypto.subtle.verify(algorithm, key, decode(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
    if (!valid) throw deny();
    return claims.email.toLowerCase();
  } catch {
    throw deny();
  }
}

export async function webUser(request, env, verify) {
  const email = await verify(request, env);
  if (email === env.OWNER_EMAIL?.trim().toLowerCase()) return { email, role: 'owner' };
  const person = await first(env.DB, "SELECT status FROM people WHERE medium = 'web' AND identity = ?", email);
  return { email, role: person?.status ?? 'new' };
}
