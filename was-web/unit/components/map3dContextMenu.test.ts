import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ILight3D } from '@wallandshadow/shared';

import Map3DContextMenu, { type IMap3DContextMenuProps } from '../../src/components/map3d/Map3DContextMenu';
import { LightEditor3DContent } from '../../src/components/map3d/LightEditor3D';

function makeMenuProps(overrides: Partial<IMap3DContextMenuProps> = {}): IMap3DContextMenuProps {
  return {
    show: true,
    hide: vi.fn(),
    x: 100,
    y: 100,
    pageRight: 800,
    pageBottom: 600,
    tokens: [],
    note: undefined,
    light: undefined,
    canAddLight: true,
    canDoAnything: true,
    editToken: vi.fn(),
    editCharacterToken: vi.fn(),
    editNote: vi.fn(),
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
