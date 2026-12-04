import type { Deck, DeckCheck, PreflightItem, PreflightReport, ProductionBrief } from '@yapped/shared';
import { redactChecks } from '../game/decks.js';
import { mayKnowItems } from './knowledge.js';
import { briefChecks } from './brief.js';
import { policyProblems, PRESET_LABELS, presetPolicy } from './policy.js';
import { newSeed, seededOrder } from './order.js';

/**
 * The check before recording: is everything that has to work actually working, and if not, what to do
 * about it. Every item says what it saw (the device's real name, the free space in gigabytes) and, when
 * it is not fine, a fix in plain words. Nothing is ever shown as fine that was not looked at: what could
 * not be checked is 'unknown'.
 *
 * The devices are the studio's to report (the engine cannot see the browser's camera): the studio posts
 * what it has open, with the names the browser gives them.
 */

export interface DeviceReport {
  camera?: { label: string; deviceId?: string; groupId?: string; width?: number; height?: number; frameRate?: number } | null;
  mic?: { label: string; deviceId?: string; groupId?: string; sampleRate?: number; channelCount?: number } | null;
  /** Where the cohost and the reader are heard: the output the studio plays to, its latency, and whether a test sound was played. */
  output?: { label?: string; latencyMs?: number; tested?: boolean } | null;
}

export interface PreflightInput {
  devices?: DeviceReport;
  /** The cohost's voice model ('grok', 'gemini', 'chain-sonnet', ...). */
  model?: string;
  /** The cohost persona. */
  persona?: string;
  /** The publishing profile (channel) the recording is for. */
  profileId?: string;
  briefId?: string;
  preset?: string;
  deckId?: string;
  /** How long the recording is planned to run, for the disk reserve. Thirty minutes (the session limit) when left out. */
  plannedMinutes?: number;
}

export interface PreflightDeps {
  /** Free bytes where recordings are written, or null if it cannot be read. */
  freeBytes: () => Promise<number | null>;
  /** How many live sessions are open now (live/open.ts). */
  liveOpen: () => number;
  /** The most live sessions the engine allows at once. */
  maxLive: number;
  channels: () => Promise<{ id: string; name: string; persona: string; posting: { profile?: string } }[]>;
  /** What stops a channel working end to end (channels.ts channelProblems). */
  channelProblems: (channelId: string) => Promise<string[]>;
  models: () => { id: string; label: string; ready: boolean; needs?: string }[];
  /** Whether the reader's voice can be made (the item reveals are spoken, not just shown). */
  readerReady: () => boolean;
  loadBrief: (id: string) => Promise<ProductionBrief>;
  getDeck: (id: string) => Promise<Deck>;
  deckWrittenAt: (deck: Deck) => Promise<number | undefined>;
  /** Why the edit cannot use the studio layout for this format and cohost, or null when it can (render/layout.ts whyNotStudio). */
  whyNotStudio: (format: string, persona: string, hasCamera: boolean) => string | null;
  pictureExists?: (rel: string) => boolean;
  now?: () => number;
}

/**
 * What one recorded minute takes on disk, measured on a real session (2026-11-27-19-46-20-6b90ef, 5.9
 * minutes): camera 196 MB, mic 34 MB, cohost 17 MB and the preview 198 MB, about 75 MB a minute, before
 * any Short is cut. Rounded up for the edits.
 */
