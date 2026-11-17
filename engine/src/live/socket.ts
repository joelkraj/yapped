import type { RawData, WebSocket } from 'ws';
import type { LiveCommand, LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { env } from '../env.js';
import { getPersona, slipIn, slipNote } from '../cohost/persona.js';
import { UserError } from '../http-util.js';
import { getDeck } from '../game/decks.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { createGame, type Game, type Set } from '../game/game.js';
import { judgeBid } from '../game/referee.js';
import { think } from '../game/think.js';
import { getSession } from '../project.js';
import { LiveRecording } from './recording.js';
import { LiveUsage, saveUsage } from './usage.js';
import { MemoryDesk, rememberSession } from '../cohost/memory.js';
import { openEars, type Ears } from './ears.js';
import { getChannel, writeSessionInfo } from '../channels.js';
import { produceLater } from '../produce.js';
import { createReader } from './reader.js';
import type { Deck } from '@yapped/shared';
import { openCohost } from './cohost.js';
import type { LiveCohost } from './grok-voice.js';

const DEFAULT_SETUP = 'No game is running. This is open conversation: react to whatever the creator brings up.';
const TICK_MS = 250;

// Ceilings on a live session. The voice service bills by the minute, so a session
// that is forgotten, or opened by something that should not have, cannot run on.
const MAX_SESSION_MINUTES = Math.max(1, Number(env('YAPPED_MAX_SESSION_MINUTES')) || 30);
const MAX_SESSIONS_AT_ONCE = 2;
/** Mic audio is 48,000 bytes a second. Anything far beyond that is not a microphone. */
const MAX_AUDIO_BYTES_PER_SECOND = 4 * LIVE_SAMPLE_RATE * 2;
let sessionsOpen = 0;

/** What a cohost remembers about past games with this creator. One small file per persona. */
interface CohostMemory {
  games: number;
  /** `uses` counts how many games a memory has been brought up in; each is used once. */
  memories: { at: string; text: string; uses?: number }[];
}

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
  const cohostLines: string[] = [];
  /** The creator's last whole sentence, by the best account there is of it, and whether its silence has been chased. */
  let lastSaid: { text: string; at: number; nudged: boolean } | null = null;
  let nameUses = 0; // how often the cohost has said the creator's name

  // If the session is being recorded, the same events (and the cohost's voice) also go into the project.
  const recording = new LiveRecording();
  let currentReply = 0;
  let deckUsed: Deck | null = null;
  // Automated tests ask for no memory. Their sessions are not shows: they are not cut by themselves
  // (unless a test of the cutting asks for it), and autopilot never posts them.
  const isTest = url.searchParams.get('memory') === 'off';
  const cutsItself = () => !isTest || env('YAPPED_PRODUCE_TESTS') === '1';
  let personaUsed: Persona | null = null;
  let creatorUsed = '';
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
      desk?.cohostSaid(cohostSaid);
      // A line that slipped out of character has been heard already; the cohost is told before its next one.
      const slip = personaUsed ? slipIn(cohostSaid, personaUsed) : null;
      if (slip) {
        log({ type: 'slip', ...slip });
        cohost?.note(slipNote(slip.kind));
      }
      if (cohostSaid.trim()) cohostLines.push(cohostSaid.trim());
      if (cohostLines.length > 12) cohostLines.shift();
      // The creator said a whole sentence and the answer was nothing at all: a breath, a placeholder.
      // To them that is being ignored, so the cohost is put back on it, once for that sentence.
      const unanswered = lastSaid;
      if (!cohostSaid.trim() && unanswered && !unanswered.nudged && Date.now() - unanswered.at < 8000 && unanswered.text.split(/\s+/).length >= 3) {
        unanswered.nudged = true;
        log({ type: 'trace', what: `said nothing in answer to "${unanswered.text.slice(0, 80)}"; asking again` });
        cohost?.note(`They just said to you: "${unanswered.text.slice(0, 200)}". You gave them nothing back, and they are waiting. Answer it now, to their face, in one short sentence.`, true);
      }
      // A friend says your name now and then. Every other line is a tic.
      if (creatorUsed && new RegExp(`\\b${creatorUsed}\\b`, 'i').test(cohostSaid) && (nameUses += 1) >= 2) {
        cohost?.note(`You have said ${creatorUsed}'s name ${nameUses} times already. That is enough for this game: do not say it again, just talk to them.`);
      }
      cohostSaid = '';
    } else if (event.type === 'cohost-start') {
      currentReply = event.reply;
      replyStartedAt = Date.now();
      log(event);
    } else if (event.type === 'game') {
      // The log and the recording get the game's own account of the board, which may hold more than the studio is shown.
      const entry = game?.logEntry() ?? { phase: event.state.phase };
      keep({ type: 'game', ...entry });
      // Something new on the table: if the cohost remembers it, the producer says so before anyone speaks.
      const shown = entry as { item?: string; cards?: Record<string, string | null> | null; secrets?: Record<string, string> | null };
      desk?.onTable([shown.item ?? '', ...Object.values(shown.cards ?? {}).map((v) => v ?? ''), ...Object.values(shown.secrets ?? {})]);
    } else if (event.type === 'reader') keep({ type: 'reader', text: event.text, ms: Math.round(event.audio.length * 0.75 / (LIVE_SAMPLE_RATE * 2) * 1000) });
    else if (event.type === 'sound') keep(event);
    else if (event.type === 'producer' || event.type === 'you-start' || event.type === 'you-stop' || event.type === 'you-text') {
      keep(event);
      // The producer's memory desk hears the creator, and may whisper something the cohost remembers.
      // (With ears of the producer's own, the desk goes by those: see heardLocally.)
      if (event.type === 'you-text' && !ears) desk?.creatorSaid(event.text);
    }
    else log(event);
    // What the creator sees as their own subtitle. The voice service's account of them is sometimes in
    // the wrong language altogether ("谢谢。" for a mutter), so with ears of the producer's own that
    // account is not shown once the ears have the sentence, or when it is plainly not English.
    if (event.type === 'you-text' && ears && !fromEars && (Date.now() - lastEars.at < 3000 || /[^\x00-\x7F]/.test(event.text))) return;
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  let fromEars = false; // the sentence now being sent on is the producer's own ears' account
  let cohost: LiveCohost | null = null;
  /** The cohost's long memory for this session. Off for automated tests, which must not teach it anything. */
  let desk: MemoryDesk | null = null;
  /** The producer's own ears on the creator's microphone, when this computer has a transcriber. */
  let ears: Ears | null = null;
  let game: Game | null = null;
  let ticker: NodeJS.Timeout | undefined;
  let creatorStartedAt = Date.now();
  let pace = 1;
  let readerUntil = 0; // the reader is speaking until then
  let micLoudAt = 0; // when the creator's mic last carried a voice
  let micFloor = 0.004; // the level of the room when nobody is talking
  let micLoudMs = 0;
  let speechStartedAt = 0; // when the stretch of speech now on the mic began
  let serviceHeardAt = 0; // when the voice service last wrote down something the creator said
  let replyStartedAt = 0; // when the cohost last began a reply
  /** Sentences a transcriber makes up when nobody is talking. */
  const STOCK_PHRASE = /^(thank you( so much| very much)?( for watching)?|thanks( for watching)?|bye( bye)?|okay|you|so)[.!]*$/i;
  /** The last sentence the producer's own ears finished, and the start time it was filed under. */
  let lastEars = { at: 0, startedAt: 0 };
  /** Note whether this stretch of mic audio has a voice in it: clearly above the room for a tenth of a second. */
  const hearMic = (pcm: Buffer): number => {
    const samples = pcm.length >> 1;
    if (!samples) return 0;
    let sum = 0;
    for (let i = 0; i < samples; i++) {
      const s = pcm.readInt16LE(i * 2) / 32768;
      sum += s * s;
    }
    const level = Math.sqrt(sum / samples);
    const ms = (samples / LIVE_SAMPLE_RATE) * 1000;
    // The room level follows the quietest the mic gets: down at once, up only very slowly, and never
    // past what a room can be. It used to creep up under a long sentence until the sentence itself read
    // as silence, and the game dealt the next round over someone in full flow.
    if (level < micFloor) micFloor = micFloor * 0.8 + level * 0.2;
    else micFloor = Math.min(0.012, micFloor + (level - micFloor) * Math.min(1, ms / 60_000));
    if (level < Math.max(0.012, micFloor * 4)) {
      micLoudMs = 0;
      return level;
    }
    micLoudMs += ms;
    if (micLoudMs >= 100) {
      // A new stretch of speech starts after a real pause, not after a breath.
      if (Date.now() - micLoudAt > 700) speechStartedAt = Date.now() - micLoudMs;
      micLoudAt = Date.now();
    }
    return level;
  };

  /**
   * What the voice service is given to hear. It takes a breath, a chair or the room for the start of
   * a sentence and answers it, so anything well under the level of the creator's own voice is turned
   * right down before it goes up. It is turned down, not cut out, and the gate stays open for half a
   * second after the last real sound, so the soft ends of words survive.
   *
   * The level is learnt from the creator as they talk, so a quiet microphone is not gated into silence:
   * the gate opens at a tenth of their usual loudness, never above 0.03 and never below 0.008.
   */
  let voiceLevel = 0.05;
  let gateOpenUntil = 0;
  const forService = (pcm: Buffer, level: number): Buffer => {
    voiceLevel = Math.max(level, voiceLevel * 0.9995);
    const opensAt = Math.min(0.03, Math.max(0.008, voiceLevel * 0.1));
    if (level >= opensAt) gateOpenUntil = Date.now() + 500;
    if (Date.now() < gateOpenUntil || env('YAPPED_NOISE_GATE') === 'off') return pcm;
    const quiet = Buffer.allocUnsafe(pcm.length);
    for (let i = 0; i + 1 < pcm.length; i += 2) quiet.writeInt16LE(Math.round(pcm.readInt16LE(i) * 0.06), i);
    return quiet;
  };

  /**
   * The producer's own ears finished a sentence. They hear the creator better than the voice service's
   * written account does (which once wrote down a whole challenge as "two", and a mutter as Chinese),
   * and they go on hearing when the service has gone deaf. So the game takes its moves from here too,
   * and the memory desk takes its account of the talk from here.
   */
  const heardLocally = (text: string) => {
    const said = text.trim();
    if (!said) return;
    const now = Date.now();
    const words = said.split(/\s+/).length;
    // Roughly when this sentence began: not before the mic's stretch of speech did.
    const began = Math.max(speechStartedAt, now - (words * 400 + 600));
    // The same sentence, as the voice service wrote it down a moment ago, is filed under one start time,
    // so the game does not take one line for two.
    const startedAt = now - serviceHeardAt < 4000 && creatorStartedAt >= began - 1500 ? creatorStartedAt : began;
    // Whisper writes sentences of its own into a quiet room ("Thank you.", "Thank you so much for
    // watching."). Nobody said them: the microphone carried no voice while they were being "said".
    if (micLoudAt < began - 300 || (STOCK_PHRASE.test(said) && words <= 6 && micLoudAt < now - 1500)) {
      log({ type: 'trace', what: `ears: took "${said.slice(0, 60)}" for the room, not the creator` });
      return;
    }
    lastEars = { at: now, startedAt };
    lastSaid = { text: said, at: now, nudged: false };
    // The creator's subtitle shows what they actually said.
    fromEars = true;
    send({ type: 'you-text', text: said });
    fromEars = false;
    desk?.creatorSaid(said);
    const board = game ? JSON.stringify(game.logEntry()) : '';
    game?.onCreatorSaid(said, startedAt);
    // A move the game took from these words (a bid, a rank, a pass) is real speech by definition.
    const moved = !!game && JSON.stringify(game.logEntry()) !== board;
    // Did the voice service hear it at all? If it has written nothing down and has not answered, pass
    // the words on as text, so the cohost answers them. (Whisper invents "Thank you." out of a quiet
    // room, so a short scrap that moved nothing does not count.)
    if (!moved && (words < 3 || STOCK_PHRASE.test(said))) return;
    setTimeout(() => {
      if (ended || serviceHeardAt >= began - 500 || replyStartedAt >= now - 300) return;
      cohost?.unheard?.(said);
    }, moved ? 1200 : 2500).unref();
  };
  let readerLines = 0;
  let memoryFile: string | null = null;
  // How much live voice this session used: the largest cost of a session, and until now a guess.
  const used = new LiveUsage();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    ears?.close();
    const usage = used.total(Date.now() - startedAt);
    log({ type: 'usage', ...usage });
    void saveUsage(usage, recording.attached ? recording.dir : null).catch(() => undefined);
    sessionsOpen -= 1;
    clearInterval(ticker);
    clearTimeout(timeLimit);
    cohost?.close();
    // What the cohost takes away from this game, for the next one. Kept on this machine only.
    const fresh = game?.memories() ?? [];
    if (memoryFile && fresh.length) {
      const file = memoryFile;
      void (async () => {
        const past = await fs.promises.readFile(file, 'utf8').then((raw) => JSON.parse(raw) as CohostMemory, () => ({ games: 0, memories: [] }) as CohostMemory);
        const at = new Date().toISOString().slice(0, 10);
        const next: CohostMemory = { games: past.games + 1, memories: [...past.memories, ...fresh.map((text) => ({ at, text }))].slice(-24) };
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, JSON.stringify(next, null, 2));
      })().catch(() => undefined);
    }
    // What is worth knowing weeks from now goes into the cohost's memory table.
    if (desk && personaUsed) {
      const sessionId = recording.dir ? path.basename(recording.dir) : undefined;
      void rememberSession(personaUsed.id, desk.transcript, sessionId)
        .then((added) => added.length && console.log(`[memory] ${personaUsed!.name} will remember ${added.length} thing${added.length === 1 ? '' : 's'} from this session`))
        .catch(() => undefined);
    }
    // If the studio vanished without asking, still write what was recorded.
    if (recording.attached)
      void recording
        .save()
        .then((saved) => saved?.onTimeline && cutsItself() && produceLater(path.basename(saved.projectDir)))
        .catch(() => undefined);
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
      // The session is on disk: start cutting its Shorts without being asked.
      if (saved?.onTimeline && cutsItself()) produceLater(path.basename(saved.projectDir));
    } catch (err) {
      send({ type: 'error', message: `The recording could not be saved: ${err instanceof Error ? err.message : err}` });
    }
    ws.close();
  };
  ws.on('close', end);
  ws.on('error', end);

  // The studio speaks as soon as the socket opens ("this session is being recorded"), but getting the
  // game ready below can take seconds: a new deck's reader lines have to be made first. What it says
  // in that time is kept and handled once the session is ready. Lost, the recording would never be
  // tied to this session, and the cohost's voice and the game's events would not be saved.
  const early: RawData[] = [];
  const hold = (data: RawData, isBinary: boolean) => {
    if (!isBinary && early.length < 50) early.push(data);
  };
  ws.on('message', hold);

  try {
    if (sessionsOpen > MAX_SESSIONS_AT_ONCE) throw new UserError('Too many live sessions are open at once. End one and try again.');
    const persona = await getPersona(url.searchParams.get('persona') ?? '');
    personaUsed = persona;
    const deckId = url.searchParams.get('deck');
    let setup = (url.searchParams.get('setup') ?? '').slice(0, 4000).trim() || DEFAULT_SETUP;
    const voice = /^[a-z]{2,12}$/.test(url.searchParams.get('voice') ?? '') ? url.searchParams.get('voice')! : undefined;
    pace = paceMultiplier(Number(url.searchParams.get('pace')) || 50);
    const creatorName = (url.searchParams.get('name') ?? '').replace(/[^\p{L}\p{N} '-]/gu, '').trim().slice(0, 24);
    creatorUsed = creatorName;

    // The producer's hands on the set. The game only ever acts through these.
    const reader = createReader(persona);
    const set: Set = {
      announce: (text) => send({ type: 'producer', text }),
      read: (text) => {
        const pcm = reader.get(text);
        // With no recording of the line (no voice key, or it was not ready in time) it is shown instead.
        if (!pcm) {
          send({ type: 'producer', text });
          return 0;
        }
        const ms = (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
        readerUntil = Date.now() + ms;
        send({ type: 'reader', text, audio: pcm.toString('base64') });
        // The reader goes into the recording the same way a cohost reply does, under a number of its own.
        const id = -(readerLines += 1);
        recording.replyAudio(id, pcm);
        recording.replyText(id, text);
        recording.played(id, Date.now() + 80);
        return ms;
      },
      sound: (name) => send({ type: 'sound', name }),
      cue: (text, respond, delayMs) => cohost?.note(text, respond, delayMs),
      interject: (text) => cohost?.interject(text),
      creatorTalkingFor: () => cohost?.creatorTalkingFor() ?? 0,
      publish: () => game && send({ type: 'game', state: game.state() }),
      recentLines: () => cohostLines,
      quietFor: () => (cohost && !cohost.floorBusy() && Date.now() >= readerUntil && Date.now() - micLoudAt > 400 ? Date.now() - Math.max(cohost.quietSince(), readerUntil, micLoudAt) : 0),
      pace: () => pace,
      think: async (system, user) => {
        const began = Date.now();
        const reply = await think(system, user);
        log({ type: 'thought', ms: Date.now() - began, asked: user.slice(-400), reply: reply?.slice(0, 400) ?? null });
        return reply;
      },
      judgeBid: async (line, situation) => {
        const amount = await judgeBid(line, situation);
        keep({ type: 'referee', line, amount });
        log({ type: 'referee-situation', situation });
        return amount;
      },
    };
    const model = url.searchParams.get('model') || 'grok';
    if (deckId) {
      deckUsed = await getDeck(deckId);
      // Automated tests ask for no memory, so a scripted game never becomes something the cohost "remembers" about the creator.
      if (url.searchParams.get('memory') !== 'off') memoryFile = path.join(projectsDir, '_memory', `${persona.id}.v2.json`);
      const past = memoryFile ? await fs.promises.readFile(memoryFile, 'utf8').then((raw) => JSON.parse(raw) as CohostMemory, () => null) : null;
      // Bring back at most two things, each at most once, so the cohost does not open every game
      // with the same memory. The ones chosen are marked as used straight away.
      // The opening line is about today's game. A memory belongs in it only when it is the score
      // between the two of them (who beat whom) or it is about this very game: anything else is a
      // digression to a viewer who was not there ("Last time you put mind reading first", to open a
      // doomsday-bunker auction).
      const today = [deckUsed.title, (deckUsed as { topic?: string }).topic].filter(Boolean).map((name) => String(name).toLowerCase());
      const fitsToday = (text: string) => /\b(beat|beaten|won|win|lost|lose|lucky)\b/i.test(text) || today.some((name) => text.toLowerCase().includes(name));
      const recalled = (past?.memories ?? []).filter((m) => !m.uses && !m.text.includes('$') && fitsToday(m.text)).slice(-2);
      if (past && memoryFile && recalled.length) {
        for (const memory of recalled) memory.uses = 1;
        await fs.promises.writeFile(memoryFile, JSON.stringify(past, null, 2)).catch(() => undefined);
      }
      const cohostReads = url.searchParams.get('reads') === 'cohost';
      // Gemini answers every move with one more reply, so on it the cohost moves first and speaks in that reply.
      game = createGame(deckUsed, set, persona.name, recalled.map((m) => m.text).reverse(), { cohostReads, moveFirst: model === 'gemini' });
      log({ type: 'reads', who: cohostReads ? 'cohost' : 'reader' });
      log({ type: 'remembered', memories: recalled.map((m) => m.text) });
      // Record the reader's lines before anyone is on air. The first game on a deck waits a few seconds for this.
      log({ type: 'reader', voice: reader.voice, ...(await reader.prepare(game.lines, 20_000)) });
      setup = game.rules;
    }
    // Friends use each other's names, but only when they are needling or delivering a verdict.
    if (creatorName) setup += `\nThe creator's name is ${creatorName}. Use it rarely, once or twice a game, and only to needle them or land a verdict: "Now you have four dollars left, ${creatorName}."`;

    if (!isTest && env('YAPPED_MEMORY') !== 'off') {
      desk = new MemoryDesk(persona.id, { creator: creatorName || 'Creator', cohost: persona.name }, 
        // In a game a memory rides in with the producer's next cue. Sent on its own, as it is in open talk,
        // it can make Gemini repeat a move or stop answering (measured: scripts/gemini-tool-probe.ts).
        (text) => (cohost?.remember && !game ? cohost.remember(text) : cohost?.note(text)),
        // What it was reminded of is kept with the recording, so whoever cuts the Shorts knows which lines lean on another day.
        (entry) => (entry.type === 'memory' || entry.type === 'memory-opening' ? keep(entry) : log(entry)),
        Date.now(),
        Boolean(deckUsed),
      );
      // What it remembers that matters here goes in with the instructions, so it is there from the first word.
      const about = deckUsed ? [deckUsed.title, (deckUsed as { topic?: string }).topic, (deckUsed as { noun?: string }).noun].filter(Boolean).join(' ') : '';
      const remembered = await desk.opening(about).catch(() => '');
      if (remembered) setup += `\n\n${remembered}`;
    }
    // Hear the creator as they speak: a memory can reach the cohost before it answers, and the game
    // gets their moves even when the voice service misses them.
    void openEars(
      (text, final) => {
        log({ type: final ? 'ears-heard' : 'ears-hearing', text });
        if (final) heardLocally(text);
        else desk?.hearing(text);
      },
      (what) => log({ type: 'trace', what }),
    ).then((opened) => {
      if (ended) opened?.close();
      else ears = opened;
    });
    used.model = model;
    log({ type: 'model', model });
    cohost = openCohost(
      model,
      persona,
      setup,
      {
        onEvent: (event) => {
          send(event);
          // The same sentence may already have come from the producer's own ears: it keeps that start time.
          if (event.type === 'you-start') creatorStartedAt = Date.now() - lastEars.at < 3000 ? lastEars.startedAt : Date.now();
          else if (event.type === 'you-text') {
            serviceHeardAt = Date.now();
            // Without ears of the producer's own, the service's account of the sentence is all there is.
            if (!ears) lastSaid = { text: event.text, at: Date.now(), nudged: lastSaid?.text === event.text ? lastSaid.nudged : false };
            game?.onCreatorSaid(event.text, creatorStartedAt);
          }
          else if (event.type === 'ready' && game) {
            game.start();
            ticker = setInterval(() => game?.tick(), TICK_MS);
          }
        },
        onUsage: (usage) => {
          used.counted(usage);
          // Kept as the service sent it, so the cost can be worked out again if the prices or the reading change.
          log({ type: 'usage-report', usage });
        },
        onAudio: (pcm) => {
          used.spoke(pcm.length);
          recording.replyAudio(currentReply, pcm);
          if (ws.readyState === ws.OPEN) ws.send(pcm);
        },
        onTrace: (what) => log({ type: 'trace', what }),
        onToolCall: (name, args) => game?.onCohostMove(name, args) ?? { ok: false, reason: 'No game is running.' },
      },
      { tools: game?.tools, voice, instantPlayback: url.searchParams.get('playback') === 'instant', game: deckUsed?.format === 'blind-auction' && deckUsed.secret ? 'mystery-draft' : deckUsed?.format },
    );
    if (ws.readyState !== ws.OPEN) end();
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : 'Could not start the live session.' });
    ws.close();
    return;
  }

  const onMessage = (data: RawData, isBinary: boolean) => {
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (isBinary) {
      const second = Math.floor(Date.now() / 1000);
      if (second !== audioWindow) (audioWindow = second), (audioBytes = 0);
      audioBytes += buf.length;
      if (audioBytes <= MAX_AUDIO_BYTES_PER_SECOND) {
        used.heard(buf.length);
        ears?.hear(buf);
        cohost?.appendAudio(forService(buf, hearMic(buf)));
      }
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
      // The game goes first, so anything it has to tell the cohost about this line travels with the line.
      game?.onCreatorSaid(text, Date.now());
      cohost?.sendText(text);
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
        // Which show this session belongs to, so everything made from it lands on the right channel.
        void getChannel(url.searchParams.get('channel') ?? undefined)
          .then((channel) => writeSessionInfo(project.dir, { channel: channel.id, ...(isTest ? { test: true } : {}), persona: personaUsed?.id ?? channel.persona, creator: creatorUsed || channel.creator }))
          .catch(() => undefined);
        if (deckUsed) void fs.promises.writeFile(path.join(project.dir, 'deck', `${deckUsed.id}.json`), JSON.stringify(deckUsed, null, 2)).catch(() => undefined);
      }
    } else if (command.type === 'finalize') {
      void finalize();
    } else if (command.type === 'pace' && Number.isFinite(command.value)) {
      pace = paceMultiplier(command.value);
    } else if (command.type === 'game' && command.action && typeof command.action.kind === 'string') {
      game?.onAction(command.action);
    }
  };
  ws.off('message', hold);
  ws.on('message', onMessage);
  for (const data of early) onMessage(data, false);
}
