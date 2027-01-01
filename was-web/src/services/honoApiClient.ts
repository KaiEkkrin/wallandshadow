import type {
  IAdminUserDetail, IAdminUserSummary, ICharacter, IInviteExpiryPolicy, IMapExportFile, IMapOptions3D,
  IMe, MapType, UserLevel,
} from '@wallandshadow/shared';

// ── Wire-format response types (server JSON shape) ───────────────────────────

export interface AuthResponse {
  token: string;
  uid: string;
}

// The `/me` wire payload is structurally identical to the domain type; alias
// it rather than re-declaring the shape so the two cannot drift apart.
export type MeResponse = IMe;

export interface AdventureRow {
  id: string;
  name: string;
  description: string;
  owner: string;
  ownerName: string;
  imagePath: string;
}

export interface AdventureDetailRow extends AdventureRow {
  maps: MapSummaryRow[];
}

export interface MapSummaryRow {
  adventureId: string;
  id: string;
  name: string;
  description: string;
  // Untrusted server JSON — typed as the raw wire string; honoConverters
  // validates it into a MapType before it reaches domain code.
  ty: string;
  imagePath: string;
}

export interface MapRow extends MapSummaryRow {
  ffa: boolean;
  enableGroupVision: boolean;
  options3d?: IMapOptions3D | null;
}

export interface PlayerRow {
  playerId: string;
  playerName: string;
  allowed: boolean;
  characters: ICharacter[];
}

export interface InviteDetailRow {
  id: string;
  adventureId: string;
  adventureName: string;
  ownerName: string;
  expiresAt: string;
}

export interface ImageRow {
  id: string;
  name: string;
  path: string;
}

export interface SpritesheetRow {
  id: string;
  sprites: string[];
  geometry: string;
  freeSpaces: number;
  supersededBy: string;
  refs: number;
}

// ── API Error ────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

// True when an API call failed because the account is suspended (banned). The
// server returns 403 with body `{ error: 'account-suspended' }`, which
// `throwIfNotOk` surfaces as the ApiError message.
export function isAccountSuspendedError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && e.message === 'account-suspended';
}

// ── Raw HTTP client (transport-only; consumers should depend on HonoApi instead) ──

export class HonoApiClient {
  readonly baseUrl: string;
  private token: string | null = null;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  private async throwIfNotOk(res: Response): Promise<void> {
    if (res.ok) return;
    const text = await res.text();

    // The server's structured errors are `{ error: '...' }` (see
    // server/src/errors.ts). Anything else falls back to the raw body.
    let message: string;
    try {
      const parsed: unknown = JSON.parse(text);
      const error = (parsed as { error?: unknown } | null)?.error;
      message = typeof error === 'string' ? error : text;
    } catch {
      message = text;
    }

    // Not every failure carries a body: the Vite dev proxy answers with a
    // bodyless 500 when the API server is down, and gateways in front of the
    // server can do the same. Without this the failure surfaces as `ApiError:`
    // with nothing after it, which sends you looking at whichever call site
    // logged it rather than at the transport. Name the status instead.
    if (message.trim() === '') {
      message = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
    }

    throw new ApiError(message, res.status);
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = this.authHeaders();
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    await this.throwIfNotOk(res);

    if (res.status === 204) {
      return undefined as T;
    }

    return res.json() as Promise<T>;
  }

  // ── Auth ──────────────────────────────────────────────────────────────────

  register(email: string, password: string, name: string): Promise<AuthResponse> {
    return this.request('POST', '/api/auth/register', { email, password, name });
  }

  login(email: string, password: string): Promise<AuthResponse> {
    return this.request('POST', '/api/auth/login', { email, password });
  }

  getMe(): Promise<MeResponse> {
    return this.request('GET', '/api/auth/me');
  }

  updateMe(name: string): Promise<{ uid: string; name: string }> {
    return this.request('PATCH', '/api/auth/me', { name });
  }

  deleteMe(): Promise<void> {
    return this.request('DELETE', '/api/auth/me');
  }

  // ── Adventures ────────────────────────────────────────────────────────────

  getAdventures(): Promise<AdventureRow[]> {
    return this.request('GET', '/api/adventures');
  }

  getAdventure(id: string): Promise<AdventureDetailRow> {
    return this.request('GET', `/api/adventures/${id}`);
  }

  createAdventure(name: string, description: string): Promise<{ id: string }> {
    return this.request('POST', '/api/adventures', { name, description });
  }

  updateAdventure(id: string, fields: { name?: string; description?: string; imagePath?: string }): Promise<void> {
    return this.request('PATCH', `/api/adventures/${id}`, fields);
  }

  deleteAdventure(id: string): Promise<void> {
    return this.request('DELETE', `/api/adventures/${id}`);
  }

  leaveAdventure(id: string): Promise<void> {
    return this.request('DELETE', `/api/adventures/${id}/players/me`);
  }

  // ── Players ───────────────────────────────────────────────────────────────

  getPlayers(adventureId: string): Promise<PlayerRow[]> {
    return this.request('GET', `/api/adventures/${adventureId}/players`);
  }

  updatePlayer(adventureId: string, userId: string, fields: { allowed?: boolean; characters?: ICharacter[] }): Promise<void> {
    return this.request('PATCH', `/api/adventures/${adventureId}/players/${userId}`, fields);
  }

