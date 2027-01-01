import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  FeatureDictionary3D,
  canonicalizeHexFace3D,
  canonicalizeHexVertex3D,
  face3DString,
  type GridFace3D,
  type IFace3D,
  type ILight3D,
  type IMapOptions3D,
  type IToken3D,
  type TokenAnchor3D,
} from '@wallandshadow/shared';

import type { ProjectedTokenOverlay3D } from '../src/models/three3d/drawing3d';
import {
  HEX_APOTHEM,
  HEX_CANONICAL_NORMALS,
  LIGHT_FACE_OFFSET,
  LIGHT_SHADOW_NEAR,
  LIGHT_SPHERE_RADIUS,
  WALL_THICKNESS,
  cellCenterToWorld,
  floorFaceCenter,
  getFace3DNormal,
  getLight3DWorldPosition,
  getToken3DEyeWorldPosition,
  tokenAnchor3DToWorldBase,
  verticalFaceTransform,
  vertex3DToWorld,
} from '../src/models/three3d/grid3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import type { FacePlacement3D } from '../src/models/three3d/types';
import {
  LIGHT_PICK_RADIUS,
  enumerateFloorBrushCells,
  enumerateFloorRectCells,
  enumerateWallBrushFaces,
  isPointStippledOut,
  pickActivePlanePoint,
  pickDirectFloorDestination,
  pickLightAtScreenPoint,
  pickLightPlacementAnchor,
  pickTokenAtScreenPoint,
  pickTokenHitAtScreenPoint,
  pickTokensInScreenRect,
  snapWallDragFaces,
  snapWorldPointToTokenAnchor,
  snapWorldPointToWallFace,
  WALL_DRAG_ORTHO_HYSTERESIS,
} from '../src/models/three3d/picking3d';

function createFaceDict(entries: readonly IFace3D[] = []): FeatureDictionary3D<GridFace3D, IFace3D> {
  const dict = new FeatureDictionary3D<GridFace3D, IFace3D>(face3DString);
  for (const entry of entries) {
    dict.add(entry);
  }
  return dict;
}

function makeRayThrough(origin: THREE.Vector3, target: THREE.Vector3): THREE.Ray {
  return new THREE.Ray(origin.clone(), target.clone().sub(origin).normalize());
}

function makeToken(
  id: string,
  anchor: TokenAnchor3D,
  size: 1 | 2 | 3 | 4 = 1
): IToken3D {
  return {
    id,
    anchor,
    colour: 0,
    players: [],
    size,
    text: id.toUpperCase(),
    note: '',
    noteVisibleToPlayers: false,
    characterId: '',
    sprites: [],
    modelId: 'pawn-glb',
    flags: [],
  };
}

function makeOverlay(
  id: string,
  screenX: number,
  screenY: number,
  overrides: Partial<ProjectedTokenOverlay3D> = {}
): ProjectedTokenOverlay3D {
  return {
    id,
    name: id,
    text: id,
    colour: 0,
    screenX,
    screenY,
    radiusPx: 20,
    visible: true,
    selectable: true,
    selected: false,
    ...overrides,
  };
}

function toPlacements(entries: readonly IFace3D[]): FacePlacement3D[] {
  return entries.map((f) => ({
    coord: { x: f.position.x, y: f.position.y, z: f.position.z },
    channel: f.position.face,
    occupancy: f.kind === 'solid' ? 1 : 0,
    colourIndex: f.colour,
  }));
}

