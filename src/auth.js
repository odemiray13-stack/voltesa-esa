import { AppError, first } from './common.js';

const keyCache = new Map();
const cacheDuration = 5 * 60_000;
const deny = () => new AppError(401, 'Devam etmek için Cloudflare Access üzerinden giriş yapın.');

function accessToken(request) {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (assertion) return assertion;
  const cookies = request.headers.get('Cookie') || '';
  return /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookies)?.[1] || '';
}

function decode(value) {
  if (!/^[\w-]+$/.test(value)) throw deny();
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

async function refreshPublicKeys(issuer, fetchKeys) {
  const response = await fetchKeys(issuer + '/cdn-cgi/access/certs', {
    redirect: 'error',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('key endpoint HTTP ' + response.status);
  const { keys } = await response.json();
  if (!Array.isArray(keys)) throw new Error('key endpoint format');
  keyCache.set(issuer, { keys, expires: Date.now() + cacheDuration });
  return keys;
}

function matchingKey(keys, kid) {
  return keys.find(key => key?.kid === kid && key.kty === 'RSA'
    && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
}

export async function verifyAccess(request, env, fetchKeys = fetch) {
  const domain = env.ACCESS_TEAM_DOMAIN;
  const audience = env.ACCESS_AUD;
  if (!/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(domain || '') || !audience || !env.OWNER_EMAIL) {
    throw new AppError(503, 'Uygulama erişim ayarları henüz tamamlanmadı.');
  }
  const token = accessToken(request);
  const parts = token.split('.');
  const issuer = 'https://' + domain;
  let check = token ? 'token format' : 'token missing';

  try {
    if (parts.length !== 3 || token.length > 12_000) throw deny();
    const decoder = new TextDecoder();
    const header = JSON.parse(decoder.decode(decode(parts[0])));
    const claims = JSON.parse(decoder.decode(decode(parts[1])));
    check = 'application audience';
    if (!Array.isArray(claims.aud) || !claims.aud.includes(audience)) throw deny();
    check = 'token claims';
    const now = Date.now() / 1000;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid
      || claims.iss !== issuer
      || !Number.isFinite(claims.exp) || claims.exp <= now
      || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now))
      || typeof claims.sub !== 'string' || !claims.sub
      || typeof claims.email !== 'string' || claims.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(claims.email)) {
      throw deny();
    }

    check = 'signing key download';
    const cached = keyCache.get(issuer);
    const jwk = (cached?.expires > Date.now() && matchingKey(cached.keys, header.kid))
      || matchingKey(await refreshPublicKeys(issuer, fetchKeys), header.kid);
    check = 'signing key match';
    if (!jwk) throw deny();
    check = 'signing key import';
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
    check = 'token signature';
    const valid = await crypto.subtle.verify(algorithm, key, decode(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
    if (!valid) throw deny();
    return claims.email.toLowerCase();
  } catch (error) {
    const detail = check === 'signing key download' && /^(key endpoint (HTTP \d{3}|format))$/.test(error?.message)
      ? ' · ' + error.message : '';
    console.warn('VOLTESA Access rejected:', check + detail);
    throw deny();
  }
}

export async function webUser(request, env, verify) {
  const email = await verify(request, env);
  if (email === env.OWNER_EMAIL?.trim().toLowerCase()) return { email, role: 'owner' };
  const person = await first(env.DB, "SELECT status FROM people WHERE medium = 'web' AND identity = ?", email);
  return { email, role: person?.status ?? 'new' };
}

export async function verifyWorkerAccess(env, access) {
  if (!env.ACCESS_AUD || !env.OWNER_EMAIL?.trim()) {
    throw new AppError(503, 'Uygulama erişim ayarları henüz tamamlanmadı.');
  }
  const audiences = Array.isArray(access?.aud) ? access.aud : [access?.aud];
  if (!audiences.includes(env.ACCESS_AUD)) {
    console.warn('VOLTESA Access rejected:', access ? 'Cloudflare audience' : 'Cloudflare context missing');
    throw deny();
  }
  try {
    const identity = await access.getIdentity();
    const email = identity?.email;
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) throw deny();
    return email.toLowerCase();
  } catch {
    console.warn('VOLTESA Access rejected: Cloudflare identity');
    throw deny();
  }
}