export const BYTES_PER_MINUTE = 80 * 1024 * 1024;
/** Kept free whatever the recording needs: the machine and the renders after it need room too. */
export const DISK_FLOOR_BYTES = 5 * 1024 ** 3;

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export async function preflight(input: PreflightInput, deps: PreflightDeps): Promise<PreflightReport> {
  const now = deps.now?.() ?? Date.now();
  const items: PreflightItem[] = [];
  const add = (item: PreflightItem) => items.push(item);
  const { camera, mic, output } = input.devices ?? {};

  // The camera, by the name the browser gives it.
  if (!camera) add({ id: 'camera', label: 'Camera', state: 'fail', detail: 'No camera is open.', fix: 'Choose a camera in Setup and allow the studio to use it.' });
  else if (!camera.label.trim()) add({ id: 'camera', label: 'Camera', state: 'warn', detail: 'A camera is open, but the browser has not said which one.', fix: 'Press "Show my devices" and allow access, so you can see it is the right camera.' });
  else {
    const low = (camera.height ?? 0) > 0 && camera.height! < 720;
    const choppy = (camera.frameRate ?? 0) > 0 && camera.frameRate! < 24;
    const size = camera.width && camera.height ? ` at ${camera.width}x${camera.height}${camera.frameRate ? `, ${Math.round(camera.frameRate)} fps` : ''}` : '';
    add({
      id: 'camera',
      label: 'Camera',
      state: low || choppy ? 'warn' : 'ok',
      detail: `${camera.label}${size}.`,
      ...(low || choppy ? { fix: `${low ? 'It is below 720p: the Short will look soft. ' : ''}${choppy ? 'It is under 24 frames a second: check the light and the USB port. ' : ''}`.trim() } : {}),
    });
  }

  // The microphone.
  if (!mic) add({ id: 'mic', label: 'Microphone', state: 'fail', detail: 'No microphone is open.', fix: 'Choose a microphone in Setup and allow the studio to use it.' });
  else if (!mic.label.trim()) add({ id: 'mic', label: 'Microphone', state: 'warn', detail: 'A microphone is open, but the browser has not said which one.', fix: 'Press "Show my devices" and allow access, so you can see it is the right microphone.' });
  else {
    // The webcam's own microphone is in the same group as the camera: it hears the room, not you.
    const webcamMic = !!camera?.groupId && camera.groupId === mic.groupId;
    add({
      id: 'mic',
      label: 'Microphone',
      state: webcamMic ? 'warn' : 'ok',
      detail: `${mic.label}${mic.sampleRate ? `, ${mic.sampleRate / 1000} kHz` : ''}.`,
      ...(webcamMic ? { fix: 'This is the camera\'s own microphone. A separate microphone closer to you sounds better and is heard more reliably.' } : {}),
    });
  }

  // The voices: where they are heard, and whether the cohost and the reader can speak at all.
  const models = deps.models();
  const model = models.find((m) => m.id === (input.model || 'grok'));
  const voiceProblems: string[] = [];
  const voiceFixes: string[] = [];
  if (!model) {
    voiceProblems.push(`"${input.model}" is not a cohost voice.`);
    voiceFixes.push('Choose a cohost voice in Setup.');
  } else if (!model.ready) {
    voiceProblems.push(`${model.label} is not set up.`);
    voiceFixes.push(`Add ${model.needs ?? 'its key'} to .env, or choose a voice that is set up.`);
  }
  if (!deps.readerReady()) {
    voiceProblems.push('The reader has no voice: items will be shown, not spoken, unless their lines were made before.');
    voiceFixes.push('Add the voice service key to .env for spoken reveals.');
  }
  if (!output) {
    voiceProblems.push('The studio has not said where it plays sound.');
    voiceFixes.push('Play the test sound in Setup and check you hear it.');
  } else if (output.tested === false) {
    voiceFixes.push('Play the test sound and check you hear it.');
  }
  const heard = output ? `${output.label?.trim() || 'The default output'}${typeof output.latencyMs === 'number' ? `, ${Math.round(output.latencyMs)} ms behind` : ''}` : '';
  add({
    id: 'voice',
    label: 'Voice output',
    state: !model || !model.ready ? 'fail' : voiceProblems.length || output?.tested === false ? 'warn' : output?.tested ? 'ok' : 'unknown',
    detail: [model ? `${model.label}${model.ready ? '' : ' (not set up)'}` : '', heard, ...voiceProblems].filter(Boolean).join('. ') + '.',
    ...(voiceFixes.length ? { fix: voiceFixes.join(' ') } : !output?.tested ? { fix: 'Play the test sound and check you hear it.' } : {}),
  });

  // Room on the disk for the whole recording, and then some.
  const minutes = Math.max(1, Math.min(600, Math.round(input.plannedMinutes ?? 30)));
  const need = minutes * BYTES_PER_MINUTE + DISK_FLOOR_BYTES;
  const free = await deps.freeBytes().catch(() => null);
  if (free === null) add({ id: 'disk', label: 'Disk reserve', state: 'unknown', detail: 'The free space where recordings go could not be read.', fix: 'Check the recordings drive is there and has room.' });
  else
    add({
      id: 'disk',
      label: 'Disk reserve',
      state: free < need ? 'fail' : free < 2 * need ? 'warn' : 'ok',
      detail: `${gb(free)} free; ${minutes} minutes needs about ${gb(minutes * BYTES_PER_MINUTE)}, with ${gb(DISK_FLOOR_BYTES)} kept spare.`,
      ...(free < 2 * need ? { fix: free < need ? 'Free up space before recording (old previews and renders go first; never delete the originals of something not yet edited).' : 'There is room, but not much more: free some space before a long session.' } : {}),
    });

  // Who has the studio: another session open means the camera or the graphics card may be in use.
  const open = deps.liveOpen();
  add({
    id: 'studio',
    label: 'Studio in use',
    state: open >= deps.maxLive ? 'fail' : open > 0 ? 'warn' : 'ok',
    detail: open ? `${open} live session${open === 1 ? ' is' : 's are'} open now.` : 'No other live session is open.',
    ...(open ? { fix: open >= deps.maxLive ? 'End the other sessions first: no more can be opened.' : 'Another live session is open (another tab, or the phone). End it so the two do not share the voice and the graphics card.' } : {}),
  });

  // The production: the brief or preset, its deck, and the checks.
  let brief: ProductionBrief | null = null;
  let deck: Deck | null = null;
  const productionNotes: string[] = [];
  let productionState: PreflightItem['state'] = 'ok';
  let productionFix: string | undefined;
  try {
    if (input.briefId) brief = await deps.loadBrief(input.briefId);
    const deckId = brief?.deckId ?? input.deckId;
    if (deckId) deck = await deps.getDeck(deckId);
    if (brief && input.deckId && input.deckId !== brief.deckId) {
      productionState = 'fail';
      productionNotes.push('The brief was made for another game than the one chosen.');
      productionFix = 'Choose the brief\'s game, or make a brief for this one.';
    }
  } catch (err) {
    productionState = 'fail';
    productionNotes.push(err instanceof Error ? err.message : String(err));
    productionFix = 'Choose a brief and a game that exist.';
  }
  const policy = brief?.policy ?? (input.preset ? (() => { try { return presetPolicy(input.preset!); } catch { return null; } })() : null);
  if (!input.briefId && !input.preset) {
    add({ id: 'production', label: 'Production mode', state: 'ok', detail: 'An ordinary session: no preset, no brief, played as always.' });
  } else if (!policy) {
    add({ id: 'production', label: 'Production mode', state: 'fail', detail: productionNotes.join(' ') || `"${input.preset}" is not a preset.`, fix: productionFix ?? 'Choose blind challenge, produced challenge or planned entertainment.' });
  } else {
    const problems = policyProblems(policy);
    if (problems.length) {
      productionState = 'fail';
      productionNotes.push(...problems);
      productionFix ??= 'Edit the brief\'s policy, or start again from a preset.';
    }
    const label = PRESET_LABELS[policy.preset];
    const knows = `You: ${policy.knowledge.creator}; the cohost: ${policy.knowledge.cohost}`;
    const orderSays = policy.reveal === 'seeded' ? 'order dealt from a fresh, recorded seed at Start' : brief?.order.committedAt ? `order committed ${brief.order.committedAt.slice(0, 16).replace('T', ' ')} UTC` : 'order planned; it is committed when you press Start';
    if (input.preset && brief && input.preset !== brief.policy.preset) {
      productionState = 'fail';
      productionNotes.push(`The brief is a ${PRESET_LABELS[brief.policy.preset].name.toLowerCase()}, not a ${PRESET_LABELS[input.preset as keyof typeof PRESET_LABELS]?.name.toLowerCase() ?? input.preset}.`);
      productionFix ??= 'Use the brief as it is, or make a new one from the preset.';
    }
    add({
      id: 'production',
      label: 'Production mode',
      state: productionState,
      detail: [`${label.name}${brief ? ` (brief ${brief.id}, written by ${brief.madeBy})` : ' (a plain brief is made at Start)'}`, knows, orderSays, ...productionNotes].join('. ') + '.',
      ...(productionFix ? { fix: productionFix } : {}),
    });
  }

  // The deck's own checks, with the dealt items in view when the order is known. A blind creator sees
  // what is wrong and never which item.
  if (deck) {
    const order = brief?.order.ids.length ? brief.order : policy?.reveal === 'seeded' ? seededOrder(deck, newSeed(), deps.pictureExists) : { source: 'shuffle' as const, ids: [] };
    // (A seeded deal is checked on a sample draw: the real one is drawn at Start and checked again then.)
    const checks: DeckCheck[] = briefChecks(deck, policy ? order : { source: 'shuffle', ids: [] }, { writtenAt: await deps.deckWrittenAt(deck), pictureExists: deps.pictureExists, now });
    // (An ordinary game is played blind, so its creator is shown no names either.)
    const shown = policy && mayKnowItems(policy.knowledge.creator) ? checks : redactChecks(checks);
    const blocks = shown.filter((c) => c.severity === 'block');
    const warns = shown.filter((c) => c.severity === 'warn');
    add({
      id: 'deck',
      label: 'Game checks',
      // An ordinary session is not stopped by these: they block a produced recording only.
      state: blocks.length ? (policy ? 'fail' : 'warn') : warns.length ? 'warn' : 'ok',
      detail: [...new Set(shown.filter((c) => c.severity !== 'info').map((c) => c.message))].join(' ') || 'Nothing to fix.',
      ...(blocks.length || warns.length ? { fix: blocks.length ? (policy ? 'Fix these before a produced recording (in the deck, or by committing another order).' : 'Fix these before using this game in a produced recording.') : 'Worth fixing, but recording can go ahead.' } : {}),
    });
  } else if (input.preset || input.briefId) {
    add({ id: 'deck', label: 'Game checks', state: 'fail', detail: 'No game is chosen.', fix: 'Choose a game: a production needs one.' });
  }

  // How the Shorts will be laid out, which needs the cohost's puppet and room and the camera.
  const persona = input.persona || brief?.cohost;
  if (!persona) add({ id: 'layout', label: 'Layout', state: 'unknown', detail: 'No cohost chosen yet.', fix: 'Choose a cohost.' });
  else if (!deck) add({ id: 'layout', label: 'Layout', state: 'unknown', detail: 'The layout depends on the game; none is chosen.' });
  else {
    const why = deps.whyNotStudio(deck.format, persona, !!camera);
    add({ id: 'layout', label: 'Layout', state: why ? 'warn' : 'ok', detail: why ? `Shorts will use the speaker layout: ${why}.` : 'Shorts will be cut in the studio layout.', ...(why ? { fix: 'Fine to record: only the look of the Shorts changes.' } : {}) });
  }

  // The profile the recording is for. An unknown one is never quietly taken to be main.
  const profileId = input.profileId ?? brief?.profileId;
  const channels = await deps.channels();
  const channel = profileId ? channels.find((c) => c.id === profileId) : undefined;
  if (!profileId) add({ id: 'profile', label: 'Profile', state: 'warn', detail: 'No profile is chosen: the recording will belong to main.', fix: 'Choose the profile this recording is for.' });
  else if (!channel) add({ id: 'profile', label: 'Profile', state: 'fail', detail: `There is no profile called "${profileId}".`, fix: 'Choose one of your profiles; nothing is sent to main in its place.' });
  else {
    const problems = await deps.channelProblems(channel.id);
    const wrongCohost = persona && channel.persona !== persona ? `Its cohost is ${channel.persona}, not ${persona}.` : '';
    add({
      id: 'profile',
      label: 'Profile',
      state: problems.length || wrongCohost ? 'warn' : 'ok',
      detail: [`${channel.name} (${channel.id})`, wrongCohost, ...problems].filter(Boolean).join('. ').replace(/\.\./g, '.') + '.',
      ...(problems.length || wrongCohost ? { fix: 'Recording can go ahead; posting from this profile needs these fixed.' } : {}),
    });
  }

  return { at: new Date(now).toISOString(), items };
}
