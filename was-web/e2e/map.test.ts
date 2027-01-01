import * as fs from 'fs/promises';

import { test, expect } from '@playwright/test';

import * as Util from './util';
import * as Api from './apiFixture';

const E2E_BASE_URL = 'http://localhost:5000';

// Adds a single wall edge change to a 2D map via the server API helper endpoint.
async function addWallViaApi(
  email: string,
  password: string,
  adventureId: string,
  mapId: string,
): Promise<{ token: string }> {
  const loginRes = await fetch(`${E2E_BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!loginRes.ok) {
    throw new Error(`Login failed (${loginRes.status}): ${await loginRes.text()}`);
  }
  const { token } = (await loginRes.json()) as { token: string };

  const changeRes = await fetch(
    `${E2E_BASE_URL}/api/adventures/${adventureId}/maps/${mapId}/changes`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chs: [
          {
            ty: 1, // ChangeType.Add
            cat: 3, // ChangeCategory.Wall
            feature: {
              position: { x: 0, y: 0, edge: 0 },
              colour: 0,
            },
          },
        ],
      }),
    },
  );
  if (!changeRes.ok) {
    throw new Error(`Adding wall failed (${changeRes.status}): ${await changeRes.text()}`);
  }
  return { token };
}

test.describe('Map CRUD tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.App-login-text').first()).toBeVisible();
  });

  // Map editing from the map page requires WebGL because the MapContextProvider
  // only populates the map data after the state machine (which needs WebGL) is
  // created. Without a GPU, the map editor modal opens with empty fields.
  // This test is skipped until the map context is refactored to separate map
  // metadata fetching from the rendering pipeline.
  test.skip('edit map name and description from map page', async () => {
    // Placeholder — see comment above
  });

  test('delete map from adventure page', async ({ page }, testInfo) => {
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);

    // Sign up and create an adventure with a map
    await Util.signUp(page, deviceName);
    await Util.createNewAdventure(page, 'Map delete test', 'Testing map deletion');
    await expect(page).toHaveURL(/\/adventure\//);

    // Create a map, then navigate back to the adventure page
    await Util.createNewMap(page, 'Sacrificial map', 'Will be deleted', 'square');
    await Util.handleWebGLOrError(page);
    await Util.navigateHome(page, deviceName);

    // Open the adventure
    if (Util.isPhone(deviceName)) {
      const toggle = page.locator('text="Map delete test"');
      await toggle.click();
    }
    await page.click('text="Open adventure"');
    await expect(page.locator('.card-text >> text="Testing map deletion"')).toBeVisible();

    // Click the delete button on the map card (expand accordion on phones)
    if (Util.isPhone(deviceName)) {
      const mapToggle = page.locator('text="Sacrificial map"');
      await mapToggle.click();
    }

    // Use dispatchEvent to avoid version badge interception on small viewports
    const deleteMapBtn = Util.deleteButton(page);
    await deleteMapBtn.dispatchEvent('click');

    // Confirm deletion and verify the map disappears
    await expect(page.locator('text="Do you really want to delete Sacrificial map?"')).toBeVisible();
    await page.click('text="Yes, delete map!"');
    await expect(page.locator('text="Sacrificial map"')).not.toBeVisible({ timeout: 5000 });
  });

  test('delete map - second user sees deletion', async ({ browser, page }, testInfo) => {
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);

    // User 1 signs up and creates an adventure
    const user1 = await Util.signUp(page, deviceName, 'Owner');
    await Util.createNewAdventure(page, 'Shared map test', 'Testing shared map deletion');
    await expect(page).toHaveURL(/\/adventure\//);
    const adventureId = page.url().split('/adventure/')[1];

    // Create map via API for speed (don't need to navigate to map page)
    const user1Api = await Api.loginApiUser(user1.email, user1.password);
    await Api.setupMap(user1Api, adventureId, 'Shared map', 'Will vanish', 'hex');

    // Refresh to pick up the new map
    await page.reload();
    await expect(page.locator('.card-title >> text="Shared map test"')).toBeVisible();

    // Invite user 2 via the API
    const user2 = await Api.createApiUser('Guest');
    await Api.inviteAndJoin(user1Api, user2.api, adventureId);

    // User 2 signs in and navigates to the adventure
    const { page2, context2 } = await Util.setupSecondUser(browser, {
      displayName: user2.displayName, email: user2.email, number: 0, password: user2.password,
    }, deviceName);
    try {
      await page2.goto(`/adventure/${adventureId}`);
      await expect(page2.locator('.card-title >> text="Shared map test"')).toBeVisible({ timeout: 5000 });

      // User 2 should see the map
      if (Util.isPhone(deviceName)) {
        await expect(page2.locator('text="Shared map"')).toBeVisible({ timeout: 5000 });
      } else {
        await expect(page2.locator('.card-title >> text="Shared map"')).toBeVisible({ timeout: 5000 });
      }

      // User 1 deletes the map (expand accordion on phones)
      if (Util.isPhone(deviceName)) {
        const mapToggle = page.locator('text="Shared map"');
        await mapToggle.click();
        // Wait for accordion body to expand and show "Open map" link
        await expect(page.locator('text="Open map"')).toBeVisible();
      }
      // Use dispatchEvent to avoid version badge interception on small viewports
      await Util.deleteButton(page).dispatchEvent('click');
      await page.click('text="Yes, delete map!"');

      // User 2 should see the map disappear
      await expect(page2.locator('text="Shared map"')).not.toBeVisible({ timeout: 5000 });
    } finally {
      await page2.close();
      await context2.close();
    }
  });

  test('export then import a map', async ({ page }, testInfo) => {
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);

    // Sign up and create an adventure to hold the source and imported maps
    const user = await Util.signUp(page, deviceName, 'Import');
    await Util.createNewAdventure(page, 'Map export test', 'Testing map export and import');
    await expect(page).toHaveURL(/\/adventure\//);
    const adventureId = page.url().split('/adventure/')[1];

    // Create a hex map via the UI and persist a wall on it
    await Util.createNewMap(page, 'Exportable map', 'Has a wall', 'hex');
    const sourceMapId = page.url().split('/map/')[1];
    await Util.handleWebGLOrError(page);
    const { token } = await addWallViaApi(user.email, user.password, adventureId, sourceMapId);

    // Return to the adventure page so the map card controls are visible
    await page.goto(`/adventure/${adventureId}`);
    await expect(page.locator('.card-text >> text="Testing map export and import"')).toBeVisible();

    // Expand the map card accordion on phone viewports before clicking Export
    if (Util.isPhone(deviceName)) {
      await page.locator('text="Exportable map"').click();
      await expect(page.locator('text="Open map"')).toBeVisible();
    }

    // Trigger export and capture the downloaded JSON file
    const exportBtn = page.locator('button[aria-label="Export map"]').first();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      // Use dispatchEvent to avoid version badge interception on small viewports
      exportBtn.dispatchEvent('click'),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.was-map\.json$/);
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const exportedRaw = await fs.readFile(downloadPath as string, 'utf8');
    const exportedJson = JSON.parse(exportedRaw) as {
      format?: string;
      chs?: Array<{ cat?: number; ty?: number; feature?: { position?: { x: number; y: number; edge: number } } }>;
    };
    expect(exportedJson.format).toBe('wallandshadow-map');
    expect(exportedJson.chs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ty: 1,
          cat: 3,
          feature: expect.objectContaining({
            position: { x: 0, y: 0, edge: 0 },
          }),
        }),
      ]),
    );

    // Open the import modal and select the downloaded map file
    await page.getByRole('button', { name: 'Import map' }).click();
    await page.locator('#mapImportFileInput').setInputFiles(downloadPath as string);

    // Confirm the name is pre-filled from the export file, then rename it to "Imported"
    const nameInput = page.locator('#mapImportNameInput');
    await expect(nameInput).toHaveValue('Exportable map');
    await nameInput.fill('Imported');

    // Submit the import and wait for navigation to the newly created map page
    const importSubmitBtn = page.getByRole('dialog').getByRole('button', { name: 'Import map' });
    await Promise.all([
      page.waitForURL('**/map/**', { timeout: 10000 }),
      importSubmitBtn.click(),
    ]);
    const importedMapId = page.url().split('/map/')[1];
    expect(importedMapId).not.toBe(sourceMapId);

    // Verify the imported map page loads and displays the new title
    await Util.handleWebGLOrError(page);
    await Util.whileNavbarExpanded(page, deviceName, async () => {
      await expect(page.locator('[aria-label="Link to this map"]')).toContainText('Imported');
    });

    // Verify the wall survived the export-import round trip via the export endpoint
    const importedExportRes = await fetch(
      `${E2E_BASE_URL}/api/adventures/${adventureId}/maps/${importedMapId}/export`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(importedExportRes.ok).toBe(true);
    const importedExport = (await importedExportRes.json()) as {
      chs?: Array<{ cat?: number; ty?: number; feature?: { position?: { x: number; y: number; edge: number } } }>;
    };
    expect(importedExport.chs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ty: 1,
          cat: 3,
          feature: expect.objectContaining({
            position: { x: 0, y: 0, edge: 0 },
          }),
        }),
      ]),
    );
  });

  test('import rejects a non-map file', async ({ page }, testInfo) => {
    const deviceName = Util.getDeviceNameFromProject(testInfo.project.name);

    // Monitor network requests to confirm the client never posts invalid files to the API
    const importRequests: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/maps/import')) {
        importRequests.push(req.url());
      }
    });

    // Sign up and create an adventure so the Import map button is available
    await Util.signUp(page, deviceName, 'ImportReject');
    await Util.createNewAdventure(page, 'Import reject test', 'Testing invalid file');
    await expect(page).toHaveURL(/\/adventure\//);

    // Open the import modal and choose a JSON file that is not a Wall & Shadow map export
    await page.getByRole('button', { name: 'Import map' }).click();
    const fileInput = page.locator('#mapImportFileInput');
    await fileInput.setInputFiles({
      name: 'not-a-map.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ hello: 1 })),
    });

    // Verify the inline error appears and the submit button stays disabled
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText("That file isn't a Wall & Shadow map export.")).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Import map' })).toBeDisabled();

    // Also upload malformed JSON syntax and verify the same rejection without calling the API
    await fileInput.setInputFiles({
      name: 'broken.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{not valid json'),
    });
    await expect(dialog.getByText("That file isn't a Wall & Shadow map export.")).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Import map' })).toBeDisabled();
    expect(importRequests).toHaveLength(0);
  });
});
