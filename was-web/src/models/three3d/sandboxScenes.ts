import {
  CanonicalFaceChannel,
  FaceOccupancy,
  FacePlacement3D,
  GridCoord3D,
  LightSpec3D,
  SandboxSceneDefinition,
  ScenePresetId,
  TokenSpec3D,
} from './types';

function addFace(
  list: FacePlacement3D[],
  x: number,
  y: number,
  z: number,
  channel: CanonicalFaceChannel,
  occupancy: FaceOccupancy = 1,
  colourIndex = 0
): void {
  list.push({ coord: { x, y, z }, channel, occupancy, colourIndex });
}

function addSquareBoxPerimeter(
  faces: FacePlacement3D[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  minY: number,
  maxY: number,
  colourIndex = 0,
  skipPredicate?: (x: number, y: number, z: number, ch: 'f0' | 'f1') => boolean
): void {
  for (let y = minY; y <= maxY; y++) {
    for (let z = minZ; z <= maxZ; z++) {
      if (!skipPredicate?.(minX, y, z, 'f0')) addFace(faces, minX, y, z, 'f0', 1, colourIndex);
      if (!skipPredicate?.(maxX + 1, y, z, 'f0')) addFace(faces, maxX + 1, y, z, 'f0', 1, colourIndex);
    }
    for (let x = minX; x <= maxX; x++) {
      if (!skipPredicate?.(x, y, minZ, 'f1')) addFace(faces, x, y, minZ, 'f1', 1, colourIndex);
      if (!skipPredicate?.(x, y, maxZ + 1, 'f1')) addFace(faces, x, y, maxZ + 1, 'f1', 1, colourIndex);
    }
  }
}

function addSquareFloorRect(
  faces: FacePlacement3D[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  y: number,
  occupancy: FaceOccupancy = 1,
  colourIndex = 0
): void {
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      addFace(faces, x, y, z, 'floor', occupancy, colourIndex);
    }
  }
}

