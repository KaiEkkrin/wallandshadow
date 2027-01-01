export interface OriginTokenLike {
  readonly id: string;
  readonly players: readonly string[];
}

/**
 * Returns the tokens assigned to `uid`, deduplicated by `id` and ordered
 * deterministically by `id`.
 */
export function getAssignedTokens<T extends OriginTokenLike>(
  allTokens: readonly T[],
  uid: string
): T[] {
  const assigned: T[] = [];
  const seen = new Set<string>();
  for (const token of allTokens) {
    if (!seen.has(token.id) && token.players.includes(uid)) {
      seen.add(token.id);
      assigned.push(token);
    }
  }
  assigned.sort((a, b) => a.id.localeCompare(b.id));
  return assigned;
}

/**
 * Picks the next token to centre the view on when the user activates the map
 * origin control, cycling deterministically through `candidates` ordered by `id`.
 *
 * Returns `undefined` when `candidates` is empty (caller should reset to the
 * map origin `(0, 0)`).
 */
export function pickNextOriginToken<T extends { readonly id: string }>(
  candidates: readonly T[],
  lastTokenId: string | undefined
): T | undefined {
  if (candidates.length === 0) {
    return undefined;
  }
  const unique = new Map<string, T>();
  for (const token of candidates) {
    if (!unique.has(token.id)) {
      unique.set(token.id, token);
    }
  }
  const sorted = Array.from(unique.values()).sort((a, b) => a.id.localeCompare(b.id));
  if (lastTokenId === undefined) {
    return sorted[0];
  }
  const prevIndex = sorted.findIndex((t) => t.id === lastTokenId);
  const nextIndex = prevIndex === -1 ? 0 : (prevIndex + 1) % sorted.length;
  return sorted[nextIndex];
}

export interface ResolveOriginResetParams<T extends OriginTokenLike> {
  readonly uid: string;
  readonly seeEverything: boolean;
  readonly allTokens: readonly T[];
  readonly fallbackCandidates: readonly T[];
  readonly explicitTokenId?: string | undefined;
  readonly lastOriginTokenId: string | undefined;
}

export interface OriginResetResult<T extends OriginTokenLike> {
  readonly token: T | undefined;
  readonly nextOriginTokenId: string | undefined;
}

/**
 * Resolves which token (if any) `resetView()` should centre on, shared across
 * both 2D and 3D map state machines (#478):
 * - An explicit `explicitTokenId` always centres on that token and updates the
 *   cycle cursor so the next Origin click advances to the following token.
 * - For non-owner players (`!seeEverything`), repeated Origin clicks cycle
 *   through all tokens assigned to `uid`; if none are assigned, resets to origin.
 * - For owners/FFA (`seeEverything`), resets to origin unless `fallbackCandidates`
 *   are active (e.g. group vision preview or explicit selection), in which case
 *   it cycles through those candidates.
 */
export function resolveOriginResetTarget<T extends OriginTokenLike>(
  params: ResolveOriginResetParams<T>
): OriginResetResult<T> {
  if (params.explicitTokenId !== undefined) {
    const explicit = params.allTokens.find((t) => t.id === params.explicitTokenId);
    if (explicit !== undefined) {
      return { token: explicit, nextOriginTokenId: explicit.id };
    }
  }

  const candidates = params.seeEverything
    ? params.fallbackCandidates
    : getAssignedTokens(params.allTokens, params.uid);

  const chosen = pickNextOriginToken(candidates, params.lastOriginTokenId);
  return {
    token: chosen,
    nextOriginTokenId: chosen?.id,
  };
}
