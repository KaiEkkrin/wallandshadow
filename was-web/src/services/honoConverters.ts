import { is3DMapType, isValidMapType, normalizeMapOptions3D } from '@wallandshadow/shared';
import type {
  IAdventure,
  IAdventureSummary,
  IInvite,
  IMap,
  IMapSummary,
  IPlayer,
  ISpritesheet,
  MapType,
} from '@wallandshadow/shared';
import type {
  AdventureDetailRow,
  AdventureRow,
  InviteDetailRow,
  MapRow,
  PlayerRow,
  SpritesheetRow,
} from './honoApiClient';

// The server sends the map type as a bare JSON string. Validate it against
// the MapType enum at the conversion boundary so a bad/unknown value surfaces
// as a caught error here rather than a downstream rendering fault.
function toMapType(ty: string): MapType {
  if (isValidMapType(ty)) {
    return ty;
  }
  throw new Error(`Unrecognised map type from server: ${JSON.stringify(ty)}`);
}

export function emptyAdventureRow(adventureId: string): AdventureRow {
  return { id: adventureId, name: '', description: '', owner: '', ownerName: '', imagePath: '' };
}

export function adventureRowToIAdventure(row: AdventureRow | AdventureDetailRow): IAdventure {
  const maps: IMapSummary[] = 'maps' in row
    ? (row as AdventureDetailRow).maps.map(m => ({
        adventureId: row.id,
        id: m.id,
        name: m.name,
        description: m.description,
        ty: toMapType(m.ty),
        imagePath: m.imagePath,
      }))
    : [];

  return {
    name: row.name,
    description: row.description,
    owner: row.owner,
    ownerName: row.ownerName,
    maps,
    imagePath: row.imagePath,
  };
}

export function adventureRowToSummary(row: AdventureRow): IAdventureSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    owner: row.owner,
    ownerName: row.ownerName,
    imagePath: row.imagePath,
  };
}

export function mapRowToIMap(row: MapRow, adventureName: string, owner: string): IMap {
  const ty = toMapType(row.ty);
  return {
    adventureName,
    name: row.name,
    description: row.description,
    owner,
    ty,
    ffa: row.ffa,
    enableGroupVision: row.enableGroupVision,
    imagePath: row.imagePath,
    ...(is3DMapType(ty) ? { options3d: normalizeMapOptions3D(row.options3d) } : {}),
  };
}

export function playerRowToIPlayer(row: PlayerRow, adventure: AdventureRow): IPlayer {
  return {
    id: adventure.id,
    name: adventure.name,
    description: adventure.description,
    owner: adventure.owner,
    ownerName: adventure.ownerName,
    imagePath: adventure.imagePath,
    playerId: row.playerId,
    playerName: row.playerName,
    allowed: row.allowed,
    characters: row.characters ?? [],
  };
}

export function inviteRowToIInvite(row: InviteDetailRow): IInvite {
  return {
    adventureId: row.adventureId,
    adventureName: row.adventureName,
    owner: '',
    ownerName: row.ownerName,
    timestamp: new Date(row.expiresAt).getTime(),
  };
}

export function spritesheetRowToISpritesheet(r: SpritesheetRow | { sprites: string[]; geometry: string; freeSpaces: number; supersededBy: string; refs: number }): ISpritesheet {
  return {
    sprites: r.sprites,
    geometry: r.geometry,
    freeSpaces: r.freeSpaces,
    date: Date.now(),
    supersededBy: r.supersededBy,
    refs: r.refs,
  };
}