  putCharacter(adventureId: string, userId: string, characterId: string, character: ICharacter): Promise<void> {
    return this.request('PUT', `/api/adventures/${adventureId}/players/${userId}/characters/${characterId}`, character);
  }

  deleteCharacter(adventureId: string, userId: string, characterId: string): Promise<void> {
    return this.request('DELETE', `/api/adventures/${adventureId}/players/${userId}/characters/${characterId}`);
  }

  // ── Maps ──────────────────────────────────────────────────────────────────

  getMaps(adventureId: string): Promise<MapRow[]> {
    return this.request('GET', `/api/adventures/${adventureId}/maps`);
  }

  getMap(adventureId: string, mapId: string): Promise<MapRow> {
    return this.request('GET', `/api/adventures/${adventureId}/maps/${mapId}`);
  }

  createMap(
    adventureId: string, name: string, description: string, ty: MapType,
    ffa: boolean, enableGroupVision: boolean, options3d?: Partial<IMapOptions3D>,
  ): Promise<{ id: string }> {
    return this.request(
      'POST', `/api/adventures/${adventureId}/maps`,
      {
        name, description, ty, ffa, enableGroupVision,
        ...(options3d !== undefined ? { options3d } : {}),
      },
    );
  }

  updateMap(
    adventureId: string, mapId: string,
    fields: {
      name?: string; description?: string; imagePath?: string;
      ffa?: boolean; enableGroupVision?: boolean; options3d?: Partial<IMapOptions3D>;
    },
  ): Promise<void> {
    return this.request('PATCH', `/api/adventures/${adventureId}/maps/${mapId}`, fields);
  }

  cloneMap(adventureId: string, mapId: string, name: string, description: string): Promise<{ id: string }> {
    return this.request('POST', `/api/adventures/${adventureId}/maps/${mapId}/clone`, { name, description });
  }

  exportMap(adventureId: string, mapId: string): Promise<IMapExportFile> {
    return this.request('GET', `/api/adventures/${adventureId}/maps/${mapId}/export`);
  }

  importMap(
    adventureId: string,
    file: unknown,
    name: string,
    description: string,
  ): Promise<{ id: string; skipped: number }> {
    return this.request('POST', `/api/adventures/${adventureId}/maps/import`, {
      file,
      name,
      description,
    });
  }

  consolidateMapChanges(adventureId: string, mapId: string, resync: boolean): Promise<void> {
    return this.request('POST', `/api/adventures/${adventureId}/maps/${mapId}/consolidate`, { resync });
  }

  deleteMap(adventureId: string, mapId: string): Promise<void> {
    return this.request('DELETE', `/api/adventures/${adventureId}/maps/${mapId}`);
  }

  // ── Invites ───────────────────────────────────────────────────────────────

  getInvite(inviteId: string): Promise<InviteDetailRow> {
    return this.request('GET', `/api/invites/${inviteId}`);
  }

  createInvite(adventureId: string, policy?: IInviteExpiryPolicy): Promise<{ inviteId: string }> {
    return this.request('POST', `/api/adventures/${adventureId}/invites`, policy ? { policy } : {});
  }

  joinInvite(inviteId: string, policy?: IInviteExpiryPolicy): Promise<{ adventureId: string }> {
    return this.request('POST', `/api/invites/${inviteId}/join`, policy ? { policy } : {});
  }

  // ── Images ────────────────────────────────────────────────────────────────

  getImages(): Promise<{ images: ImageRow[] }> {
    return this.request('GET', '/api/images');
  }

  getImageDownloadUrl(path: string): Promise<{ url: string }> {
    return this.request('GET', `/api/images/download?path=${encodeURIComponent(path)}`);
  }

  async uploadImage(file: Blob, name?: string): Promise<ImageRow> {
    const formData = new FormData();
    formData.append('file', file);
    if (name) {
      formData.append('name', name);
    }
    const res = await fetch(`${this.baseUrl}/api/images`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: formData,
    });
    await this.throwIfNotOk(res);
    return res.json() as Promise<ImageRow>;
  }

  deleteImage(path: string): Promise<void> {
    // Storage paths are "images/{uid}/{id}" but the route is /api/images/*
    // so strip the leading "images/" to avoid doubling it
    const relativePath = path.replace(/^images\//, '');
    return this.request('DELETE', `/api/images/${relativePath}`);
  }

  // ── Spritesheets ──────────────────────────────────────────────────────────

  getSpritesheets(adventureId: string): Promise<SpritesheetRow[]> {
    return this.request('GET', `/api/adventures/${adventureId}/spritesheets`);
  }

  addSprites(adventureId: string, geometry: string, sources: string[]): Promise<{ sprites: unknown[] }> {
    return this.request('POST', `/api/adventures/${adventureId}/spritesheets`, { geometry, sources });
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  adminSearchUser(term: string): Promise<IAdminUserSummary> {
    return this.request('GET', `/api/admin/users?q=${encodeURIComponent(term)}`);
  }

  adminGetUser(id: string): Promise<IAdminUserDetail> {
    return this.request('GET', `/api/admin/users/${encodeURIComponent(id)}`);
  }

  adminSetUserLevel(id: string, level: UserLevel): Promise<IAdminUserSummary> {
    return this.request('PATCH', `/api/admin/users/${encodeURIComponent(id)}`, { level });
  }

  adminBanUser(id: string): Promise<IAdminUserSummary> {
    return this.request('POST', `/api/admin/users/${encodeURIComponent(id)}/ban`);
  }
}