function buildSquareRoomsScene(): SandboxSceneDefinition {
  const faces: FacePlacement3D[] = [];

  // Outer keep walls (x in -6..6, z in -6..6, y in 0..1)
  addSquareBoxPerimeter(faces, -6, 6, -6, 6, 0, 1, 0, (x, y, z, ch) => {
    // Open south-east entrance arch for dramatic angled view
    return ch === 'f1' && z === 7 && x >= 0 && x <= 2 && y === 0;
  });

  // Interior dividing wall running along X=0 (with doorways at z=-2 and z=3)
  for (let z = -6; z <= 6; z++) {
    if (z === -2 || z === 3) continue;
    addFace(faces, 0, 0, z, 'f0', 1, 1);
    if (z <= 1) {
      addFace(faces, 0, 1, z, 'f0', 1, 1);
    }
  }

  // Interior cross-wall along Z=1 on the west side (doorway at x=-3)
  for (let x = -6; x <= -1; x++) {
    if (x === -3) continue;
    addFace(faces, x, 0, 1, 'f1', 1, 1);
  }

  // Central stone pillars (1x1x2 columns) in east hall
  for (const [px, pz] of [[3, -3], [3, 2]]) {
    for (let y = 0; y <= 1; y++) {
      addFace(faces, px, y, pz, 'f0', 1, 2);
      addFace(faces, px + 1, y, pz, 'f0', 1, 2);
      addFace(faces, px, y, pz, 'f1', 1, 2);
      addFace(faces, px, y, pz + 1, 'f1', 1, 2);
    }
  }

  // Pit / explicit floor holes in the Y=0 default floor (west-south chamber)
  addSquareFloorRect(faces, -5, -3, 3, 5, 0, 0, 0);
  // Sub-floor chamber at Y=-1 beneath the pit
  addSquareFloorRect(faces, -5, -3, 3, 5, -1, 1, 3);
  addSquareBoxPerimeter(faces, -5, -3, 3, 5, -1, -1, 3);

  // Elevated Y=1 balcony overlooking the east hall & bridge across X=0
  addSquareFloorRect(faces, 1, 5, -5, -2, 1, 1, 2);
  // Low parapet wall along balcony edge (Z=-1, leaving an overlook opening)
  addFace(faces, 1, 1, -1, 'f1', 1, 2);
  addFace(faces, 5, 1, -1, 'f1', 1, 2);

  // Elevated Y=2 watchtower deck in north-west corner
  addSquareFloorRect(faces, -5, -2, -5, -2, 2, 1, 2);
  // Catwalk at Y=1 connecting NW to east balcony
  addSquareFloorRect(faces, -2, 0, -4, -3, 1, 1, 2);

  const tokens: TokenSpec3D[] = [
    {
      id: 'hero-glb',
      name: 'Vanguard (GLB Pawn)',
      size: 1,
      anchor: { x: 2, y: 0, z: 0 },
      colour: '#3b82f6',
      spriteAccent: '#93c5fd',
      monogram: 'VG',
      modelKind: 'pawn-glb',
      isViewer: true,
    },
    {
      id: 'scout-balcony',
      name: 'Archer (Balcony Y=1)',
      size: 1,
      anchor: { x: 3, y: 1, z: -4 },
      colour: '#10b981',
      spriteAccent: '#6ee7b7',
      monogram: 'AR',
      modelKind: 'sentinel',
      isViewer: true,
    },
    {
      id: 'warden-west',
      name: 'Warden (Size 2 Vertex)',
      size: 2,
      anchor: { x: -3, y: 0, z: -3 },
      colour: '#f59e0b',
      spriteAccent: '#fde68a',
      monogram: 'WD',
      modelKind: 'tower',
      isViewer: true,
    },
    {
      id: 'titan-south',
      name: 'Golem (Size 3 Cell)',
      size: 3,
      anchor: { x: 4, y: 0, z: 4 },
      colour: '#ef4444',
      spriteAccent: '#fca5a5',
      monogram: 'GL',
      modelKind: 'behemoth',
      isViewer: false,
    },
    {
      id: 'pit-crawler',
      name: 'Delver (Pit Y=-1)',
      size: 1,
      anchor: { x: -4, y: -1, z: 4 },
      colour: '#a855f7',
      spriteAccent: '#d8b4fe',
      monogram: 'DL',
      modelKind: 'pawn-glb',
      isViewer: true,
    },
    {
      id: 'watch-mage',
      name: 'Arcanist (Tower Y=2)',
      size: 1,
      anchor: { x: -4, y: 2, z: -4 },
      colour: '#06b6d4',
      spriteAccent: '#67e8f9',
      monogram: 'AM',
      modelKind: 'sentinel',
      isViewer: true,
    },
  ];

  const lights: LightSpec3D[] = [
    {
      id: 'torch-east',
      name: 'East Hall Brazier',
      coord: { x: 1, y: 0, z: 0 },
      offset: [0.22, 0.72, 0.5],
      colour: '#ffae42',
      intensity: 1.5,
      radius: 9.0,
    },
    {
      id: 'crystal-west',
      name: 'West Arcane Sconce',
      coord: { x: -4, y: 0, z: -2 },
      offset: [0.5, 0.75, 0.5],
      colour: '#42d4ff',
      intensity: 1.35,
      radius: 8.5,
    },
    {
      id: 'lantern-balcony',
      name: 'Balcony Emerald Lamp',
      coord: { x: 2, y: 1, z: -3 },
      offset: [0.5, 0.75, 0.5],
      colour: '#42f59b',
      intensity: 1.45,
      radius: 8.5,
    },
    {
      id: 'pit-glow',
      name: 'Pit Ember',
      coord: { x: -4, y: -1, z: 4 },
      offset: [0.5, 0.6, 0.5],
      colour: '#ff5c8a',
      intensity: 1.25,
      radius: 6.5,
    },
  ];

  const parityProbeCells: GridCoord3D[] = [
    { x: 2, y: 0, z: 0 },
    { x: 4, y: 0, z: 0 },
    { x: 2, y: 0, z: 4 },
    { x: 4, y: 0, z: -3 },
    { x: 1, y: 0, z: -2 },
    { x: -1, y: 0, z: -2 },
    { x: -2, y: 0, z: -2 },
    { x: -4, y: 0, z: -4 },
    { x: -4, y: 0, z: 2 },
    { x: -1, y: 0, z: 4 },
    { x: 3, y: 1, z: -3 },
    { x: 2, y: 1, z: 1 },
    { x: -4, y: -1, z: 4 },
    { x: -3, y: 2, z: -3 },
    { x: 5, y: 0, z: 5 },
    { x: -5, y: 0, z: -5 },
  ];

  return {
    id: 'square-rooms',
    title: 'Square Keep (Multi-Level)',
    description:
      'Multi-room square dungeon with Y=0 default floor + pit holes, Y=1 balcony/catwalk, Y=2 tower, pillars, GLB pawn + size 1–3 tokens, and 4 colored lights.',
    gridType: 'square3d',
    defaultFloor: true,
    boundsMin: { x: -7, y: -1, z: -7 },
    boundsMax: { x: 7, y: 3, z: 7 },
    defaultTarget: { x: 1, y: 0, z: 0 },
    faces,
    tokens,
    lights,
    parityProbeCells,
  };
}

