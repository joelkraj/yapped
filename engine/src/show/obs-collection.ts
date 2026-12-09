import { createHash } from 'node:crypto';
import type { ProgramScene } from '@yapped/shared';
import { OBS_SCENES } from './obs-link.js';

/**
 * The "Yapped" scene collection and profile for OBS 33, made as files Joel imports by hand (Scene
 * Collection, Import; Profile, Import). Nothing here writes into OBS's own settings, and the collection
 * and profile he already has ("Just Chatting", "shorts_factory") are never touched.
 *
 * The camera arrangement (docs/studio/sources.md says why): the studio keeps the camera. Chrome opens it
 * once, records the 4K original as it always has, and shows the same picture in a small clean window of
 * its own ("Yapped camera"). OBS captures that one window, and only that one: the match is on its exact
 * title, so if the window is missing OBS shows nothing rather than another studio window. Each scene is
 * then the camera under the program page, which leaves a clear hole where the camera goes.
 *
 * Sound: the creator's mic is opened by OBS as well (Windows lets more than one program read a mic), and
 * the studio's own sound (the cohost, the reader, effects) is taken from Chrome by OBS's application
 * capture. Both go to the program mix on track 1 and each to a track of its own (2 and 3) in the
 * recording. OBS plays neither back, desktop sound is not captured, and the program page makes no sound,
 * so nothing is heard twice.
 */

/** OBS 33.0.1, as OBS writes its version into the sources it saves. */
const OBS_VERSION = (33 << 24) | (0 << 16) | 1;

/** The audio tracks: 1 is what goes out, 2 and 3 are kept apart in the recording for the edit. */
export const TRACKS = { program: 1, mic: 2, studio: 3 } as const;
const track = (...numbers: number[]) => numbers.reduce((mask, n) => mask | (1 << (n - 1)), 0);

/** Where the program page leaves room for the camera, per scene (studio/src/program/program.css). */
export const CAMERA_HOLES: Record<ProgramScene, { x: number; y: number; width: number; height: number } | null> = {
  challenge: { x: 48, y: 48, width: 1056, height: 594 },
  conversation: { x: 48, y: 48, width: 1280, height: 720 },
  chat: { x: 48, y: 48, width: 960, height: 540 },
  break: null,
  ending: { x: 48, y: 48, width: 768, height: 432 },
  // Small, top right: the big place on the left is for what is being reacted to.
  react: { x: 1416, y: 48, width: 456, height: 256 },
};

const SCENE_ORDER: ProgramScene[] = ['challenge', 'conversation', 'chat', 'react', 'break', 'ending'];

export const SOURCE_NAMES = {
  program: 'Yapped program',
  camera: 'Yapped camera window',
  mic: 'Creator mic',
  studio: 'Studio sound (cohost, reader, effects)',
} as const;

export interface CollectionOptions {
  /** The program page's address, key and all (the engine gives it at /api/show/program). */
  programUrl: string;
  /** The studio's camera window, as Windows names it. */
  cameraWindow: { title: string; windowClass: string; exe: string };
  /** The WASAPI id of the creator's mic, or "default" for Windows' default recording device. */
  micDevice: string;
  /** The program running the studio, whose sound OBS takes (Chrome). */
  studioExe: string;
  /** Canvas frames per second. */
  fps: number;
}

export const DEFAULT_COLLECTION: Omit<CollectionOptions, 'programUrl'> = {
  cameraWindow: { title: 'Yapped camera - Google Chrome', windowClass: 'Chrome_WidgetWin_1', exe: 'chrome.exe' },
  micDevice: 'default',
  studioExe: 'chrome.exe',
  fps: 30,
};

