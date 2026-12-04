/**
 * M2 exit evidence: one existing challenge (the doomsday bunker draft) from preparation to a project the
 * edit can cut, made with the engine's own code and no provider at all.
 *
 *   npx tsx scripts/evidence-m2.ts --out ../evidence/m2 --work <scratch folder> [--speed 1]
 *
 * 1. Preparation. A brief for the repo deck draft-bunker under the produced-challenge preset, written by
 *    the plain producer (no model key), with the order committed as a curated order before recording: the
 *    order Joel's 25 November recording of that deck dealt (with one pictured item in place of one that
 *    has no picture, which a produced order may not deal), so his real lines fit the items. The deck's
 *    checks, the brief and a preflight (with stand-in device readings) are saved.
 * 2. Recording. The real live socket (handleLiveSocket) is opened with deck=draft-bunker&brief=<id> and
 *    the real game, director, ledger, recording lanes and program tap. What came from outside the engine
 *    in that 25 November session is played back into it at the times it was logged
 *    (projects/_live-logs/2026-11-25T03-13-11-614Z.jsonl, only read): Joel's words as the ears and the
 *    voice service read them, the studio's played/held/interrupted acknowledgements, and the cohost's
 *    replies (their words, and their sound cut from that session's cohost-voice.wav) through a stand-in
 *    voice. The game, the reader's lines, the sales and the direction are this code's own. On top of the
 *    replay, as Joel would press them: a mark with a note, direction asked for, direction muted in the
 *    middle of a round and let back later (the session is never restarted), and an interval left out.
 *    A planted private string rides in each private place. Every program snapshot is kept.
 * 3. The capture. That session's real camera and mic files are put in the project's tracks as the
 *    capture would have finished them (the capture path itself is M1's), and the lanes are composed onto
 *    the timeline.
 *
 * The public-view check is evidence-m2-check.ts, run on what this writes. The edit (produce-session.ts)
 * is run on the project afterwards, in its own process. Keys in the
 * environment are removed first and any fetch is trapped and counted, so nothing leaves the machine.
 * --speed is not offered: the game's own timers run on the real clock, so the replay takes as long as
 * the session did (about seven minutes).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { AuctionDeck, LiveEvent, ProductionBrief } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const outDir = path.resolve(arg('--out') ?? '../evidence/m2');
const work = path.resolve(arg('--work') ?? (() => { throw new Error('Give --work <scratch folder>.'); })());
const REAL = 'C:/Users/Yeyian PC/yapped/projects';
const SOURCE = path.join(REAL, '2026-11-25-03-13-11-41a022');
const LIVE_LOG = path.join(REAL, '_live-logs', '2026-11-25T03-13-11-614Z.jsonl');

// Keys in this computer's environment are not wanted here, and must not reach anything.
for (const name of Object.keys(process.env)) if (/(KEY|TOKEN|SECRET|PASSWORD|BASE_URL)$/i.test(name)) delete process.env[name];
delete process.env.YAPPED_INITIATIVE;
process.env.YAPPED_EARS = 'off';
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(work, { recursive: true });
const projects = path.join(work, 'projects');
fs.mkdirSync(projects, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
let escaped = 0;
globalThis.fetch = (async (input: unknown) => {
  escaped += 1;
  throw new Error(`The evidence run tried to reach the network: ${String(input)}`);
}) as typeof fetch;

const { getDeck, deckChecks, hasPicture } = await import('../src/game/decks.js');
const { makeBrief, saveBrief, briefChecks, briefingsFor, loadBrief, creatorView } = await import('../src/production/brief.js');
const { commitOrder } = await import('../src/production/order.js');
const { preflight } = await import('../src/production/preflight.js');
const { defaultRouteDeps } = await import('../src/production/routes.js');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession } = await import('../src/project.js');
const { compose } = await import('../src/live/compose.js');
const { program } = await import('../src/show/program.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const report: string[] = [];
const say = (line = '') => {
  report.push(line);
  console.log(line);
};
const write = (name: string, data: unknown) => fs.writeFileSync(path.join(outDir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));

// ---------- 1. Preparation ----------
type Line = Record<string, unknown> & { t: number; type: string; from?: string };
const logged = fs.readFileSync(LIVE_LOG, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Line);
const deck = (await getDeck('draft-bunker')) as AuctionDeck;
const nameToId = new Map(deck.items.map((item) => [item.name.toLowerCase(), item.id]));
const dealtThen = logged
  .filter((l) => l.type === 'reader' && typeof l.text === 'string')
  .map((l) => String(l.text).match(/^(?:First up|Next): (.+)\.$/)?.[1]?.toLowerCase())
  .filter((n): n is string => !!n)
  .map((n) => nameToId.get(n)!);
// A ten-year food supply (third that night) has no picture, and a produced order may not deal an item
// without one (the deck checks block it). The water purifier, pictured and not dealt that night, takes its
// place: the reader says "A water purifier" where Joel's replayed words still talk about food.
const swapped = dealtThen.map((id) => (id === 'a-ten-year-food-supply' ? 'a-water-purifier' : id));
const order = [...swapped, ...deck.items.map((i) => i.id).filter((id) => !swapped.includes(id))];
const routeDeps = defaultRouteDeps();
const writtenAt = await routeDeps.deckWrittenAt(deck);
say('# M2 evidence run');
say(`deck ${deck.id} (${deck.title}), ${deck.items.length} items, ${deck.itemsPerGame} dealt; every item pictured: ${deck.items.every((i) => hasPicture(i))}`);
const checks = deckChecks(deck, { writtenAt });
write('prep-deck-checks.json', checks);
say(`deck checks: ${checks.length} (${checks.filter((c) => c.severity === 'block').length} blocking)`);
const planned = await makeBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', profileId: 'main', layout: 'studio', writtenAt, now: Date.now() }, null);
const committedOrder = commitOrder(planned.policy, deck, order, Date.now());
const committedChecks = briefChecks(deck, committedOrder, { writtenAt, now: Date.now() });
let brief: ProductionBrief = { ...planned, order: committedOrder, checks: committedChecks };
if (committedOrder.ids.join() !== planned.order.ids.join()) brief.briefing = briefingsFor(brief, deck);
brief = await saveBrief(brief);
const blocks = committedChecks.filter((c) => c.severity === 'block');
say(`brief ${brief.id}: made by ${(brief as unknown as { madeBy?: string }).madeBy ?? '?'}, preset ${brief.policy.preset}, knowledge creator=${brief.policy.knowledge.creator} cohost=${brief.policy.knowledge.cohost}, order ${brief.order.source} committed ${brief.order.committedAt}, ${brief.opportunities.length} opportunities, checks blocking: ${blocks.length}`);
say(`committed order (first ${deck.itemsPerGame} dealt): ${committedOrder.ids.slice(0, deck.itemsPerGame).join(', ')}`);
write('prep-brief-full.json', await loadBrief(brief.id));
write('prep-brief-creator-view.json', creatorView(brief, deck));
const flight = await preflight(
  {
    devices: { camera: { label: 'stand-in camera (evidence run)', width: 1920, height: 1080, frameRate: 30 }, mic: { label: 'stand-in mic (evidence run)', sampleRate: 48000, channelCount: 1 }, output: { label: 'stand-in speakers', latencyMs: 40, tested: false } },
    model: 'chain-haiku',
    persona: 'gremlin',
    profileId: 'main',
    briefId: brief.id,
    preset: 'produced-challenge',
    deckId: deck.id,
    plannedMinutes: 10,
  },
  routeDeps.preflight,
);
write('prep-preflight.json', flight);
say(`preflight: ${JSON.stringify(flight).length} bytes; items: ${flight.items.map((i) => `${i.id}=${i.state}`).join(', ')}`);

// ---------- 2. The recording, through the real live socket ----------
class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: unknown[] = [];
  onEvent: (event: Record<string, unknown>) => void = () => undefined;
  send(data: unknown) {
    this.received.push(data);
    if (typeof data === 'string') this.onEvent(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  command(body: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(body)), false);
  }
  events() {
    return this.received.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
  }
}

const PRIVATE = {
  markNote: 'PRIVATE-MARK-NOTE-zebra-41',
  excludeNote: 'PRIVATE-LEAVE-OUT-NOTE-otter-77',
};
const studio = new Studio();
const logs: Record<string, unknown>[] = [];
let handlers!: LiveCohostHandlers;
let heardBy: ((text: string, final: boolean, ms: number, timing?: Record<string, unknown>) => void) | null = null;
const cohostCalls: unknown[][] = [];
const cohost: LiveCohost = {
  appendAudio: () => undefined,
  sendText: (text) => void cohostCalls.push(['sendText', text]),
  note: (...args) => void cohostCalls.push(['note', ...args]),
  remember: (text) => void cohostCalls.push(['remember', text]),
  interject: (text) => void cohostCalls.push(['interject', text]),
  creatorTalkingFor: () => 0,
  interrupted: (ms) => void cohostCalls.push(['interrupted', ms]),
  floorBusy: () => false,
  quietSince: () => 0,
  close: () => undefined,
};
const parts: Partial<SessionParts> = {
  openCohost: (_model, _persona, _setup, h) => ((handlers = h), cohost),
  createReader: () => ({ voice: 'stand-in', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
  openEars: (async (onHeard: typeof heardBy) => {
    heardBy = onHeard;
    return { hear: () => undefined, close: () => undefined };
  }) as unknown as SessionParts['openEars'],
  think: async () => null,
  thinkWell: async () => null,
  judgeBid: async () => null,
  onLog: (entry) => void logs.push({ ...entry, atEpochMs_: Date.now() }),
};
const snapshots: string[] = [];
const unsubscribe = program.subscribe((snapshot) => void snapshots.push(JSON.stringify(snapshot)));

// The 25 November connection's own clock: when it opened, from the played acks (each carries both clocks).
const ackOffsets = logged.filter((l) => l.from === 'creator' && l.type === 'played').map((l) => (l.atEpochMs as number) - l.t * 1000).sort((a, b) => a - b);
const openedThen = ackOffsets[Math.floor(ackOffsets.length / 2)]!;
const recordingThen = logged.find((l) => l.from === 'creator' && l.type === 'recording')!.startedAtEpochMs as number;
const url = new URL(`ws://localhost/live?${new URLSearchParams({ deck: deck.id, brief: brief.id, persona: 'gremlin', memory: 'off', name: 'Joel', model: 'chain-haiku' })}`);
// The camera start is placed as far before the connection opened as it was on 25 November. A curated
// order has to be fixed before the camera rolls, so wait until that placed start falls after the commit:
// otherwise production.json would truthfully say the order was committed after recording began.
const cameraLeadMs = openedThen - recordingThen;
const committedMs = Date.parse(committedOrder.committedAt!);
for (let wait = committedMs + cameraLeadMs + 250 - Date.now(); wait > 0; wait = committedMs + cameraLeadMs + 250 - Date.now()) await new Promise((resolve) => setTimeout(resolve, wait));
const T0 = Date.now();
const toNow = (epochThen: number) => T0 + (epochThen - openedThen);
await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
await new Promise((resolve) => setImmediate(resolve));
// The reader's lines are played the moment they arrive, as the studio would.
studio.onEvent = (event) => {
  if (event.type === 'reader' && typeof event.line === 'number') setTimeout(() => studio.command({ type: 'reader-played', line: event.line, atEpochMs: Date.now() }), 0);
};
const project = await createSession();
const startedAtEpochMs = toNow(recordingThen);
say(`project ${project.id}; connection opened ${new Date(T0).toISOString()}, camera start placed ${startedAtEpochMs - T0} ms from it, as on 25 November`);

// The cohost's replies of that session: words by sentence (test/fixtures/lane-replay-bunker.json, made from
// the same session) and sound from its cohost track, where each was first played.
const fx = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'lane-replay-bunker.json'), 'utf8')) as { replies: { reply: number; from: number; samples: number; text: string[] }[] };
const voiceWav = fs.readFileSync(path.join(SOURCE, 'tracks', 'cohost-voice.wav'));
const firstPlayed = new Map<number, number>();
for (const l of logged) if (l.from === 'creator' && l.type === 'played' && !firstPlayed.has(l.reply as number)) firstPlayed.set(l.reply as number, l.atEpochMs as number);
const starts = [...firstPlayed.entries()].sort((a, b) => a[1] - b[1]);
function soundOf(reply: number, samples: number): Buffer {
  const at = firstPlayed.get(reply);
  const pcm = Buffer.alloc(samples * 2);
  if (at === undefined) return pcm;
  const next = starts.find(([, when]) => when > at)?.[1];
  const from = Math.round(((at - recordingThen) / 1000) * LIVE_SAMPLE_RATE);
  const take = Math.min(samples, next ? Math.round(((next - at) / 1000) * LIVE_SAMPLE_RATE) : samples);
  voiceWav.copy(pcm, 0, 44 + from * 2, Math.min(voiceWav.length, 44 + (from + take) * 2));
  return pcm;
}

// What happens, on the real clock from the connection's opening.
type Step = { at: number; what: string; run: () => void };
const steps: Step[] = [];
const at = (sec: number, what: string, run: () => void) => steps.push({ at: T0 + Math.round(sec * 1000), what, run });
at(0, 'voice ready', () => handlers.onEvent({ type: 'ready', voice: 'stand-in' } as LiveEvent));
at(0.1, 'recording', () => studio.command({ type: 'recording', sessionId: project.id, startedAtEpochMs }));
for (const l of logged) {
  if (l.from === 'creator' && l.type === 'played') at(l.t, `played ${l.reply}`, () => studio.command({ type: 'played', reply: l.reply, atEpochMs: toNow(l.atEpochMs as number), ...(l.again ? { again: true } : {}) }));
  else if (l.from === 'creator' && l.type === 'held') at(l.t, `held ${l.reply}`, () => studio.command({ type: 'held', reply: l.reply }));
  else if (l.from === 'creator' && l.type === 'interrupted') at(l.t, `interrupted ${l.reply}`, () => studio.command({ type: 'interrupted', reply: l.reply, playedMs: l.playedMs }));
  else if (!l.from && (l.type === 'you-start' || l.type === 'you-stop')) at(l.t, l.type, () => handlers.onEvent({ type: l.type } as LiveEvent));
  else if (!l.from && l.type === 'you-text') at(l.t, `you-text ${l.text}`, () => handlers.onEvent({ type: 'you-text', text: String(l.text) }));
  else if (!l.from && (l.type === 'ears-heard' || l.type === 'ears-hearing')) at(l.t, `${l.type} ${l.text}`, () => heardBy?.(String(l.text), l.type === 'ears-heard', ((l.timing as { ms?: number })?.ms ?? 0), l.timing as Record<string, unknown>));
  else if (!l.from && l.type === 'cohost-start') {
    const reply = l.reply as number;
    const r = fx.replies.find((one) => one.reply === reply);
    if (!r) continue;
    const pcm = soundOf(reply, r.samples);
    at(l.t, `cohost-start ${reply}`, () => handlers.onEvent({ type: 'cohost-start', reply, latencyMs: (l.latencyMs as number) ?? null }));
    // 100 ms frames four times faster than they play, each sentence's words with its first sound (as the chain voice hands them over).
    const frames = Math.ceil(r.samples / 2400);
    for (let k = 0; k < frames; k++) {
      const sec = l.t + (k * 25) / 1000;
      r.text.forEach((text, j) => {
        if (Math.floor((j * frames) / r.text.length) === k) at(sec, `cohost-text ${reply}`, () => handlers.onEvent({ type: 'cohost-text', delta: (j ? ' ' : '') + text, atMs: k * 100 }));
      });
      at(sec, '', () => handlers.onAudio(pcm.subarray(k * 4800, Math.min(pcm.length, (k + 1) * 4800))));
    }
    at(l.t + (frames * 25) / 1000, `cohost-done ${reply}`, () => handlers.onEvent({ type: 'cohost-done' }));
  }
}
// Joel's controls, as he would press them.
const finalizeAt = logged.find((l) => l.from === 'creator' && l.type === 'finalize')!.t;
at(42, 'mark after the first sale', () => studio.command({ type: 'mark', kind: 'mark', atEpochMs: Date.now(), note: PRIVATE.markNote }));
at(60, 'direction asked for', () => studio.command({ type: 'direction-request' }));
at(118, 'direction muted mid-round (item 3 bidding)', () => studio.command({ type: 'direction-mute', on: true }));
at(140, 'direction asked for while muted', () => studio.command({ type: 'direction-request' }));
at(205, 'direction let back', () => studio.command({ type: 'direction-mute', on: false }));
at(208, 'direction asked for after unmuting', () => studio.command({ type: 'direction-request' }));
at(262, 'leave-out starts (Wi-Fi)', () => studio.command({ type: 'mark', kind: 'exclude-start', atEpochMs: Date.now(), note: PRIVATE.excludeNote }));
at(294, 'leave-out ends', () => studio.command({ type: 'mark', kind: 'exclude-end', atEpochMs: Date.now() }));
at(finalizeAt, 'finalize', () => studio.command({ type: 'finalize' }));
steps.sort((a, b) => a.at - b.at);
const done: string[] = [];
for (const step of steps) {
  const wait = step.at - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  try {
    step.run();
  } catch (err) {
    done.push(`FAILED ${step.what}: ${err instanceof Error ? err.message : err}`);
  }
  if (step.what) done.push(`${((Date.now() - T0) / 1000).toFixed(1)} ${step.what}`);
}
// Wait for the session to write its recording.
for (const until = Date.now() + 60_000; Date.now() < until && !logs.some((e) => e.type === 'saved'); ) await new Promise((resolve) => setTimeout(resolve, 200));
studio.close();
await new Promise((resolve) => setTimeout(resolve, 2000));
unsubscribe();
write('run-steps.txt', done.join('\n'));
write('run-live-log.jsonl', logs.map((e) => JSON.stringify(e)).join('\n'));
write('run-studio-events.jsonl', studio.events().map((e) => JSON.stringify(e)).join('\n'));
write('run-program-snapshots.jsonl', snapshots.join('\n'));
write('run-cohost-calls.json', cohostCalls);

// ---------- 3. The capture's files, and the lanes composed onto its timeline ----------
for (const file of ['creator-cam.mp4', 'creator-mic.wav']) await fsp.copyFile(path.join(SOURCE, 'tracks', file), path.join(project.dir, 'tracks', file));
const sourceTimeline = JSON.parse(fs.readFileSync(path.join(SOURCE, 'timeline.json'), 'utf8')) as { durationSec: number; tracks: { id: string }[] };
const timeline = { version: 1, sessionId: project.id, createdAt: project.createdAt, durationSec: sourceTimeline.durationSec, tracks: sourceTimeline.tracks.filter((t) => t.id !== 'cohost-voice'), events: 'events/session.jsonl' };
fs.writeFileSync(path.join(project.dir, 'timeline.json'), JSON.stringify(timeline, null, 2));
if (!fs.existsSync(path.join(project.dir, 'session.json'))) fs.writeFileSync(path.join(project.dir, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel' }, null, 2));
const composed = await compose(project.dir, { staleAfterMs: 0, preview: false });
write('run-compose.json', composed);

// ---------- What the run left ----------
const kept = (fs.existsSync(path.join(project.dir, 'events', 'session.jsonl')) ? fs.readFileSync(path.join(project.dir, 'events', 'session.jsonl'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
const types = new Map<string, number>();
for (const e of kept) types.set(String(e.type), (types.get(String(e.type)) ?? 0) + 1);
say(`session.jsonl: ${kept.length} lines; ${[...types].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
say(`files: ${fs.readdirSync(project.dir).join(', ')}`);
const directions = studio.events().filter((e) => e.type === 'direction');
say(`direction events to the studio: ${directions.length}; cues shown: ${directions.filter((e) => e.cue).length}`);
for (const e of directions) say(`   ${JSON.stringify(e).slice(0, 300)}`);
const sales = logs.filter((e) => e.type === 'sound' && e.name === 'sale').length;
const readerLines = logs.filter((e) => e.type === 'reader' && e.text).map((e) => `${e.text}`);
say(`reader lines: ${readerLines.length}: ${readerLines.join(' | ')}`);
say(`sales: ${sales}`);
const final = [...logs].reverse().find((e) => e.type === 'game');
say(`final game entry: ${JSON.stringify(final).slice(0, 600)}`);

// Private strings never on the program.
const privateStrings: { what: string; text: string }[] = [
  { what: 'mark note', text: PRIVATE.markNote },
  { what: 'leave-out note', text: PRIVATE.excludeNote },
  { what: 'brief id', text: brief.id },
  { what: "the creator's briefing", text: brief.briefing.creator.slice(0, 60) },
  ...brief.opportunities.map((o) => ({ what: `opportunity ${o.id}`, text: (o as unknown as { cue?: string; text?: string }).cue ?? (o as unknown as { text?: string }).text ?? '' })).filter((p) => p.text.length >= 12),
  ...directions.filter((e) => e.cue).map((e) => ({ what: 'a cue shown to the creator', text: String((e.cue as { text?: string }).text ?? '') })).filter((p) => p.text.length >= 12),
  ...deck.items.map((i) => ({ what: `blurb of ${i.id}`, text: i.blurb ?? '' })).filter((p) => p.text.length >= 12),
  ...deck.items.flatMap((i) => (i.aliases ?? []).map((a) => ({ what: `alias of ${i.id}`, text: a }))).filter((p) => p.text.length >= 8),
];
// Where each of them turned up on the program, and whether before its item was on the board, is worked
// out by evidence-m2-check.ts from the files written here.
say(`program snapshots: ${snapshots.length}; private strings planted or collected: ${privateStrings.length} (checked by evidence-m2-check.ts)`);
const keys = new Set<string>();
for (const s of snapshots) for (const k of Object.keys(JSON.parse(s) as object)) keys.add(k);
say(`program snapshot fields seen: ${[...keys].join(', ')}`);
const production = fs.existsSync(path.join(project.dir, 'production.json')) ? (JSON.parse(fs.readFileSync(path.join(project.dir, 'production.json'), 'utf8')) as { recordingStartedAt?: string; order?: { committedAt?: string }; committedBeforeRecording?: boolean | null }) : null;
say(`curated order committed ${production?.order?.committedAt}, camera start ${production?.recordingStartedAt}: committedBeforeRecording ${production?.committedBeforeRecording}`);
say(`fetch calls trapped: ${escaped}`);
write('report.txt', report.join('\n') + '\n');
write('summary.json', { project: project.dir, projectId: project.id, briefId: brief.id, escaped, snapshots: snapshots.length, privateStrings });
process.exit(0);
