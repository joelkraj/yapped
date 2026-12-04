import { useEffect, useMemo, type RefObject } from 'react';
import { openCameraWindow, showInCameraWindow } from './camera-window';

/**
 * The show: its rundown of segments, the program scene, OBS and destination health. Shown on the Live
 * screen. (Filled in by the live-program work.)
 *
 * With ?obs=1 it offers the clean camera window that OBS's "Yapped" scenes capture. Without it, nothing
 * shows and nothing changes.
 */
export function ShowPanel({ status, camera }: { status: 'idle' | 'connecting' | 'live' | 'saving'; camera?: RefObject<MediaStream | null> }) {
  const forObs = useMemo(() => new URLSearchParams(window.location.search).get('obs') === '1', []);

  // A camera window left open follows each session's camera, and goes black between them.
  useEffect(() => {
    if (status === 'live') showInCameraWindow(camera?.current ?? null);
    else if (status === 'idle') showInCameraWindow(null);
  }, [status, camera]);

  if (!forObs) return null;
  return (
    <section className="show-panel">
      <button type="button" onClick={() => openCameraWindow(camera?.current ?? null)}>
        Camera window for OBS
      </button>
      <p className="meta">Keep it open and uncovered while recording: OBS takes the camera from this window, and shows nothing if it is closed.</p>
    </section>
  );
}
