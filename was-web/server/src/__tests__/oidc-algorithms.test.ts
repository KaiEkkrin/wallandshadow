import { describe, test, expect, beforeAll } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet, type JWK } from 'jose';
import { createOidcVerifier, type OidcVerifier } from '../auth/oidc.js';

// Which signature algorithms the OIDC verifier accepts. The issuer's JWKS
// mid-rollover holds both the outgoing RS256 key and the incoming ES384 key
// (docs/CRYPTOGRAPHY.md); this file stands in for it.

const ISSUER = 'https://test-oidc-algorithms.example.com';
const AUDIENCE = 'test-client-id';

type Alg = 'RS256' | 'ES384' | 'ES256';
const privateKeys = new Map<Alg, CryptoKey>();
let verifier: OidcVerifier;

beforeAll(async () => {
  const keys: JWK[] = [];
  for (const alg of ['RS256', 'ES384', 'ES256'] as const) {
    const kp = await generateKeyPair(alg);
    privateKeys.set(alg, kp.privateKey);
    keys.push({ ...(await exportJWK(kp.publicKey)), alg, use: 'sig', kid: `key-${alg}` });
  }
  verifier = createOidcVerifier(ISSUER, AUDIENCE, createLocalJWKSet({ keys }));
});

function signWith(alg: Alg): Promise<string> {
  const key = privateKeys.get(alg);
  if (!key) throw new Error(`no ${alg} key`);
  return new SignJWT({ email: 'alg@example.com' })
    .setProtectedHeader({ alg, kid: `key-${alg}` })
    .setSubject(`oidc-alg-${alg}`)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

describe('OIDC signature algorithms', () => {
  test('accepts an ES384 (P-384) token', async () => {
    const claims = await verifier.verify(await signWith('ES384'));
    expect(claims.sub).toBe('oidc-alg-ES384');
  });

  test('accepts an RS256 token, for the rollover from RS256', async () => {
    const claims = await verifier.verify(await signWith('RS256'));
    expect(claims.sub).toBe('oidc-alg-RS256');
  });

  test('rejects an ES256 (P-256) token even when the issuer publishes its key', async () => {
    await expect(verifier.verify(await signWith('ES256'))).rejects.toThrow();
  });
});