describe('picking3d', () => {
  describe('pickActivePlanePoint', () => {
    it('intersects an angled ray with the active horizontal Y plane', () => {
      const origin = new THREE.Vector3(2, 10, 8);
      const target = new THREE.Vector3(2, 2, 0);
      const hit = pickActivePlanePoint(makeRayThrough(origin, target), 2);
      expect(hit).not.toBeNull();
      expect(hit!.x).toBeCloseTo(2, 6);
      expect(hit!.y).toBe(2);
      expect(hit!.z).toBeCloseTo(0, 6);
    });

    it('returns null for horizontal rays or planes behind the ray origin', () => {
      const horizontal = new THREE.Ray(new THREE.Vector3(0, 5, 0), new THREE.Vector3(1, 0, 0));
      expect(pickActivePlanePoint(horizontal, 0)).toBeNull();

      const pointingUp = new THREE.Ray(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, 1, 0));
      expect(pickActivePlanePoint(pointingUp, 0)).toBeNull();
    });
  });

  describe('snapWorldPointToWallFace', () => {
    it('snaps square3d points to the closest canonical f0/f1 edge', () => {
      expect(snapWorldPointToWallFace('square3d', { x: 0.08, y: 0, z: 0.5 }, 0)).toEqual({
        x: 0, y: 0, z: 0, face: 'f0',
      });
      expect(snapWorldPointToWallFace('square3d', { x: 0.92, y: 0, z: 0.5 }, 0)).toEqual({
        x: 1, y: 0, z: 0, face: 'f0',
      });
      expect(snapWorldPointToWallFace('square3d', { x: 0.5, y: 0, z: 0.06 }, 0)).toEqual({
        x: 0, y: 0, z: 0, face: 'f1',
      });
      expect(snapWorldPointToWallFace('square3d', { x: 0.5, y: 0, z: 0.94 }, 2)).toEqual({
        x: 0, y: 2, z: 1, face: 'f1',
      });
      expect(snapWorldPointToWallFace('square3d', { x: -0.95, y: 0, z: -0.5 }, 0)).toEqual({
        x: -1, y: 0, z: -1, face: 'f0',
      });
    });

    it('canonicalizes all 6 hex3d edges to f0/f1/f2 matching canonicalizeHexFace3D', () => {
      const cells = [
        { x: 0, y: 0, z: 0 },
        { x: 2, y: 1, z: -1 },
      ];
      for (const cell of cells) {
        const center = cellCenterToWorld('hex3d', cell);
        for (const dir of [0, 1, 2, 3, 4, 5] as const) {
          const baseIdx = dir % 3;
          const sign = dir < 3 ? 1 : -1;
          const [nx, nz] = HEX_CANONICAL_NORMALS[baseIdx];
          const probe = {
            x: center.x + sign * nx * (HEX_APOTHEM * 0.85),
            y: cell.y,
            z: center.z + sign * nz * (HEX_APOTHEM * 0.85),
          };
          const snapped = snapWorldPointToWallFace('hex3d', probe, cell.y);
          expect(snapped).toEqual(canonicalizeHexFace3D(cell, dir));
          expect(['f0', 'f1', 'f2']).toContain(snapped.face);
        }
      }
    });
  });

  describe('snapWorldPointToTokenAnchor', () => {
    it('anchors sizes 1 and 3 to cells on both square3d and hex3d', () => {
      for (const size of [1, 3] as const) {
        expect(snapWorldPointToTokenAnchor('square3d', { x: 2.3, y: 9, z: -1.2 }, 1, size)).toEqual({
          kind: 'cell', x: 2, y: 1, z: -2,
        });
        const hexCell = { x: 1, y: 2, z: -1 };
        const center = cellCenterToWorld('hex3d', hexCell);
        expect(
          snapWorldPointToTokenAnchor('hex3d', { x: center.x + 0.1, y: 0, z: center.z - 0.05 }, 2, size)
        ).toEqual({
          kind: 'cell', x: 1, y: 2, z: -1,
        });
      }
    });

    it('anchors sizes 2 and 4 on square3d to nearest integer corner with v: 0', () => {
      for (const size of [2, 4] as const) {
        expect(snapWorldPointToTokenAnchor('square3d', { x: 1.4, y: 0, z: 2.6 }, 0, size)).toEqual({
          kind: 'vertex', x: 1, y: 0, z: 3, v: 0,
        });
        expect(snapWorldPointToTokenAnchor('square3d', { x: -0.6, y: 0, z: -1.4 }, 3, size)).toEqual({
          kind: 'vertex', x: -1, y: 3, z: -1, v: 0,
        });
      }
    });

    it('anchors sizes 2 and 4 on hex3d to nearest canonical v: 0 or v: 1 vertex', () => {
      const cell = { x: 1, y: 2, z: -1 };
      const center = cellCenterToWorld('hex3d', cell);
      for (const size of [2, 4] as const) {
        for (const corner of [0, 1, 2, 3, 4, 5] as const) {
          const expected = canonicalizeHexVertex3D(cell, corner);
          const wp = vertex3DToWorld('hex3d', expected.x, expected.y, expected.z, expected.v);
          const probe = {
            x: center.x + (wp.x - center.x) * 0.9,
            y: 0,
            z: center.z + (wp.z - center.z) * 0.9,
          };
          expect(snapWorldPointToTokenAnchor('hex3d', probe, cell.y, size)).toEqual({
            kind: 'vertex',
            x: expected.x,
            y: expected.y,
            z: expected.z,
            v: expected.v,
          });
        }
      }
    });
  });

  describe('brush and rect enumerators', () => {
    it('enumerateWallBrushFaces emits vertical stacks of requested height', () => {
      expect(enumerateWallBrushFaces({ x: 3, y: 0, z: -2, face: 'f1' }, 3)).toEqual([
        { x: 3, y: 0, z: -2, face: 'f1' },
        { x: 3, y: 1, z: -2, face: 'f1' },
        { x: 3, y: 2, z: -2, face: 'f1' },
      ]);
      expect(enumerateWallBrushFaces({ x: 0, y: 1, z: 0, face: 'f0' }, 0)).toEqual([
        { x: 0, y: 1, z: 0, face: 'f0' },
      ]);
    });

    it('enumerateFloorBrushCells emits 1, 4, 9, 16, 25 square3d cells and 1, 7, 19 hex3d cells', () => {
      const center = { x: 2, y: 1, z: -3 };
      const expectedSquare = [1, 4, 9, 16, 25];
      for (let size = 1; size <= 5; size++) {
        const cells = enumerateFloorBrushCells('square3d', center, size);
        const keys = new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
        expect(cells.length).toBe(expectedSquare[size - 1]);
        expect(keys.size).toBe(cells.length);
        expect(keys.has('2,1,-3')).toBe(true);
        expect(cells.every((c) => c.y === 1)).toBe(true);
      }

      const expectedHex = [1, 7, 19];
      for (let size = 1; size <= 3; size++) {
        const cells = enumerateFloorBrushCells('hex3d', center, size);
        const keys = new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
        expect(cells.length).toBe(expectedHex[size - 1]);
        expect(keys.size).toBe(cells.length);
        expect(keys.has('2,1,-3')).toBe(true);
        expect(cells.every((c) => c.y === 1)).toBe(true);
      }
    });

    it('enumerateFloorRectCells produces inclusive order-independent rectangles', () => {
      const sqFwd = enumerateFloorRectCells('square3d', { x: -1, y: 2, z: 0 }, { x: 1, y: 2, z: 2 });
      const sqRev = enumerateFloorRectCells('square3d', { x: 1, y: 2, z: 2 }, { x: -1, y: 2, z: 0 });
      expect(sqFwd.length).toBe(9);
      expect(new Set(sqFwd.map((c) => `${c.x},${c.y},${c.z}`))).toEqual(
        new Set(sqRev.map((c) => `${c.x},${c.y},${c.z}`))
      );

      const hexFwd = enumerateFloorRectCells('hex3d', { x: 0, y: 1, z: -1 }, { x: 2, y: 1, z: 1 });
      const hexRev = enumerateFloorRectCells('hex3d', { x: 2, y: 1, z: 1 }, { x: 0, y: 1, z: -1 });
      const hexKeys = new Set(hexFwd.map((c) => `${c.x},${c.y},${c.z}`));
      expect(hexKeys).toEqual(new Set(hexRev.map((c) => `${c.x},${c.y},${c.z}`)));
      expect(hexKeys.has('0,1,-1')).toBe(true);
      expect(hexKeys.has('2,1,1')).toBe(true);
      expect(hexFwd.every((c) => c.y === 1)).toBe(true);
    });
  });

  describe('isPointStippledOut', () => {
    const cameraPos = { x: 0, y: 10, z: 10 };
    const targetPos = { x: 0, y: 0.5, z: 0 };

    it('never stipples when mode is off', () => {
      expect(isPointStippledOut({ x: 0, y: 5, z: 5 }, cameraPos, targetPos, 'off', 1.0)).toBe(false);
      expect(isPointStippledOut({ x: 0, y: 20, z: 0 }, cameraPos, targetPos, 'off', 1.0)).toBe(false);
    });

    it('corridor mode skips foreground points inside the scaled radius while keeping base floor solid', () => {
      // Point directly between camera and target on Y=2 roof is stippled out
      expect(isPointStippledOut({ x: 0, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(true);
      // Base floor Y <= targetY stays solid even right along the camera-to-target ray
      expect(isPointStippledOut({ x: 0, y: 0, z: 3 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(false);
      expect(isPointStippledOut({ x: 0, y: 0.5, z: 3 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(false);
      // Points behind target stay solid
      expect(isPointStippledOut({ x: 0, y: 2.5, z: -2 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(false);
      // Points at lateral distance 2.5: solid with width 0.5 (outer 1.99), stippled with width 1.0 (outer 3.98)
      expect(isPointStippledOut({ x: 2.5, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 0.5)).toBe(false);
      expect(isPointStippledOut({ x: 2.5, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(true);
      // Points outside width 1.0 outer radius (3.98) stay solid until corridorWidth scales up
      expect(isPointStippledOut({ x: 4.5, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 1.0)).toBe(false);
      expect(isPointStippledOut({ x: 4.5, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 2.0)).toBe(true);
      // Zero corridorWidth clamps safely to 0.001 instead of dividing by zero / NaN
      expect(isPointStippledOut({ x: 0.1, y: 2.5, z: 2 }, cameraPos, targetPos, 'corridor', 0)).toBe(false);
      // Non-floor foreground objects (walls/tokens) at Y <= targetY are stippled inside corridor
      expect(isPointStippledOut({ x: 0, y: 0.5, z: 3 }, cameraPos, targetPos, 'corridor', 1.0, false)).toBe(true);
    });

    it('y-slice mode skips points strictly above targetY + 0.95', () => {
      const target = { x: 0, y: 0, z: 0 };
      expect(isPointStippledOut({ x: 0, y: 0.95, z: 0 }, cameraPos, target, 'y-slice', 1.0)).toBe(false);
      expect(isPointStippledOut({ x: 0, y: 0.96, z: 0 }, cameraPos, target, 'y-slice', 1.0)).toBe(true);
      expect(isPointStippledOut({ x: 10, y: 2.0, z: -10 }, cameraPos, target, 'y-slice', 1.0)).toBe(true);
    });
  });

  describe('pickDirectFloorDestination', () => {
    it('passes through a stippled-out Y=2 roof to hit the Y=0 floor beneath it', () => {
      const roofFace: IFace3D = {
        position: { x: 0, y: 2, z: 2, face: 'floor' },
        colour: 0,
        kind: 'solid',
      };
      const faces = createFaceDict([roofFace]);
      const options: IMapOptions3D = { defaultFloor: true };
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const roofTop = { x: 0.5, y: 2.04, z: 2.5 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(roofTop.x, roofTop.y, roofTop.z)
      );

      const dest = pickDirectFloorDestination({
        ray,
        cameraPos,
        targetPos,
        activeY: 0,
        gridType: 'square3d',
        size: 1,
        faces,
        options,
        occupancy: null,
        viewerEyes: null,
        stippleMode: 'corridor',
        corridorWidth: 1.0,
      });

      expect(dest).not.toBeNull();
      expect(dest!.y).toBe(0);
    });

    it('hits an un-stippled visible Y=1 balcony directly even when activeY is 0', () => {
      const balcony: IFace3D = {
        position: { x: 0, y: 1, z: 0, face: 'floor' },
        colour: 0,
        kind: 'solid',
      };
      const faces = createFaceDict([balcony]);
      const options: IMapOptions3D = { defaultFloor: true };
      const occupancy = new OccupancyGrid3D(
        'square3d',
        true,
        { x: -4, y: 0, z: -4 },
        { x: 4, y: 3, z: 4 },
        toPlacements([balcony])
      );
      const viewerEye = getToken3DEyeWorldPosition('square3d', { kind: 'cell', x: 2, y: 0, z: 0 }, 1);
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 1.04, 0.5)
      );

      try {
        const dest = pickDirectFloorDestination({
          ray,
          cameraPos,
          targetPos,
          activeY: 0,
          gridType: 'square3d',
          size: 1,
          faces,
          options,
          occupancy,
          viewerEyes: [viewerEye],
          stippleMode: 'off',
          corridorWidth: 1.0,
        });

        expect(dest).toEqual({ kind: 'cell', x: 0, y: 1, z: 0 });
      } finally {
        occupancy.dispose();
      }
    });

    it('ignores occluded upper floors when viewerEyes is non-null', () => {
      // Seal cell (0, 2, 0) on all 4 sides + floor so a viewer at (0, 0, 2) cannot see into (0, 2, 0)
      const entries: IFace3D[] = [
        { position: { x: 0, y: 2, z: 0, face: 'floor' }, colour: 0, kind: 'solid' },
        { position: { x: 0, y: 2, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
        { position: { x: 1, y: 2, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
        { position: { x: 0, y: 2, z: 0, face: 'f1' }, colour: 0, kind: 'solid' },
        { position: { x: 0, y: 2, z: 1, face: 'f1' }, colour: 0, kind: 'solid' },
      ];
      const faces = createFaceDict(entries);
      const occupancy = new OccupancyGrid3D(
        'square3d',
        true,
        { x: -4, y: 0, z: -4 },
        { x: 4, y: 4, z: 4 },
        toPlacements(entries)
      );
      const viewerEye = getToken3DEyeWorldPosition('square3d', { kind: 'cell', x: 0, y: 0, z: 2 }, 1);
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 2.04, 0.5)
      );

      try {
        // With defaultFloor: true, skips occluded Y=2 and lands on visible Y=0 floor beneath
        const landedBelow = pickDirectFloorDestination({
          ray,
          cameraPos,
          targetPos,
          activeY: 0,
          gridType: 'square3d',
          size: 1,
          faces,
          options: { defaultFloor: true },
          occupancy,
          viewerEyes: [viewerEye],
          stippleMode: 'off',
          corridorWidth: 1.0,
        });
        expect(landedBelow).not.toBeNull();
        expect(landedBelow!.y).toBe(0);

        // Even when activeY === 2 on a defaultFloor: false map, occluded solid Y=2 floor returns null
        const blockedActive = pickDirectFloorDestination({
          ray,
          cameraPos,
          targetPos,
          activeY: 2,
          gridType: 'square3d',
          size: 1,
          faces,
          options: { defaultFloor: false },
          occupancy,
          viewerEyes: [viewerEye],
          stippleMode: 'off',
          corridorWidth: 1.0,
        });
        expect(blockedActive).toBeNull();
      } finally {
        occupancy.dispose();
      }
    });

    it('returns null when viewerEyes is an empty array (zero-viewer dark-screen parity)', () => {
      const faces = createFaceDict();
      const occupancy = new OccupancyGrid3D(
        'square3d',
        true,
        { x: -2, y: 0, z: -2 },
        { x: 2, y: 2, z: 2 },
        []
      );
      const cameraPos = { x: 0, y: 10, z: 10 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 0.04, 0.5)
      );

      try {
        expect(
          pickDirectFloorDestination({
            ray,
            cameraPos,
            targetPos: { x: 0, y: 0.5, z: 0 },
            activeY: 0,
            gridType: 'square3d',
            size: 1,
            faces,
            options: { defaultFloor: true },
            occupancy,
            viewerEyes: [],
            stippleMode: 'off',
            corridorWidth: 1.0,
          })
        ).toBeNull();
      } finally {
        occupancy.dispose();
      }
    });

    it('returns null when viewerEyes is non-null and occupancy is null (fail-closed LoS guard)', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 0.04, 0.5)
      );
      const viewerEye = getToken3DEyeWorldPosition('square3d', { kind: 'cell', x: 0, y: 0, z: 0 }, 1);

      expect(
        pickDirectFloorDestination({
          ray,
          cameraPos,
          targetPos: { x: 0, y: 0.5, z: 0 },
          activeY: 0,
          gridType: 'square3d',
          size: 1,
          faces: createFaceDict(),
          options: { defaultFloor: true },
          occupancy: null,
          viewerEyes: [viewerEye],
          stippleMode: 'off',
          corridorWidth: 1.0,
        })
      ).toBeNull();
    });

    it('falls back cleanly to activeY plane when clicking open void on a defaultFloor: false map', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(3.5, 2, -1.5)
      );

      const dest = pickDirectFloorDestination({
        ray,
        cameraPos,
        targetPos: { x: 0, y: 2.5, z: 0 },
        activeY: 2,
        gridType: 'square3d',
        size: 1,
        faces: createFaceDict(),
        options: { defaultFloor: false },
        occupancy: null,
        viewerEyes: null,
        stippleMode: 'corridor',
        corridorWidth: 1.0,
      });

      expect(dest).toEqual({ kind: 'cell', x: 3, y: 2, z: -2 });
    });

    it('snaps size-2 hex3d tokens to canonical vertices on upper floors', () => {
      const upperHex: IFace3D = {
        position: { x: 0, y: 1, z: 0, face: 'floor' },
        colour: 0,
        kind: 'solid',
      };
      const v0 = vertex3DToWorld('hex3d', 0, 1, 0, 0);
      const cameraPos = { x: 0, y: 10, z: 10 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(v0.x - 0.05, 1.04, v0.z - 0.02)
      );

      const dest = pickDirectFloorDestination({
        ray,
        cameraPos,
        targetPos: { x: 0, y: 0.5, z: 0 },
        activeY: 0,
        gridType: 'hex3d',
        size: 2,
        faces: createFaceDict([upperHex]),
        options: { defaultFloor: true },
        occupancy: null,
        viewerEyes: null,
        stippleMode: 'off',
        corridorWidth: 1.0,
      });

      expect(dest).toEqual({ kind: 'vertex', x: 0, y: 1, z: 0, v: 0 });
    });
  });

  describe('pickTokenAtScreenPoint & pickTokensInScreenRect', () => {
    it('picks the closest visible non-stippled selectable token and skips stippled foreground tokens', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 0.5, 0.5)
      );

      const stippledFront = makeToken('front', { kind: 'cell', x: 0, y: 2, z: 2 }, 1);
      const targetTok = makeToken('target', { kind: 'cell', x: 0, y: 0, z: 0 }, 1);
      const hiddenTok = makeToken('hidden', { kind: 'cell', x: 0, y: 0, z: 1 }, 1);
      const lockedTok = makeToken('locked', { kind: 'cell', x: 1, y: 0, z: 0 }, 1);

      const overlays = [
        makeOverlay('hidden', 100, 100, { visible: false }),
        makeOverlay('locked', 100, 100, { selectable: false }),
        makeOverlay('front', 100, 100, { radiusPx: 24 }),
        makeOverlay('target', 102, 100, { radiusPx: 24 }),
      ];

      // In corridor mode, 'front' sits inside the stipple cone and is skipped -> picks 'target'
      expect(
        pickTokenAtScreenPoint({
          ray,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [hiddenTok, lockedTok, stippledFront, targetTok],
          gridType: 'square3d',
          overlays,
        })?.id
      ).toBe('target');

      // With stipple off, 'front' is closer to cameraPos -> wins over 'target'
      expect(
        pickTokenAtScreenPoint({
          ray,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'off',
          corridorWidth: 1.0,
          tokens: [hiddenTok, lockedTok, stippledFront, targetTok],
          gridType: 'square3d',
          overlays,
        })?.id
      ).toBe('front');

      // Verify distance-based tie-break uses cameraPos accurately via tokenAnchor3DToWorldBase
      const frontBase = tokenAnchor3DToWorldBase('square3d', stippledFront.anchor, stippledFront.size);
      const targetBase = tokenAnchor3DToWorldBase('square3d', targetTok.anchor, targetTok.size);
      expect(Math.hypot(frontBase.x - cameraPos.x, frontBase.y - cameraPos.y, frontBase.z - cameraPos.z)).toBeLessThan(
        Math.hypot(targetBase.x - cameraPos.x, targetBase.y - cameraPos.y, targetBase.z - cameraPos.z)
      );
    });

    it('keeps tall tokens standing on activeY selectable in y-slice mode while skipping tokens on upper layers', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 0.5, 0.5)
      );

      const tallActive = makeToken('tall', { kind: 'cell', x: 0, y: 0, z: 0 }, 3);
      const upperTok = makeToken('upper', { kind: 'cell', x: 4, y: 1, z: 0 }, 1);
      const overlays = [
        makeOverlay('tall', 100, 100, { radiusPx: 24 }),
        makeOverlay('upper', 200, 100, { radiusPx: 24 }),
      ];

      expect(
        pickTokenAtScreenPoint({
          ray,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'y-slice',
          corridorWidth: 1.0,
          tokens: [tallActive, upperTok],
          gridType: 'square3d',
          overlays,
        })?.id
      ).toBe('tall');

      const upperRay = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(4.5, 1.5, 0.5)
      );

      expect(
        pickTokenAtScreenPoint({
          ray: upperRay,
          screenX: 200,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'y-slice',
          corridorWidth: 1.0,
          tokens: [tallActive, upperTok],
          gridType: 'square3d',
          overlays,
        })
      ).toBeUndefined();
    });

    it('pickTokensInScreenRect handles normalized and reversed drag rects and filters visibility/selectability', () => {
      const overlays = [
        makeOverlay('a', 50, 50),
        makeOverlay('b', 120, 80),
        makeOverlay('hidden', 70, 70, { visible: false }),
        makeOverlay('locked', 75, 75, { selectable: false }),
        makeOverlay('outside', 200, 200),
      ];

      expect(pickTokensInScreenRect(overlays, { x: 40, y: 40, width: 100, height: 60 })).toEqual([
        'a',
        'b',
      ]);
      expect(pickTokensInScreenRect(overlays, { x: 140, y: 100, width: -100, height: -60 })).toEqual([
        'a',
        'b',
      ]);
    });

    it('hits token 3D body cylinder even when clicking outside the AnchorSphere portrait circle', () => {
      const cameraPos = { x: 5, y: 8, z: 5 };
      const targetPos = { x: 0.5, y: 0.5, z: 0.5 };
      // Ray aimed at the token's pedestal base (0.5, 0.2, 0.5) while screenX/Y misses the portrait circle
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0.5, 0.2, 0.5)
      );
      const tok = makeToken('pawn', { kind: 'cell', x: 0, y: 0, z: 0 }, 1);
      const overlays = [makeOverlay('pawn', 400, 200, { radiusPx: 16, selectable: true })];

      const hit = pickTokenHitAtScreenPoint({
        ray,
        screenX: 400,
        screenY: 260, // well outside the portrait circle
        cameraPos,
        targetPos,
        stippleMode: 'off',
        corridorWidth: 1.0,
        tokens: [tok],
        gridType: 'square3d',
        overlays,
      });
      expect(hit).toEqual({ token: tok, selectable: true });
    });

    it('pickTokenHitAtScreenPoint returns unselectable tokens while prioritizing overlapping selectable tokens', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0.5, y: 0.5, z: 0.5 };
      const missRay = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(20, 0, 20)
      );
      const enemy = makeToken('enemy', { kind: 'cell', x: 2, y: 0, z: 0 }, 1);
      const ally = makeToken('ally', { kind: 'cell', x: 0, y: 0, z: 0 }, 1);
      const overlays = [
        makeOverlay('enemy', 100, 100, { radiusPx: 20, selectable: false }),
        makeOverlay('ally', 300, 300, { radiusPx: 20, selectable: true }),
      ];

      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'off',
          corridorWidth: 1.0,
          tokens: [enemy, ally],
          gridType: 'square3d',
          overlays,
        })
      ).toEqual({ token: enemy, selectable: false });

      // Overlapping selectable token takes priority over unselectable token
      const overlappingOverlays = [
        makeOverlay('enemy', 100, 100, { radiusPx: 20, selectable: false }),
        makeOverlay('ally', 105, 100, { radiusPx: 20, selectable: true }),
      ];
      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'off',
          corridorWidth: 1.0,
          tokens: [enemy, ally],
          gridType: 'square3d',
          overlays: overlappingOverlays,
        })
      ).toEqual({ token: ally, selectable: true });
    });

    it('keeps active-floor tokens selectable and error-flashable in the corridor foreground zone', () => {
      const cameraPos = { x: 0, y: 12.26, z: 10.28 };
      const targetPos = { x: 0.5, y: 0.5, z: 0.5 };
      const missRay = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(20, 0, 20)
      );

      // Tokens standing on active Y=0, 2.5 cells in front of targetPos (inside the corridor cone)
      const frontSelectable = makeToken('front-ally', { kind: 'cell', x: 0, y: 0, z: 3 }, 1);
      const frontUnselectable = makeToken('front-enemy', { kind: 'cell', x: 1, y: 0, z: 3 }, 1);
      // Size-4 token centered directly on targetPos (center.y = 2.04 would otherwise sit inside corridor)
      const hugeCentered = makeToken('huge', { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 }, 4);

      const overlays = [
        makeOverlay('front-ally', 100, 100, { radiusPx: 20, selectable: true }),
        makeOverlay('front-enemy', 200, 100, { radiusPx: 20, selectable: false }),
        makeOverlay('huge', 300, 100, { radiusPx: 28, selectable: true }),
      ];

      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [frontSelectable, frontUnselectable, hugeCentered],
          gridType: 'square3d',
          overlays,
        })
      ).toEqual({ token: frontSelectable, selectable: true });

      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 200,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [frontSelectable, frontUnselectable, hugeCentered],
          gridType: 'square3d',
          overlays,
        })
      ).toEqual({ token: frontUnselectable, selectable: false });

      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 300,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [frontSelectable, frontUnselectable, hugeCentered],
          gridType: 'square3d',
          overlays,
        })
      ).toEqual({ token: hugeCentered, selectable: true });
    });

    it('falls back to a corridor-stippled upper-floor token when no non-stippled token is behind it, while prioritizing non-stippled hits', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const targetPos = { x: 0, y: 0.5, z: 0 };
      const missRay = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(20, 0, 20)
      );

      const upperSelectable = makeToken('upper-ally', { kind: 'cell', x: 0, y: 2, z: 2 }, 1);
      const upperUnselectable = makeToken('upper-enemy', { kind: 'cell', x: 1, y: 2, z: 2 }, 1);
      const lowerUnselectable = makeToken('lower-enemy', { kind: 'cell', x: 0, y: 0, z: 0 }, 1);

      // Solo upper-floor tokens inside corridor cone remain clickable (portrait overlay is visible)
      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [upperSelectable],
          gridType: 'square3d',
          overlays: [makeOverlay('upper-ally', 100, 100, { radiusPx: 20, selectable: true })],
        })
      ).toEqual({ token: upperSelectable, selectable: true });

      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 200,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [upperUnselectable],
          gridType: 'square3d',
          overlays: [makeOverlay('upper-enemy', 200, 100, { radiusPx: 20, selectable: false })],
        })
      ).toEqual({ token: upperUnselectable, selectable: false });

      expect(
        pickTokenAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [upperSelectable],
          gridType: 'square3d',
          overlays: [makeOverlay('upper-ally', 100, 100, { radiusPx: 20, selectable: true })],
        })?.id
      ).toBe('upper-ally');

      // When a stippled upper token overlaps a non-stippled active-floor token, the non-stippled token wins
      expect(
        pickTokenHitAtScreenPoint({
          ray: missRay,
          screenX: 100,
          screenY: 100,
          cameraPos,
          targetPos,
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          tokens: [upperSelectable, lowerUnselectable],
          gridType: 'square3d',
          overlays: [
            makeOverlay('upper-ally', 100, 100, { radiusPx: 20, selectable: true }),
            makeOverlay('lower-enemy', 100, 100, { radiusPx: 20, selectable: false }),
          ],
        })
      ).toEqual({ token: lowerUnselectable, selectable: false });
    });
  });

  describe('snapWallDragFaces (shy orthogonal wall-drag hysteresis)', () => {
    it('stays locked along a square3d straight wall despite lateral wiggle near orthogonal gridlines', () => {
      const lastFace = { x: 2, y: 0, z: 0, face: 'f0' as const };
      // Pointer crosses the Z = 1 orthogonal gridline with lateral wobble (0.20 < WALL_DRAG_ORTHO_HYSTERESIS)
      expect(WALL_DRAG_ORTHO_HYSTERESIS).toBeGreaterThan(0.2);
      const straight = snapWallDragFaces('square3d', { x: 2.2, y: 0, z: 1.02 }, 0, lastFace);
      expect(straight).toEqual([{ x: 2, y: 0, z: 1, face: 'f0' }]);

      // Fast drag skipping cells interpolates collinear segments along Z
      const interpolated = snapWallDragFaces('square3d', { x: 1.85, y: 0, z: 3.4 }, 0, lastFace);
      expect(interpolated).toEqual([
        { x: 2, y: 0, z: 1, face: 'f0' },
        { x: 2, y: 0, z: 2, face: 'f0' },
        { x: 2, y: 0, z: 3, face: 'f0' },
      ]);
    });

    it('turns a clean corner once the pointer swerves past WALL_DRAG_ORTHO_HYSTERESIS', () => {
      const lastFace = { x: 2, y: 0, z: 1, face: 'f0' as const };
      // Firm swerve right along Z = 2 (perpDist = 0.50 >= WALL_DRAG_ORTHO_HYSTERESIS)
      const corner = snapWallDragFaces('square3d', { x: 2.5, y: 0, z: 2.02 }, 0, lastFace);
      expect(corner).toEqual([{ x: 2, y: 0, z: 2, face: 'f1' }]);
    });

    it('suppresses tiny orthogonal jitter on hex3d while allowing deliberate corner turns', () => {
      const lastFace = { x: 0, y: 0, z: 0, face: 'f0' as const };
      // Right next to f0 at its corner (perpDist ~ 0.05) should not prematurely flick to f1
      const jitter = snapWallDragFaces('hex3d', { x: 0.46, y: 0, z: 0.28 }, 0, lastFace);
      expect(jitter).toEqual([]);

      // Clearly moved onto f1 edge (near (0.25, 0.433)) turns cleanly
      const turn = snapWallDragFaces('hex3d', { x: 0.24, y: 0, z: 0.44 }, 0, lastFace);
      expect(turn).toEqual([{ x: 0, y: 0, z: 0, face: 'f1' }]);
    });
  });
});

