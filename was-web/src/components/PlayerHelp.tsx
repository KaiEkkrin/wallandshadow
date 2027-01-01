import * as React from 'react';

import ExpansionToggle from './ExpansionToggle';

import Accordion from 'react-bootstrap/Accordion';
import Card from 'react-bootstrap/Card';

import { faCubes, faImages, faMapMarker } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

interface IHelpItemProps {
  children: React.ReactNode;
}

function HelpItem(props: IHelpItemProps) {
  return (
    <Card className="Map-help-card" text="white">
      <Card.Header>
        {props.children}
      </Card.Header>
    </Card>
  );
}

interface IExpandingHelpItemProps extends IHelpItemProps {
  eventKey: string;
  summary: React.ReactNode;
  children: React.ReactNode;
}

function ExpandingHelpItem(props: IExpandingHelpItemProps) {
  return (
    <Card className="Map-help-card" text="white">
      <ExpansionToggle direction="down" eventKey={props.eventKey}>{props.summary}</ExpansionToggle>
      <Accordion.Collapse eventKey={props.eventKey}>
        <Card.Body>{props.children}</Card.Body>
      </Accordion.Collapse>
    </Card>
  );
}

const playerHelpTitle = (
  <div><b>Drag</b> a token to move it, or an empty space to move the view.</div>
);

const playerHelpBody = (
  <div>
    <b>Shift-drag</b> to select one or more tokens.<br />
    <b>Arrow keys</b> move the currently selected token(s).<br />
    <b>Ctrl-drag</b> an empty space to rotate the map.<br />
    <b>O</b> to cycle through your assigned tokens or reset to the map origin.<br />
    <b>Esc</b> to cancel.<br />
      Double-click a note marker <FontAwesomeIcon icon={faMapMarker} color="white" /> to toggle it on or off.
  </div>
);

const basicPlayerHelp = (
  <HelpItem key="p1">
    {playerHelpTitle}
    {playerHelpBody}
  </HelpItem>
);

const ownerHelp = [
  (<ExpandingHelpItem key="p1" eventKey="0" summary={playerHelpTitle}>
    {playerHelpBody}
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o1" eventKey="1" summary={(<div><b>Right-click</b> to bring up the context menu.</div>)}>
    The context menu enables you to create and edit tokens and notes, and also switch to one of the paint modes.
    Edit a token to assign it to a player.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o2" eventKey="2" summary={(<div><b>T</b> to add or edit tokens.</div>)}>
    Adds a token to the map, or edits an existing token.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o3" eventKey="3" summary={(<div><b>C</b> to add or edit character tokens.</div>)}>
    Adds a player character's token to the map, or edits an existing token.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o4" eventKey="4" summary={(<div><b>N</b> to add or edit notes.</div>)}>
    Adds a note to the map, or edits an existing note.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o5" eventKey="5" summary={(<div><b>A</b> to start painting an area.</div>)}>
    Paints an area in the currently selected colour.
    While in this mode, <b>drag</b> to paint freehand, or <b>Shift-drag</b> to paint a rectangle.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o6" eventKey="6" summary={(<div><b>W</b> to start painting a wall.</div>)}>
    Paints a wall in the currently selected colour.
    While in this mode, <b>drag</b> to paint freehand, or <b>Shift-drag</b> to paint a wall enclosing a rectangle.
    Players cannot move their tokens through walls.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o7" eventKey="7" summary={(<div><b>R</b> to start painting a room.</div>)}>
    Paints an enclosed room with walls in the currently selected colour.
    While in this mode, <b>drag</b> to combine it with any other room you drag over, or <b>Shift-drag</b> to
    take the area you drag over away from any other existing room.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o8" eventKey="8" summary={(<div><b>I</b> to add an image.</div>)}>
    Adds an image to the map background.  To move, edit and delete these images, tap the Image layer icon
    &nbsp;<FontAwesomeIcon icon={faImages} color="white" /> to switch to the image layer, and the Object layer icon
    &nbsp;<FontAwesomeIcon icon={faCubes} color="white" /> to switch back out again.
    While in the Image layer, drag to move images or their control points with grid snapping, or hold Shift
    and drag to disable grid snapping.
  </ExpandingHelpItem>),
  (<HelpItem key="o9">
    <b>Del</b> to delete the currently selected token(s).
  </HelpItem>),
];

