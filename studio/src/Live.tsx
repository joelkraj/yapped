import { useEffect, useRef, useState } from 'react';
import type { AuctionState, CaptureReport, DeckSummary, DuelState, GameAction, GameState, LabConfig, LiveEvent, LiveModelInfo, Persona, Player, RankingState, WhoAmIState, TopTenState } from '@yapped/shared';
import { LIVE_VOICES } from '@yapped/shared';
import { engineFetch } from './engine';
import { startCapture, type CaptureHandle } from './capture';
import { voiceToStart } from './live-voice';
import { ChatSource } from './Chat';
import { DEFAULT_TALK_OVER_EASE, startLive, type LiveHandle, type SavedRecording } from './live-session';
import { NEW_GAMES, PhoneLive, deckLabel, usePhone } from './Phone';
import { linesAfter, type Line } from './lines';
import { closingLine } from './auction-closing';
import { DirectorStrip } from './production/DirectorStrip';
import { LiveControls } from './production/LiveControls';
import { PrepPanel } from './production/PrepPanel';
import { PhoneNotes } from './production/PhoneNotes';
import { seeDevices } from './production/devices';
import { useStartBlock } from './production/prep';
import { ShowPanel } from './production/ShowPanel';
import { showFlow } from './production/segment-flow';
import { showChat, showOptions } from './production/on-air';
import { PersonaVersionNote, usePersonaVersions } from './persona-version';

type Status = 'idle' | 'connecting' | 'live' | 'saving';

/** A show's recording put together from its connections' lanes, or null when it had none. */
async function composeShow(sessionId: string): Promise<SavedRecording | null> {
  try {
    const res = await engineFetch('/api/show/compose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: sessionId }) });
    return res.ok ? ((await res.json()) as SavedRecording | null) : null;
  } catch {
    return null;
  }
}

const DEFAULT_SETUP =
  'A Marvel blind ranking. Slots 1 to 8, where 1 is the most powerful. The creator reveals one character at a time and places it; you react and argue. Nothing is placed yet.';

/** A setting kept in this browser between visits. */
function useSaved(key: string, fallback: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  });
  return [
    value,
    (next) => {
      setValue(next);
      try {
        localStorage.setItem(key, next);
      } catch {
        // The setting just won't be remembered.
      }
    },
  ];
}

