import { useCallback, useEffect, useRef, useState } from 'react';

import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Tab from 'react-bootstrap/Tab';
import Tabs from 'react-bootstrap/Tabs';

import { IAdventureIdentified, IMap, MapType } from '@wallandshadow/shared';
import BusyElement from '../BusyElement';
import {
  clampStippleCorridorWidth,
  type DisplaySettings3D,
  isRenderScaleMode,
  isShadowMapSize3D,
  isStippleMode3D,
  isUpscalerMode,
  MAX_STIPPLE_CORRIDOR_WIDTH,
  MIN_STIPPLE_CORRIDOR_WIDTH,
  saveDisplaySettings3D,
} from '../../models/three3d/displaySettings3d';

type SettingsTabKey = 'map' | 'display';

function formatMapType(ty: MapType): string {
  switch (ty) {
    case MapType.Hex:
      return 'Hex';
    case MapType.Square:
      return 'Square';
    case MapType.Hex3D:
      return '3D Hex';
    case MapType.Square3D:
      return '3D Square';
    default: {
      const _exhaustive: never = ty;
      return String(_exhaustive);
    }
  }
}

export interface IMap3DSettingsModalProps {
  show: boolean;
  isOwner: boolean;
  map: IAdventureIdentified<IMap> | undefined;
  handleClose: () => void;
  handleSaveMap: (adventureId: string, updated: IMap) => Promise<void>;
  displaySettings: DisplaySettings3D;
  onChangeDisplaySettings: (next: DisplaySettings3D) => void;
}