function hexRadius(q: number, r: number): number {
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

function buildHexCitadelScene(): SandboxSceneDefinition {
  const faces: FacePlacement3D[] = [];
  const outerR = 5;

  // Build hexagonal outer ring walls on Y=0 and Y=1, leaving a dramatic entryway
  for (let q = -outerR; q <= outerR; q++) {
    for (let r = -outerR; r <= outerR; r++) {
      if (hexRadius(q, r) > outerR) continue;

      const neighbors: readonly (readonly [number, number, 'f0' | 'f1' | 'f2'])[] = [
        [q + 1, r, 'f0'],
        [q, r + 1, 'f1'],
        [q - 1, r + 1, 'f2'],
      ];
      for (const [nq, nr, ch] of neighbors) {
        if (hexRadius(nq, nr) > outerR) {
          // Leave opening on south-east rim
          if (r === outerR && q >= -2 && q <= -1) continue;
          addFace(faces, q, 0, r, ch, 1, 0);
          if ((q + r) % 2 === 0) {
            addFace(faces, q, 1, r, ch, 1, 0);
          }
        }
      }
      // Also check negative-direction outer boundary edges owned by the outside cell
      const revNeighbors: readonly (readonly [number, number, 'f0' | 'f1' | 'f2'])[] = [
        [q - 1, r, 'f0'],
        [q, r - 1, 'f1'],
        [q + 1, r - 1, 'f2'],
      ];
      for (const [nq, nr, ch] of revNeighbors) {
        if (hexRadius(nq, nr) > outerR) {
          addFace(faces, nq, 0, nr, ch, 1, 0);
          if ((q + r) % 2 === 0) {
            addFace(faces, nq, 1, nr, ch, 1, 0);
          }
        }
      }
    }
  }

  // Inner hex sanctuary ring at radius 2 (with 3 doorway gaps)
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (hexRadius(q, r) !== 2) continue;
      const neighbors: readonly (readonly [number, number, 'f0' | 'f1' | 'f2'])[] = [
        [q + 1, r, 'f0'],
        [q, r + 1, 'f1'],
        [q - 1, r + 1, 'f2'],
      ];
      for (const [nq, nr, ch] of neighbors) {
        if (hexRadius(nq, nr) === 3) {
          // Doorways at three radial spokes
          if ((q === 2 && r === 0) || (q === -2 && r === 2) || (q === 0 && r === -2)) {
            continue;
          }
          addFace(faces, q, 0, r, ch, 1, 1);
        }
      }
    }
  }

  // Central hole in the Y=0 default floor (hex shaft at (0,0,0) + ring 1 partial)
  addFace(faces, 0, 0, 0, 'floor', 0, 0);
  addFace(faces, 1, 0, 0, 'floor', 0, 0);
  addFace(faces, 0, 0, 1, 'floor', 0, 0);
  // Lower sanctuary floor at Y=-1
  for (let q = -1; q <= 1; q++) {
    for (let r = -1; r <= 1; r++) {
      if (hexRadius(q, r) <= 1) {
        addFace(faces, q, -1, r, 'floor', 1, 3);
      }
    }
  }

  // Upper hexagonal mezzanine ring at Y=1 on north arc
  for (let q = -3; q <= 3; q++) {
    for (let r = -4; r <= -1; r++) {
      if (hexRadius(q, r) >= 2 && hexRadius(q, r) <= 4) {
        addFace(faces, q, 1, r, 'floor', 1, 2);
      }
    }
  }
  // Upper pinnacle platform at Y=2
  for (let q = -1; q <= 1; q++) {
    for (let r = -3; r <= -2; r++) {
      if (hexRadius(q, r) <= 3) {
        addFace(faces, q, 2, r, 'floor', 1, 2);
      }
    }
  }

  const tokens: TokenSpec3D[] = [
    {
      id: 'hex-vanguard',
      name: 'Hex Knight (GLB)',
      size: 1,
      anchor: { x: 2, y: 0, z: 1 },
      colour: '#3b82f6',
      spriteAccent: '#93c5fd',
      monogram: 'HK',
      modelKind: 'pawn-glb',
      isViewer: true,
    },
    {
      id: 'hex-oracle',
      name: 'Oracle (Y=1 Mezzanine)',
      size: 1,
      anchor: { x: 0, y: 1, z: -3 },
      colour: '#10b981',
      spriteAccent: '#6ee7b7',
      monogram: 'OR',
      modelKind: 'sentinel',
      isViewer: true,
    },
    {
      id: 'hex-colossus',
      name: 'Shard Golem (Size 2 Vertex)',
      size: 2,
      anchor: { x: -3, y: 0, z: 2 },
      colour: '#f59e0b',
      spriteAccent: '#fde68a',
      monogram: 'SG',
      modelKind: 'tower',
      isViewer: true,
    },
    {
      id: 'hex-delver',
      name: 'Pit Mystic (Y=-1)',
      size: 1,
      anchor: { x: 0, y: -1, z: 0 },
      colour: '#a855f7',
      spriteAccent: '#d8b4fe',
      monogram: 'PM',
      modelKind: 'pawn-glb',
      isViewer: true,
    },
    {
      id: 'hex-wyrm',
      name: 'Drake (Flying Size 1)',
      size: 1,
      anchor: { x: 0, y: 2, z: -2 },
      colour: '#ef4444',
      spriteAccent: '#fca5a5',
      monogram: 'DR',
      modelKind: 'behemoth',
      isViewer: false,
      flying: true,
    },
  ];

  const lights: LightSpec3D[] = [
    {
      id: 'hex-hearth',
      name: 'Sanctum Torch',
      coord: { x: 2, y: 0, z: 0 },
      offset: [0, 0.72, 0],
      colour: '#ffb347',
      intensity: 1.5,
      radius: 8.0,
    },
    {
      id: 'hex-spire',
      name: 'Mezzanine Beacon',
      coord: { x: 0, y: 1, z: -3 },
      offset: [0, 0.75, 0],
      colour: '#5ce1e6',
      intensity: 1.4,
      radius: 8.5,
    },
    {
      id: 'hex-abyss',
      name: 'Well Glow',
      coord: { x: 0, y: -1, z: 0 },
      offset: [0, 0.65, 0],
      colour: '#c084fc',
      intensity: 1.3,
      radius: 7.0,
    },
  ];

  const parityProbeCells: GridCoord3D[] = [
    { x: 2, y: 0, z: 1 },
    { x: 3, y: 0, z: 0 },
    { x: 1, y: 0, z: 2 },
    { x: -1, y: 0, z: 1 },
    { x: -2, y: 0, z: 0 },
    { x: -3, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 },
    { x: 1, y: 0, z: -3 },
    { x: -2, y: 0, z: 3 },
    { x: 3, y: 0, z: -2 },
    { x: 0, y: 1, z: -3 },
    { x: 2, y: 1, z: -3 },
    { x: -1, y: 1, z: -2 },
    { x: 0, y: -1, z: 0 },
  ];

  return {
    id: 'hex-citadel',
    title: 'Hex-Prism Citadel',
    description:
      'Pointy-top hexagonal prism fortress with hexagonal floors, central pit hole, elevated Y=1/Y=2 mezzanines, 4-slab Hex-Prism DDA, and size 1–2 tokens.',
    gridType: 'hex3d',
    defaultFloor: true,
    boundsMin: { x: -6, y: -1, z: -6 },
    boundsMax: { x: 6, y: 3, z: 6 },
    defaultTarget: { x: 0, y: 0, z: 0 },
    faces,
    tokens,
    lights,
    parityProbeCells,
  };
}

