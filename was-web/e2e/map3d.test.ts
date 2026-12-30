import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';

import * as Api from './apiFixture';
import * as Util from './util';

const DB_URL =
  process.env.DATABASE_URL ?? 'postgresql://was:wasdev@localhost:5432/wallandshadow';

const DISPLAY_SETTINGS_KEY = 'wallandshadow.displaySettings3d';
const FLOOR_TOP_Y_OFFSET = 0.04;
const DEG2RAD = Math.PI / 180;

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface StoredChange3D {
  kind: string;
  feature?: {
    id?: string;
    text?: string;
    characterId?: string;
    kind?: string;
    colour?: number;
    visibleToPlayers?: boolean;
    position?: { x: number; y: number; z: number; face?: string };
    anchor?: { kind: string; x: number; y: number; z: number; v?: number };
    players?: string[];
  };
  position?: { x: number; y: number; z: number; face?: string };
  tokenId?: string;
  oldAnchor?: { kind: string; x: number; y: number; z: number; v?: number };
  newAnchor?: { kind: string; x: number; y: number; z: number; v?: number };
}

interface DbMapChangeRow {
  is_base: boolean;
  changes: { v?: number; chs?: StoredChange3D[] };
}

/**
 * Reads all persisted 3D map change entries for `mapId` directly from PostgreSQL
 * so tests can assert exact multi-level geometry/token/note persistence alongside UI state.
 */
async function readAllChanges3D(mapId: string): Promise<StoredChange3D[]> {
  const pool = new pg.Pool({ connectionString: DB_URL });
  try {
    const res = await pool.query<DbMapChangeRow>(
      'SELECT is_base, changes FROM map_changes WHERE map_id = $1 ORDER BY is_base DESC, seq ASC',
      [mapId]
    );
    const out: StoredChange3D[] = [];
    for (const row of res.rows) {
      if (Array.isArray(row.changes?.chs)) {
        out.push(...row.changes.chs);
      }
    }
    return out;
  } finally {
    await pool.end();
  }
}

/**
 * Mirrors CameraController3D's default `diablo-persp` projection (`fov=32`, `pitch=50°`,
 * `yaw=35°`, `zoom=16`, `target=(0.5, activeY + 0.5, 0.5)`) to project a world point
 * onto CSS viewport coordinates inside `#drawing3dDiv`.
 */
async function projectWorldToScreen(
  page: Page,
  world: Vec3,
  activeY = 0,
  cameraTarget?: Vec3
): Promise<{ x: number; y: number }> {
  const rect = await page.locator('#drawing3dDiv').boundingBox();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    throw new Error('#drawing3dDiv has no visible bounding box');
  }

  const fovDeg = 32;
  const pitchRad = 50 * DEG2RAD;
  const yawRad = 35 * DEG2RAD;
  const dist = 16;

  const target: Vec3 = cameraTarget ?? { x: 0.5, y: activeY + 0.5, z: 0.5 };
  const horiz = Math.cos(pitchRad);
  const camPos: Vec3 = {
    x: target.x + Math.sin(yawRad) * horiz * dist,
    y: target.y + Math.sin(pitchRad) * dist,
    z: target.z + Math.cos(yawRad) * horiz * dist,
  };

  const fx = target.x - camPos.x;
  const fy = target.y - camPos.y;
  const fz = target.z - camPos.z;
  const fLen = Math.hypot(fx, fy, fz);
  const fwd: Vec3 = { x: fx / fLen, y: fy / fLen, z: fz / fLen };

  // right = normalize(cross(fwd, worldUp(0, 1, 0))) = (-fwd.z, 0, fwd.x)
  const rLen = Math.hypot(-fwd.z, fwd.x);
  const right: Vec3 = { x: -fwd.z / rLen, y: 0, z: fwd.x / rLen };

  // camUp = cross(right, fwd)
  const camUp: Vec3 = {
    x: right.y * fwd.z - right.z * fwd.y,
    y: right.z * fwd.x - right.x * fwd.z,
    z: right.x * fwd.y - right.y * fwd.x,
  };

  const vx = world.x - camPos.x;
  const vy = world.y - camPos.y;
  const vz = world.z - camPos.z;

  const camX = vx * right.x + vy * right.y + vz * right.z;
  const camY = vx * camUp.x + vy * camUp.y + vz * camUp.z;
  const camZ = vx * fwd.x + vy * fwd.y + vz * fwd.z;

  const tanHalfFov = Math.tan((fovDeg * 0.5) * DEG2RAD);
  const aspect = rect.width / rect.height;
  const ndcX = camX / (camZ * tanHalfFov * aspect);
  const ndcY = camY / (camZ * tanHalfFov);

  return {
    x: rect.x + (ndcX * 0.5 + 0.5) * rect.width,
    y: rect.y + (-ndcY * 0.5 + 0.5) * rect.height,
  };
}

