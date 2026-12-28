import { useCallback, useEffect, useState, useContext, useMemo } from 'react';
import * as React from 'react';

import BusyElement from './BusyElement';
import { UserContext } from './UserContext';

import { IAdventureIdentified, IMap, is3DMapType, isValidMapType, MapType, IAdventureSummary } from '@wallandshadow/shared';

import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';

import fluent from 'fluent-iterable';

interface IMapEditorModalProps {
  show: boolean;
  adventures?: IAdventureSummary[] | undefined; // for new map only
  map: IAdventureIdentified<IMap> | undefined; // undefined to create a new map
  handleClose: () => void;
  handleSave: (adventureId: string, updated: IMap) => Promise<void>;
}

function MapEditorModal({ show, adventures, map, handleClose, handleSave }: IMapEditorModalProps) {
  const { user } = useContext(UserContext);

  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => {
    if (show === true) {
      setIsSaving(false);
    }
  }, [show, setIsSaving]);

  const [name, setName] = useState("");
  const [adventureId, setAdventureId] = useState<string | undefined>(undefined);
  const [description, setDescription] = useState("");
  const [ty, setTy] = useState(MapType.Square);
  const [defaultFloor, setDefaultFloor] = useState(true);
  const [ffa, setFfa] = useState(false);
  const [enableGroupVision, setEnableGroupVision] = useState(false);

  const newMapControlsDisabled = useMemo(() => map !== undefined, [map]);
  const firstAdventure = useMemo(
    () => adventures !== undefined ? fluent(adventures).first() : undefined,
    [adventures]
  );

  const isSaveDisabled = useMemo(
    () => name.length === 0 || description.length === 0 || isSaving,
    [isSaving, name, description]
  );

  useEffect(() => {
    setName(map?.record.name ?? "");
    setAdventureId(map?.adventureId ?? firstAdventure?.id);
    setDescription(map?.record.description ?? "");
    setTy(map?.record.ty ?? MapType.Square);
    setDefaultFloor(map?.record.options3d?.defaultFloor ?? true);
    setFfa(map?.record.ffa ?? false);
    setEnableGroupVision(map?.record.enableGroupVision ?? false);
    setIsSaving(false);
  }, [map, firstAdventure]);

  const handleFfaChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => setFfa(e.currentTarget.checked),
    [setFfa]
  );

  const handleEnableGroupVisionChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => setEnableGroupVision(e.currentTarget.checked),
    [setEnableGroupVision]
  );

  const doHandleSave = useCallback(() => {
    if (adventureId === undefined) {
      return;
    }

    setIsSaving(true);
    if (map !== undefined) {
      // This is an edit of an existing map:
      handleSave(adventureId, {
        ...map.record,
        name: name,
        description: description,
        ffa: ffa,
        enableGroupVision: enableGroupVision
      }).then(() => console.debug("edited map " + map?.id))
        .catch(_e => setIsSaving(false));
      return;
    }

    // We're adding a new map.
    // There must be a valid adventure to add it to and a valid user
    const adventureName = adventures?.find(a => a.id === adventureId)?.name;
    const uid = user?.uid;
    if (adventureName === undefined || uid === undefined) {
      return;
    }

    handleSave(adventureId, {
      adventureName: adventureName,
      name: name,
      description: description,
      owner: uid,
      ty: ty,
      ffa: ffa,
      enableGroupVision: enableGroupVision,
      imagePath: "",
      ...(is3DMapType(ty) ? { options3d: { defaultFloor } } : {})
    }).then(() => console.debug("created new map"))
      .catch(_e => setIsSaving(false));
  }, [adventures, map, handleSave, adventureId, defaultFloor, description, ffa, enableGroupVision, name, setIsSaving, ty, user]);

  return (
    <Modal show={show} onHide={handleClose}>
      <Modal.Header closeButton>
        <Modal.Title>Map settings</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Form>
          <Form.Group>
            <Form.Label htmlFor="mapNameInput">Map name</Form.Label>
            <Form.Control id="mapNameInput" type="text" maxLength={30} value={name}
              onChange={e => setName(e.target.value)} />
          </Form.Group>
          {adventures !== undefined && adventures.length > 0 ?
            <Form.Group>
              <Form.Label htmlFor="mapAdventureSelect">Adventure this map is in</Form.Label>
              <Form.Control id="mapAdventureSelect" as="select" value={adventureId}
                disabled={newMapControlsDisabled}
                onChange={e => setAdventureId(e.target.value)}>
                {adventures?.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Form.Control>
            </Form.Group> : <div></div>
          }
          <Form.Group>
            <Form.Label htmlFor="mapDescriptionInput">Map description</Form.Label>
            <Form.Control id="mapDescriptionInput" as="textarea" rows={5} maxLength={300}
              value={description} onChange={e => setDescription(e.target.value)} />
          </Form.Group>
          <Form.Group>
            <Form.Label htmlFor="mapType">Map type</Form.Label>
            <Form.Control id="mapType" as="select" value={ty}
              disabled={newMapControlsDisabled}
              onChange={e => {
                if (isValidMapType(e.target.value)) {
                  setTy(e.target.value);
                }
              }}>
              <option value={MapType.Hex}>Hex</option>
              <option value={MapType.Square}>Square</option>
              <option value={MapType.Hex3D}>3D Hex</option>
              <option value={MapType.Square3D}>3D Square</option>
            </Form.Control>
          </Form.Group>
          {is3DMapType(ty) && (
            <Form.Group>
              <Form.Check type="checkbox" id="mapDefaultFloor" label="Default floor at Y=0"
                checked={defaultFloor} disabled={newMapControlsDisabled}
                onChange={e => setDefaultFloor(e.currentTarget.checked)} />
              {newMapControlsDisabled && (
                <Form.Text muted>
                  Default floor can only be set when the map is created.
                </Form.Text>
              )}
            </Form.Group>
          )}
          <Form.Group>
            <Form.Check type="checkbox" id="mapFfa" label="Free-for-all mode" checked={ffa}
              onChange={handleFfaChange} />
          </Form.Group>
          <Form.Group>
            <Form.Check type="checkbox" id="mapEnableGroupVision" label="Enable group vision"
              checked={enableGroupVision} onChange={handleEnableGroupVisionChange} />
            <Form.Text muted>
              When on, players see the line-of-sight of every token whose colour matches one
              of the colours of their assigned tokens or characters, even when no token is selected.
            </Form.Text>
          </Form.Group>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={handleClose}>Close</Button>
        <Button disabled={isSaveDisabled} variant="primary" onClick={doHandleSave}>
          <BusyElement normal="Save map" busy="Saving..." isBusy={isSaving} />
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

export default MapEditorModal;