function buildOcclusionGauntletScene(): SandboxSceneDefinition {
  const faces: FacePlacement3D[] = [];

  // Outer perimeter
  addSquareBoxPerimeter(faces, -6, 6, -6, 6, 0, 2, 0);

  // 1) Hermetically sealed vault on the west (-5..-3, -5..-3, y=0) — must stay 100% dark from outside!
  addSquareBoxPerimeter(faces, -5, -3, -5, -3, 0, 0, 1);
  addSquareFloorRect(faces, -5, -3, -5, -3, 1, 1, 1); // roof sealing it vertically too

  // 2) Thin zigzag baffle corridor testing grazing rays and cubemap shadow-bias leaks
  for (let z = -2; z <= 3; z++) {
    if (z !== 0) addFace(faces, -1, 0, z, 'f0', 1, 2);
    if (z !== 2) addFace(faces, 2, 0, z, 'f0', 1, 2);
  }
  for (let x = -1; x <= 4; x++) {
    if (x !== 3) addFace(faces, x, 0, -2, 'f1', 1, 2);
  }

  // 3) Translucent-flag test wall (occupancy=2, reserved future windowed wall)
  // Does not block LoS (passes through), rendered visually as a distinct grate/glass tint
  addFace(faces, 0, 0, 0, 'f1', 2, 3);

  // 4) Overhead floor slab at Y=1 with a single 1x1 skylight hole at (3, 1, 1)
  addSquareFloorRect(faces, 1, 5, -1, 3, 1, 1, 2);
  addFace(faces, 3, 1, 1, 'floor', 0, 2); // explicit skylight hole

  // 5) Floor hole in Y=0 at (0, 0, 4) into pit Y=-1
  addFace(faces, 0, 0, 4, 'floor', 0, 0);
  addSquareFloorRect(faces, -1, 1, 3, 5, -1, 1, 3);
  addSquareBoxPerimeter(faces, -1, 1, 3, 5, -1, -1, 3);

  const tokens: TokenSpec3D[] = [
    {
      id: 'gauntlet-observer',
      name: 'Observer (Center)',
      size: 1,
      anchor: { x: 0, y: 0, z: 1 },
      colour: '#38bdf8',
      spriteAccent: '#bae6fd',
      monogram: 'OB',
      modelKind: 'pawn-glb',
      isViewer: true,
    },
    {
      id: 'gauntlet-upper',
      name: 'Upper Scout (Y=1)',
      size: 1,
      anchor: { x: 3, y: 1, z: 2 },
      colour: '#34d399',
      spriteAccent: '#a7f3d0',
      monogram: 'US',
      modelKind: 'sentinel',
      isViewer: true,
    },
    {
      id: 'gauntlet-sealed',
      name: 'Vault Mimic (Sealed)',
      size: 1,
      anchor: { x: -4, y: 0, z: -4 },
      colour: '#f43f5e',
      spriteAccent: '#fecdd3',
      monogram: 'VM',
      modelKind: 'tower',
      isViewer: false,
    },
  ];

  const lights: LightSpec3D[] = [
    {
      id: 'gauntlet-lamp-1',
      name: 'Baffle Lamp',
      coord: { x: 0, y: 0, z: 1 },
      offset: [0.5, 0.72, 0.5],
      colour: '#ffd166',
      intensity: 1.5,
      radius: 9.0,
    },
    {
      id: 'gauntlet-lamp-2',
      name: 'Skylight Lamp',
      coord: { x: 3, y: 1, z: 1 },
      offset: [0.5, 0.75, 0.5],
      colour: '#60a5fa',
      intensity: 1.4,
      radius: 8.0,
    },
  ];

  const parityProbeCells: GridCoord3D[] = [];
  for (let x = -5; x <= 5; x += 2) {
    for (let z = -5; z <= 5; z += 2) {
      parityProbeCells.push({ x, y: 0, z });
    }
  }
  parityProbeCells.push(
    { x: -4, y: 0, z: -4 },
    { x: 3, y: 1, z: 1 },
    { x: 3, y: 1, z: 2 },
    { x: 4, y: 1, z: 0 },
    { x: 0, y: -1, z: 4 }
  );

  return {
    id: 'occlusion-gauntlet',
    title: 'LoS Occlusion Gauntlet',
    description:
      'Edge-case LoS torture test: hermetically sealed vault, zigzag baffles, skylight hole in Y=1 slab, pit hole in Y=0 floor, and reserved occupancy=2 translucent wall.',
    gridType: 'square3d',
    defaultFloor: true,
    boundsMin: { x: -7, y: -1, z: -7 },
    boundsMax: { x: 7, y: 3, z: 7 },
    defaultTarget: { x: 0, y: 0, z: 1 },
    faces,
    tokens,
    lights,
    parityProbeCells,
  };
}

