import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyAccess } from '../src/auth.js';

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