function Map3DSettingsModal({
  show,
  isOwner,
  map,
  handleClose,
  handleSaveMap,
  displaySettings,
  onChangeDisplaySettings,
}: IMap3DSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(() => (isOwner ? 'map' : 'display'));
  const [isSaving, setIsSaving] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [ffa, setFfa] = useState(false);
  const [enableGroupVision, setEnableGroupVision] = useState(false);

  const wasOpenRef = useRef(false);
  const lastMapKeyRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const mapKey = map ? `${map.adventureId}:${map.id}` : undefined;
    const justOpened = show && !wasOpenRef.current;
    const mapChangedWhileOpen = show && mapKey !== lastMapKeyRef.current;

    wasOpenRef.current = show;
    lastMapKeyRef.current = mapKey;

    if (justOpened || mapChangedWhileOpen) {
      setIsSaving(false);
      setActiveTab(isOwner ? 'map' : 'display');
      setName(map?.record.name ?? '');
      setDescription(map?.record.description ?? '');
      setFfa(map?.record.ffa ?? false);
      setEnableGroupVision(map?.record.enableGroupVision ?? false);
    }
  }, [show, isOwner, map]);

  const effectiveTab: SettingsTabKey = isOwner ? activeTab : 'display';
  const defaultFloor = map?.record.options3d?.defaultFloor ?? true;
  const isSaveDisabled =
    map === undefined || name.length === 0 || description.length === 0 || isSaving;

  const updateDisplaySettings = useCallback(
    (next: DisplaySettings3D) => {
      saveDisplaySettings3D(next);
      onChangeDisplaySettings(next);
    },
    [onChangeDisplaySettings]
  );

  const doHandleSaveMap = useCallback(() => {
    if (map === undefined || !isOwner) {
      return;
    }
    setIsSaving(true);
    handleSaveMap(map.adventureId, {
      ...map.record,
      name,
      description,
      ffa,
      enableGroupVision,
    })
      .then(() => {
        setIsSaving(false);
      })
      .catch(() => {
        // Error is already logged and surfaced via toast by Map3D.handleSaveMap.
        setIsSaving(false);
      });
  }, [map, isOwner, handleSaveMap, name, description, ffa, enableGroupVision]);

  const handleTabSelect = useCallback(
    (key: string | null) => {
      if (key === 'map' && isOwner) {
        setActiveTab('map');
      } else if (key === 'display') {
        setActiveTab('display');
      }
    },
    [isOwner]
  );

  return (
    <Modal show={show} onHide={handleClose}>
      <Modal.Header closeButton>
        <Modal.Title>{isOwner ? 'Map & 3D Display settings' : '3D Display settings'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Tabs
          id="map3dSettingsTabs"
          activeKey={effectiveTab}
          onSelect={handleTabSelect}
        >
          {isOwner && (
            <Tab eventKey="map" title="Map settings">
              <Form className="pt-3">
                <Form.Group className="mb-3">
                  <Form.Label htmlFor="map3dNameInput">Map name</Form.Label>
                  <Form.Control
                    id="map3dNameInput"
                    type="text"
                    maxLength={30}
                    value={name}
                    onChange={e => setName(e.target.value)}
                  />
                </Form.Group>
                <Form.Group className="mb-3">
                  <Form.Label htmlFor="map3dDescriptionInput">Map description</Form.Label>
                  <Form.Control
                    id="map3dDescriptionInput"
                    as="textarea"
                    rows={5}
                    maxLength={300}
                    value={description}
                    onChange={e => setDescription(e.target.value)}
                  />
                </Form.Group>
                <Form.Group className="mb-3">
                  <Form.Label htmlFor="map3dType">Map type</Form.Label>
                  <Form.Control
                    id="map3dType"
                    type="text"
                    value={map ? formatMapType(map.record.ty) : ''}
                    disabled
                    readOnly
                  />
                </Form.Group>
                <Form.Group className="mb-3">
                  <Form.Check
                    type="checkbox"
                    id="map3dDefaultFloor"
                    label="Default floor at Y=0"
                    checked={defaultFloor}
                    disabled
                    readOnly
                  />
                  <Form.Text muted>
                    Default floor can only be set when the map is created.
                  </Form.Text>
                </Form.Group>
                <Form.Group className="mb-3">
                  <Form.Check
                    type="checkbox"
                    id="map3dFfa"
                    label="Free-for-all mode"
                    checked={ffa}
                    onChange={e => setFfa(e.currentTarget.checked)}
                  />
                </Form.Group>
                <Form.Group>
                  <Form.Check
                    type="checkbox"
                    id="map3dEnableGroupVision"
                    label="Enable group vision"
                    checked={enableGroupVision}
                    onChange={e => setEnableGroupVision(e.currentTarget.checked)}
                  />
                  <Form.Text muted>
                    When on, players see the line-of-sight of every token whose colour matches one
                    of the colours of their assigned tokens or characters, even when no token is selected.
                  </Form.Text>
                </Form.Group>
              </Form>
            </Tab>
          )}
          <Tab eventKey="display" title="3D Display">
            <Form className="pt-3">
              <Form.Group className="mb-3">
                <Form.Label htmlFor="map3dRenderScale">Render Scale</Form.Label>
                <Form.Control
                  id="map3dRenderScale"
                  as="select"
                  value={displaySettings.renderScale}
                  onChange={e => {
                    const value = e.target.value;
                    if (isRenderScaleMode(value)) {
                      updateDisplaySettings({ ...displaySettings, renderScale: value });
                    }
                  }}
                >
                  <option value="native">Native HiDPI</option>
                  <option value="100">100% (1×)</option>
                  <option value="75">75%</option>
                  <option value="50">50%</option>
                </Form.Control>
              </Form.Group>
              <Form.Group className="mb-3">
                <Form.Label htmlFor="map3dUpscaler">Upscaler</Form.Label>
                <Form.Control
                  id="map3dUpscaler"
                  as="select"
                  value={displaySettings.upscaler}
                  onChange={e => {
                    const value = e.target.value;
                    if (isUpscalerMode(value)) {
                      updateDisplaySettings({ ...displaySettings, upscaler: value });
                    }
                  }}
                >
                  <option value="fsr1">FSR 1 (EASU+RCAS)</option>
                  <option value="bilinear">Bilinear (Fast)</option>
                </Form.Control>
              </Form.Group>
              <Form.Group className="mb-3">
                <Form.Label htmlFor="map3dStippleMode">Foreground Stippling</Form.Label>
                <Form.Control
                  id="map3dStippleMode"
                  as="select"
                  value={displaySettings.stippleMode}
                  onChange={e => {
                    const value = e.target.value;
                    if (isStippleMode3D(value)) {
                      updateDisplaySettings({ ...displaySettings, stippleMode: value });
                    }
                  }}
                >
                  <option value="corridor">Corridor (+50%)</option>
                  <option value="y-slice">Y-Slice</option>
                  <option value="off">Off</option>
                </Form.Control>
              </Form.Group>
              <Form.Group className="mb-3">
                <Form.Label htmlFor="map3dShadowMapSize">Shadow map size</Form.Label>
                <Form.Select
                  id="map3dShadowMapSize"
                  value={displaySettings.shadowMapSize}
                  onChange={e => {
                    const value = Number(e.target.value);
                    if (isShadowMapSize3D(value)) {
                      updateDisplaySettings({ ...displaySettings, shadowMapSize: value });
                    }
                  }}
                >
                  <option value={512}>512px (Sharp)</option>
                  <option value={256}>256px (Fast)</option>
                </Form.Select>
              </Form.Group>
              <Form.Group className="mb-3">
                <Form.Label htmlFor="map3dStippleCorridorWidth">
                  Stipple Corridor Width ({displaySettings.stippleCorridorWidth.toFixed(2)})
                </Form.Label>
                <Form.Range
                  id="map3dStippleCorridorWidth"
                  min={MIN_STIPPLE_CORRIDOR_WIDTH}
                  max={MAX_STIPPLE_CORRIDOR_WIDTH}
                  step={0.05}
                  value={displaySettings.stippleCorridorWidth}
                  disabled={displaySettings.stippleMode !== 'corridor'}
                  onChange={e => {
                    const width = clampStippleCorridorWidth(Number(e.target.value));
                    updateDisplaySettings({ ...displaySettings, stippleCorridorWidth: width });
                  }}
                />
              </Form.Group>
              <Form.Group>
                <Form.Check
                  type="switch"
                  id="map3dShowDebugOverlay"
                  label="Show 3D debug overlay"
                  checked={displaySettings.showDebugOverlay}
                  onChange={e => {
                    updateDisplaySettings({
                      ...displaySettings,
                      showDebugOverlay: e.currentTarget.checked,
                    });
                  }}
                />
                <Form.Text muted>
                  Saved automatically on this device and applied live to the 3D view.
                </Form.Text>
              </Form.Group>
            </Form>
          </Tab>
        </Tabs>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={handleClose}>Close</Button>
        {isOwner && effectiveTab === 'map' && (
          <Button disabled={isSaveDisabled} variant="primary" onClick={doHandleSaveMap}>
            <BusyElement normal="Save map" busy="Saving..." isBusy={isSaving} />
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
}

export default Map3DSettingsModal;