function makeLight(
  face: GridFace3D,
  side: 1 | -1,
  colour = 0,
  radius = 8
): ILight3D {
  return {
    position: { face, side },
    colour,
    radius,
  };
}

describe('3D light geometry and picking', () => {
  describe('grid3d light constants, normals, and world offsets', () => {
    it('maintains shadow near plane strictly inside the light clearance gap from host faces', () => {
      expect(LIGHT_FACE_OFFSET).toBe(0.22);
      expect(LIGHT_SPHERE_RADIUS).toBe(0.11);
      expect(LIGHT_SHADOW_NEAR).toBe(0.14);
      expect(LIGHT_PICK_RADIUS).toBe(0.20);
      expect(LIGHT_FACE_OFFSET - WALL_THICKNESS / 2).toBeCloseTo(0.18, 6);
      expect(LIGHT_FACE_OFFSET - WALL_THICKNESS / 2).toBeGreaterThan(LIGHT_SHADOW_NEAR);
    });

    it('computes canonical normals and +/- LIGHT_FACE_OFFSET positions on square3d', () => {
      const f0: GridFace3D = { x: 2, y: 1, z: -1, face: 'f0' };
      const f1: GridFace3D = { x: 2, y: 1, z: -1, face: 'f1' };
      const floor: GridFace3D = { x: 2, y: 1, z: -1, face: 'floor' };

      expect(getFace3DNormal('square3d', f0)).toEqual({ x: 1, y: 0, z: 0 });
      expect(getFace3DNormal('square3d', f1)).toEqual({ x: 0, y: 0, z: 1 });
      expect(getFace3DNormal('square3d', floor)).toEqual({ x: 0, y: 1, z: 0 });

      const c0 = verticalFaceTransform('square3d', f0, 'f0').center;
      expect(getLight3DWorldPosition('square3d', { face: f0, side: 1 })).toEqual({
        x: c0.x + LIGHT_FACE_OFFSET,
        y: c0.y,
        z: c0.z,
      });
      expect(getLight3DWorldPosition('square3d', { face: f0, side: -1 })).toEqual({
        x: c0.x - LIGHT_FACE_OFFSET,
        y: c0.y,
        z: c0.z,
      });

      const c1 = verticalFaceTransform('square3d', f1, 'f1').center;
      expect(getLight3DWorldPosition('square3d', { face: f1, side: 1 })).toEqual({
        x: c1.x,
        y: c1.y,
        z: c1.z + LIGHT_FACE_OFFSET,
      });
      expect(getLight3DWorldPosition('square3d', { face: f1, side: -1 })).toEqual({
        x: c1.x,
        y: c1.y,
        z: c1.z - LIGHT_FACE_OFFSET,
      });

      const cf = floorFaceCenter('square3d', floor);
      expect(getLight3DWorldPosition('square3d', { face: floor, side: 1 })).toEqual({
        x: cf.x,
        y: cf.y + LIGHT_FACE_OFFSET,
        z: cf.z,
      });
      expect(getLight3DWorldPosition('square3d', { face: floor, side: -1 })).toEqual({
        x: cf.x,
        y: cf.y - LIGHT_FACE_OFFSET,
        z: cf.z,
      });
    });

    it('computes canonical normals and +/- LIGHT_FACE_OFFSET positions on hex3d', () => {
      const channels = ['f0', 'f1', 'f2'] as const;
      for (let i = 0; i < channels.length; i++) {
        const channel = channels[i];
        const face: GridFace3D = { x: 1, y: 2, z: -1, face: channel };
        const [nx, nz] = HEX_CANONICAL_NORMALS[i];
        expect(getFace3DNormal('hex3d', face)).toEqual({ x: nx, y: 0, z: nz });

        const center = verticalFaceTransform('hex3d', face, channel).center;
        const pos = getLight3DWorldPosition('hex3d', { face, side: 1 });
        expect(pos.x).toBeCloseTo(center.x + LIGHT_FACE_OFFSET * nx, 6);
        expect(pos.y).toBeCloseTo(center.y, 6);
        expect(pos.z).toBeCloseTo(center.z + LIGHT_FACE_OFFSET * nz, 6);

        const neg = getLight3DWorldPosition('hex3d', { face, side: -1 });
        expect(neg.x).toBeCloseTo(center.x - LIGHT_FACE_OFFSET * nx, 6);
        expect(neg.y).toBeCloseTo(center.y, 6);
        expect(neg.z).toBeCloseTo(center.z - LIGHT_FACE_OFFSET * nz, 6);
      }

      const floor: GridFace3D = { x: 1, y: 2, z: -1, face: 'floor' };
      expect(getFace3DNormal('hex3d', floor)).toEqual({ x: 0, y: 1, z: 0 });
      const cf = floorFaceCenter('hex3d', floor);
      expect(getLight3DWorldPosition('hex3d', { face: floor, side: 1 })).toEqual({
        x: cf.x,
        y: cf.y + LIGHT_FACE_OFFSET,
        z: cf.z,
      });
      expect(getLight3DWorldPosition('hex3d', { face: floor, side: -1 })).toEqual({
        x: cf.x,
        y: cf.y - LIGHT_FACE_OFFSET,
        z: cf.z,
      });
    });
  });

  describe('pickLightPlacementAnchor', () => {
    it('hits vertical walls on square3d and hex3d on the camera-facing side and flips when flipSide is true', () => {
      const sqWall: GridFace3D = { x: 0, y: 0, z: 0, face: 'f0' };
      const sqFaces = createFaceDict([{ position: sqWall, colour: 0, kind: 'solid' }]);
      const sqCenter = verticalFaceTransform('square3d', sqWall, 'f0').center;

      const fromPosX = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(4, 0.5, 0.5),
          new THREE.Vector3(sqCenter.x, sqCenter.y, sqCenter.z)
        ),
        cameraPos: { x: 4, y: 0.5, z: 0.5 },
        targetPos: { x: 0, y: 0.5, z: 0.5 },
        gridType: 'square3d',
        faces: sqFaces,
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(fromPosX?.anchor).toEqual({ face: sqWall, side: 1 });
      expect(fromPosX?.hitPoint.x).toBeCloseTo(sqCenter.x, 6);

      const fromNegX = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(-4, 0.5, 0.5),
          new THREE.Vector3(sqCenter.x, sqCenter.y, sqCenter.z)
        ),
        cameraPos: { x: -4, y: 0.5, z: 0.5 },
        targetPos: { x: 0, y: 0.5, z: 0.5 },
        gridType: 'square3d',
        faces: sqFaces,
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(fromNegX?.anchor).toEqual({ face: sqWall, side: -1 });

      const flipped = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(4, 0.5, 0.5),
          new THREE.Vector3(sqCenter.x, sqCenter.y, sqCenter.z)
        ),
        cameraPos: { x: 4, y: 0.5, z: 0.5 },
        targetPos: { x: 0, y: 0.5, z: 0.5 },
        gridType: 'square3d',
        faces: sqFaces,
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
        flipSide: true,
      });
      expect(flipped?.anchor).toEqual({ face: sqWall, side: -1 });

      const hexWall: GridFace3D = { x: 1, y: 0, z: -1, face: 'f1' };
      const hexFaces = createFaceDict([{ position: hexWall, colour: 0, kind: 'solid' }]);
      const hexCenter = verticalFaceTransform('hex3d', hexWall, 'f1').center;
      const [nx, nz] = HEX_CANONICAL_NORMALS[1];
      const hexCam = {
        x: hexCenter.x + 3 * nx,
        y: hexCenter.y,
        z: hexCenter.z + 3 * nz,
      };
      const hexHit = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(hexCam.x, hexCam.y, hexCam.z),
          new THREE.Vector3(hexCenter.x, hexCenter.y, hexCenter.z)
        ),
        cameraPos: hexCam,
        targetPos: hexCenter,
        gridType: 'hex3d',
        faces: hexFaces,
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(hexHit?.anchor).toEqual({ face: hexWall, side: 1 });
    });

    it('hits infinite Y=0 defaultFloor, passes through absent holes to Y=-1, and returns null on void', () => {
      const holeAtOrigin: IFace3D = {
        position: { x: 0, y: 0, z: 0, face: 'floor' },
        colour: 0,
        kind: 'absent',
      };
      const basementFloor: IFace3D = {
        position: { x: 0, y: -1, z: 0, face: 'floor' },
        colour: 0,
        kind: 'solid',
      };
      const faces = createFaceDict([holeAtOrigin, basementFloor]);
      const cameraPos = { x: 0, y: 6, z: 6 };

      const onDefault = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
          new THREE.Vector3(2.5, 0, 1.5)
        ),
        cameraPos,
        targetPos: { x: 0, y: 0.5, z: 0 },
        gridType: 'square3d',
        faces,
        options: { defaultFloor: true },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(onDefault?.anchor).toEqual({
        face: { x: 2, y: 0, z: 1, face: 'floor' },
        side: 1,
      });
      expect(onDefault?.hitPoint.y).toBeCloseTo(0, 6);

      const throughHole = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(0.5, 5, 0.5),
          new THREE.Vector3(0.5, 0, 0.5)
        ),
        cameraPos: { x: 0.5, y: 5, z: 0.5 },
        targetPos: { x: 0.5, y: -0.5, z: 0.5 },
        gridType: 'square3d',
        faces,
        options: { defaultFloor: true },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(throughHole?.anchor).toEqual({
        face: { x: 0, y: -1, z: 0, face: 'floor' },
        side: 1,
      });
      expect(throughHole?.hitPoint.y).toBeCloseTo(-1, 6);

      const voidHit = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
          new THREE.Vector3(5.5, 0, 5.5)
        ),
        cameraPos,
        targetPos: { x: 0, y: 0.5, z: 0 },
        gridType: 'square3d',
        faces: createFaceDict(),
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(voidHit).toBeNull();
    });

    it('skips stippled walls and ceilings in corridor and y-slice modes, and mounts underside when activeY steps up', () => {
      const cameraPos = { x: 0, y: 10, z: 10 };
      const ceilingFace: GridFace3D = { x: 0, y: 2, z: 2, face: 'floor' };
      const frontWall: GridFace3D = { x: 0, y: 0, z: 3, face: 'f1' };
      const backWall: GridFace3D = { x: 0, y: 0, z: -2, face: 'f1' };

      // Corridor mode: ray passes through stippled ceiling floor at (0.5, 2, 2.5) and hits Y=0 defaultFloor
      const corridorCeilingHit = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
          new THREE.Vector3(0.5, 2, 2.5)
        ),
        cameraPos,
        targetPos: { x: 0, y: 0.5, z: 0 },
        gridType: 'square3d',
        faces: createFaceDict([{ position: ceilingFace, colour: 0, kind: 'solid' }]),
        options: { defaultFloor: true },
        stippleMode: 'corridor',
        corridorWidth: 1.0,
      });
      expect(corridorCeilingHit?.anchor.face.y).toBe(0);
      expect(corridorCeilingHit?.anchor.side).toBe(1);

      // Corridor mode: ray hits frontWall at (0.5, 0.75, 3) when un-stippled,
      // and passes through to backWall once corridor stipple fades frontWall
      const wallCam = { x: 0.5, y: 1.0, z: 8 };
      const wallTarget = { x: 0.5, y: 0.5, z: -2 };
      const wallRay = makeRayThrough(
        new THREE.Vector3(wallCam.x, wallCam.y, wallCam.z),
        new THREE.Vector3(wallTarget.x, wallTarget.y, wallTarget.z)
      );
      const wallFaces = createFaceDict([
        { position: frontWall, colour: 0, kind: 'solid' },
        { position: backWall, colour: 0, kind: 'solid' },
      ]);
      const unStippledWallHit = pickLightPlacementAnchor({
        ray: wallRay,
        cameraPos: wallCam,
        targetPos: wallTarget,
        gridType: 'square3d',
        faces: wallFaces,
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
      });
      expect(unStippledWallHit?.anchor).toEqual({ face: frontWall, side: 1 });
      expect(unStippledWallHit?.hitPoint.y).toBeCloseTo(0.75, 6);

      const corridorWallHit = pickLightPlacementAnchor({
        ray: wallRay,
        cameraPos: wallCam,
        targetPos: wallTarget,
        gridType: 'square3d',
        faces: wallFaces,
        options: { defaultFloor: false },
        stippleMode: 'corridor',
        corridorWidth: 1.0,
      });
      expect(corridorWallHit?.anchor).toEqual({ face: backWall, side: 1 });

      // y-slice mode at activeY = 0: skips Y=2 ceiling floor and hits Y=0 floor behind it
      const ySliceSkip = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
          new THREE.Vector3(0.5, 2, 2.5)
        ),
        cameraPos,
        targetPos: { x: 0, y: 0, z: 0 },
        gridType: 'square3d',
        faces: createFaceDict([{ position: ceilingFace, colour: 0, kind: 'solid' }]),
        options: { defaultFloor: true },
        stippleMode: 'y-slice',
        corridorWidth: 1.0,
      });
      expect(ySliceSkip?.anchor.face.y).toBe(0);

      // y-slice mode when activeY steps up to 2: ceiling is no longer stippled; flipSide mounts on underside (-1)
      const ySliceSteppedUp = pickLightPlacementAnchor({
        ray: makeRayThrough(
          new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
          new THREE.Vector3(0.5, 2, 2.5)
        ),
        cameraPos,
        targetPos: { x: 0, y: 2, z: 0 },
        gridType: 'square3d',
        faces: createFaceDict([{ position: ceilingFace, colour: 0, kind: 'solid' }]),
        options: { defaultFloor: true },
        stippleMode: 'y-slice',
        corridorWidth: 1.0,
        flipSide: true,
      });
      expect(ySliceSteppedUp?.anchor).toEqual({ face: ceilingFace, side: -1 });
    });
  });

  describe('pickLightAtScreenPoint', () => {
    it('selects a clicked light sphere and prefers an unoccluded light over an occluded one behind it', () => {
      const frontWall: GridFace3D = { x: 0, y: 0, z: 1, face: 'f1' };
      const frontLight = makeLight({ x: 0, y: 0, z: 1, face: 'f1' }, 1);
      const backLight = makeLight({ x: 0, y: 0, z: 1, face: 'f1' }, -1);
      const frontPos = getLight3DWorldPosition('square3d', frontLight.position);
      const cameraPos = { x: 0.5, y: 0.5, z: 5 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(frontPos.x, frontPos.y, frontPos.z)
      );

      const picked = pickLightAtScreenPoint({
        ray,
        cameraPos,
        targetPos: { x: 0.5, y: 0.5, z: 1 },
        gridType: 'square3d',
        lights: [backLight, frontLight],
        faces: createFaceDict([{ position: frontWall, colour: 0, kind: 'solid' }]),
        options: { defaultFloor: false },
        stippleMode: 'off',
        corridorWidth: 1.0,
        allowOccluded: true,
      });
      expect(picked).toBe(frontLight);
    });

    it('treats a light behind a solid wall as occluded unless allowOccluded is true, and behind a stippled wall as unoccluded', () => {
      const wallFace: GridFace3D = { x: 0, y: 0, z: 2, face: 'f1' };
      const backLight = makeLight(wallFace, -1);
      const backPos = getLight3DWorldPosition('square3d', backLight.position);
      const cameraPos = { x: 0.5, y: 2.0, z: 8 };
      const ray = makeRayThrough(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(backPos.x, backPos.y, backPos.z)
      );
      const faces = createFaceDict([{ position: wallFace, colour: 0, kind: 'solid' }]);

      // Solid non-stippled wall blocks picking when allowOccluded is false
      expect(
        pickLightAtScreenPoint({
          ray,
          cameraPos,
          targetPos: { x: 0.5, y: 0.5, z: 0 },
          gridType: 'square3d',
          lights: [backLight],
          faces,
          options: { defaultFloor: false },
          stippleMode: 'off',
          corridorWidth: 1.0,
          allowOccluded: false,
        })
      ).toBeUndefined();

      // Solid non-stippled wall allows X-ray picking when allowOccluded is true
      expect(
        pickLightAtScreenPoint({
          ray,
          cameraPos,
          targetPos: { x: 0.5, y: 0.5, z: 0 },
          gridType: 'square3d',
          lights: [backLight],
          faces,
          options: { defaultFloor: false },
          stippleMode: 'off',
          corridorWidth: 1.0,
          allowOccluded: true,
        })
      ).toBe(backLight);

      // Foreground wall faded by corridor stipple does NOT occlude the light behind it
      expect(
        pickLightAtScreenPoint({
          ray,
          cameraPos,
          targetPos: { x: 0.5, y: 0.5, z: 0 },
          gridType: 'square3d',
          lights: [backLight],
          faces,
          options: { defaultFloor: false },
          stippleMode: 'corridor',
          corridorWidth: 1.0,
          allowOccluded: false,
        })
      ).toBe(backLight);
    });

    it('ignores a light whose center is behind the camera even when the camera sits inside its pick sphere', () => {
      const behindCamLight = makeLight({ x: 0, y: 0, z: 2, face: 'f1' }, 1); // center z = 2.22
      const inFrontLight = makeLight({ x: 0, y: 0, z: 0, face: 'f1' }, 1); // center z = 0.22
      const cameraPos = { x: 0.5, y: 0.5, z: 2.12 }; // 0.10 past behindCamLight (< LIGHT_PICK_RADIUS = 0.20)
      const ray = new THREE.Ray(
        new THREE.Vector3(cameraPos.x, cameraPos.y, cameraPos.z),
        new THREE.Vector3(0, 0, -1)
      );
      const emptyFaces = createFaceDict();

      expect(
        pickLightAtScreenPoint({
          ray,
          cameraPos,
          targetPos: { x: 0.5, y: 0.5, z: 0 },
          gridType: 'square3d',
          lights: [behindCamLight, inFrontLight],
          faces: emptyFaces,
          options: { defaultFloor: false },
          stippleMode: 'off',
          corridorWidth: 1.0,
        })
      ).toBe(inFrontLight);

      expect(
        pickLightAtScreenPoint({
          ray,
          cameraPos,
          targetPos: { x: 0.5, y: 0.5, z: 0 },
          gridType: 'square3d',
          lights: [behindCamLight],
          faces: emptyFaces,
          options: { defaultFloor: false },
          stippleMode: 'off',
          corridorWidth: 1.0,
        })
      ).toBeUndefined();
    });
  });
});