/**
 * Waits until the lazy Map3D renderer mounts its canvas inside `#drawing3dDiv`
 * and finishes initializing (throbber gone).
 */
async function waitForMap3DReady(page: Page): Promise<void> {
  await expect(page.locator('#drawing3dDiv canvas')).toBeVisible({ timeout: 45000 });
  await expect(page.locator('.Map-controls')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('button[aria-label*="display settings"]')).toBeVisible({ timeout: 15000 });
  // Allow one animation frame for initial scene materialization and overlay projection.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

async function waitForModalClosed(page: Page): Promise<void> {
  await expect(page.locator('.modal')).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator('.modal-backdrop')).toHaveCount(0, { timeout: 10000 });
}

function tokenOverlay(page: Page, label: string) {
  return page.locator('.Map3D-token-overlay', {
    has: page.locator('.Map3D-token-overlay-monogram', { hasText: new RegExp(`^${label}$`) }),
  });
}

async function tokenOverlayCenter(page: Page, label: string): Promise<{ x: number; y: number }> {
  const box = await tokenOverlay(page, label).boundingBox();
  if (!box) {
    throw new Error(`Token overlay "${label}" has no bounding box`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function fetchMapDetails(
  apiBaseToken: string,
  adventureId: string,
  mapId: string
): Promise<{ ty: string; options3d?: { defaultFloor?: boolean } }> {
  const res = await fetch(`http://localhost:5000/api/adventures/${adventureId}/maps/${mapId}`, {
    headers: { Authorization: `Bearer ${apiBaseToken}` },
  });
  if (!res.ok) {
    throw new Error(`GET map ${mapId} failed (${res.status}): ${await res.text()}`);
  }
  return res.json() as Promise<{ ty: string; options3d?: { defaultFloor?: boolean } }>;
}

async function loginForToken(email: string, password: string): Promise<string> {
  const res = await fetch('http://localhost:5000/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Login failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

function trackUnexpectedErrors(page: Page): {
  assertClean: () => void;
} {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });
  return {
    assertClean: () => {
      expect(pageErrors, `Unexpected uncaught page errors: ${pageErrors.join('\n')}`).toEqual([]);
    },
  };
}

test.describe('3D Maps vertical slice E2E (#444-#450)', () => {
  test.beforeEach(async ({}, testInfo) => {
    const browserName = Util.getBrowserNameFromProject(testInfo.project.name);
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);
    test.skip(
      browserName !== 'chromium' || Util.isPhone(deviceName),
      '3D maps require desktop Chromium'
    );
  });

  test('create 3D Square & 3D Hex maps, persist display settings, paint multi-level geometry, sync live, and enforce semantic LoS', async ({
    browser,
    page,
  }, testInfo) => {
    // Allow extra headroom when two live 3D maps run simultaneously under SwiftShader WebGL2
    // (previously ~4.6m against a 5.0m ceiling, easily crossing 300s under minor CPU jitter).
    test.setTimeout(420_000);
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);
    const gmErrors = trackUnexpectedErrors(page);

    // ── 1. Create adventure, character, 3D Square (defaultFloor: true), and 3D Hex (defaultFloor: false) ──

    // Sign up as GM and create an adventure.
    await page.goto('/');
    await expect(page.locator('.App-login-text').first()).toBeVisible();
    const gmUser = await Util.signUp(page, deviceName, 'GM3D');
    await Util.createNewAdventure(page, '3D Vertical Slice', 'Testing 3D maps end-to-end');
    await expect(page).toHaveURL(/\/adventure\//);
    const adventureId = page.url().split('/adventure/')[1].split('/')[0];

    // Create a GM-owned character so we can place a character token on the 3D map.
    await page.click('text="New character"');
    await expect(page.locator('#characterName')).toBeVisible();
    await page.fill('#characterName', 'Hero');
    await page.fill('#characterLabel', 'HRO');
    await page.click('.modal button >> text="Save"');
    await expect(page.locator('.list-group-item >> text="Hero"')).toBeVisible();

    // Create a 3D Square map with Default floor at Y=0 enabled (checked by default).
    await page.locator('text="New map"').click();
    await page.fill('#mapNameInput', 'Dungeon 3D');
    await page.fill('#mapDescriptionInput', 'Square 3D test map');
    await page.selectOption('select#mapType', 'square3d');
    await expect(page.locator('#mapDefaultFloor')).toBeVisible();
    await expect(page.locator('#mapDefaultFloor')).toBeChecked();
    await Promise.all([
      page.waitForURL('**/map/**', { timeout: 15000 }),
      page.click('text="Save map"'),
    ]);
    const squareMapId = page.url().split('/map/')[1].split('/')[0];
    await waitForMap3DReady(page);

    // Return to adventure page and create a 3D Hex map with Default floor at Y=0 disabled.
    await page.locator('[aria-label="Link to this adventure"]').click();
    await expect(page.locator('.card-text >> text="Testing 3D maps end-to-end"')).toBeVisible();
    await page.locator('text="New map"').click();
    await page.fill('#mapNameInput', 'Citadel Hex');
    await page.fill('#mapDescriptionInput', 'Hex 3D test map');
    await page.selectOption('select#mapType', 'hex3d');
    await expect(page.locator('#mapDefaultFloor')).toBeChecked();
    await page.uncheck('#mapDefaultFloor');
    await expect(page.locator('#mapDefaultFloor')).not.toBeChecked();
    await Promise.all([
      page.waitForURL('**/map/**', { timeout: 15000 }),
      page.click('text="Save map"'),
    ]);
    const hexMapId = page.url().split('/map/')[1].split('/')[0];
    await waitForMap3DReady(page);

    // Return to adventure page and verify card labels show "3D Square map" / "3D Hex map".
    await page.locator('[aria-label="Link to this adventure"]').click();
    await expect(page.locator('.card-subtitle', { hasText: '3D Square map' })).toBeVisible();
    await expect(page.locator('.card-subtitle', { hasText: '3D Hex map' })).toBeVisible();

    // Verify defaultFloor options persisted accurately on the server.
    const gmToken = await loginForToken(gmUser.email, gmUser.password);
    const squareMeta = await fetchMapDetails(gmToken, adventureId, squareMapId);
    const hexMeta = await fetchMapDetails(gmToken, adventureId, hexMapId);
    expect(squareMeta.ty).toBe('square3d');
    expect(squareMeta.options3d?.defaultFloor).toBe(true);
    expect(hexMeta.ty).toBe('hex3d');
    expect(hexMeta.options3d?.defaultFloor).toBe(false);

    // ── 2. Cogwheel modal (owner tabs, read-only defaultFloor, FSR 1 default, localStorage persistence) ──

    // Open the 3D Square map card.
    const squareCard = page.locator('.card', { hasText: 'Dungeon 3D' });
    await squareCard.locator('a:has-text("Open map")').click();
    await expect(page).toHaveURL(new RegExp(`/map/${squareMapId}`));
    await waitForMap3DReady(page);

    // Open the cogwheel modal and verify both tabs exist and defaultFloor is read-only.
    await page.click('button[aria-label="Open map and 3D display settings"]');
    await expect(page.getByRole('tab', { name: 'Map settings' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '3D Display' })).toBeVisible();
    await expect(page.locator('#map3dDefaultFloor')).toBeChecked();
    await expect(page.locator('#map3dDefaultFloor')).toBeDisabled();

    // Switch to 3D Display tab and verify FSR 1 is selected by default.
    await page.getByRole('tab', { name: '3D Display' }).click();
    await expect(page.locator('#map3dRenderScale')).toHaveValue('100');
    await expect(page.locator('#map3dUpscaler')).toHaveValue('fsr1');

    // Change Render Scale to 75% and Upscaler to Bilinear and verify localStorage updates.
    await page.selectOption('#map3dRenderScale', '75');
    await page.selectOption('#map3dUpscaler', 'bilinear');
    const savedBeforeReload = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
      DISPLAY_SETTINGS_KEY
    );
    expect(savedBeforeReload).toMatchObject({ renderScale: '75', upscaler: 'bilinear' });

    // Reload the map page and confirm 3D display settings persisted via localStorage.
    await page.locator('.modal button:has-text("Close")').click();
    await waitForModalClosed(page);
    await page.reload();
    await waitForMap3DReady(page);
    await page.click('button[aria-label="Open map and 3D display settings"]');
    await page.getByRole('tab', { name: '3D Display' }).click();
    await expect(page.locator('#map3dRenderScale')).toHaveValue('75');
    await expect(page.locator('#map3dUpscaler')).toHaveValue('bilinear');
    const savedAfterReload = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
      DISPLAY_SETTINGS_KEY
    );
    expect(savedAfterReload).toMatchObject({ renderScale: '75', upscaler: 'bilinear' });
    await page.locator('.modal button:has-text("Close")').click();
    await waitForModalClosed(page);

    // ── 3. Paint multi-level geometry, note, regular tokens, and character token ──

    // Enter wall paint mode and bump wall height to 2 so cell (2, 0, 0) becomes a sealed 2-tall vault.
    await page.locator('label[for="map3d-mode-wall"]').click();
    await page.click('button[aria-label="Increase wall height"]');
    await expect(page.locator('.Map3D-stepper-readout', { hasText: 'H: 2' })).toBeVisible();

    const vaultWallPoints: Vec3[] = [
      { x: 2.08, y: 0, z: 0.5 }, // (2, 0..1, 0) f0 (-X)
      { x: 2.92, y: 0, z: 0.5 }, // (3, 0..1, 0) f0 (+X)
      { x: 2.5, y: 0, z: 0.08 }, // (2, 0..1, 0) f1 (-Z)
      { x: 2.5, y: 0, z: 0.92 }, // (2, 0..1, 1) f1 (+Z)
    ];
    for (const pt of vaultWallPoints) {
      const screen = await projectWorldToScreen(page, pt, 0);
      await page.mouse.click(screen.x, screen.y);
    }

    // Step active Y-plane up to Y=1 via PageUp and verify toolbar readout updates.
    await page.keyboard.press('PageUp');
    await expect(page.locator('.Map3D-stepper-readout', { hasText: 'Y=1' })).toBeVisible();

    // Step down via toolbar '-' and back up via toolbar '+' to verify toolbar Y controls.
    await page.click('button[aria-label="Step Y-plane down"]');
    await expect(page.locator('.Map3D-stepper-readout', { hasText: 'Y=0' })).toBeVisible();
    await page.click('button[aria-label="Step Y-plane up"]');
    await expect(page.locator('.Map3D-stepper-readout', { hasText: 'Y=1' })).toBeVisible();

    // Paint a Y=1 balcony floor at cell (-1, 1, 0), directly visible from (0, 0, 0).
    await page.locator('label[for="map3d-mode-floor"]').click();
    const balconyPaintPt = await projectWorldToScreen(page, { x: -0.5, y: 1, z: 0.5 }, 1);
    await page.mouse.click(balconyPaintPt.x, balconyPaintPt.y);

    // Step back down to Y=0 via PageDown and punch a Y=0 floor hole at cell (0, 0, 2).
    await page.keyboard.press('PageDown');
    await expect(page.locator('.Map3D-stepper-readout', { hasText: 'Y=0' })).toBeVisible();
    await page.locator('label[for="map3dColourSelect-neg"]').click();
    const holePt = await projectWorldToScreen(page, { x: 0.5, y: 0, z: 2.5 }, 0);
    await page.mouse.click(holePt.x, holePt.y);

    // Restore positive colour 0 for subsequent notes/tokens.
    await page.locator('label[for="map3dColourSelect-0"]').click();

    // Add a GM-only cell note at (0, 0, -1) inside the future player's LoS cone.
    await page.locator('label[for="map3d-mode-notes"]').click();
    const notePt = await projectWorldToScreen(page, { x: 0.5, y: 0, z: -0.5 }, 0);
    await page.mouse.click(notePt.x, notePt.y);
    await expect(page.locator('#noteText')).toBeVisible();
    await page.fill('#noteText', 'GM Secret');
    await page.locator('.modal button:has-text("Save")').click();
    await waitForModalClosed(page);
    await expect(page.locator('.popover-body', { hasText: 'GM Secret' })).toBeVisible({ timeout: 10000 });

    // Place a regular unassigned enemy token ("FOE") inside the sealed height-2 vault (2, 0, 0).
    await page.locator('label[for="map3d-mode-token"]').click();
    const foePt = await projectWorldToScreen(page, { x: 2.5, y: FLOOR_TOP_Y_OFFSET, z: 0.5 }, 0);
    await page.mouse.click(foePt.x, foePt.y);
    await expect(page.locator('#tokenLabel')).toBeVisible();
    await page.fill('#tokenLabel', 'FOE');
    await page.locator('.modal button:has-text("Save")').click();
    await waitForModalClosed(page);
    await expect(tokenOverlay(page, 'FOE')).toBeVisible({ timeout: 10000 });

    // Place a regular unassigned player token ("PLR") at (0, 0, 0).
    // Closing the previous token modal resets edit mode back to Select (matching 2D MapUi).
    await page.locator('label[for="map3d-mode-token"]').click();
    const plrPt = await projectWorldToScreen(page, { x: 0.5, y: FLOOR_TOP_Y_OFFSET, z: 0.5 }, 0);
    await page.mouse.click(plrPt.x, plrPt.y);
    await expect(page.locator('#tokenLabel')).toBeVisible();
    await page.fill('#tokenLabel', 'PLR');
    await page.locator('.modal button:has-text("Save")').click();
    await waitForModalClosed(page);
    await expect(tokenOverlay(page, 'PLR')).toBeVisible({ timeout: 10000 });

    // Place a character token ("HRO") at (-1, 0, -1), visible from (0, 0, 0).
    await page.locator('label[for="map3d-mode-characterToken"]').click();
    const hroPt = await projectWorldToScreen(page, { x: -0.5, y: FLOOR_TOP_Y_OFFSET, z: -0.5 }, 0);
    await page.mouse.click(hroPt.x, hroPt.y);
    await expect(page.locator('.modal-title', { hasText: 'Character token' })).toBeVisible();
    await page.locator('.modal .list-group-item', { hasText: 'Hero' }).click();
    await page.locator('.modal button:has-text("Save")').click();
    await waitForModalClosed(page);
    await expect(tokenOverlay(page, 'HRO')).toBeVisible({ timeout: 10000 });

    // Wait for all GM edits to persist in PostgreSQL before verifying DB state.
    await expect
      .poll(async () => {
        const chs = await readAllChanges3D(squareMapId);
        const wallY1Count = chs.filter(
          (c) =>
            c.kind === 'faceAdd' &&
            c.feature?.kind === 'solid' &&
            c.feature.position?.face !== 'floor' &&
            c.feature.position?.y === 1
        ).length;
        const hasBalcony = chs.some(
          (c) =>
            c.kind === 'faceAdd' &&
            c.feature?.kind === 'solid' &&
            c.feature.position?.face === 'floor' &&
            c.feature.position?.x === -1 &&
            c.feature.position?.y === 1 &&
            c.feature.position?.z === 0
        );
        const hasFloorHole = chs.some(
          (c) =>
            c.kind === 'faceAdd' &&
            c.feature?.kind === 'absent' &&
            c.feature.position?.face === 'floor' &&
            c.feature.position?.x === 0 &&
            c.feature.position?.y === 0 &&
            c.feature.position?.z === 2
        );
        const hasGmNote = chs.some(
          (c) =>
            c.kind === 'noteAdd' &&
            c.feature?.text === 'GM Secret' &&
            c.feature.visibleToPlayers === false
        );
        const hasFoe = chs.some((c) => c.kind === 'tokenAdd' && c.feature?.text === 'FOE');
        const hasPlr = chs.some((c) => c.kind === 'tokenAdd' && c.feature?.text === 'PLR');
        const hasHeroChar = chs.some(
          (c) => c.kind === 'tokenAdd' && (c.feature?.characterId?.length ?? 0) > 0
        );
        return {
          wallY1Count,
          hasBalcony,
          hasFloorHole,
          hasGmNote,
          hasFoe,
          hasPlr,
          hasHeroChar,
        };
      }, { timeout: 15000 })
      .toMatchObject({
        wallY1Count: 4,
        hasBalcony: true,
        hasFloorHole: true,
        hasGmNote: true,
        hasFoe: true,
        hasPlr: true,
        hasHeroChar: true,
      });

    // ── 4. Invite player, verify unassigned state, assign PLR, verify live sync & semantic LoS ──

    const gmApi = await Api.loginApiUser(gmUser.email, gmUser.password);
    const playerUser = await Api.createApiUser('Player3D');
    await Api.inviteAndJoin(gmApi, playerUser.api, adventureId);

    const { page2: playerPage, context2: playerContext } = await Util.setupSecondUser(
      browser,
      {
        displayName: playerUser.displayName,
        email: playerUser.email,
        number: 0,
        password: playerUser.password,
      },
      deviceName
    );
    const playerErrors = trackUnexpectedErrors(playerPage);

    try {
      // Open the 3D map as the unassigned player.
      await playerPage.goto(`/adventure/${adventureId}/map/${squareMapId}`);
      await waitForMap3DReady(playerPage);

      // Verify "No tokens available" toast appears before any token is assigned.
      await expect(
        playerPage.locator('.toast-header', { hasText: 'No tokens available' })
      ).toBeVisible({ timeout: 15000 });

      // Verify cogwheel opens directly to 3D Display with no Map settings tab.
      await playerPage.click('button[aria-label="Open 3D display settings"]');
      await expect(playerPage.getByRole('tab', { name: 'Map settings' })).toHaveCount(0);
      await expect(playerPage.locator('#map3dRenderScale')).toBeVisible();
      await expect(playerPage.locator('#map3dUpscaler')).toBeVisible();
      await playerPage.locator('.modal button:has-text("Close")').click();
      await waitForModalClosed(playerPage);

      // Verify enemy token, unassigned tokens, and GM-only note are NOT rendered.
      await expect(tokenOverlay(playerPage, 'FOE')).toHaveCount(0);
      await expect(tokenOverlay(playerPage, 'PLR')).toHaveCount(0);
      await expect(tokenOverlay(playerPage, 'HRO')).toHaveCount(0);
      await expect(playerPage.locator('.popover-body', { hasText: 'GM Secret' })).toHaveCount(0);

      // Switch GM back to select mode, right-click PLR at (0, 0, 0), and assign it to the player.
      await page.locator('label[for="map3d-mode-select"]').click();
      await page.mouse.click(plrPt.x, plrPt.y, { button: 'right' });
      await expect(page.locator('.list-group-item', { hasText: 'Edit token PLR' })).toBeVisible();
      await page.locator('.list-group-item', { hasText: 'Edit token PLR' }).click();
      await expect(page.locator('#tokenPlayerSelect')).toBeVisible();
      await page.selectOption('#tokenPlayerSelect', playerUser.uid);
      await page.locator('.modal button:has-text("Save")').click();
      await waitForModalClosed(page);

      // Player receives live sync: toast clears, PLR and visible HRO appear, while FOE & GM note remain culled.
      await expect(
        playerPage.locator('.toast-header', { hasText: 'No tokens available' })
      ).toHaveCount(0, { timeout: 15000 });
      await expect(tokenOverlay(playerPage, 'PLR')).toBeVisible({ timeout: 15000 });
      await expect(tokenOverlay(playerPage, 'HRO')).toBeVisible({ timeout: 15000 });
      await expect(tokenOverlay(playerPage, 'FOE')).toHaveCount(0);
      await expect(playerPage.locator('.popover-body', { hasText: 'GM Secret' })).toHaveCount(0);

      // Attempt to drag PLR into the darkened sealed vault cell (2, 0, 0) — move must be rejected.
      const playerPlrPt = await tokenOverlayCenter(playerPage, 'PLR');
      const playerVaultPt = await projectWorldToScreen(playerPage, { x: 2.5, y: FLOOR_TOP_Y_OFFSET, z: 0.5 }, 0);
      await playerPage.mouse.move(playerPlrPt.x, playerPlrPt.y);
      await playerPage.mouse.down();
      await playerPage.mouse.move(playerVaultPt.x, playerVaultPt.y, { steps: 6 });
      await playerPage.mouse.up();

      // Wait briefly for any erroneous WebSocket frame, then verify no tokenMove happened.
      await playerPage.waitForTimeout(500);
      const afterRejectedMove = await readAllChanges3D(squareMapId);
      expect(afterRejectedMove.filter((c) => c.kind === 'tokenMove')).toHaveLength(0);

      // Drag PLR to visible Y=0 cell (0, 0, 1) and confirm it persists and syncs back to GM.
      const playerPlrPtAfterReject = await tokenOverlayCenter(playerPage, 'PLR');
      const playerVisiblePt = await projectWorldToScreen(playerPage, { x: 0.5, y: FLOOR_TOP_Y_OFFSET, z: 1.5 }, 0);
      await playerPage.mouse.move(playerPlrPtAfterReject.x, playerPlrPtAfterReject.y);
      await playerPage.mouse.down();
      await playerPage.mouse.move(playerVisiblePt.x, playerVisiblePt.y, { steps: 6 });
      await playerPage.mouse.up();

      await expect
        .poll(async () => {
          const chs = await readAllChanges3D(squareMapId);
          return chs.some(
            (c) =>
              c.kind === 'tokenMove' &&
              c.newAnchor?.x === 0 &&
              c.newAnchor?.y === 0 &&
              c.newAnchor?.z === 1
          );
        }, { timeout: 15000 })
        .toBe(true);

      // Verify GM sees PLR repositioned near (0, 0, 1) via live sync.
      const gmExpectedVisiblePt = await projectWorldToScreen(page, { x: 0.5, y: 0.54, z: 1.5 }, 0);
      await expect
        .poll(async () => {
          const box = await tokenOverlay(page, 'PLR').boundingBox();
          if (!box) return Infinity;
          return Math.hypot(
            box.x + box.width / 2 - gmExpectedVisiblePt.x,
            box.y + box.height / 2 - gmExpectedVisiblePt.y
          );
        }, { timeout: 15000 })
        .toBeLessThan(40);

      // Drag PLR onto the visible Y=1 balcony at (-1, 1, 0) and confirm it syncs back to GM.
      // Note: dropping PLR onto (0, 0, 1) automatically re-centered playerPage's camera target
      // to (0.5, 0.5, 1.5), so project the balcony from that centered target.
      const playerPlrAtVisible = await tokenOverlayCenter(playerPage, 'PLR');
      const playerBalconyPt = await projectWorldToScreen(
        playerPage,
        { x: -0.5, y: 1 + FLOOR_TOP_Y_OFFSET, z: 0.5 },
        0,
        { x: 0.5, y: 0.5, z: 1.5 }
      );
      await playerPage.mouse.move(playerPlrAtVisible.x, playerPlrAtVisible.y);
      await playerPage.mouse.down();
      await playerPage.mouse.move(playerBalconyPt.x, playerBalconyPt.y, { steps: 6 });
      await playerPage.mouse.up();

      await expect
        .poll(async () => {
          const chs = await readAllChanges3D(squareMapId);
          return chs.some(
            (c) =>
              c.kind === 'tokenMove' &&
              c.newAnchor?.x === -1 &&
              c.newAnchor?.y === 1 &&
              c.newAnchor?.z === 0
          );
        }, { timeout: 15000 })
        .toBe(true);

      // Dropping PLR onto the Y=1 balcony also updates playerPage's active Y plane to Y=1.
      await expect(playerPage.locator('button.Map3D-stepper-readout', { hasText: 'Y=1' })).toBeVisible({
        timeout: 10000,
      });

      // Verify GM sees PLR moved up onto the Y=1 balcony.
      const gmExpectedBalconyPt = await projectWorldToScreen(page, { x: -0.5, y: 1.54, z: 0.5 }, 0);
      await expect
        .poll(async () => {
          const box = await tokenOverlay(page, 'PLR').boundingBox();
          if (!box) return Infinity;
          return Math.hypot(
            box.x + box.width / 2 - gmExpectedBalconyPt.x,
            box.y + box.height / 2 - gmExpectedBalconyPt.y
          );
        }, { timeout: 15000 })
        .toBeLessThan(40);

      playerErrors.assertClean();
    } finally {
      await playerPage.close();
      await playerContext.close();
    }

    gmErrors.assertClean();
  });

  test('capability gate renders Unsupported3DBrowser cleanly when WebGPU and WebGL2 are unavailable', async ({
    browser,
  }, testInfo) => {
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);

    // Create a user, adventure, and 3D Square map via API so we can test the gate directly.
    const apiUser = await Api.createApiUser('NoGpu3D');
    const adventureId = await Api.setupAdventure(apiUser.api, 'Gate Test', 'Testing no-GPU gate');
    const mapId = await Api.setupMap(apiUser.api, adventureId, 'Gate Map', 'No GPU', 'square3d');

    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = trackUnexpectedErrors(page);

    try {
      // Remove navigator.gpu and disable webgl2 before app scripts execute.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'gpu', {
          value: undefined,
          configurable: true,
        });
        const origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (
          this: HTMLCanvasElement,
          contextId: string,
          options?: unknown
        ) {
          if (contextId === 'webgl2') {
            return null;
          }
          return origGetContext.call(this, contextId as '2d', options as CanvasRenderingContext2DSettings);
        } as typeof HTMLCanvasElement.prototype.getContext;
      });

      // Sign in and open the 3D map.
      await page.goto('/');
      await expect(page.locator('.App-login-text').first()).toBeVisible();
      await Util.signIn(
        page,
        {
          displayName: apiUser.displayName,
          email: apiUser.email,
          number: 0,
          password: apiUser.password,
        },
        deviceName
      );
      await page.goto(`/adventure/${adventureId}/map/${mapId}`);

      // Verify Unsupported3DBrowser card renders cleanly with no canvas and zero page errors.
      await expect(page.locator('.card-header', { hasText: '3D graphics unavailable' })).toBeVisible({
        timeout: 15000,
      });
      await expect(
        page.locator('text=No compatible WebGPU or WebGL2 graphics backend was detected.')
      ).toBeVisible();
      await expect(page.locator('#drawing3dDiv canvas')).toHaveCount(0);
      await expect(page.locator('a:has-text("Back to adventure")')).toBeVisible();
      errors.assertClean();
    } finally {
      await page.close();
      await context.close();
    }
  });
});
