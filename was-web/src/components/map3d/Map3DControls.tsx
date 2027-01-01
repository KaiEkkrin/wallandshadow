import { useCallback, useMemo } from 'react';
import * as React from 'react';

import Button from 'react-bootstrap/Button';
import ButtonGroup from 'react-bootstrap/ButtonGroup';
import Dropdown from 'react-bootstrap/Dropdown';
import OverlayTrigger from 'react-bootstrap/OverlayTrigger';
import ToggleButton from 'react-bootstrap/ToggleButton';
import Tooltip from 'react-bootstrap/Tooltip';

import {
  faBezierCurve,
  faCog,
  faCube,
  faDiamond,
  faDotCircle,
  faEye,
  faLayerGroup,
  faLightbulb,
  faMapMarker,
  faMinus,
  faMousePointer,
  faPlus,
  faSearchMinus,
  faSearchPlus,
  faSquare,
  faUser,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

import { MapType, type MapType3D } from '@wallandshadow/shared';
import ColourSelection from '../ColourSelection';
import { ShowAnnotationFlags } from '../MapAnnotations.types';
import { hexColours } from '../../models/featureColour';
import type {
  CameraMode3D,
  EditMode3D,
  VisionMode3D,
} from '../../models/three3d/map3dStateMachine';
import {
  MAX_FLOOR_BRUSH_SIZE,
  MAX_WALL_HEIGHT,
  MIN_FLOOR_BRUSH_SIZE,
  MIN_WALL_HEIGHT,
} from '../../models/three3d/map3dUi';

interface IModeButton3DProps<T extends string> {
  value: T;
  icon: React.ReactNode;
  children: React.ReactNode;
  mode: T;
  setMode: (value: T) => void;
  name: string;
  idPrefix: string;
}

function ModeButton3D<T extends string>({
  value,
  icon,
  children,
  mode,
  setMode,
  name,
  idPrefix,
}: IModeButton3DProps<T>) {
  const buttonId = `${idPrefix}-${value}`;

  // Mirror MapControls.tsx workaround for react-bootstrap v2 ToggleButton inside tooltips.
  const handleClick = useCallback(() => {
    if (mode !== value) {
      setMode(value);
    }
  }, [mode, value, setMode]);

  return (
    <OverlayTrigger
      placement="right"
      overlay={<Tooltip id={`${buttonId}-tooltip`}>{children}</Tooltip>}
    >
      <span className="d-block w-100" onClick={handleClick}>
        <ToggleButton
          id={buttonId}
          type="radio"
          variant="dark"
          value={value}
          name={name}
          checked={mode === value}
          onChange={() => undefined}
          className="w-100"
        >
          {icon}
        </ToggleButton>
      </span>
    </OverlayTrigger>
  );
}

export interface IMap3DControlsProps {
  gridType: MapType3D;
  editMode: EditMode3D;
  setEditMode: (mode: EditMode3D) => void;
  wallHeight: number;
  setWallHeight: (height: number) => void;
  floorBrushSize: number;
  setFloorBrushSize: (size: number) => void;
  selectedColour: number;
  setSelectedColour: (colour: number) => void;

  activeY: number;
  stepActiveY: (delta: number) => void;
  resetActiveY: () => void;

  cameraMode: CameraMode3D;
  toggleCameraMode: () => void;
  zoomInDisabled: boolean;
  zoomOutDisabled: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;

  visionMode: VisionMode3D;
  setVisionMode: (mode: VisionMode3D) => void;
  groupVisionColours: ReadonlySet<number>;
  toggleGroupVisionColour: (value: number) => void;
  addGroupVisionColourRange: (from: number, to: number) => void;
  removeGroupVisionColourRange: (from: number, to: number) => void;

  setShowAnnotationFlags: (flags: ShowAnnotationFlags) => void;
  canDoAnything: boolean;
  isOwner: boolean;
  openSettingsModal: () => void;
}

function Map3DControls({
  gridType,
  editMode,
  setEditMode,
  wallHeight,
  setWallHeight,
  floorBrushSize,
  setFloorBrushSize,
  selectedColour,
  setSelectedColour,
  activeY,
  stepActiveY,
  resetActiveY,
  cameraMode,
  toggleCameraMode,
  zoomInDisabled,
  zoomOutDisabled,
  zoomIn,
  zoomOut,
  resetView,
  visionMode,
  setVisionMode,
  groupVisionColours,
  toggleGroupVisionColour,
  addGroupVisionColourRange,
  removeGroupVisionColourRange,
  setShowAnnotationFlags,
  canDoAnything,
  isOwner,
  openSettingsModal,
}: IMap3DControlsProps) {
  const modeButtons = useMemo(() => {
    const buttons = [
      <ModeButton3D
        key="select"
        value="select"
        idPrefix="map3d-mode"
        name="map3d-edit-mode"
        icon={<FontAwesomeIcon icon={faMousePointer} color="white" />}
        mode={editMode}
        setMode={setEditMode}
      >
        <u>S</u>elect and move tokens
      </ModeButton3D>,
    ];

    if (canDoAnything) {
      buttons.push(
        <ModeButton3D
          key="token"
          value="token"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={<FontAwesomeIcon icon={faPlus} color="white" />}
          mode={editMode}
          setMode={setEditMode}
        >
          Add and edit <u>t</u>okens
        </ModeButton3D>,
        <ModeButton3D
          key="characterToken"
          value="characterToken"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={<FontAwesomeIcon icon={faUser} color="white" />}
          mode={editMode}
          setMode={setEditMode}
        >
          Add and edit <u>c</u>haracter tokens
        </ModeButton3D>,
        <ModeButton3D
          key="notes"
          value="notes"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={<FontAwesomeIcon icon={faMapMarker} color="white" />}
          mode={editMode}
          setMode={setEditMode}
        >
          Add and edit map <u>n</u>otes
        </ModeButton3D>,
        <ModeButton3D
          key="wall"
          value="wall"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={<FontAwesomeIcon icon={faBezierCurve} color="white" />}
          mode={editMode}
          setMode={setEditMode}
        >
          Paint <u>w</u>alls
        </ModeButton3D>,
        <ModeButton3D
          key="floor"
          value="floor"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={
            <FontAwesomeIcon
              icon={faDiamond}
              color="white"
              style={{ transform: 'scale(1.08, 0.66)' }}
            />
          }
          mode={editMode}
          setMode={setEditMode}
        >
          Paint <u>f</u>loors. Shift-drag to paint a rectangle.
        </ModeButton3D>,
        <ModeButton3D
          key="light"
          value="light"
          idPrefix="map3d-mode"
          name="map3d-edit-mode"
          icon={<FontAwesomeIcon icon={faLightbulb} color="white" />}
          mode={editMode}
          setMode={setEditMode}
        >
          Place and edit <u>l</u>ights (Shift to flip side)
        </ModeButton3D>
      );
    }

    return buttons;
  }, [canDoAnything, editMode, setEditMode]);

  const floorBrushLabel =
    gridType === MapType.Hex3D
      ? `R${Math.max(0, floorBrushSize - 1)}`
      : `${floorBrushSize}×${floorBrushSize}`;

  const groupVisionEyeColour = useMemo(() => {
    if (groupVisionColours.size === 0) return 'black';
    if (groupVisionColours.size === 1) {
      const [only] = groupVisionColours;
      return hexColours[only] ?? 'white';
    }
    return 'white';
  }, [groupVisionColours]);

  const selectGroupVisionMode = useCallback(() => {
    if (visionMode !== 'groupVision') {
      setVisionMode('groupVision');
    }
  }, [visionMode, setVisionMode]);

  const handleToggleGroupVision = useCallback(
    (value: number) => {
      selectGroupVisionMode();
      toggleGroupVisionColour(value);
    },
    [selectGroupVisionMode, toggleGroupVisionColour]
  );

  const handleAddGroupVisionRange = useCallback(
    (from: number, to: number) => {
      selectGroupVisionMode();
      addGroupVisionColourRange(from, to);
    },
    [selectGroupVisionMode, addGroupVisionColourRange]
  );

  const handleRemoveGroupVisionRange = useCallback(
    (from: number, to: number) => {
      selectGroupVisionMode();
      removeGroupVisionColourRange(from, to);
    },
    [selectGroupVisionMode, removeGroupVisionColourRange]
  );

  const isTopDown = cameraMode === 'top-down';

  return (
    <div className="Map-controls">
      <ButtonGroup className="Map-control" vertical>
        {modeButtons}
      </ButtonGroup>

      {canDoAnything && editMode === 'wall' && (
        <ButtonGroup className="Map-control" vertical>
          <OverlayTrigger
            placement="right"
            overlay={<Tooltip id="map3d-wall-h-up-tooltip">Increase wall height (X, ])</Tooltip>}
          >
            <Button
              variant="dark"
              size="sm"
              aria-label="Increase wall height"
              disabled={wallHeight >= MAX_WALL_HEIGHT}
              onClick={() => setWallHeight(Math.min(MAX_WALL_HEIGHT, wallHeight + 1))}
            >
              <FontAwesomeIcon icon={faPlus} color="white" />
            </Button>
          </OverlayTrigger>
          <Button variant="secondary" size="sm" disabled className="Map3D-stepper-readout">
            H: {wallHeight}
          </Button>
          <OverlayTrigger
            placement="right"
            overlay={<Tooltip id="map3d-wall-h-down-tooltip">Decrease wall height (Z, [)</Tooltip>}
          >
            <Button
              variant="dark"
              size="sm"
              aria-label="Decrease wall height"
              disabled={wallHeight <= MIN_WALL_HEIGHT}
              onClick={() => setWallHeight(Math.max(MIN_WALL_HEIGHT, wallHeight - 1))}
            >
              <FontAwesomeIcon icon={faMinus} color="white" />
            </Button>
          </OverlayTrigger>
        </ButtonGroup>
      )}

      {canDoAnything && editMode === 'floor' && (
        <ButtonGroup className="Map-control" vertical>
          <OverlayTrigger
            placement="right"
            overlay={
              <Tooltip id="map3d-floor-size-up-tooltip">Increase floor brush size (X, ])</Tooltip>
            }
          >
            <Button
              variant="dark"
              size="sm"
              aria-label="Increase floor brush size"
              disabled={floorBrushSize >= MAX_FLOOR_BRUSH_SIZE}
              onClick={() =>
                setFloorBrushSize(Math.min(MAX_FLOOR_BRUSH_SIZE, floorBrushSize + 1))
              }
            >
              <FontAwesomeIcon icon={faPlus} color="white" />
            </Button>
          </OverlayTrigger>
          <Button variant="secondary" size="sm" disabled className="Map3D-stepper-readout">
            {floorBrushLabel}
          </Button>
          <OverlayTrigger
            placement="right"
            overlay={
              <Tooltip id="map3d-floor-size-down-tooltip">Decrease floor brush size (Z, [)</Tooltip>
            }
          >
            <Button
              variant="dark"
              size="sm"
              aria-label="Decrease floor brush size"
              disabled={floorBrushSize <= MIN_FLOOR_BRUSH_SIZE}
              onClick={() =>
                setFloorBrushSize(Math.max(MIN_FLOOR_BRUSH_SIZE, floorBrushSize - 1))
              }
            >
              <FontAwesomeIcon icon={faMinus} color="white" />
            </Button>
          </OverlayTrigger>
        </ButtonGroup>
      )}

      <ButtonGroup className="Map-control" vertical>
        <OverlayTrigger
          placement="right"
          overlay={<Tooltip id="map3d-zoomin-tooltip">Zoom in</Tooltip>}
        >
          <Button
            variant="dark"
            aria-label="Zoom in"
            onClick={zoomIn}
            disabled={zoomInDisabled}
          >
            <FontAwesomeIcon icon={faSearchPlus} color="white" />
          </Button>
        </OverlayTrigger>
        <OverlayTrigger
          placement="right"
          overlay={<Tooltip id="map3d-zoomout-tooltip">Zoom out</Tooltip>}
        >
          <Button
            variant="dark"
            aria-label="Zoom out"
            onClick={zoomOut}
            disabled={zoomOutDisabled}
          >
            <FontAwesomeIcon icon={faSearchMinus} color="white" />
          </Button>
        </OverlayTrigger>
        <OverlayTrigger
          placement="right"
          overlay={
            <Tooltip id="map3d-reset-tooltip">
              {canDoAnything
                ? <>Reset the map view to <u>o</u>rigin</>
                : <>Centre on next token or reset to <u>o</u>rigin</>}
            </Tooltip>
          }
        >
          <Button variant="dark" aria-label="Reset view" onClick={resetView}>
            <FontAwesomeIcon icon={faDotCircle} color="white" />
          </Button>
        </OverlayTrigger>
        <OverlayTrigger
          placement="right"
          overlay={
            <Tooltip id="map3d-camera-mode-tooltip">
              {isTopDown
                ? 'Top-Down view (V for Diablo Persp)'
                : 'Diablo Persp view (V for Top-Down)'}
            </Tooltip>
          }
        >
          <Button
            variant="dark"
            aria-label={isTopDown ? 'Switch to Diablo Persp camera' : 'Switch to Top-Down camera'}
            active={isTopDown}
            onClick={toggleCameraMode}
          >
            <FontAwesomeIcon icon={isTopDown ? faLayerGroup : faCube} color="white" />
          </Button>
        </OverlayTrigger>
        <Dropdown as={ButtonGroup} drop="end">
          <OverlayTrigger
            placement="right"
            overlay={<Tooltip id="map3d-notes-filter-tooltip">Notes visibility</Tooltip>}
          >
            <Dropdown.Toggle variant="dark" aria-label="Notes visibility" id="map3d-notes-filter">
              <FontAwesomeIcon icon={faMapMarker} color="white" />
            </Dropdown.Toggle>
          </OverlayTrigger>
          <Dropdown.Menu>
            <Dropdown.Item onClick={() => setShowAnnotationFlags(ShowAnnotationFlags.None)}>
              No notes visible
            </Dropdown.Item>
            <Dropdown.Item onClick={() => setShowAnnotationFlags(ShowAnnotationFlags.MapNotes)}>
              Map notes only
            </Dropdown.Item>
            <Dropdown.Item onClick={() => setShowAnnotationFlags(ShowAnnotationFlags.TokenNotes)}>
              Token notes only
            </Dropdown.Item>
            <Dropdown.Item onClick={() => setShowAnnotationFlags(ShowAnnotationFlags.All)}>
              All notes visible
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown>
      </ButtonGroup>

      <ButtonGroup className="Map-control" vertical>
        <OverlayTrigger
          placement="right"
          overlay={<Tooltip id="map3d-y-up-tooltip">Step Y-plane up (E, PageUp)</Tooltip>}
        >
          <Button
            variant="dark"
            size="sm"
            aria-label="Step Y-plane up"
            onClick={() => stepActiveY(1)}
          >
            <FontAwesomeIcon icon={faPlus} color="white" />
          </Button>
        </OverlayTrigger>
        <OverlayTrigger
          placement="right"
          overlay={
            <Tooltip id="map3d-y-reset-tooltip">Active Y plane (click to reset to Y=0)</Tooltip>
          }
        >
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Active Y plane ${activeY}, click to reset to 0`}
            className="Map3D-stepper-readout"
            onClick={resetActiveY}
          >
            Y={activeY}
          </Button>
        </OverlayTrigger>
        <OverlayTrigger
          placement="right"
          overlay={<Tooltip id="map3d-y-down-tooltip">Step Y-plane down (Q, PageDown)</Tooltip>}
        >
          <Button
            variant="dark"
            size="sm"
            aria-label="Step Y-plane down"
            onClick={() => stepActiveY(-1)}
          >
            <FontAwesomeIcon icon={faMinus} color="white" />
          </Button>
        </OverlayTrigger>
      </ButtonGroup>

      <ColourSelection
        className="Map-control"
        id="map3dColourSelect"
        hidden={!canDoAnything}
        includeNegative={editMode === 'wall' || editMode === 'floor' || editMode === 'light'}
        isVertical={true}
        selectedColour={selectedColour}
        setSelectedColour={setSelectedColour}
      />

      <ButtonGroup className="Map-control" hidden={!canDoAnything} vertical>
        <ModeButton3D
          value="all"
          idPrefix="map3d-vision"
          name="map3d-vision-mode"
          icon={<FontAwesomeIcon icon={faSquare} color="white" />}
          mode={visionMode}
          setMode={setVisionMode}
        >
          Show whole map
        </ModeButton3D>
        <Dropdown as={ButtonGroup} drop="end" autoClose="outside">
          <OverlayTrigger
            placement="right"
            overlay={<Tooltip id="map3d-group-vision-tooltip">Show group vision</Tooltip>}
          >
            <Button
              variant="dark"
              aria-label="Show group vision"
              active={visionMode === 'groupVision'}
              onClick={selectGroupVisionMode}
            >
              <FontAwesomeIcon icon={faEye} color={groupVisionEyeColour} />
            </Button>
          </OverlayTrigger>
          <Dropdown.Toggle split variant="dark" id="map3d-group-vision-dropdown" />
          <Dropdown.Menu>
            <ColourSelection
              id="map3dGroupVisionColourSelect"
              isVertical={false}
              selectedColours={groupVisionColours}
              toggleColour={handleToggleGroupVision}
              addColourRange={handleAddGroupVisionRange}
              removeColourRange={handleRemoveGroupVisionRange}
            />
          </Dropdown.Menu>
        </Dropdown>
      </ButtonGroup>

      {/* Cogwheel is intentionally visible to ALL users so players can adjust local 3D display settings. */}
      <ButtonGroup className="Map-control" vertical>
        <OverlayTrigger
          placement="right"
          overlay={
            <Tooltip id="map3d-settings-tooltip">
              {isOwner ? 'Open map & 3D display settings' : 'Open 3D display settings'}
            </Tooltip>
          }
        >
          <Button
            variant="dark"
            aria-label={isOwner ? 'Open map and 3D display settings' : 'Open 3D display settings'}
            onClick={openSettingsModal}
          >
            <FontAwesomeIcon icon={faCog} color="white" />
          </Button>
        </OverlayTrigger>
      </ButtonGroup>
    </div>
  );
}

export default Map3DControls;
