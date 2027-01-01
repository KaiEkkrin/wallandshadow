import { useCallback, useContext, useMemo, useState } from 'react';
import '../App.css';

import MapCards from './MapCards';
import MapCloneModal from './MapCloneModal';
import MapEditorModal from './MapEditorModal';
import MapImportModal from './MapImportModal';
import { StatusContext } from './StatusContext';
import { UserContext } from './UserContext';

import { IMapSummary, IMap, IAdventureSummary, mapExportFileName } from '@wallandshadow/shared';
import { logError } from '../services/consoleLogger';

import Button from 'react-bootstrap/Button';
import Modal from 'react-bootstrap/Modal';
import { useNavigate } from 'react-router';

import { v7 as uuidv7 } from 'uuid';
import fluent from 'fluent-iterable';

interface IMapCollectionProps {
  adventures: IAdventureSummary[];
  maps: IMapSummary[];
  showNewMap: boolean;
  deleteMap?: ((id: string) => void) | undefined;
  pickImage?: ((map: IMapSummary) => void) | undefined;
}

function MapCollection({ adventures, maps, showNewMap, deleteMap, pickImage }: IMapCollectionProps) {
  const { toasts } = useContext(StatusContext);
  const { api, user } = useContext(UserContext);
  const navigate = useNavigate();

  const [showCloneMap, setShowCloneMap] = useState(false);
  const [showDeleteMap, setShowDeleteMap] = useState(false);
  const [showEditMap, setShowEditMap] = useState(false);
  const [showImportMap, setShowImportMap] = useState(false);

  // Clone map state
  const cloneAdventure = useMemo(
    () => fluent(adventures).first(),
    [adventures]
  );
  const [cloneSourceMap, setCloneSourceMap] = useState<IMapSummary | undefined>(undefined);

  // Edit map state
  const [editId, setEditId] = useState<string | undefined>(undefined);
  const [editName, setEditName] = useState("");

  const canDeleteMap = useMemo(() => deleteMap !== undefined, [deleteMap]);

  const handleNewMapClick = useCallback(() => {
    setShowEditMap(true);
  }, [setShowEditMap]);

  const handleImportMapClick = useCallback(() => {
    setShowImportMap(true);
  }, [setShowImportMap]);

  const handleCloneMapClick = useCallback((m: IMapSummary) => {
    setCloneSourceMap(m);
    setShowCloneMap(true);
  }, [setCloneSourceMap, setShowCloneMap]);

  const handleExportMapClick = useCallback(async (m: IMapSummary) => {
    if (api === undefined) {
      return;
    }

    try {
      const file = await api.exportMap(m.adventureId, m.id);
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      try {
        a.href = url;
        a.download = mapExportFileName(file.map.name);
        document.body.appendChild(a);
        a.click();
      } finally {
        a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (e: unknown) {
      logError('Failed to export map', e);
      const message = (e instanceof Error ? e.message : String(e)) || 'Unexpected error';
      toasts.next({
        id: uuidv7(),
        record: {
          title: 'Error exporting map',
          message,
        },
      });
    }
  }, [api, toasts]);

  const handleDeleteMapClick = useCallback((m: IMapSummary) => {
    setEditId(m.id);
    setEditName(m.name);
    setShowDeleteMap(true);
  }, [setEditId, setEditName, setShowDeleteMap]);

  const handleModalClose = useCallback(() => {
    setEditId(undefined);
    setShowCloneMap(false);
    setShowDeleteMap(false);
    setShowEditMap(false);
    setShowImportMap(false);
  }, [setEditId, setShowCloneMap, setShowDeleteMap, setShowEditMap, setShowImportMap]);

  const handleNewMapSave = useCallback(async (adventureId: string, map: IMap) => {
    if (api === undefined) {
      return;
    }

    try {
      const id = await api.createMap(adventureId, {
        name: map.name,
        description: map.description,
        ty: map.ty,
        ffa: map.ffa,
        enableGroupVision: map.enableGroupVision,
        options3d: map.options3d,
      });
      navigate('/adventure/' + adventureId + '/map/' + id, { replace: true });
    } catch (e: unknown) {
      handleModalClose();
      logError('Failed to create map', e);
      const message = e instanceof Error ? e.message : String(e);
      if (message) {
        toasts.next({ id: uuidv7(), record: {
          title: "Error creating map", message: message
        }});
      }
    }
  }, [handleModalClose, navigate, toasts, api]);

  const handleDeleteMapSave = useCallback(() => {
    if (editId !== undefined) {
      deleteMap?.(editId);
    }

    handleModalClose();
  }, [editId, handleModalClose, deleteMap]);

  // The only adventures available for new maps are ones that we own
  const newMapAdventures = useMemo(
    () => adventures.filter(a => a.owner === user?.uid),
    [adventures, user]
  );

  return (
    <div>
      <MapCards showNewMapCard={showNewMap} createMap={handleNewMapClick}
        importMap={handleImportMapClick}
        adventures={adventures} maps={maps}
        cloneMap={canDeleteMap ? handleCloneMapClick : undefined}
        exportMap={canDeleteMap ? handleExportMapClick : undefined}
        deleteMap={canDeleteMap ? handleDeleteMapClick : undefined}
        pickImage={pickImage} />
      <MapCloneModal show={showCloneMap} adventure={cloneAdventure} sourceMap={cloneSourceMap}
        handleClose={handleModalClose} />
      <MapEditorModal show={showEditMap} adventures={newMapAdventures} map={undefined}
        handleClose={handleModalClose} handleSave={handleNewMapSave} />
      <MapImportModal show={showImportMap} adventures={newMapAdventures}
        handleClose={handleModalClose} />
      <Modal show={showDeleteMap} onHide={handleModalClose}>
        <Modal.Header closeButton>
          <Modal.Title>Delete map</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>Do you really want to delete {editName}?</p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={handleModalClose}>Cancel</Button>
          <Button variant="danger" onClick={handleDeleteMapSave}>
            Yes, delete map!
            </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}

export default MapCollection;