const playerHelp3DBody = (
  <div>
    <b>Shift-drag</b> to select one or more tokens.<br />
    <b>Arrow keys</b> move the selected token(s) or pan the view.<br />
    <b>Ctrl-drag</b> or <b>middle-drag</b> to rotate the camera.<br />
    <b>Q / E</b> (or <b>PageDown / PageUp</b>) to step the active Y-plane down / up.<br />
    <b>V</b> to toggle between 3D Perspective and Top-Down view.<br />
    <b>O</b> to cycle through your assigned tokens or reset to the map origin.<br />
    <b>Esc</b> to cancel or return to Select mode.<br />
      Double-click a note marker <FontAwesomeIcon icon={faMapMarker} color="white" /> to toggle it on or off.
  </div>
);

const basicPlayerHelp3D = (
  <HelpItem key="p1-3d">
    {playerHelpTitle}
    {playerHelp3DBody}
  </HelpItem>
);

const ownerHelp3D = [
  (<ExpandingHelpItem key="p1-3d" eventKey="0" summary={playerHelpTitle}>
    {playerHelp3DBody}
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o1-3d" eventKey="1" summary={(<div><b>Right-click</b> to bring up the context menu.</div>)}>
    The context menu enables you to create and edit tokens, notes, and lights, target the camera at a cell, and switch paint modes.
    Edit a token to assign it to a player.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o2-3d" eventKey="2" summary={(<div><b>S</b> to select and move tokens.</div>)}>
    Click or <b>Shift-drag</b> to select tokens, drag a token onto any visible floor to move it (including across Y levels), or drag empty space to pan.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o3-3d" eventKey="3" summary={(<div><b>T</b> to add or edit tokens.</div>)}>
    Adds a token on a floor cell, or edits an existing token.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o4-3d" eventKey="4" summary={(<div><b>C</b> to add or edit character tokens.</div>)}>
    Adds a player character's token to the map, or edits an existing token.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o5-3d" eventKey="5" summary={(<div><b>N</b> to add or edit notes.</div>)}>
    Adds a note on the active Y-plane, or edits an existing note.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o6-3d" eventKey="6" summary={(<div><b>W</b> to start painting walls.</div>)}>
    Paints vertical walls on the active Y-plane in the selected colour (<b>drag</b> to draw continuously).
    Use <b>Z / X</b> (or <b>[ / ]</b>) or <b>1–6</b> to change wall height, <b>Q / E</b> (or <b>PageDown / PageUp</b>) to change Y-plane, and <b>D</b> (or <b>`</b>) to toggle Eraser.
    Players cannot move or see through solid walls.
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o7-3d" eventKey="7" summary={(<div><b>F</b> to start painting floors.</div>)}>
    Paints horizontal floor tiles on the active Y-plane (<b>drag</b> freehand or <b>Shift-drag</b> a rectangle).
    Use <b>Z / X</b> (or <b>[ / ]</b>) or <b>1–5</b> to change brush size, <b>Q / E</b> (or <b>PageDown / PageUp</b>) to change Y-plane, and <b>D</b> (or <b>`</b>) to toggle Eraser (punching holes in the Y=0 default floor).
  </ExpandingHelpItem>),
  (<ExpandingHelpItem key="o8-3d-lights" eventKey="8" summary={(<div><b>L</b> to place and edit lights.</div>)}>
    Click a solid wall or floor face to place a light in the selected colour, or click an existing light to edit its colour and radius.
    Hold <b>Shift</b> to flip the light onto the opposite side of a wall or floor, or press <b>D</b> (or <b>`</b>) to toggle Eraser.
  </ExpandingHelpItem>),
  (<HelpItem key="o8-3d">
    <b>Del</b> to delete the currently selected token(s).
  </HelpItem>),
];

interface IPlayerHelpProps {
  canDoAnything: boolean;
  is3D?: boolean;
}

function PlayerHelp(props: IPlayerHelpProps) {
  if (props.is3D) {
    return props.canDoAnything ? (
      <Accordion defaultActiveKey="0">
        {ownerHelp3D}
      </Accordion>
    ) : basicPlayerHelp3D;
  }

  return props.canDoAnything ? (
    <Accordion defaultActiveKey="0">
      {ownerHelp}
    </Accordion>
  ) : basicPlayerHelp;
}

export default PlayerHelp;