function buildStressSquareScene(): SandboxSceneDefinition {
  const faces: FacePlacement3D[] = [];
  const half = 24; // 48x48x5 dense multi-level dungeon (~6k+ walls/floors)
  const maxY = 4;

  // Deterministic pseudo-random helper (Mulberry32)
  let seed = 0x51a7c0de;
  const rand = (): number => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Outer perimeter (2 levels tall)
  addSquareBoxPerimeter(faces, -half, half, -half, half, 0, 1, 0);

  // Room grid on Y=0..3 with doorways and elevated walkways
  const roomStep = 6;
  for (let y = 0; y < maxY; y++) {
    const density = y === 0 ? 0.85 : y === 1 ? 0.55 : y === 2 ? 0.35 : 0.2;
    for (let x = -half + roomStep; x < half; x += roomStep) {
      for (let z = -half; z <= half; z++) {
        // Leave regular doorways
        if (Math.abs(z % roomStep) === 3) continue;
        if (rand() < density) {
          addFace(faces, x, y, z, 'f0', 1, (y + 1) % 4);
        }
      }
    }
    for (let z = -half + roomStep; z < half; z += roomStep) {
      for (let x = -half; x <= half; x++) {
        if (Math.abs(x % roomStep) === 3) continue;
        if (rand() < density) {
          addFace(faces, x, y, z, 'f1', 1, (y + 2) % 4);
        }
      }
    }

    // Elevated floor slabs on Y=1..3 (every other quadrant)
    if (y >= 1) {
      for (let rx = -half; rx < half; rx += roomStep) {
        for (let rz = -half; rz < half; rz += roomStep) {
          if (rand() < (y === 1 ? 0.45 : y === 2 ? 0.25 : 0.12)) {
            addSquareFloorRect(
              faces,
              rx + 1,
              Math.min(half, rx + roomStep - 1),
              rz + 1,
              Math.min(half, rz + roomStep - 1),
              y,
              1,
              2
            );
          }
        }
      }
    }
  }

  // Carve a few Y=0 pit holes
  for (let p = -12; p <= 12; p += 12) {
    addSquareFloorRect(faces, p, p + 1, p, p + 1, 0, 0, 0);
  }

  const viewerCoords: readonly [number, number, number][] = [
    [2, 0, 2],
    [-4, 0, -4],
    [9, 0, -3],
    [-9, 0, 8],
    [14, 0, 14],
    [-15, 0, -14],
    [3, 1, -9],
    [-8, 1, 2],
  ];
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'];
  const tokens: TokenSpec3D[] = viewerCoords.map(([x, y, z], idx) => ({
    id: `stress-v-${idx}`,
    name: `Viewer ${idx + 1}`,
    size: idx === 1 ? 2 : 1,
    anchor: { x, y, z },
    colour: palette[idx % palette.length],
    spriteAccent: '#ffffff',
    monogram: `V${idx + 1}`,
    modelKind: idx % 2 === 0 ? 'pawn-glb' : 'sentinel',
    isViewer: true,
  }));

  const lightColours = ['#ffae42', '#42d4ff', '#42f59b', '#ff5c8a', '#c084fc', '#fde047'];
  const lights: LightSpec3D[] = [];
  for (let i = 0; i < 16; i++) {
    const gx = ((i % 4) - 1.5) * 11;
    const gz = (Math.floor(i / 4) - 1.5) * 11;
    lights.push({
      id: `stress-l-${i}`,
      name: `Lamp ${i + 1}`,
      coord: { x: Math.round(gx), y: i % 3 === 0 ? 1 : 0, z: Math.round(gz) },
      offset: [0.5, 0.72, 0.5],
      colour: lightColours[i % lightColours.length],
      intensity: 1.35,
      radius: 10.0,
    });
  }

  const parityProbeCells: GridCoord3D[] = [];
  for (let x = -18; x <= 18; x += 6) {
    for (let z = -18; z <= 18; z += 6) {
      parityProbeCells.push({ x: x + 2, y: 0, z: z + 2 });
    }
  }

  return {
    id: 'stress-square',
    title: 'Stress Square (48×48×5, 8 Viewers, 16 Lights)',
    description:
      'High-density multi-level dungeon stress benchmark with thousands of wall/floor instances, up to 8 simultaneous LoS viewers, and 16 colored lights.',
    gridType: 'square3d',
    defaultFloor: true,
    boundsMin: { x: -half - 1, y: 0, z: -half - 1 },
    boundsMax: { x: half + 1, y: maxY, z: half + 1 },
    defaultTarget: { x: 2, y: 0, z: 2 },
    faces,
    tokens,
    lights,
    parityProbeCells,
  };
}

