import Card from 'react-bootstrap/Card';
import { Link } from 'react-router';

export interface IUnsupported3DBrowserProps {
  adventureId?: string;
  reason: 'safari' | 'no-gpu';
  message: string;
}

function Unsupported3DBrowser({ adventureId, reason, message }: IUnsupported3DBrowserProps) {
  const heading =
    reason === 'safari'
      ? 'Safari is not supported for 3D maps'
      : '3D graphics unavailable';
  const backTo = adventureId ? `/adventure/${adventureId}` : '/';
  const backLabel = adventureId ? 'Back to adventure' : 'Back to home';

  return (
    <div className="d-flex align-items-center justify-content-center h-100 w-100 p-4">
      <Card bg="dark" text="white" border="secondary" style={{ maxWidth: '34rem' }}>
        <Card.Header as="h5">{heading}</Card.Header>
        <Card.Body>
          <Card.Text>{message}</Card.Text>
          <Card.Text className="text-muted small">
            3D maps require desktop Chromium (such as Chrome, Edge, or Brave) on Windows or Linux
            with WebGPU or WebGL2 graphics support.
          </Card.Text>
          <Link className="btn btn-primary" to={backTo}>{backLabel}</Link>
        </Card.Body>
      </Card>
    </div>
  );
}

export default Unsupported3DBrowser;