export function Live() {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [personaId, setPersonaId] = useState('');
  const personaVersions = usePersonaVersions();
  const [deckId, setDeckId] = useSaved('deckId', '');
  // The show this session is for. Everything made from it lands on that channel.
  const [channelId, setChannelId] = useSaved('channelId', 'main');
  const [channelName, setChannelName] = useState('');
  const [setup, setSetup] = useState(DEFAULT_SETUP);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [game, setGame] = useState<GameState | null>(null);
  const [typed, setTyped] = useState('');
  const [savedEase, saveEase] = useSaved('talkOverEase', String(DEFAULT_TALK_OVER_EASE));
  const [savedPace, savePace] = useSaved('producerPace', '50');
  const [voice, setVoice] = useSaved('liveVoice', '');
  const [reads, setReads] = useSaved('whoReads', 'reader');
  // How Who Am I is played: a turn at a time, or with a card on each head at once. Both are kept, to see which does better.
  const [whoStyle, setWhoStyle] = useSaved('whoStyle', 'turns');
  const [newGame, setNewGame] = useSaved('newGame', 'mystery');
  const [theme, setTheme] = useState('');
  const [writing, setWriting] = useState(false);
  const [record, setRecord] = useSaved('recordSession', 'on');
  const [creatorName, setCreatorName] = useSaved('creatorName', '');
  // Where the cohost hears the stream's chat from: '' for nowhere, 'restream' for every chat Restream gathers.
  const [chatSource, setChatSource] = useSaved('chatSource', '');
  // Whether the cohost may see the camera: a still every few seconds, on a voice model that can see.
  const [cohostSees, setCohostSees] = useSaved('cohostSees', 'off');
  // Whether the cohost makes small sounds ("mm", a short laugh) while the creator is talking.
  const [murmurs, setMurmurs] = useSaved('cohostMurmurs', 'off');
  const [model, setModel] = useSaved('liveModelV2', 'gemini');
  const [models, setModels] = useState<LiveModelInfo[]>([]);
  const [cameraId, setCameraId] = useSaved('cameraId', '');
  const [micId, setMicId] = useSaved('micId', '');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  /** A deck check that blocks a produced recording (see production/PrepPanel). */
  const startBlock = useStartBlock();
  /** List the cameras and mics. Chrome only names them once the page has been allowed to use them. */
  const loadDevices = async (askFirst: boolean) => {
    if (askFirst) {
      try {
        (await navigator.mediaDevices.getUserMedia({ video: true, audio: true })).getTracks().forEach((t) => t.stop());
      } catch {
        // Listed without names, or not at all, if access is refused.
      }
    }
    setDevices(await navigator.mediaDevices.enumerateDevices().catch(() => []));
  };
  const cameras = devices.filter((d) => d.kind === 'videoinput');
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const unnamed = devices.length > 0 && devices.every((d) => !d.label);
  // A saved choice that is no longer plugged in falls back to the system default.
  const pick = (id: string, list: MediaDeviceInfo[]) => (id && list.some((d) => d.deviceId === id) ? { deviceId: { exact: id } } : {});
  /** With no camera chosen, a phone uses the one that faces you. A desktop ignores this. */
  const facing = (id: string, list: MediaDeviceInfo[]) => (id && list.some((d) => d.deviceId === id) ? {} : { facingMode: 'user' });
  const [recordNote, setRecordNote] = useState('');
  /** Why an armed show is solo (Gremlin's voice is down, the recording carries on), or null when it is not. */
  const [solo, setSolo] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [result, setResult] = useState<{ report: CaptureReport | null; saved: SavedRecording | null } | null>(null);
  const capture = useRef<CaptureHandle | null>(null);
  const camera = useRef<MediaStream | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const ease = Number(savedEase) || DEFAULT_TALK_OVER_EASE;
  const pace = Number(savedPace) || 50;
  const changeEase = (value: number) => {
    saveEase(String(value));
    handle.current?.setTalkOverEase(value);
  };
  const changePace = (value: number) => {
    savePace(String(value));
    handle.current?.setPace(value);
  };
  const handle = useRef<LiveHandle | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  /** Have the engine write a new deck for a format and a theme, and pick it. Only its settings come back: the items stay sealed. */
  const writeGame = async () => {
    setWriting(true);
    setError('');
    try {
      const secret = newGame === 'mystery';
      const res = await engineFetch('/api/games/decks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ format: secret ? 'blind-auction' : newGame, theme, secret }),
      });
      const body = (await res.json()) as DeckSummary & { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Could not write the game.');
      setDecks((all) => [...all, body]);
      setDeckId(body.id);
      setTheme('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWriting(false);
    }
  };
  // On a phone the camera and mic are opened once, for the viewfinder, and that one stream is what
  // gets recorded and what the cohost hears. A phone gives a page one camera and one mic at a time:
  // asking again, as the desktop studio does to get a raw mic and an echo-cancelled one, can silence
  // the stream that was open first.
  const [phone, setFullStudio] = usePhone();
  const [stage, setStage] = useState<MediaStream | null>(null);
  const [stageProblem, setStageProblem] = useState('');
  const [facingMode, setFacingMode] = useSaved('phoneCamera', 'user');
  const stageRef = useRef<MediaStream | null>(null);
  const openStage = async (mode = facingMode) => {
    stageRef.current?.getTracks().forEach((t) => t.stop());
    stageRef.current = null;
    setStage(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      stageRef.current = stream;
      setStage(stream);
      setStageProblem('');
    } catch (err) {
      setStageProblem(err instanceof DOMException && err.name === 'NotAllowedError' ? 'Camera and microphone access was refused. Allow it in Settings, then try again.' : 'Could not open the camera and microphone.');
    }
  };
  useEffect(() => {
    if (!phone) return;
    void openStage();
    return () => {
      stageRef.current?.getTracks().forEach((t) => t.stop());
      stageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  useEffect(() => {
    Promise.all([engineFetch('/api/lab/config').then((r) => r.json()), engineFetch('/api/games/decks').then((r) => r.json()), engineFetch('/api/live/models').then((r) => r.json())])
      .then(([config, deckList, modelList]: [LabConfig, DeckSummary[], LiveModelInfo[]]) => {
        setModels(modelList);
        setPersonas(config.personas);
        setPersonaId((id) => id || config.personas[0]?.id || '');
        // The channel picked last time brings its own cohost.
        void engineFetch('/api/channels')
          .then((r) => r.json())
          .then((channels: { id: string; name: string; persona: string }[]) => {
            const mine = channels.find((c) => c.id === channelId) ?? channels[0];
            if (!mine) return;
            if (mine.id !== channelId) setChannelId(mine.id);
            if (channels.length > 1) setChannelName(mine.name);
            if (config.personas.some((p: Persona) => p.id === mine.persona)) setPersonaId(mine.persona);
          })
          .catch(() => undefined);
        setDecks(deckList);
      })
      .catch(() => setError('Could not reach the engine. Is `pnpm dev` running?'));
    void loadDevices(false);
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void loadDevices(false));
    return () => {
      // (Leaving the page ends the session; an armed show does not open it again.)
      showFlow.ending();
      handle.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Braces matter: newer Chrome returns a promise from scrollIntoView, and an effect must not return one.
    void bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [lines]);

  const onEvent = (event: LiveEvent) => {
    switch (event.type) {
      case 'error':
        return setError(event.message);
      case 'ready':
        return setStatus('live');
      case 'game':
        return setGame(event.state);
      case 'you-stop':
      case 'saved':
      case 'sound':
        return;
    }
    setLines((prev): Line[] => linesAfter(prev, event));
  };

  /** End the session. If it was being recorded, stop the camera and wait for everything to be written. */
  const end = async () => {
    // An armed show does not take the connection closing now for a drop to reopen.
    showFlow.ending();
    setSolo(null);
    const live = handle.current;
    const cap = capture.current;
    if (!cap) {
      if (live) return live.stop();
      // A show holding no connection (a break) with nothing recorded: there is nothing to close.
      return setStatus('idle');
    }
    capture.current = null;
    setStatus('saving');
    const [report, livesSaved] = await Promise.all([cap.stop().catch(() => null), live ? live.finish() : Promise.resolve(null)]);
    // A show's connections each wrote a lane of the recording; with the camera's timeline written, they are
    // put together into the one recording and cut (engine/src/show/lanes.ts).
    const saved = showFlow.armed() && report ? ((await composeShow(cap.sessionId)) ?? livesSaved) : livesSaved;
    // On a phone the camera stays open for the viewfinder.
    if (camera.current !== stageRef.current) camera.current?.getTracks().forEach((t) => t.stop());
    camera.current = null;
    setRecording(false);
    setResult({ report, saved });
    setStatus('idle');
  };

  const start = async (deckOverride?: string) => {
    // An armed show starts on its current segment, with that segment's deck (none for a conversation).
    const deck = deckOverride ?? showFlow.deck() ?? deckId;
    setError('');
    setNote('');
    setRecordNote('');
    setResult(null);
    setLines([]);
    setGame(null);
    setSolo(null);
    // An armed show being recorded starts its recording first: the show runs on air with or without
    // Gremlin's voice (solo), so the camera OBS takes is up either way.
    const show = showFlow.armed() !== null && record === 'on';
    // Otherwise the voice is checked before anything is made: with none ready, no project, camera or connection is opened.
    const voiceCheck = voiceToStart(models, model);
    if (!show && 'refusal' in voiceCheck) {
      setError(voiceCheck.refusal);
      setStatus('idle');
      return;
    }
    setStatus('connecting');

    // Recording comes first so the session clock is already running when the cohost connects.
    let recordingInfo: { sessionId: string; startedAtEpochMs: number } | null = null;
    if (record === 'on') {
      try {
        // The recorded mic is the raw signal; the cohost gets its own echo-cancelled feed below.
        camera.current =
          stageRef.current ??
          (await navigator.mediaDevices.getUserMedia({
            video: { ...pick(cameraId, cameras), ...facing(cameraId, cameras), width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
            audio: { ...pick(micId, mics), echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          }));
        capture.current = await startCapture(camera.current);
        recordingInfo = { sessionId: capture.current.sessionId, startedAtEpochMs: capture.current.startedAtEpochMs };
        setRecording(true);
      } catch (err) {
        if (camera.current !== stageRef.current) camera.current?.getTracks().forEach((t) => t.stop());
        camera.current = null;
        capture.current = null;
        const why = err instanceof DOMException ? 'no camera and microphone available here' : err instanceof Error ? err.message : 'unknown problem';
        setRecordNote(`Not recording this session: ${why}.`);
      }
    }
    if (show && capture.current) {
      // A break holds no voice connection; a voice that is not ready makes the show solo from the start.
      if (!showFlow.wantsVoice() && showFlow.goSolo('')) return setStatus('live');
      if ('refusal' in voiceCheck && showFlow.goSolo(voiceCheck.refusal)) return setStatus('live');
    } else if ('refusal' in voiceCheck) {
      setError(voiceCheck.refusal);
      if (capture.current) void end();
      else setStatus('idle');
      return;
    }
    try {
      await openLive(deck, recordingInfo);
    } catch (err) {
      const why = err instanceof Error ? err.message : 'Could not start the session.';
      // An armed show carries on solo; anything else ends as before.
      if (show && capture.current && showFlow.goSolo(`Gremlin could not be reached: ${why}`)) return setStatus('live');
      setError(why);
      if (capture.current) void end();
      else setStatus('idle');
    }
  };

  /**
   * Open the live connection to the cohost, with a microphone of its own. Start opens one per session;
   * an armed show opens one per segment while the capture keeps running (see production/segment-flow.ts).
   */
  const openLive = async (deck: string, recordingInfo: { sessionId: string; startedAtEpochMs: number } | null) => {
    let mic: MediaStream | null = null;
    try {
      // Echo cancellation is on here so the cohost does not hear itself through speakers.
      const staged = stageRef.current?.getAudioTracks()[0];
      mic = staged ? new MediaStream([staged.clone()]) : await navigator.mediaDevices.getUserMedia({ audio: { ...pick(micId, mics), echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      void loadDevices(false); // now that access is granted, the devices have names
    } catch {
      setNote('No microphone available here, so this session is typed only. Allow the microphone for this page to talk.');
    }
    try {
      const voiceCheck = voiceToStart(models, model);
      if ('refusal' in voiceCheck) throw new Error(voiceCheck.refusal);
      handle.current = await startLive(personaId, setup, deck, { model: voiceCheck.model, voice: model === 'grok' ? voice : '', pace, name: creatorName, reads, who: whoStyle, channel: channelId, chat: showChat(showOptions, chatSource), murmurs: murmurs === 'on', sees: cohostSees === 'on' && model === 'gemini' ? (stageRef.current?.getVideoTracks()[0] ?? null) : null, recording: recordingInfo }, mic, onEvent, () => {
        handle.current = null;
        // A show changing segment, or opening a dropped connection again, keeps the capture running.
        if (showFlow.closed()) return;
        // If the session dropped while recording, still stop the camera and keep what was recorded.
        if (capture.current) void end();
        else setStatus((s) => (s === 'saving' ? s : 'idle'));
      });
      handle.current.setTalkOverEase(ease);
      showFlow.opened();
      if (mic && !handle.current.micOn) setNote('This browser cannot read the microphone, so this session is typed only.');
    } catch (err) {
      mic?.getTracks().forEach((t) => t.stop());
      throw err;
    }
  };

  // An armed show changes segment through these: the live connection only, never the capture.
  useEffect(() => {
    showFlow.bind({
      open: async (deck) => {
        setGame(null);
        await openLive(deck, capture.current ? { sessionId: capture.current.sessionId, startedAtEpochMs: capture.current.startedAtEpochMs } : null);
      },
      close: async () => {
        await handle.current?.finish();
      },
      end: () => endRef.current(),
      liveOpen: () => handle.current !== null,
      capturing: () => capture.current !== null,
      problem: setError,
      solo: (on, why) => setSolo(on ? why : null),
    });
    return () => showFlow.bind(null);
  });

  useEffect(() => {
    if (recording && preview.current) preview.current.srcObject = camera.current;
  }, [recording]);

  // ?livetest=SECONDS&deck=ID plays a recorded session with no clicks, for the automated test.
  const autoRan = useRef(false);
  const endRef = useRef(end);
  endRef.current = end;
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const seconds = Number(params.get('livetest')) || 0;
    if (!seconds || autoRan.current || !personaId) return;
    autoRan.current = true;
    void start(params.get('deck') ?? '').then(() => setTimeout(() => void endRef.current(), seconds * 1000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personaId]);

  const sendTyped = () => {
    const text = typed.trim();
    if (!text || !handle.current) return;
    handle.current.sendText(text);
    setLines((prev) => [...prev.map((l) => ({ ...l, open: false })), { who: 'you', text, open: false }]);
    setTyped('');
  };

  const replies = lines.filter((l) => l.who === 'cohost' && typeof l.latencyMs === 'number');
  const average = replies.length ? Math.round(replies.reduce((sum, l) => sum + (l.latencyMs ?? 0), 0) / replies.length) : null;
  const persona = personas.find((p) => p.id === personaId);
  const cohostName = persona?.name ?? 'Cohost';
  const speaker = { you: 'You', cohost: cohostName, producer: 'Producer', reader: 'Reader' };

  if (phone)
    return (
      <PhoneLive
        status={status}
        error={error}
        notes={[recordNote, note].filter(Boolean)}
        lines={lines}
        game={game}
        cohostName={cohostName}
        persona={persona}
        personas={personas}
        personaId={personaId}
        setPersonaId={setPersonaId}
        channelId={channelId}
        channelName={channelName}
        setChannel={(channel, many) => {
          setChannelId(channel.id);
          setChannelName(many ? channel.name : '');
          if (personas.some((p) => p.id === channel.persona)) setPersonaId(channel.persona);
          // A cohost made since the page opened: fetch the list again to find it.
          else
            void engineFetch('/api/lab/config')
              .then((r) => r.json())
              .then((config: { personas: Persona[] }) => {
                setPersonas(config.personas);
                if (config.personas.some((p) => p.id === channel.persona)) setPersonaId(channel.persona);
              })
              .catch(() => undefined);
        }}
        decks={decks}
        deckId={deckId}
        setDeckId={setDeckId}
        models={models}
        model={model}
        setModel={setModel}
        voice={voice}
        setVoice={setVoice}
        reads={reads}
        whoStyle={whoStyle}
        setWhoStyle={setWhoStyle}
        setReads={setReads}
        record={record}
        setRecord={setRecord}
        creatorName={creatorName}
        setCreatorName={setCreatorName}
        chatSource={chatSource}
        setChatSource={setChatSource}
        cohostSees={cohostSees === 'on'}
        setCohostSees={(on) => setCohostSees(on ? 'on' : 'off')}
        canSee={model === 'gemini'}
        murmurs={murmurs === 'on'}
        setMurmurs={(on) => setMurmurs(on ? 'on' : 'off')}
        setup={setup}
        setSetup={setSetup}
        ease={ease}
        changeEase={changeEase}
        pace={pace}
        changePace={changePace}
        start={() => void start()}
        end={() => void end()}
        act={(action) => handle.current?.sendGame(action)}
        result={result}
        clearResult={() => setResult(null)}
        stage={stage}
        stageProblem={stageProblem}
        openStage={() => void openStage()}
        flip={() => {
          const next = facingMode === 'user' ? 'environment' : 'user';
          setFacingMode(next);
          void openStage(next);
        }}
        mirrored={facingMode === 'user'}
        openFullStudio={() => setFullStudio(true)}
        newGame={newGame}
        setNewGame={setNewGame}
        theme={theme}
        setTheme={setTheme}
        writing={writing}
        writeGame={() => void writeGame()}
      />
    );

  return (
    <div className="lab">
      {error && <p className="notice">{error}</p>}
      <section className="panel">
        <h2>Setup</h2>
        <div className="setup-grid">
          <label className="field">
            <span>Cohost</span>
            <select value={personaId} onChange={(e) => setPersonaId(e.target.value)} disabled={status !== 'idle'}>
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.tagline}
                </option>
              ))}
            </select>
            <PersonaVersionNote versions={personaVersions} personaId={personaId} />
          </label>
          <label className="field">
            <span>Game (run by the producer)</span>
            <select value={deckId} onChange={(e) => setDeckId(e.target.value)} disabled={status !== 'idle'}>
              <option value="">No game, just talk</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {deckLabel(d)}
                </option>
              ))}
            </select>
          </label>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <span>Or make a new game: pick a format and give it a theme. The items stay sealed, so you play it as blind as {cohostName} does.</span>
            <form
              className="row"
              style={{ marginTop: 0 }}
              onSubmit={(e) => {
                e.preventDefault();
                void writeGame();
              }}
            >
              <select value={newGame} onChange={(e) => setNewGame(e.target.value)} disabled={status !== 'idle' || writing} aria-label="Format of the new game">
                {NEW_GAMES.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
              <input
                className="say"
                value={theme}
                maxLength={60}
                onChange={(e) => setTheme(e.target.value)}
                disabled={status !== 'idle' || writing}
                placeholder={NEW_GAMES.find((g) => g.id === newGame)?.hint}
                aria-label="Theme of the new game"
              />
              <button type="submit" className="ghost" disabled={status !== 'idle' || writing || (newGame !== 'mystery' && !theme.trim())}>
                {writing ? 'Writing the game…' : 'Make the game'}
              </button>
            </form>
          </div>
          {decks.find((d) => d.id === deckId)?.format === 'who-am-i' && (
            <label className="field">
              <span>How Who Am I is played</span>
              <select value={whoStyle} onChange={(e) => setWhoStyle(e.target.value)} disabled={status !== 'idle'}>
                <option value="turns">A turn each: one card, one guesser, a tally of questions</option>
                <option value="together">Together: a card on each head, a question each</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>Who reads the items</span>
            <select value={reads} onChange={(e) => setReads(e.target.value)} disabled={status !== 'idle' || decks.find((d) => d.id === deckId)?.format !== 'blind-auction'}>
              <option value="reader">A reader's voice (off camera)</option>
              <option value="cohost">{cohostName} reads them, and plays</option>
            </select>
          </label>
          <label className="field">
            <span>Voice model</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={status !== 'idle'}>
              {models.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.ready}>
                  {m.label}
                  {m.ready ? '' : ` (add ${m.needs} to .env)`}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Voice{model === 'grok' ? '' : ' (Grok only)'}</span>
            <select value={voice} onChange={(e) => setVoice(e.target.value)} disabled={status !== 'idle' || model !== 'grok'}>
              <option value="">The cohost's own ({persona?.liveVoice ?? 'rex'})</option>
              {LIVE_VOICES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>What the cohost calls you (optional)</span>
            <input className="say" value={creatorName} maxLength={24} onChange={(e) => setCreatorName(e.target.value)} disabled={status !== 'idle'} placeholder="A name or nickname" />
          </label>
          <ChatSource value={chatSource} onChange={setChatSource} disabled={status !== 'idle'} cohost="The cohost" />
          <label className="check">
            <input type="checkbox" checked={murmurs === 'on'} onChange={(e) => setMurmurs(e.target.checked ? 'on' : 'off')} disabled={status !== 'idle'} />
            <span>The cohost makes small sounds while you talk ("mm", a short laugh)</span>
          </label>
          {model === 'gemini' && (
            <label className="check">
              <input type="checkbox" checked={cohostSees === 'on'} onChange={(e) => setCohostSees(e.target.checked ? 'on' : 'off')} disabled={status !== 'idle'} />
              <span>The cohost can see you: a still from the camera every few seconds</span>
            </label>
          )}
          <label className="field">
            <span>Camera</span>
            <select value={cameraId} onChange={(e) => setCameraId(e.target.value)} disabled={status !== 'idle'}>
              <option value="">System default</option>
              {cameras.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Microphone</span>
            <select value={micId} onChange={(e) => setMicId(e.target.value)} disabled={status !== 'idle'}>
              <option value="">System default</option>
              {mics.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
        </div>
        {unnamed && status === 'idle' && (
          <p className="muted">
            Chrome hides camera and mic names until you allow access.{' '}
            <button type="button" className="ghost" onClick={() => void loadDevices(true)}>
              Show my devices
            </button>
          </p>
        )}
        {!deckId && (
          <label className="field" style={{ marginTop: 12 }}>
            <span>What the show is right now (the cohost is told this)</span>
            <textarea rows={3} value={setup} onChange={(e) => setSetup(e.target.value)} disabled={status !== 'idle'} style={{ marginTop: 0 }} />
          </label>
        )}
        <PrepPanel idle={status === 'idle'} deckId={deckId} personaId={personaId} channelId={channelId} devices={{ model, see: () => seeDevices(navigator.mediaDevices, { ...pick(cameraId, cameras), ...facing(cameraId, cameras) }, pick(micId, mics)) }} />
        <div className="row">
          {status === 'idle' ? (
            <button onClick={() => void start()} disabled={!personaId || !!startBlock} title={startBlock ?? undefined}>
              {deckId ? 'Start the game' : 'Start talking'}
            </button>
          ) : (
            <button className="stop" onClick={() => void end()} disabled={status === 'saving'}>
              {status === 'saving' ? 'Saving…' : 'End session'}
            </button>
          )}
          <label className="check">
            <input type="checkbox" checked={record === 'on'} onChange={(e) => setRecord(e.target.checked ? 'on' : 'off')} disabled={status !== 'idle'} />
            Record this session
          </label>
          <span className="muted">
            {status === 'connecting' && 'Connecting…'}
            {status === 'saving' && 'Writing the recording. This takes a few seconds.'}
            {status === 'live' && `Live with ${cohostName}. Just talk; talk over it to cut it off.`}
            {status === 'idle' && 'Headphones are best. Each minute of session is billed by the voice service.'}
          </span>
        </div>
        <DirectorStrip live={status === 'live'} />
        {startBlock && status === 'idle' && <p className="start-block">{startBlock}</p>}
        <LiveControls live={status === 'live'} captureStartedAtEpochMs={capture.current?.startedAtEpochMs ?? null} onEnd={() => void end()} />
        <label className="field slider">
          <span>
            How easily you can talk over the cohost: <strong>{ease}</strong>
          </span>
          <div className="slider-row">
            <span className="muted">Hard</span>
            <input type="range" min={1} max={100} value={ease} onChange={(e) => changeEase(Number(e.target.value))} />
            <span className="muted">Easy</span>
          </div>
          <span className="muted">
            Lower if coughs or keyboard noise cut it off; raise if you have to shout. You can move it while you talk.
          </span>
        </label>
        <label className="field slider">
          <span>
            Producer pace: <strong>{pace}</strong>
          </span>
          <div className="slider-row">
            <span className="muted">Slow</span>
            <input type="range" min={1} max={100} value={pace} onChange={(e) => changePace(Number(e.target.value))} />
            <span className="muted">Fast</span>
          </div>
          <span className="muted">How long the producer waits before the next item and before an unanswered bid wins. You can move it mid-game.</span>
        </label>
        {recordNote && <p className="muted">{recordNote}</p>}
        {note && <p className="muted">{note}</p>}
        {recording && (
          <div className="recording">
            <video ref={preview} autoPlay muted playsInline />
            <span className="badge">● Recording</span>
          </div>
        )}
      </section>

      {result && (
        <section className="panel">
          <h2>{result.saved?.onTimeline ? 'Session recorded' : 'Recording incomplete'}</h2>
          <ul className="saved">
            <li>
              <strong>Camera</strong>
              <span>{result.report ? `${result.report.cam.width}×${result.report.cam.height}, ${result.report.cam.durationSec.toFixed(1)} s` : 'not saved'}</span>
            </li>
            <li>
              <strong>Your mic</strong>
              <span>{result.report ? `${result.report.mic.durationSec.toFixed(1)} s, separate track` : 'not saved'}</span>
            </li>
            <li>
              <strong>Cohost voice</strong>
              <span>{result.saved ? `${result.saved.cohostVoiceSec.toFixed(1)} s, placed as you heard it` : 'not saved'}</span>
            </li>
            <li>
              <strong>What happened</strong>
              <span>{result.saved ? `${result.saved.eventCount} timed events (lines, bids, sales)` : 'not saved'}</span>
            </li>
          </ul>
          {result.report?.checks.filter((c) => !c.pass).map((c) => (
            <p key={c.name} className="error">
              {c.name}: {c.detail}
            </p>
          ))}
          {result.saved?.preview && (
            <p className="meta">
              Watch it back (camera with both voices mixed): <code>{result.saved.preview}</code>
            </p>
          )}
          <p className="meta">Project folder: {result.saved?.projectDir ?? result.report?.projectDir ?? 'nothing was written'}</p>
        </section>
      )}

      <ShowPanel status={status} camera={camera} recording={capture.current?.sessionId ?? null} chatSource={chatSource} solo={solo} />

      {/* The producer's notes while recording: right above the board, where Joel is looking. */}
      {status !== 'idle' && <PhoneNotes deckId={deckId} live wide />}
      {game?.format === 'blind-auction' && <AuctionBoard game={game} cohostName={cohostName} live={status === 'live'} act={(action) => handle.current?.sendGame(action)} />}
      {game?.format === 'who-am-i' && <WhoAmIBoard game={game} cohostName={cohostName} live={status === 'live'} act={(action) => handle.current?.sendGame(action)} />}
      {(game?.format === 'scale-battle' || game?.format === 'guess-number') && <DuelBoard game={game} cohostName={cohostName} live={status === 'live'} act={(action) => handle.current?.sendGame(action)} />}
      {game?.format === 'top-ten' && <TopTenBoard game={game} cohostName={cohostName} live={status === 'live'} act={(action) => handle.current?.sendGame(action)} />}
      {game?.format === 'blind-ranking' && <RankingBoard game={game} cohostName={cohostName} live={status === 'live'} act={(action) => handle.current?.sendGame(action)} />}

      {(status !== 'idle' || lines.length > 0) && (
        <section className="panel">
          <h2>Conversation</h2>
          <div className="talk">
            {lines.map((line, i) => (
              <p key={i} className={line.who}>
                <strong>{speaker[line.who]}:</strong> {line.text || '…'}
                {typeof line.latencyMs === 'number' && <span className="stats"> ({line.latencyMs} ms)</span>}
              </p>
            ))}
            <div ref={bottom} />
          </div>
          {average !== null && (
            <p className="stats">
              Average gap before the cohost answers: {average} ms over {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
            </p>
          )}
          {status === 'live' && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                sendTyped();
              }}
            >
              <input className="say" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type a line instead of saying it" />
              <button className="ghost" type="submit" disabled={!typed.trim()}>
                Send
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

/** The auction as the producer shows it: the item on the block, the bidding, both lineups, and the creator's hand controls. */
function AuctionBoard({ game, cohostName, live, act }: { game: AuctionState; cohostName: string; live: boolean; act: (action: GameAction) => void }) {
  const [amount, setAmount] = useState('');
  const names: Record<Player, string> = { creator: 'You', cohost: cohostName };
  const { current, highBid, phase, lastResult } = game;
  const minimum = (highBid?.amount ?? 0) + 1;
  const bidding = live && phase === 'bidding';
  const bid = Number(amount) || minimum;

  const headline =
    phase === 'intro'
      ? 'First item coming up…'
      : phase === 'finished'
        ? game.secret
          ? `The category was: ${game.goal}`
          : "That's the auction."
        : phase === 'choosing'
          ? game.chooser === 'creator'
            ? `${cohostName} is out of money. Keep it, or dump it on them?`
            : `You are out of money. ${cohostName} decides who gets it.`
          : phase === 'sold' && lastResult
            ? // (In a build-off a thing gone for nothing was handed out, or given away by a player with money to one without: nothing is bid down to $0 there.)
              !game.secret && !lastResult.price
              ? `Handed to ${lastResult.winner === 'creator' ? 'you' : cohostName}`
              : `${lastResult.winner === 'creator' ? 'Yours' : `${cohostName}'s`} for ${lastResult.price ? `$${lastResult.price}` : 'nothing'}`
          : phase === 'sold'
            ? 'No takers. Set aside.'
            : highBid
              ? `$${highBid.amount} (${highBid.by === 'creator' ? 'you' : cohostName})`
              : 'Open: first to say a number';

  return (
    <section className="panel board">
      <header className="board-top">
        <h2>{game.title}</h2>
        <span className="muted">
          {game.itemNumber > 0 ? `Item ${game.itemNumber} of ${game.itemCount}` : `${game.itemCount} items, sealed`}
          {game.unsold.length > 0 && ` · ${game.unsold.length} set aside`}
        </span>
      </header>
      {game.secret && phase !== 'finished' && <p className="muted">The category is a secret from both of you until the end. The viewers will see it the whole time, so say your guesses out loud.</p>}

      <div className={`block ${phase}`}>
        <div className="item-name">{current?.name ?? (phase === 'finished' ? 'Final lineups' : '?')}</div>
        {current?.blurb && <div className="muted">{current.blurb}</div>}
        <div className="headline">{headline}</div>
        {phase === 'bidding' && game.closing && <div className="muted">{closingLine(game.closing, names)}</div>}
      </div>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          act({ kind: 'bid', amount: bid });
          setAmount('');
        }}
      >
        <input
          className="say bid"
          type="number"
          min={minimum}
          max={game.players.creator.budget}
          value={amount}
          placeholder={`$${minimum}`}
          onChange={(e) => setAmount(e.target.value)}
          disabled={!bidding}
          aria-label="Your bid in dollars"
        />
        <button type="submit" disabled={!bidding}>
          Bid ${bid}
        </button>
        <button type="button" className="ghost" disabled={!bidding || highBid?.by !== 'cohost'} onClick={() => act({ kind: 'let-go' })}>
          Let it go
        </button>
        {game.style === 'draft' && (
          <>
            <button type="button" className="ghost" disabled={!live || phase !== 'choosing' || game.chooser !== 'creator'} onClick={() => act({ kind: 'keep' })}>
              Keep it
            </button>
            <button type="button" className="ghost" disabled={!live || phase !== 'choosing' || game.chooser !== 'creator'} onClick={() => act({ kind: 'give' })}>
              Give it to {cohostName}
            </button>
          </>
        )}
        <span className="muted">Producer controls:</span>
        <button type="button" className="ghost" disabled={!bidding || !highBid} onClick={() => act({ kind: 'undo' })}>
          Undo last bid
        </button>
        <button type="button" className="ghost" disabled={!bidding} onClick={() => act({ kind: 'sold' })}>
          Close bidding
        </button>
        <button type="button" className="ghost" disabled={!live || phase === 'finished'} onClick={() => act({ kind: 'next' })}>
          Next item
        </button>
      </form>

      <div className="lineups">
        {(['creator', 'cohost'] as const).map((p) => {
          const player = game.players[p];
          return (
            <div key={p} className="lineup">
              <div className="lineup-top">
                <strong>{names[p]}</strong>
                <span className="money">${player.budget}</span>
              </div>
              <ol>
                {Array.from({ length: Math.max(game.slots, player.lineup.length) }, (_, i) => {
                  const slot = player.lineup[i];
                  return (
                    <li key={i} className={slot ? '' : 'empty'}>
                      {slot ? (
                        <>
                          <span>{slot.item.name}</span>
                          <span className="muted">{slot.price ? `$${slot.price}` : 'handed out'}</span>
                        </>
                      ) : (
                        <span>Empty</span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Who Am I as the creator sees it: the card on the cohost's head, a blank where their own is, and the
 * score. Their own card only appears once the round is over.
 */
function WhoAmIBoard({ game, cohostName, live, act }: { game: WhoAmIState; cohostName: string; live: boolean; act: (action: GameAction) => void }) {
  const { phase, cards, lastResult } = game;
  const asking = live && phase === 'asking';
  const over = phase === 'solved' || phase === 'finished';
  const headline =
    phase === 'intro'
      ? 'Cards coming up…'
      : phase === 'asking'
        ? `Ask yes-or-no questions. First to name their own card wins.${game.round % 2 === 1 && game.questions.creator === 0 ? ' You ask first.' : ''}`
        : lastResult?.winner
          ? `${lastResult.winner === 'creator' ? 'You' : cohostName} got it${phase === 'finished' ? '. Game over.' : ''}`
          : `Round skipped${phase === 'finished' ? '. Game over.' : ''}`;
  const heads: { who: Player; label: string; name: string }[] = [
    { who: 'cohost', label: `On ${cohostName}'s head`, name: cards.cohost?.name ?? '?' },
    { who: 'creator', label: 'On your head', name: cards.creator?.name ?? '?' },
  ];
  if (game.tally) {
    // A turn at a time: one card, on whoever is guessing, and a tally of what each card took.
    const mine = game.guesser === 'creator';
    const shown = mine ? cards.creator : cards.cohost;
    const who = mine ? 'You' : cohostName;
    const tallyOf = (list: { card: string; questions: number; gaveUp: boolean }[]) => list.map((one) => (one.gaveUp ? `gave up on ${one.card} (${one.questions})` : `${one.card} in ${one.questions}`)).join(', ') || 'nothing yet';
    const line =
      phase === 'intro'
        ? 'First card coming up…'
        : phase === 'asking'
          ? mine
            ? `Your turn: ask yes-or-no questions about your card. ${game.questions.creator} asked.`
            : `${cohostName}'s turn: answer its questions. ${game.questions.cohost} asked.`
          : `${lastResult?.winner ? `${who} got it` : `${who} gave up`}${phase === 'finished' ? '. Game over.' : ''}`;
    return (
      <section className="panel board">
        <header className="board-top">
          <h2>{game.title}</h2>
          <span className="muted">{game.round > 0 ? `Round ${game.round} of ${game.rounds}` : `${game.rounds} cards each`}</span>
        </header>
        <div className="heads">
          <div className={`block ${over && lastResult?.winner ? 'sold' : phase === 'asking' ? 'bidding' : ''}`}>
            <div className="muted">{phase === 'intro' ? 'No card yet' : mine ? 'On your head' : `On ${cohostName}'s head`}</div>
            <div className="item-name">{phase === 'intro' ? '' : (shown?.name ?? '?')}</div>
          </div>
        </div>
        <p className="headline" style={{ textAlign: 'center' }}>
          {line}
        </p>
        <p className="muted" style={{ textAlign: 'center' }}>
          You: {tallyOf(game.tally.creator)} · {cohostName}: {tallyOf(game.tally.cohost)}
        </p>
        <div className="row">
          <span className="muted">Producer controls:</span>
          <button type="button" className="ghost" disabled={!asking} onClick={() => act({ kind: 'got-it', by: mine ? 'creator' : 'cohost' })}>
            {mine ? 'I got it' : `${cohostName} got it`}
          </button>
          <button type="button" className="ghost" disabled={!asking} onClick={() => act({ kind: 'give-up' })}>
            {mine ? 'I give up' : `${cohostName} gives up`}
          </button>
          <button type="button" className="ghost" disabled={!live || phase === 'finished' || phase === 'asking'} onClick={() => act({ kind: 'next' })}>
            Next card
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel board">
      <header className="board-top">
        <h2>{game.title}</h2>
        <span className="muted">{game.round > 0 ? `Round ${game.round} of ${game.rounds}` : `${game.rounds} rounds`}</span>
      </header>

      <div className="heads">
        {heads.map(({ who, label, name }) => (
          <div key={who} className={`block ${over && lastResult?.winner === who ? 'sold' : phase === 'asking' ? 'bidding' : ''}`}>
            <div className="muted">{label}</div>
            <div className="item-name">{name}</div>
            <div className="headline">
              {game.score[who]} won · {game.questions[who]} asked
            </div>
          </div>
        ))}
      </div>
      <p className="headline" style={{ textAlign: 'center' }}>
        {headline}
      </p>

      <div className="row">
        <span className="muted">Producer controls (if a guess was missed):</span>
        <button type="button" className="ghost" disabled={!asking} onClick={() => act({ kind: 'got-it', by: 'creator' })}>
          I got mine
        </button>
        <button type="button" className="ghost" disabled={!asking} onClick={() => act({ kind: 'got-it', by: 'cohost' })}>
          {cohostName} got it
        </button>
        <button type="button" className="ghost" disabled={!live || phase === 'finished'} onClick={() => act({ kind: 'next' })}>
          {phase === 'asking' ? 'Skip this round' : 'Deal the cards'}
        </button>
      </div>
    </section>
  );
}

/**
 * Guess the Top 10 as the creator sees it: what the list is of, its ten places (only what they have
 * found while it is theirs to guess; all of it while it is the cohost's), the names that were not on
 * it, and how each of them did on the lists so far.
 */
function TopTenBoard({ game, cohostName, live, act }: { game: TopTenState; cohostName: string; live: boolean; act: (action: GameAction) => void }) {
  const mine = game.guesser === 'creator';
  const guessing = game.phase === 'guessing';
  const over = game.phase === 'solved' || game.phase === 'finished';
  const got = game.found.filter(Boolean).length;
  const tallyOf = (rows: { list: string; found: number; misses: number; gaveUp: boolean }[]) => rows.map((one) => `${one.found} of the ${one.list}, ${one.misses} wrong${one.gaveUp ? ' (gave up)' : ''}`).join('; ') || 'nothing yet';
  const line =
    game.phase === 'intro'
      ? 'First list coming up…'
      : guessing
        ? mine
          ? `Your list: name what you think is on it. ${got} found, ${game.misses.length} of ${game.missesAllowed} wrong.`
          : `${cohostName}'s list: you can see it, it cannot. ${got} found, ${game.misses.length} of ${game.missesAllowed} wrong.`
        : `${mine ? 'You' : cohostName} found ${got} of ${game.found.length}${game.phase === 'finished' ? '. Game over.' : ''}`;
  return (
    <section className="panel board">
      <header className="board-top">
        <h2>{game.phase === 'intro' ? game.title : `Top ${game.found.length} ${game.list}`}</h2>
        <span className="muted">{game.turn > 0 ? `List ${game.turn} of ${game.turns}` : `${game.turns} lists, one each`}</span>
      </header>
      {game.phase !== 'intro' && (
        <ol className="ranks">
          {game.found.map((slot, at) => {
            const answer = game.answers?.[at];
            const shown = slot && (!over || game.found[at]) ? slot.name : (answer?.name ?? '—');
            return (
              <li key={at} className={slot ? '' : 'muted'}>
                {shown}
              </li>
            );
          })}
        </ol>
      )}
      <p className="headline" style={{ textAlign: 'center' }}>
        {line}
      </p>
      {game.misses.length > 0 && (
        <p className="muted" style={{ textAlign: 'center' }}>
          Not on the list: {game.misses.join(', ')}
        </p>
      )}
      {mine && guessing && !!game.hints?.length && (
        <div className="topten-hints">
          <strong>Your hints (only you see these)</strong>
          {game.hints.map((h, i) => (
            <span key={i}>{h}</span>
          ))}
        </div>
      )}
      <p className="muted" style={{ textAlign: 'center' }}>
        You: {tallyOf(game.tally.creator)} · {cohostName}: {tallyOf(game.tally.cohost)}
      </p>
      <div className="row">
        <span className="muted">Producer controls:</span>
        <button type="button" className="ghost" disabled={!live || !guessing} onClick={() => act({ kind: 'give-up' })}>
          {mine ? 'I give up' : `${cohostName} gives up`}
        </button>
        {mine && guessing && (
          <button type="button" disabled={!live} onClick={() => act({ kind: 'hint' })} title="A private clue on your screen only, never in the video">
            Hint
          </button>
        )}
        <button type="button" className="ghost" disabled={!live || guessing || game.phase === 'finished'} onClick={() => act({ kind: 'next' })}>
          {game.phase === 'intro' ? 'Read the first list' : 'Next list'}
        </button>
      </div>
    </section>
  );
}

/**
 * A duel of secrets as the creator sees it: their own secret (they have to answer for it), a blank where
 * the cohost's is, and what each of them has tried so far.
 */
function DuelBoard({ game, cohostName, live, act }: { game: DuelState; cohostName: string; live: boolean; act: (action: GameAction) => void }) {
  const { phase, secrets, lastResult } = game;
  const scale = game.format === 'scale-battle';
  const guessing = live && phase === 'guessing';
  const over = phase === 'solved' || phase === 'finished';
  const headline =
    phase === 'intro'
      ? 'Secrets coming up…'
      : phase === 'guessing'
        ? scale
          ? `Name a ${game.noun}; ${cohostName} rates it 0 to 100 against its secret. Rate what it names against yours. First to name the other's wins.`
          : `Ask what life is like at ${cohostName}'s ${game.noun}, then close in. First to say the other's exact number wins.`
        : lastResult?.winner
          ? `${lastResult.winner === 'creator' ? 'You' : cohostName} got it${phase === 'finished' ? '. Game over.' : ''}`
          : `Round skipped${phase === 'finished' ? '. Game over.' : ''}`;
  const sides: { who: Player; label: string; name: string; tried: string }[] = [
    { who: 'creator', label: `Your secret ${game.noun}`, name: secrets.creator?.name ?? '?', tried: 'You tried' },
    { who: 'cohost', label: `${cohostName}'s secret ${game.noun}`, name: secrets.cohost?.name ?? '?', tried: `${cohostName} tried` },
  ];

  return (
    <section className="panel board">
      <header className="board-top">
        <h2>{game.title}</h2>
        <span className="muted">{game.round > 0 ? `Round ${game.round} of ${game.rounds}` : `${game.rounds} rounds`}</span>
      </header>

      <div className="heads">
        {sides.map(({ who, label, name }) => (
          <div key={who} className={`block ${over && lastResult?.winner === who ? 'sold' : phase === 'guessing' ? 'bidding' : ''}`}>
            <div className="muted">{label}</div>
            <div className="item-name">{name}</div>
            <div className="headline">{game.score[who]} won</div>
          </div>
        ))}
      </div>
      <p className="headline" style={{ textAlign: 'center' }}>
        {headline}
      </p>

      <div className="lineups">
        {sides.map(({ who, tried }) => (
          <div key={who} className="lineup">
            <div className="lineup-top">
              <strong>{tried}</strong>
              <span className="muted">{game.tries[who].length}</span>
            </div>
            <ol>
              {game.tries[who].length === 0 && <li className="empty">Nothing yet</li>}
              {game.tries[who].map((entry, i) => (
                <li key={i}>
                  <span>{entry.text}</span>
                  <span className="muted">{entry.score === null ? (scale ? '…' : 'no') : entry.score}</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>

      <div className="row">
        <span className="muted">Producer controls (if a guess was missed):</span>
        <button type="button" className="ghost" disabled={!guessing} onClick={() => act({ kind: 'got-it', by: 'creator' })}>
          I got theirs
        </button>
        <button type="button" className="ghost" disabled={!guessing} onClick={() => act({ kind: 'got-it', by: 'cohost' })}>
          {cohostName} got mine
        </button>
        <button type="button" className="ghost" disabled={!live || phase === 'finished'} onClick={() => act({ kind: 'next' })}>
          {phase === 'guessing' ? 'Skip this round' : 'Next round'}
        </button>
      </div>
    </section>
  );
}

/** A blind ranking as the creator sees it: the item being placed, a button for each open rank, and both boards. */
function RankingBoard({ game, cohostName, live, act }: { game: RankingState; cohostName: string; live: boolean; act: (action: GameAction) => void }) {
  const { phase, current, boards, placed } = game;
  const names: Record<Player, string> = { creator: 'You', cohost: cohostName };
  const canPlace = live && phase === 'placing' && placed.creator === null;
  const headline =
    phase === 'intro'
      ? 'First one coming up…'
      : phase === 'finished'
        ? 'Both boards are locked. Whose list is right?'
        : phase === 'placed'
          ? `You: ${placed.creator} · ${cohostName}: ${placed.cohost}`
          : placed.creator !== null
            ? `Locked in at ${placed.creator}. Waiting on ${cohostName}.`
            : `Say a rank, or press one. It can never move.${placed.cohost !== null ? ` ${cohostName} has it at ${placed.cohost}.` : game.sealed ? ` 🔒 ${cohostName} has already locked a rank, sealed until yours is in.` : ''}`;

  return (
    <section className="panel board">
      <header className="board-top">
        <h2>{game.title}</h2>
        <span className="muted">{game.itemNumber > 0 ? `${game.itemNumber} of ${game.itemCount}` : `${game.itemCount} to rank, sealed`}</span>
      </header>

      <div className={`block ${phase === 'placing' ? 'bidding' : phase === 'placed' ? 'sold' : ''}`}>
        <div className="item-name">{current?.name ?? (phase === 'finished' ? 'Final rankings' : '?')}</div>
        {current?.blurb && <div className="muted">{current.blurb}</div>}
        <div className="headline">{headline}</div>
      </div>

      <div className="row">
        {boards.creator.map((slot, i) => (
          <button key={i} type="button" disabled={!canPlace || slot !== null} onClick={() => act({ kind: 'place', rank: i + 1 })}>
            {i + 1}
          </button>
        ))}
        <span className="muted">Producer controls:</span>
        <button type="button" className="ghost" disabled={!live || phase === 'finished' || placed.creator === null} onClick={() => act({ kind: 'undo' })}>
          Undo my rank
        </button>
        <button type="button" className="ghost" disabled={!live || phase === 'finished'} onClick={() => act({ kind: 'next' })}>
          Next one
        </button>
      </div>

      <div className="lineups">
        {(['creator', 'cohost'] as const).map((p) => (
          <div key={p} className="lineup">
            <div className="lineup-top">
              <strong>{names[p]}</strong>
            </div>
            <ol>
              {boards[p].map((slot, i) => (
                <li key={i} className={slot ? '' : 'empty'}>
                  <span>{slot?.name ?? 'Open'}</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}