function buildStressHexScene(): SandboxSceneDefinition {
  const faces: FacePlacement3D[] = [];
  const outerR = 16;

  let seed = 0x7e4d1234;
  const rand = (): number => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let q = -outerR; q <= outerR; q++) {
    for (let r = -outerR; r <= outerR; r++) {
      const dist = hexRadius(q, r);
      if (dist > outerR) continue;

      // Concentric citadel rings with doorways + radial spokes
      if (dist === outerR || dist === 10 || dist === 5) {
        const neighbors: readonly (readonly [number, number, 'f0' | 'f1' | 'f2'])[] = [
          [q + 1, r, 'f0'],
          [q, r + 1, 'f1'],
          [q - 1, r + 1, 'f2'],
        ];
        for (const [nq, nr, ch] of neighbors) {
          if (hexRadius(nq, nr) > dist) {
            if (dist < outerR && Math.abs((q * 3 + r * 5) % 7) === 0) continue;
            addFace(faces, q, 0, r, ch, 1, dist === outerR ? 0 : 1);
            if (dist === outerR && (q + r) % 2 === 0) {
              addFace(faces, q, 1, r, ch, 1, 0);
            }
          }
        }
      } else if (rand() < 0.14) {
        const ch = (['f0', 'f1', 'f2'] as const)[Math.floor(rand() * 3)];
        addFace(faces, q, 0, r, ch, 1, 2);
      }

      // Elevated hex tiers on Y=1 and Y=2
      if (dist >= 6 && dist <= 9 && (q + r) > -4 && rand() < 0.45) {
        addFace(faces, q, 1, r, 'floor', 1, 2);
      }
      if (dist <= 3 && rand() < 0.4) {
        addFace(faces, q, 2, r, 'floor', 1, 2);
      }
    }
  }

  const viewerCoords: readonly [number, number, number][] = [
    [2, 0, 1],
    [-3, 0, 2],
    [7, 0, -4],
    [-8, 0, 5],
    [0, 0, 8],
    [4, 0, -9],
    [-6, 1, -2],
    [6, 1, 2],
  ];
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'];
  const tokens: TokenSpec3D[] = viewerCoords.map(([q, y, r], idx) => ({
    id: `stress-hex-v-${idx}`,
    name: `Hex Viewer ${idx + 1}`,
    size: 1,
    anchor: { x: q, y, z: r },
    colour: palette[idx % palette.length],
    spriteAccent: '#ffffff',
    monogram: `H${idx + 1}`,
    modelKind: idx % 2 === 0 ? 'pawn-glb' : 'sentinel',
    isViewer: true,
  }));

  const lightColours = ['#ffae42', '#42d4ff', '#42f59b', '#ff5c8a'];
  const lights: LightSpec3D[] = [];
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    const rad = i % 2 === 0 ? 7 : 12;
    const q = Math.round(Math.cos(angle) * rad * 0.7);
    const r = Math.round(Math.sin(angle) * rad * 0.7);
    lights.push({
      id: `stress-hex-l-${i}`,
      name: `Hex Lamp ${i + 1}`,
      coord: { x: q, y: i % 3 === 0 ? 1 : 0, z: r },
      offset: [0, 0.72, 0],
      colour: lightColours[i % lightColours.length],
      intensity: 1.35,
      radius: 9.0,
    });
  }

  const parityProbeCells: GridCoord3D[] = [
    { x: 0, y: 0, z: 0 },
    { x: 2, y: 0, z: 1 },
    { x: -3, y: 0, z: 2 },
    { x: 6, y: 0, z: -3 },
    { x: -7, y: 0, z: 4 },
    { x: 0, y: 0, z: 7 },
    { x: 4, y: 0, z: -8 },
    { x: 8, y: 0, z: 2 },
    { x: -9, y: 0, z: -2 },
    { x: 3, y: 0, z: 6 },
    { x: -4, y: 0, z: -5 },
    { x: 11, y: 0, z: -6 },
  ];

  return {
    id: 'stress-hex',
    title: 'Stress Hex Fortress (R=16, 8 Viewers, 12 Lights)',
    description:
      'Large hexagonal-prism fortress stressing 4-slab Hex-Prism DDA, multi-tier hex floors, 8 viewers, and 12 placed lights.',
    gridType: 'hex3d',
    defaultFloor: true,
    boundsMin: { x: -outerR - 1, y: 0, z: -outerR - 1 },
    boundsMax: { x: outerR + 1, y: 3, z: outerR + 1 },
    defaultTarget: { x: 0, y: 0, z: 0 },
    faces,
    tokens,
    lights,
    parityProbeCells,
  };
}

const SCENE_BUILDERS: Record<ScenePresetId, () => SandboxSceneDefinition> = {
  'square-rooms': buildSquareRoomsScene,
  'hex-citadel': buildHexCitadelScene,
  'occlusion-gauntlet': buildOcclusionGauntletScene,
  'stress-square': buildStressSquareScene,
  'stress-hex': buildStressHexScene,
};

export const SCENE_PRESET_IDS: readonly ScenePresetId[] = [
  'square-rooms',
  'hex-citadel',
  'occlusion-gauntlet',
  'stress-square',
  'stress-hex',
];

export function buildSandboxScene(id: ScenePresetId): SandboxSceneDefinition {
  return SCENE_BUILDERS[id]();
}
