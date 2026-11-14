import type { RawData, WebSocket } from 'ws';
import type { LiveCommand, LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { env } from '../env.js';
import { getPersona } from '../cohost/persona.js';
import { UserError } from '../http-util.js';
import { getDeck } from '../game/decks.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { createGame, type Game, type Set } from '../game/game.js';
import { judgeBid } from '../game/referee.js';
import { getSession } from '../project.js';
import { LiveRecording } from './recording.js';
import type { Deck } from '@yapped/shared';
import { openLiveCohost, type LiveCohost } from './grok-voice.js';

const DEFAULT_SETUP = 'No game is running. This is open conversation: react to whatever the creator brings up.';
const TICK_MS = 250;

// Ceilings on a live session. The voice service bills by the minute, so a session
// that is forgotten, or opened by something that should not have, cannot run on.
const MAX_SESSION_MINUTES = Math.max(1, Number(env('YAPPED_MAX_SESSION_MINUTES')) || 30);
const MAX_SESSIONS_AT_ONCE = 2;
/** Mic audio is 48,000 bytes a second. Anything far beyond that is not a microphone. */
const MAX_AUDIO_BYTES_PER_SECOND = 4 * LIVE_SAMPLE_RATE * 2;
let sessionsOpen = 0;

/** The pace slider (1 slowest to 100 fastest) as a multiplier on the producer's waits: 2.5x down to 0.4x, 1x in the middle. */
const paceMultiplier = (value: number) => 2.5 * Math.pow(0.16, Math.max(1, Math.min(100, value)) / 100);

/**
 * One studio connection = one live session: the creator, the cohost and,
 * when a deck is chosen, the producer running a game between them.
 * Binary messages are audio, text messages are JSON.
 */
export async function handleLiveSocket(ws: WebSocket, url: URL): Promise<void> {
  // Everything that happens in the session is written to a log as it happens, one line each,
  // so a report like "it gave me a bid I didn't make" can be traced afterwards.
  const startedAt = Date.now();
  const logFile = path.join(projectsDir, '_live-logs', `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.jsonl`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const logStream = fs.createWriteStream(logFile, { flags: 'a' }); // a stream keeps the lines in the order they happened
  logStream.on('error', () => undefined);
  const log = (entry: Record<string, unknown>) => logStream.write(JSON.stringify({ t: Math.round((Date.now() - startedAt) / 100) / 10, ...entry }) + '\n');
  let cohostSaid = '';

  // If the session is being recorded, the same events (and the cohost's voice) also go into the project.
  const recording = new LiveRecording();
  let currentReply = 0;
  let deckUsed: Deck | null = null;
  /** Log something that belongs in the recording too. */
  const keep = (entry: Record<string, unknown>) => {
    log(entry);
    recording.note(entry);
  };

  const send = (event: LiveEvent) => {
    if (event.type === 'cohost-text') {
      cohostSaid += event.delta;
      recording.replyText(currentReply, event.delta);
    } else if (event.type === 'cohost-done') {
      log({ type: 'cohost-said', text: cohostSaid });
      cohostSaid = '';
    } else if (event.type === 'cohost-start') {
      currentReply = event.reply;
      log(event);
    } else if (event.type === 'game') {
      const { state } = event;
      const lineup = (who: 'creator' | 'cohost') => state.players[who].lineup.map((slot) => ({ item: slot.item.name, price: slot.price }));
      keep({
        type: 'game',
        phase: state.phase,
        itemNumber: state.itemNumber,
        item: state.current?.name,
        highBid: state.highBid,
        budgets: { creator: state.players.creator.budget, cohost: state.players.cohost.budget },
        lineups: { creator: lineup('creator'), cohost: lineup('cohost') },
        lastResult: state.lastResult && { item: state.lastResult.item.name, winner: state.lastResult.winner, price: state.lastResult.price },
      });
    } else if (event.type === 'producer' || event.type === 'you-start' || event.type === 'you-stop' || event.type === 'you-text') keep(event);
    else log(event);
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  let cohost: LiveCohost | null = null;
  let game: Game | null = null;
  let ticker: NodeJS.Timeout | undefined;
  let creatorStartedAt = Date.now();
  let pace = 1;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    sessionsOpen -= 1;
    clearInterval(ticker);
    clearTimeout(timeLimit);
    cohost?.close();
    // If the studio vanished without asking, still write what was recorded.
    if (recording.attached) void recording.save().catch(() => undefined);
    logStream.end();
  };
  sessionsOpen += 1;
  const timeLimit = setTimeout(() => {
    send({ type: 'error', message: `This session reached the ${MAX_SESSION_MINUTES} minute limit and was ended, so it cannot keep billing. Start a new one to carry on.` });
    ws.close();
  }, MAX_SESSION_MINUTES * 60_000);
  let audioWindow = 0;
  let audioBytes = 0;

  /** End the session cleanly: hang up on the voice service at once, then write the recording and say where it went. */
  const finalize = async () => {
    clearInterval(ticker);
    cohost?.close();
    try {
      const saved = await recording.save();
      if (saved) send({ type: 'saved', ...saved });
    } catch (err) {
      send({ type: 'error', message: `The recording could not be saved: ${err instanceof Error ? err.message : err}` });
    }
    ws.close();
  };
  ws.on('close', end);
  ws.on('error', end);

  try {
    if (sessionsOpen > MAX_SESSIONS_AT_ONCE) throw new UserError('Too many live sessions are open at once. End one and try again.');
    const persona = await getPersona(url.searchParams.get('persona') ?? '');
    const deckId = url.searchParams.get('deck');
    let setup = (url.searchParams.get('setup') ?? '').slice(0, 4000).trim() || DEFAULT_SETUP;
    const voice = /^[a-z]{2,12}$/.test(url.searchParams.get('voice') ?? '') ? url.searchParams.get('voice')! : undefined;
    pace = paceMultiplier(Number(url.searchParams.get('pace')) || 50);

    // The producer's hands on the set. The game only ever acts through these.
    const set: Set = {
      announce: (text) => send({ type: 'producer', text }),
      cue: (text, respond) => cohost?.note(text, respond),
      publish: () => game && send({ type: 'game', state: game.state() }),
      quietFor: () => (cohost && !cohost.floorBusy() ? Date.now() - cohost.quietSince() : 0),
      pace: () => pace,
      judgeBid: async (line, situation) => {
        const amount = await judgeBid(line, situation);
        keep({ type: 'referee', line, amount });
        log({ type: 'referee-situation', situation });
        return amount;
      },
    };
    if (deckId) {
      deckUsed = await getDeck(deckId);
      game = createGame(deckUsed, set, persona.name);
      setup = game.rules;
    }

    cohost = openLiveCohost(
      persona,
      setup,
      {
        onEvent: (event) => {
          send(event);
          if (event.type === 'you-start') creatorStartedAt = Date.now();
          else if (event.type === 'you-text') game?.onCreatorSaid(event.text, creatorStartedAt);
          else if (event.type === 'ready' && game) {
            game.start();
            ticker = setInterval(() => game?.tick(), TICK_MS);
          }
        },
        onAudio: (pcm) => {
          recording.replyAudio(currentReply, pcm);
          if (ws.readyState === ws.OPEN) ws.send(pcm);
        },
        onTrace: (what) => log({ type: 'trace', what }),
        onToolCall: (name, args) => game?.onCohostMove(name, args) ?? { ok: false, reason: 'No game is running.' },
      },
      { tools: game?.tools, voice, instantPlayback: url.searchParams.get('playback') === 'instant' },
    );
    if (ws.readyState !== ws.OPEN) end();
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : 'Could not start the live session.' });
    ws.close();
    return;
  }

  ws.on('message', (data: RawData, isBinary: boolean) => {
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (isBinary) {
      const second = Math.floor(Date.now() / 1000);
      if (second !== audioWindow) (audioWindow = second), (audioBytes = 0);
      audioBytes += buf.length;
      if (audioBytes <= MAX_AUDIO_BYTES_PER_SECOND) cohost?.appendAudio(buf);
      return;
    }
    let command: LiveCommand;
    try {
      command = JSON.parse(buf.toString('utf8')) as LiveCommand;
    } catch {
      return;
    }
    log({ from: 'creator', ...command });
    if (command.type === 'text' || command.type === 'game') recording.note({ from: 'creator', ...command });
    if (command.type === 'text' && typeof command.text === 'string' && command.text.trim()) {
      const text = command.text.trim().slice(0, 2000);
      cohost?.sendText(text);
      game?.onCreatorSaid(text, Date.now());
    } else if (command.type === 'interrupted' && Number.isFinite(command.playedMs)) {
      const heardMs = Math.max(0, command.playedMs);
      const reply = Number.isInteger(command.reply) ? command.reply! : currentReply;
      recording.cut(reply, heardMs);
      // Only the reply the cohost is on now needs correcting in its memory; an older one is already behind it.
      if (reply === currentReply) cohost?.interrupted(heardMs);
    } else if (command.type === 'played' && Number.isInteger(command.reply) && Number.isFinite(command.atEpochMs)) {
      recording.played(command.reply, command.atEpochMs);
    } else if (command.type === 'recording' && typeof command.sessionId === 'string') {
      const project = getSession(command.sessionId);
      // The start time comes from this machine's own clock a moment ago; anything else is nonsense.
      if (project && Math.abs(Date.now() - command.startedAtEpochMs) < 10 * 60_000) {
        recording.attach(project.dir, command.startedAtEpochMs);
        if (deckUsed) void fs.promises.writeFile(path.join(project.dir, 'deck', `${deckUsed.id}.json`), JSON.stringify(deckUsed, null, 2)).catch(() => undefined);
      }
    } else if (command.type === 'finalize') {
      void finalize();
    } else if (command.type === 'pace' && Number.isFinite(command.value)) {
      pace = paceMultiplier(command.value);
    } else if (command.type === 'game' && command.action && typeof command.action.kind === 'string') {
      game?.onAction(command.action);
    }
  });
}
