import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyAccess, verifyWorkerAccess } from '../src/auth.js';

const env = { OWNER_EMAIL: 'owner@example.test', ACCESS_AUD: 'voltesa', ACCESS_TEAM_DOMAIN: 'test-auth.cloudflareaccess.com' };
const issuer = 'https://' + env.ACCESS_TEAM_DOMAIN;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'key-one', alg: 'RS256', use: 'sig' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(claims = {}, header = {}) {
  const value = [
    encode({ alg: 'RS256', kid: jwk.kid, ...header }),
    encode({ email: 'Owner@Example.Test', iss: issuer, aud: ['voltesa'], exp: Date.now() / 1000 + 90, sub: 'subject', ...claims }),
  ].join('.');
  return value + '.' + sign('RSA-SHA256', Buffer.from(value), privateKey).toString('base64url');
}

const request = value => new Request('https://panel.example', { headers: { 'Cf-Access-Jwt-Assertion': value } });
const keys = async url => {
  assert.equal(url, issuer + '/cdn-cgi/access/certs');
  return Response.json({ keys: [jwk] });
};

test('Access accepts a valid RS256 application token and normalizes email', async () => {
  assert.equal(await verifyAccess(request(token()), env, keys), env.OWNER_EMAIL);
});

test('the Worker uses the verified Cloudflare identity for this application only', async () => {
  const access = { aud: env.ACCESS_AUD, getIdentity: async () => ({ email: 'Owner@Example.Test' }) };
  assert.equal(await verifyWorkerAccess(env, access), env.OWNER_EMAIL);
  await assert.rejects(verifyWorkerAccess(env), { status: 401 });
  await assert.rejects(verifyWorkerAccess(env, { ...access, aud: 'wrong-application' }), { status: 401 });
  await assert.rejects(verifyWorkerAccess(env, { ...access, getIdentity: async () => ({}) }), { status: 401 });
  await assert.rejects(verifyWorkerAccess({ ...env, OWNER_EMAIL: '' }, access), { status: 503 });
});

test('Access validates a browser session cookie when the assertion header is absent', async () => {
  const cookieRequest = value => new Request('https://panel.example', {
    headers: { Cookie: 'other=value; CF_Authorization=' + value + '; after=value' },
  });
  assert.equal(await verifyAccess(cookieRequest(token()), env, keys), env.OWNER_EMAIL);
  await assert.rejects(verifyAccess(cookieRequest(token({ aud: ['other'] })), env, keys), { status: 401 });
  const invalidHeader = cookieRequest(token());
  invalidHeader.headers.set('Cf-Access-Jwt-Assertion', 'malformed');
  await assert.rejects(verifyAccess(invalidHeader, env, keys), { status: 401 });
});

test('Access refreshes the public keys when a valid token uses a rotated key ID', async () => {
  const newKid = 'rotated-key';
  let requests = 0;
  const fetchRotatedKeys = async () => {
    requests++;
    return Response.json({ keys: [{ ...jwk, kid: newKid }] });
  };
  assert.equal(await verifyAccess(request(token({}, { kid: newKid })), env, fetchRotatedKeys), env.OWNER_EMAIL);
  assert.equal(requests, 1);
});

test('Access rejects wrong issuer, audience, clock claims, missing identity, algorithms and signatures', async () => {
  const [header, claims, signature] = token().split('.');
  const tampered = header + '.' + claims + '.' + (signature.startsWith('A') ? 'B' : 'A') + signature.slice(1);
  const invalid = [
    token({ iss: 'https://other.cloudflareaccess.com' }), token({ aud: ['other'] }), token({ exp: 1 }),
    token({ nbf: Date.now() / 1000 + 10 }), token({ email: undefined }), token({ sub: undefined }),
    token({}, { alg: 'none' }), token({}, { kid: 'bad-key' }), tampered, 'malformed',
  ];
  for (const value of invalid) await assert.rejects(verifyAccess(request(value), env, keys), { status: 401 });
});
