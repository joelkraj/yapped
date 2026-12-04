/**
 * What preflight is told about the camera and microphone: what the browser actually gave when the
 * chosen ones were opened, not what is chosen in Setup. A device that could not be opened (none
 * connected, no permission, the chosen one unplugged) is reported as not open, and one the browser
 * opened without naming it is reported with an empty name, so the engine's preflight warns. Nothing
 * here says "ok" for a device nobody looked at.
 */

export interface CameraSeen {
  label: string;
  deviceId?: string;
  groupId?: string;
  width?: number;
  height?: number;
  frameRate?: number;
}
export interface MicSeen {
  label: string;
  deviceId?: string;
  groupId?: string;
  sampleRate?: number;
  channelCount?: number;
}
export interface DevicesSeen {
  camera: CameraSeen | null;
  mic: MicSeen | null;
}

/** The part of a browser track this reads (a MediaStreamTrack has all of it). */
interface TrackLike {
  label: string;
  getSettings(): { deviceId?: string; groupId?: string; width?: number; height?: number; frameRate?: number; sampleRate?: number; channelCount?: number };
  stop(): void;
}
interface StreamLike {
  getTracks(): TrackLike[];
}
type Constraints = { video?: MediaTrackConstraints | false; audio?: MediaTrackConstraints | false };
export interface MediaLike {
  getUserMedia(constraints: Constraints): Promise<StreamLike>;
}

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>;

/** Open one kind of device for a moment and say what came back; null when it would not open. */
async function openOnce<T>(media: MediaLike, constraints: Constraints, read: (track: TrackLike) => T): Promise<T | null> {
  let stream: StreamLike;
  try {
    stream = await media.getUserMedia(constraints);
  } catch {
    return null;
  }
  const tracks = stream.getTracks();
  try {
    return tracks[0] ? read(tracks[0]) : null;
  } finally {
    // (Only looked at: the recording opens its own when it starts.)
    for (const track of tracks) track.stop();
  }
}

/**
 * Open the chosen camera and microphone, each on its own (one failing does not hide the other), read
 * their names and settings, and close them again.
 */
export async function seeDevices(media: MediaLike, camera: MediaTrackConstraints, mic: MediaTrackConstraints): Promise<DevicesSeen> {
  const [cameraSeen, micSeen] = await Promise.all([
    openOnce(media, { video: camera }, (track): CameraSeen => {
      const s = track.getSettings();
      return { label: track.label, ...defined({ deviceId: s.deviceId, groupId: s.groupId, width: s.width, height: s.height, frameRate: s.frameRate }) };
    }),
    openOnce(media, { audio: mic }, (track): MicSeen => {
      const s = track.getSettings();
      return { label: track.label, ...defined({ deviceId: s.deviceId, groupId: s.groupId, sampleRate: s.sampleRate, channelCount: s.channelCount }) };
    }),
  ]);
  return { camera: cameraSeen, mic: micSeen };
}