/** OBS's way of writing a window: title, class and program joined by colons, with # and : escaped. */
export function obsWindow(title: string, windowClass: string, exe: string): string {
  const escape = (part: string) => part.replace(/#/g, '#22').replace(/:/g, '#3A');
  return [title, windowClass, exe].map(escape).join(':');
}

/** A stable id per name, so making the collection again gives the same file. */
function uuid(name: string): string {
  const hex = createHash('sha256').update(`yapped-obs:${name}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function source(name: string, id: string, settings: Record<string, unknown>, mixers: number) {
  return {
    prev_ver: OBS_VERSION,
    name,
    uuid: uuid(name),
    id,
    versioned_id: id,
    settings,
    mixers,
    sync: 0,
    flags: 0,
    volume: 1.0,
    balance: 0.5,
    enabled: true,
    muted: false,
    'push-to-mute': false,
    'push-to-mute-delay': 0,
    'push-to-talk': false,
    'push-to-talk-delay': 0,
    hotkeys: {},
    deinterlace_mode: 0,
    deinterlace_field_order: 0,
    // OBS plays none of these back: the creator hears the studio, never OBS, so nothing echoes.
    monitoring_type: 0,
    private_settings: {},
  };
}

function item(id: number, name: string, place: { x: number; y: number; width: number; height: number } | null) {
  return {
    name,
    source_uuid: uuid(name),
    visible: true,
    locked: true,
    rot: 0.0,
    pos: { x: place?.x ?? 0, y: place?.y ?? 0 },
    scale: { x: 1.0, y: 1.0 },
    // Top left.
    align: 5,
    // A camera is fitted inside its hole, whole (scale to inner bounds); the page is placed as it is.
    bounds_type: place ? 2 : 0,
    bounds_align: 0,
    bounds: { x: place?.width ?? 0, y: place?.height ?? 0 },
    crop_left: 0,
    crop_top: 0,
    crop_right: 0,
    crop_bottom: 0,
    id,
    group_item_backup: false,
    scale_filter: 'disable',
    blend_method: 'default',
    blend_type: 'normal',
    show_transition: { duration: 0 },
    hide_transition: { duration: 0 },
    private_settings: {},
  };
}

function scene(name: string, items: ReturnType<typeof item>[]) {
  return {
    ...source(name, 'scene', { custom_size: false, id_counter: items.length, items }, 0),
    // A scene has no sound of its own.
    mixers: 0,
  };
}

export function buildCollection(options: CollectionOptions) {
  const { cameraWindow } = options;
  const sources: Record<string, unknown>[] = [
    // One page for every scene, so changing scene never reloads it; it follows the program's scene itself.
    source(SOURCE_NAMES.program, 'browser_source', {
      url: options.programUrl,
      is_local_file: false,
      width: 1920,
      height: 1080,
      fps_custom: false,
      fps: options.fps,
      // The page makes no sound, and OBS is not asked to take any from it.
      reroute_audio: false,
      restart_when_active: false,
      shutdown: false,
      // The page gets no say over OBS.
      webpage_control_level: 0,
      css: 'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }',
    }, 0),
    source(SOURCE_NAMES.camera, 'window_capture', {
      window: obsWindow(cameraWindow.title, cameraWindow.windowClass, cameraWindow.exe),
      // 1 is "window title must match": no fallback to another Chrome window, so a missing camera
      // window is blank, never the studio with its directions on it.
      priority: 1,
      // Windows Graphics Capture: the only method that sees Chrome's GPU-drawn windows.
      method: 2,
      cursor: false,
      client_area: true,
      force_sdr: false,
      compatibility: false,
      capture_audio: false,
    }, 0),
    source(SOURCE_NAMES.mic, 'wasapi_input_capture', { device_id: options.micDevice, use_device_timing: false }, track(TRACKS.program, TRACKS.mic)),
    source(SOURCE_NAMES.studio, 'wasapi_process_output_capture', {
      window: obsWindow('Yapped', cameraWindow.windowClass, options.studioExe),
      // 2 is "match the program": the sound of the whole of Chrome, whatever its windows are called.
      priority: 2,
    }, track(TRACKS.program, TRACKS.studio)),
  ];
  for (const which of SCENE_ORDER) {
    const hole = CAMERA_HOLES[which];
    const items = [
      // Bottom first: the camera under the page, showing through the page's hole.
      ...(hole ? [item(1, SOURCE_NAMES.camera, hole)] : []),
      item(2, SOURCE_NAMES.program, null),
      item(3, SOURCE_NAMES.mic, null),
      item(4, SOURCE_NAMES.studio, null),
    ];
    sources.push(scene(OBS_SCENES[which], items));
  }
  const first = OBS_SCENES.challenge;
  return {
    name: 'Yapped',
    current_scene: first,
    current_program_scene: first,
    scene_order: SCENE_ORDER.map((which) => ({ name: OBS_SCENES[which] })),
    sources,
    groups: [],
    quick_transitions: [],
    transitions: [],
    saved_projectors: [],
    current_transition: 'Fade',
    transition_duration: 300,
    preview_locked: false,
    scaling_enabled: false,
    scaling_level: 0,
    scaling_off_x: 0.0,
    scaling_off_y: 0.0,
    modules: {},
  };
}

export interface ProfileOptions {
  /** Where OBS writes the program recording. */
  recordPath: string;
  fps: number;
}

/**
 * The "Yapped" profile: a 1920x1080 canvas, NVENC on the graphics card (the CPU is left to the studio and
 * the renders), and hybrid MP4, which OBS 33 writes so that a recording cut off by a crash or a power cut
 * still opens. Three audio tracks are recorded; the stream (if Joel ever starts one) carries track 1 only.
 * No stream service is set here: where a stream goes stays in OBS, set by Joel.
 */
export function buildProfile(options: ProfileOptions): { 'basic.ini': string; 'recordEncoder.json': string } {
  const lines = [
    '[General]',
    'Name=Yapped',
    '',
    '[Video]',
    'BaseCX=1920',
    'BaseCY=1080',
    'OutputCX=1920',
    'OutputCY=1080',
    'FPSType=1',
    `FPSInt=${options.fps}`,
    'ScaleType=bicubic',
    'ColorFormat=NV12',
    'ColorSpace=709',
    'ColorRange=Partial',
    '',
    '[Audio]',
    'SampleRate=48000',
    'ChannelSetup=Stereo',
    '',
    '[Output]',
    'Mode=Advanced',
    '',
    '[AdvOut]',
    'RecType=Standard',
    `RecFilePath=${options.recordPath}`,
    'RecFormat2=hybrid_mp4',
    'RecEncoder=obs_nvenc_h264_tex',
    `RecTracks=${track(TRACKS.program, TRACKS.mic, TRACKS.studio)}`,
    'RecUseRescale=false',
    'RecFileNameWithoutSpace=true',
    'Encoder=obs_nvenc_h264_tex',
    `TrackIndex=${TRACKS.program}`,
    'Track1Name=Program mix',
    'Track2Name=Creator mic',
    'Track3Name=Studio sound',
    '',
  ];
  const encoder = { rate_control: 'CQP', cqp: 20, preset: 'p5', tune: 'hq', multipass: 'qres', profile: 'high', bf: 2 };
  return { 'basic.ini': lines.join('\n'), 'recordEncoder.json': `${JSON.stringify(encoder, null, 2)}\n` };
}
