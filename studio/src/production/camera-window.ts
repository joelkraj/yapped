/**
 * The clean camera window OBS captures (docs/studio/sources.md).
 *
 * The studio keeps the camera: Chrome opens it once and records the original as it always has. This
 * window shows the same picture, from the same stream, with nothing else on it, so OBS can take it with
 * a window capture that matches this window's title and nothing else. The camera is never opened a
 * second time, so nothing fights over the device.
 */

/** The page title; Chrome adds " - Google Chrome" to the window's own title, which is what OBS matches. */
export const CAMERA_WINDOW_TITLE = 'Yapped camera';

let popup: Window | null = null;

/** Open the camera window (from a click: browsers only allow a new window then) and show `stream` in it. */
export function openCameraWindow(stream: MediaStream | null): boolean {
  if (!popup || popup.closed) {
    // A blank window opened from here is on the studio's own origin, so its page can be written from here
    // and handed the studio's stream directly.
    popup = window.open('', 'yapped-camera', 'popup,width=1280,height=720');
    if (!popup) return false;
    const doc = popup.document;
    doc.title = CAMERA_WINDOW_TITLE;
    doc.body.style.cssText = 'margin:0;background:#000;overflow:hidden';
    const video = doc.createElement('video');
    video.id = 'camera';
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = 'display:block;width:100vw;height:100vh;object-fit:cover';
    doc.body.replaceChildren(video);
  }
  showInCameraWindow(stream);
  popup.focus();
  return true;
}

/** Point an open camera window at a new stream, or at nothing (black) between sessions. */
export function showInCameraWindow(stream: MediaStream | null): void {
  if (!popup || popup.closed) return;
  const video = popup.document.getElementById('camera') as HTMLVideoElement | null;
  if (!video) return;
  // The picture only: the window makes no sound, so OBS cannot take the mic a second time through it.
  video.srcObject = stream && stream.getVideoTracks().length ? new MediaStream(stream.getVideoTracks()) : null;
}

/**
 * Whether the camera window is there for OBS: closed, hidden (Chrome says its page is not visible, as when
 * it is minimised), or visible. Whether Chrome also reports a window covered by others as hidden depends
 * on the PC, so 'visible' is not a promise that nothing covers it.
 */
export function cameraWindowState(): 'closed' | 'hidden' | 'visible' {
  if (!popup || popup.closed) return 'closed';
  try {
    return popup.document.visibilityState === 'hidden' ? 'hidden' : 'visible';
  } catch {
    // A window that can no longer be read is as good as closed for OBS.
    return 'closed';
  }
}
