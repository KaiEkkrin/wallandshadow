import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import Alert from 'react-bootstrap/Alert';
import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import { useNavigate } from 'react-router';
import { v7 as uuidv7 } from 'uuid';

import {
  IAdventureSummary,
  isRecord,
  isValidMapType,
  MAP_EXPORT_FORMAT,
  MapType,
  MAX_MAP_DESCRIPTION_LENGTH,
  MAX_MAP_NAME_LENGTH,
} from '@wallandshadow/shared';
import { logError } from '../services/consoleLogger';
import BusyElement from './BusyElement';
import { StatusContext } from './StatusContext';
import { UserContext } from './UserContext';

const INVALID_FILE_MESSAGE = "That file isn't a Wall & Shadow map export.";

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

interface IMapImportModalProps {
  show: boolean;
  adventures: IAdventureSummary[];
  handleClose: () => void;
}

function MapImportModal({ show, adventures, handleClose }: IMapImportModalProps) {
  const { api } = useContext(UserContext);
  const { toasts } = useContext(StatusContext);
  const navigate = useNavigate();

  const fileReadSeqRef = useRef(0);
  const importSeqRef = useRef(0);

  const [parsedFile, setParsedFile] = useState<unknown>(undefined);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mapTypeLabel, setMapTypeLabel] = useState('');
  const [adventureId, setAdventureId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);

  const clearParsedFile = useCallback(() => {
    setParsedFile(undefined);
    setName('');
    setDescription('');
    setMapTypeLabel('');
  }, []);

  // Reset modal fields and discard any pending file reads or imports on visibility changes/unmount.
  useEffect(() => {
    fileReadSeqRef.current += 1;
    importSeqRef.current += 1;
    clearParsedFile();
    setError(undefined);
    setIsSaving(false);
    if (!show) {
      setAdventureId(undefined);
    }
    return () => {
      fileReadSeqRef.current += 1;
      importSeqRef.current += 1;
    };
  }, [show, clearParsedFile]);

  // Keep adventure selection valid if the owned-adventures list updates while open.
  useEffect(() => {
    if (!show) {
      return;
    }
    setAdventureId(prev => (prev !== undefined && adventures.some(a => a.id === prev) ? prev : adventures[0]?.id));
  }, [show, adventures]);

  const handleFileChange = useCallback(async (file: File | undefined) => {
    const seq = ++fileReadSeqRef.current;
    if (file === undefined) {
      clearParsedFile();
      setError(undefined);
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch (readError: unknown) {
      if (seq !== fileReadSeqRef.current) {
        return;
      }
      logError('Failed to read map import file', readError);
      clearParsedFile();
      setError('Could not read the selected file.');
      return;
    }

    if (seq !== fileReadSeqRef.current) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      clearParsedFile();
      setError(INVALID_FILE_MESSAGE);
      return;
    }

    if (!isRecord(parsed) || parsed.format !== MAP_EXPORT_FORMAT) {
      clearParsedFile();
      setError(INVALID_FILE_MESSAGE);
      return;
    }

    setParsedFile(parsed);
    setError(undefined);
    if (isRecord(parsed.map)) {
      setName(typeof parsed.map.name === 'string' ? parsed.map.name.slice(0, MAX_MAP_NAME_LENGTH) : '');
      setDescription(
        typeof parsed.map.description === 'string'
          ? parsed.map.description.slice(0, MAX_MAP_DESCRIPTION_LENGTH)
          : '',
      );
      setMapTypeLabel(isValidMapType(parsed.map.ty) ? formatMapType(parsed.map.ty) : '');
    } else {
      setName('');
      setDescription('');
      setMapTypeLabel('');
    }
  }, [clearParsedFile]);

  const handleImport = useCallback(() => {
    if (
      api === undefined ||
      parsedFile === undefined ||
      adventureId === undefined ||
      name.trim().length === 0
    ) {
      return;
    }

    const seq = ++importSeqRef.current;
    setIsSaving(true);
    setError(undefined);
    api.importMap(adventureId, parsedFile, name.trim(), description)
      .then(({ id, skipped }) => {
        if (seq !== importSeqRef.current) {
          return;
        }
        handleClose();
        if (skipped > 0) {
          toasts.next({
            id: uuidv7(),
            record: {
              title: 'Map imported',
              message: `${skipped} items were skipped because they weren't valid.`,
            },
          });
        }
        navigate('/adventure/' + adventureId + '/map/' + id, { replace: true });
      })
      .catch((e: unknown) => {
        logError('Failed to import map', e);
        if (seq !== importSeqRef.current) {
          return;
        }
        const message = (e instanceof Error ? e.message : String(e)) || 'Unexpected error';
        setError(message);
        setIsSaving(false);
      });
  }, [api, parsedFile, adventureId, name, description, handleClose, toasts, navigate]);

  const isImportDisabled =
    parsedFile === undefined ||
    adventureId === undefined ||
    name.trim().length === 0 ||
    isSaving ||
    api === undefined;

  return (
    <Modal
      show={show}
      onHide={isSaving ? undefined : handleClose}
      backdrop={isSaving ? 'static' : true}
      keyboard={!isSaving}
    >
      <Modal.Header closeButton={!isSaving}>
        <Modal.Title>Import map</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Form onSubmit={(e) => { e.preventDefault(); }}>
          <Form.Group>
            <Form.Label htmlFor="mapImportFileInput">Map export file</Form.Label>
            <Form.Control
              id="mapImportFileInput"
              type="file"
              accept=".json,application/json"
              disabled={isSaving}
              onChange={e => {
                const target = e.currentTarget;
                const file = target instanceof HTMLInputElement ? target.files?.[0] : undefined;
                handleFileChange(file).catch((err: unknown) => {
                  logError('Failed to handle map import file selection', err);
                  clearParsedFile();
                  setError('Could not read the selected file.');
                });
              }}
            />
          </Form.Group>
          {error !== undefined && (
            <Alert variant="danger" className="mt-2 mb-0">{error}</Alert>
          )}
          {parsedFile !== undefined && (
            <>
              <Form.Group className="mt-2">
                <Form.Label htmlFor="mapImportNameInput">Map name</Form.Label>
                <Form.Control
                  id="mapImportNameInput"
                  type="text"
                  maxLength={MAX_MAP_NAME_LENGTH}
                  value={name}
                  disabled={isSaving}
                  onChange={e => setName(e.target.value)}
                />
              </Form.Group>
              {adventures.length > 1 && (
                <Form.Group className="mt-2">
                  <Form.Label htmlFor="mapImportAdventureSelect">Adventure this map is in</Form.Label>
                  <Form.Control
                    id="mapImportAdventureSelect"
                    as="select"
                    value={adventureId ?? ''}
                    disabled={isSaving}
                    onChange={e => setAdventureId(e.target.value)}
                  >
                    {adventures.map(a => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </Form.Control>
                </Form.Group>
              )}
              <Form.Group className="mt-2">
                <Form.Label htmlFor="mapImportDescriptionInput">Map description</Form.Label>
                <Form.Control
                  id="mapImportDescriptionInput"
                  as="textarea"
                  rows={4}
                  maxLength={MAX_MAP_DESCRIPTION_LENGTH}
                  value={description}
                  disabled={isSaving}
                  onChange={e => setDescription(e.target.value)}
                />
              </Form.Group>
              {mapTypeLabel.length > 0 && (
                <Form.Group className="mt-2">
                  <Form.Label htmlFor="mapImportType">Map type</Form.Label>
                  <Form.Control id="mapImportType" type="text" value={mapTypeLabel} readOnly disabled />
                </Form.Group>
              )}
            </>
          )}
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={handleClose} disabled={isSaving}>Close</Button>
        <Button disabled={isImportDisabled} variant="primary" onClick={handleImport}>
          <BusyElement normal="Import map" busy="Importing..." isBusy={isSaving} />
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

export default MapImportModal;
