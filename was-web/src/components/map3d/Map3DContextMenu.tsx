import { useCallback, useMemo } from 'react';
import * as React from 'react';

import Card from 'react-bootstrap/Card';
import ListGroup from 'react-bootstrap/ListGroup';

import {
  faBezierCurve,
  faCrosshairs,
  faDiamond,
  faLightbulb,
  faMapMarker,
  faPlus,
  faUser,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

import type { IAnnotation3D, ILight3D, IToken3D } from '@wallandshadow/shared';
import type { EditMode3D } from '../../models/three3d/map3dStateMachine';

interface IMap3DContextMenuItemProps {
  visible?: boolean;
  children: React.ReactNode;
  onClick: () => void;
}

function Map3DContextMenuItem({ visible, children, onClick }: IMap3DContextMenuItemProps) {
  if (visible === false) {
    return null;
  }
  return (
    <ListGroup.Item className="Map-info-list-item" action onClick={onClick}>
      {children}
    </ListGroup.Item>
  );
}

export interface IMap3DContextMenuProps {
  show: boolean;
  hide: () => void;
  x: number;
  y: number;
  pageRight: number;
  pageBottom: number;
  tokens: IToken3D[];
  note: IAnnotation3D | undefined;
  light: ILight3D | undefined;
  canAddLight: boolean;
  canDoAnything: boolean;
  editToken: (id: string | undefined) => void;
  editCharacterToken: (id: string | undefined) => void;
  editNote: () => void;
  addLight: () => void;
  editLight: (light: ILight3D) => void;
  targetCameraHere: () => void;
  setEditMode: (mode: EditMode3D) => void;
}

function Map3DContextMenu({
  show,
  hide,
  x,
  y,
  pageRight,
  pageBottom,
  tokens,
  note,
  light,
  canAddLight,
  canDoAnything,
  editToken,
  editCharacterToken,
  editNote,
  addLight,
  editLight,
  targetCameraHere,
  setEditMode,
}: IMap3DContextMenuProps) {
  const noteLabel = note === undefined ? 'Add note' : 'Edit note';

  const positionStyle = useMemo<React.CSSProperties>(() => {
    const safeRight = Math.max(1, pageRight);
    const safeBottom = Math.max(1, pageBottom);
    const clampX = Math.max(8, Math.min(safeRight - 8, x));
    const clampY = Math.max(8, Math.min(safeBottom - 8, y));
    return {
      position: 'fixed',
      left: clampX > safeRight / 2 ? undefined : clampX,
      right: clampX > safeRight / 2 ? Math.max(8, safeRight - clampX) : undefined,
      top: clampY > safeBottom / 2 ? undefined : clampY,
      bottom: clampY > safeBottom / 2 ? Math.max(8, safeBottom - clampY) : undefined,
      zIndex: 2002,
      minWidth: '12rem',
    };
  }, [x, y, pageRight, pageBottom]);

  const handleEditToken = useCallback(
    (id: string | undefined) => {
      editToken(id);
      hide();
    },
    [editToken, hide]
  );

  const handleEditCharacterToken = useCallback(
    (id: string | undefined) => {
      editCharacterToken(id);
      hide();
    },
    [editCharacterToken, hide]
  );

  const handleEditNote = useCallback(() => {
    editNote();
    hide();
  }, [editNote, hide]);

  const handleAddLight = useCallback(() => {
    addLight();
    hide();
  }, [addLight, hide]);

  const handleEditLight = useCallback(() => {
    if (light !== undefined) {
      editLight(light);
    }
    hide();
  }, [light, editLight, hide]);

  const handleTargetHere = useCallback(() => {
    targetCameraHere();
    hide();
  }, [targetCameraHere, hide]);

  const handlePaintWalls = useCallback(() => {
    setEditMode('wall');
    hide();
  }, [setEditMode, hide]);

  const handlePaintFloors = useCallback(() => {
    setEditMode('floor');
    hide();
  }, [setEditMode, hide]);

  if (!show) {
    return null;
  }

  return (
    <Card bg="dark" text="white" style={positionStyle}>
      <ListGroup variant="flush">
        {canDoAnything &&
          tokens.map(token => {
            const isCharacter = token.characterId.length > 0;
            return (
              <Map3DContextMenuItem
                key={`editToken-${token.id}`}
                onClick={() =>
                  isCharacter ? handleEditCharacterToken(token.id) : handleEditToken(token.id)
                }
              >
                <FontAwesomeIcon
                  className="me-2"
                  icon={isCharacter ? faUser : faPlus}
                  color="white"
                />
                Edit token {token.text}
              </Map3DContextMenuItem>
            );
          })}
        <Map3DContextMenuItem
          visible={canDoAnything && tokens.length === 0}
          onClick={() => handleEditToken(undefined)}
        >
          <FontAwesomeIcon className="me-2" icon={faPlus} color="white" />
          Add token
        </Map3DContextMenuItem>
        <Map3DContextMenuItem
          visible={canDoAnything && tokens.length === 0}
          onClick={() => handleEditCharacterToken(undefined)}
        >
          <FontAwesomeIcon className="me-2" icon={faUser} color="white" />
          Add character token
        </Map3DContextMenuItem>
        <Map3DContextMenuItem visible={canDoAnything} onClick={handleEditNote}>
          <FontAwesomeIcon className="me-2" icon={faMapMarker} color="white" />
          {noteLabel}
        </Map3DContextMenuItem>
        <Map3DContextMenuItem
          visible={canDoAnything && light === undefined && canAddLight}
          onClick={handleAddLight}
        >
          <FontAwesomeIcon className="me-2" icon={faLightbulb} color="white" />
          Add light
        </Map3DContextMenuItem>
        <Map3DContextMenuItem
          visible={canDoAnything && light !== undefined}
          onClick={handleEditLight}
        >
          <FontAwesomeIcon className="me-2" icon={faLightbulb} color="white" />
          Edit light
        </Map3DContextMenuItem>
        <Map3DContextMenuItem onClick={handleTargetHere}>
          <FontAwesomeIcon className="me-2" icon={faCrosshairs} color="white" />
          Target camera here
        </Map3DContextMenuItem>
        <Map3DContextMenuItem visible={canDoAnything} onClick={handlePaintWalls}>
          <FontAwesomeIcon className="me-2" icon={faBezierCurve} color="white" />
          Paint <u>w</u>alls
        </Map3DContextMenuItem>
        <Map3DContextMenuItem visible={canDoAnything} onClick={handlePaintFloors}>
          <FontAwesomeIcon
            className="me-2"
            icon={faDiamond}
            color="white"
            style={{ transform: 'scale(1.08, 0.66)' }}
          />
          Paint <u>f</u>loors
        </Map3DContextMenuItem>
      </ListGroup>
    </Card>
  );
}

export default Map3DContextMenu;
