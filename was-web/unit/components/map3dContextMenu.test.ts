import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MapType, type ILight3D } from '@wallandshadow/shared';

import Map3DContextMenu, { type IMap3DContextMenuProps } from '../../src/components/map3d/Map3DContextMenu';
import Map3DControls from '../../src/components/map3d/Map3DControls';
import { LightEditor3DContent } from '../../src/components/map3d/LightEditor3D';
import PlayerHelp from '../../src/components/PlayerHelp';

function makeMenuProps(overrides: Partial<IMap3DContextMenuProps> = {}): IMap3DContextMenuProps {
  return {
    show: true,
    hide: vi.fn(),
    x: 100,
    y: 100,
    pageRight: 800,
    pageBottom: 600,
    tokens: [],
    light: undefined,
    canAddLight: true,
    canDoAnything: true,
    editToken: vi.fn(),
    editCharacterToken: vi.fn(),
    addLight: vi.fn(),
    editLight: vi.fn(),
    targetCameraHere: vi.fn(),
    setEditMode: vi.fn(),
    ...overrides,
  };
}

describe('Map3DContextMenu (#476)', () => {
  it('uses the horizontal diamond icon for Paint floors instead of fa-square', () => {
    const html = renderToStaticMarkup(React.createElement(Map3DContextMenu, makeMenuProps()));

    expect(html).toContain('Paint <u>f</u>loors');
    expect(html).toContain('data-icon="diamond"');
    expect(html).toContain('scale(1.08, 0.66)');
    expect(html).not.toContain('data-icon="square"');
  });

  it('shows Add light when no existing light was clicked and a valid host face is available', () => {
    const html = renderToStaticMarkup(
      React.createElement(Map3DContextMenu, makeMenuProps({ light: undefined, canAddLight: true }))
    );

    expect(html).toContain('Add light');
    expect(html).toContain('data-icon="lightbulb"');
    expect(html).not.toContain('Edit light');
  });

  it('shows Edit light instead of Add light when an existing light is present', () => {
    const existingLight: ILight3D = {
      position: { face: { x: 0, y: 0, z: 0, face: 'floor' }, side: 1 },
      colour: 2,
      radius: 8,
    };
    const html = renderToStaticMarkup(
      React.createElement(
        Map3DContextMenu,
        makeMenuProps({ light: existingLight, canAddLight: false })
      )
    );

    expect(html).toContain('Edit light');
    expect(html).not.toContain('Add light');
  });

  it('hides Add light when no valid host face is available or user cannot edit', () => {
    const noFaceHtml = renderToStaticMarkup(
      React.createElement(Map3DContextMenu, makeMenuProps({ light: undefined, canAddLight: false }))
    );
    expect(noFaceHtml).not.toContain('Add light');
    expect(noFaceHtml).not.toContain('Edit light');

    const playerHtml = renderToStaticMarkup(
      React.createElement(
        Map3DContextMenu,
        makeMenuProps({ canDoAnything: false, light: undefined, canAddLight: true })
      )
    );
    expect(playerHtml).not.toContain('Add light');
    expect(playerHtml).not.toContain('Paint <u>f</u>loors');
    expect(playerHtml).toContain('Target camera here');
  });

  it('does not render Add note, Edit note, or map-marker icon', () => {
    const html = renderToStaticMarkup(React.createElement(Map3DContextMenu, makeMenuProps()));

    expect(html).not.toContain('Add note');
    expect(html).not.toContain('Edit note');
    expect(html).not.toContain('data-icon="map-marker"');
    expect(html).not.toContain('data-icon="location-pin"');
  });
});

describe('Map3DControls (#496)', () => {
  it('omits the notes tool button, notes visibility filter, and map-marker icon', () => {
    const html = renderToStaticMarkup(
      React.createElement(Map3DControls, {
        gridType: MapType.Square3D,
        editMode: 'select',
        setEditMode: vi.fn(),
        wallHeight: 1,
        setWallHeight: vi.fn(),
        floorBrushSize: 1,
        setFloorBrushSize: vi.fn(),
        selectedColour: 0,
        setSelectedColour: vi.fn(),
        activeY: 0,
        stepActiveY: vi.fn(),
        resetActiveY: vi.fn(),
        cameraMode: 'diablo-persp',
        toggleCameraMode: vi.fn(),
        zoomInDisabled: false,
        zoomOutDisabled: false,
        zoomIn: vi.fn(),
        zoomOut: vi.fn(),
        resetView: vi.fn(),
        visionMode: 'all',
        setVisionMode: vi.fn(),
        groupVisionColours: new Set([0]),
        toggleGroupVisionColour: vi.fn(),
        addGroupVisionColourRange: vi.fn(),
        removeGroupVisionColourRange: vi.fn(),
        canDoAnything: true,
        isOwner: true,
        openSettingsModal: vi.fn(),
      })
    );

    expect(html).not.toContain('map3d-mode-notes');
    expect(html).not.toContain('map3d-notes-filter');
    expect(html).not.toContain('Notes visibility');
    expect(html).not.toContain('data-icon="map-marker"');
    expect(html).not.toContain('data-icon="location-pin"');
  });
});

describe('PlayerHelp 3D vs 2D (#496)', () => {
  it('removes note instructions from 3D help for both owners and players', () => {
    const owner3d = renderToStaticMarkup(
      React.createElement(PlayerHelp, { canDoAnything: true, is3D: true })
    );
    expect(owner3d.toLowerCase()).not.toContain('note');
    expect(owner3d).not.toContain('data-icon="map-marker"');
    expect(owner3d).not.toContain('data-icon="location-pin"');

    const player3d = renderToStaticMarkup(
      React.createElement(PlayerHelp, { canDoAnything: false, is3D: true })
    );
    expect(player3d.toLowerCase()).not.toContain('note');
    expect(player3d).not.toContain('data-icon="map-marker"');
    expect(player3d).not.toContain('data-icon="location-pin"');
  });

  it('keeps note instructions intact in 2D help for both owners and players', () => {
    const owner2d = renderToStaticMarkup(
      React.createElement(PlayerHelp, { canDoAnything: true, is3D: false })
    );
    expect(owner2d).toContain('add or edit notes');
    expect(owner2d).toContain('Double-click a note marker');

    const player2d = renderToStaticMarkup(
      React.createElement(PlayerHelp, { canDoAnything: false, is3D: false })
    );
    expect(player2d).toContain('Double-click a note marker');
  });
});

describe('LightEditor3DContent add vs edit mode (#476)', () => {
  it('renders Add light title without Delete button when adding a new light', () => {
    const html = renderToStaticMarkup(
      React.createElement(LightEditor3DContent, {
        isEditing: false,
        colour: 3,
        setColour: vi.fn(),
        radiusInput: '8',
        setRadiusInput: vi.fn(),
        handleClose: vi.fn(),
        handleDelete: vi.fn(),
        handleSave: vi.fn(),
      })
    );

    expect(html).toContain('Add light');
    expect(html).not.toContain('Edit light');
    expect(html).not.toContain('>Delete<');
  });

  it('renders Edit light title with Delete button when editing an existing light', () => {
    const html = renderToStaticMarkup(
      React.createElement(LightEditor3DContent, {
        isEditing: true,
        colour: 2,
        setColour: vi.fn(),
        radiusInput: '8',
        setRadiusInput: vi.fn(),
        handleClose: vi.fn(),
        handleDelete: vi.fn(),
        handleSave: vi.fn(),
      })
    );

    expect(html).toContain('Edit light');
    expect(html).toContain('>Delete<');
  });
});
