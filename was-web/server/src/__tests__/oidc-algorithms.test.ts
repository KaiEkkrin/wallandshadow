import { describe, test, expect, beforeAll } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet, type JWK } from 'jose';
import { createOidcVerifier, type OidcVerifier } from '../auth/oidc.js';

// Which signature algorithms the OIDC verifier accepts: ES384 only, even when
// the issuer's JWKS also publishes weaker keys (docs/CRYPTOGRAPHY.md). The
// local JWKS here stands in for such an issuer.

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

  test('rejects an RS256 (RSA-2048) token even when the issuer publishes its key', async () => {
    await expect(verifier.verify(await signWith('RS256'))).rejects.toThrow();
  });

  test('rejects an ES256 (P-256) token even when the issuer publishes its key', async () => {
    await expect(verifier.verify(await signWith('ES256'))).rejects.toThrow();
  });
});
