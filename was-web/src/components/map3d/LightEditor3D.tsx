import { useEffect, useState } from 'react';

import {
  DEFAULT_LIGHT_RADIUS_3D,
  type ILight3D,
  MAX_LIGHT_RADIUS_3D,
  MIN_LIGHT_RADIUS_3D,
} from '@wallandshadow/shared';

import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';

import ColourSelection from '../ColourSelection';

export interface ILightEditor3DProps {
  show: boolean;
  light: ILight3D | undefined;
  defaultColour?: number;
  handleClose: () => void;
  handleDelete: () => void;
  handleSave: (colour: number, radius: number) => void;
}

export interface ILightEditor3DContentProps {
  isEditing: boolean;
  colour: number;
  setColour: (colour: number) => void;
  radiusInput: string;
  setRadiusInput: (value: string) => void;
  handleClose: () => void;
  handleDelete: () => void;
  handleSave: (colour: number, radius: number) => void;
}

export function LightEditor3DContent({
  isEditing,
  colour,
  setColour,
  radiusInput,
  setRadiusInput,
  handleClose,
  handleDelete,
  handleSave,
}: ILightEditor3DContentProps) {
  const parsedRadius = radiusInput.trim() === '' ? Number.NaN : Number(radiusInput);
  const isRadiusValid =
    Number.isInteger(parsedRadius) &&
    parsedRadius >= MIN_LIGHT_RADIUS_3D &&
    parsedRadius <= MAX_LIGHT_RADIUS_3D;
  const sliderValue = Number.isFinite(parsedRadius)
    ? Math.min(MAX_LIGHT_RADIUS_3D, Math.max(MIN_LIGHT_RADIUS_3D, Math.round(parsedRadius)))
    : DEFAULT_LIGHT_RADIUS_3D;

  const submitSave = () => {
    if (isRadiusValid) {
      handleSave(colour, parsedRadius);
    }
  };

  return (
    <>
      <Modal.Header closeButton>
        <Modal.Title>{isEditing ? 'Edit light' : 'Add light'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Form
          onSubmit={e => {
            e.preventDefault();
            submitSave();
          }}
        >
          <Form.Group className="mb-3">
            <Form.Label htmlFor="lightEditorRadius">
              Radius:{' '}
              <span className="text-muted">
                {isRadiusValid
                  ? `${parsedRadius} cells (${parsedRadius * 5} ft)`
                  : `enter ${MIN_LIGHT_RADIUS_3D}–${MAX_LIGHT_RADIUS_3D} cells`}
              </span>
            </Form.Label>
            <div className="d-flex align-items-center gap-3">
              <Form.Control
                id="lightEditorRadius"
                type="number"
                min={MIN_LIGHT_RADIUS_3D}
                max={MAX_LIGHT_RADIUS_3D}
                step={1}
                value={radiusInput}
                isInvalid={!isRadiusValid}
                style={{ width: '5.5rem' }}
                onChange={e => setRadiusInput(e.target.value)}
              />
              <Form.Range
                id="lightEditorRadiusRange"
                aria-label="Light radius slider"
                min={MIN_LIGHT_RADIUS_3D}
                max={MAX_LIGHT_RADIUS_3D}
                step={1}
                value={sliderValue}
                onChange={e => setRadiusInput(e.target.value)}
              />
            </div>
          </Form.Group>
          <Form.Group>
            <Form.Label className="d-block">Colour</Form.Label>
            <ColourSelection
              id="lightEditorColour"
              includeNegative={false}
              isVertical={false}
              selectedColour={colour}
              setSelectedColour={setColour}
            />
          </Form.Group>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        {isEditing && <Button variant="danger" onClick={handleDelete}>Delete</Button>}
        <Button variant="secondary" onClick={handleClose}>Cancel</Button>
        <Button variant="primary" disabled={!isRadiusValid} onClick={submitSave}>Save</Button>
      </Modal.Footer>
    </>
  );
}

function LightEditor3D({
  show,
  light,
  defaultColour = 0,
  handleClose,
  handleDelete,
  handleSave,
}: ILightEditor3DProps) {
  const [colour, setColour] = useState(defaultColour);
  const [radiusInput, setRadiusInput] = useState(String(DEFAULT_LIGHT_RADIUS_3D));

  useEffect(() => {
    if (show) {
      setColour(light?.colour ?? defaultColour);
      setRadiusInput(String(light?.radius ?? DEFAULT_LIGHT_RADIUS_3D));
    }
  }, [show, light, defaultColour]);

  return (
    <Modal show={show} onHide={handleClose}>
      <LightEditor3DContent
        isEditing={light !== undefined}
        colour={colour}
        setColour={setColour}
        radiusInput={radiusInput}
        setRadiusInput={setRadiusInput}
        handleClose={handleClose}
        handleDelete={handleDelete}
        handleSave={handleSave}
      />
    </Modal>
  );
}

export default LightEditor3D;
