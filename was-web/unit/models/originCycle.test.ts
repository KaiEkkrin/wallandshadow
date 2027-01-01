import { describe, expect, it } from 'vitest';

import {
  getAssignedTokens,
  pickNextOriginToken,
  resolveOriginResetTarget,
  type OriginTokenLike,
} from '../../src/models/originCycle';

interface FakeToken extends OriginTokenLike {
  readonly label: string;
}

function tok(id: string, players: string[] = []): FakeToken {
  return { id, players, label: id };
}

describe('originCycle (#478)', () => {
  it('getAssignedTokens filters by uid, deduplicates by id, and sorts deterministically by id', () => {
    const tokens = [
      tok('tok-c', ['p1']),
      tok('tok-a', ['p2']),
      tok('tok-b', ['p1', 'p2']),
      tok('tok-a', ['p1']),
      tok('tok-d', ['p1']),
      tok('tok-b', ['p1']),
    ];

    const result = getAssignedTokens(tokens, 'p1');
    expect(result.map((t) => t.id)).toEqual(['tok-a', 'tok-b', 'tok-c', 'tok-d']);
  });

  it('pickNextOriginToken cycles through candidates in id order and wraps around', () => {
    const candidates = [tok('tok-c', ['p1']), tok('tok-a', ['p1']), tok('tok-b', ['p1'])];

    const first = pickNextOriginToken(candidates, undefined);
    expect(first?.id).toBe('tok-a');

    const second = pickNextOriginToken(candidates, first?.id);
    expect(second?.id).toBe('tok-b');

    const third = pickNextOriginToken(candidates, second?.id);
    expect(third?.id).toBe('tok-c');

    const wrapped = pickNextOriginToken(candidates, third?.id);
    expect(wrapped?.id).toBe('tok-a');
  });

  it('pickNextOriginToken handles empty list, single token, and removed previous token', () => {
    expect(pickNextOriginToken([], undefined)).toBeUndefined();
    expect(pickNextOriginToken([], 'tok-a')).toBeUndefined();

    const single = [tok('tok-only', ['p1'])];
    expect(pickNextOriginToken(single, undefined)?.id).toBe('tok-only');
    expect(pickNextOriginToken(single, 'tok-only')?.id).toBe('tok-only');

    const remaining = [tok('tok-a', ['p1']), tok('tok-c', ['p1'])];
    expect(pickNextOriginToken(remaining, 'tok-b')?.id).toBe('tok-a');
  });

  it('resolveOriginResetTarget cycles a player through all assigned tokens and falls back to origin when none assigned', () => {
    const allTokens = [
      tok('tok-2', ['p1']),
      tok('tok-other', ['p2']),
      tok('tok-1', ['p1']),
      tok('tok-3', ['p1']),
    ];

    const r1 = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: undefined,
    });
    expect(r1).toEqual({ token: tok('tok-1', ['p1']), nextOriginTokenId: 'tok-1' });

    const r2 = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: r1.nextOriginTokenId,
    });
    expect(r2).toEqual({ token: tok('tok-2', ['p1']), nextOriginTokenId: 'tok-2' });

    const r3 = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: r2.nextOriginTokenId,
    });
    expect(r3).toEqual({ token: tok('tok-3', ['p1']), nextOriginTokenId: 'tok-3' });

    const r4 = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: r3.nextOriginTokenId,
    });
    expect(r4).toEqual({ token: tok('tok-1', ['p1']), nextOriginTokenId: 'tok-1' });

    // Player with no assigned tokens resets to map origin (undefined)
    const noTokens = resolveOriginResetTarget({
      uid: 'p3',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: 'tok-1',
    });
    expect(noTokens).toEqual({ token: undefined, nextOriginTokenId: undefined });
  });

  it('resolveOriginResetTarget respects explicitTokenId and advances the cycle from that token', () => {
    const allTokens = [tok('tok-1', ['p1']), tok('tok-2', ['p1']), tok('tok-3', ['p1'])];

    const explicit = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      explicitTokenId: 'tok-2',
      lastOriginTokenId: undefined,
    });
    expect(explicit).toEqual({ token: tok('tok-2', ['p1']), nextOriginTokenId: 'tok-2' });

    const next = resolveOriginResetTarget({
      uid: 'p1',
      seeEverything: false,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: explicit.nextOriginTokenId,
    });
    expect(next).toEqual({ token: tok('tok-3', ['p1']), nextOriginTokenId: 'tok-3' });
  });

  it('resolveOriginResetTarget resets owner to origin unless fallbackCandidates (e.g. groupVision) are provided', () => {
    const allTokens = [tok('tok-1', ['owner']), tok('tok-2', ['p1'])];

    const ownerNormal = resolveOriginResetTarget({
      uid: 'owner',
      seeEverything: true,
      allTokens,
      fallbackCandidates: [],
      lastOriginTokenId: 'tok-1',
    });
    expect(ownerNormal).toEqual({ token: undefined, nextOriginTokenId: undefined });

    const ownerGroup1 = resolveOriginResetTarget({
      uid: 'owner',
      seeEverything: true,
      allTokens,
      fallbackCandidates: allTokens,
      lastOriginTokenId: undefined,
    });
    expect(ownerGroup1.token?.id).toBe('tok-1');

    const ownerGroup2 = resolveOriginResetTarget({
      uid: 'owner',
      seeEverything: true,
      allTokens,
      fallbackCandidates: allTokens,
      lastOriginTokenId: ownerGroup1.nextOriginTokenId,
    });
    expect(ownerGroup2.token?.id).toBe('tok-2');
  });
});
