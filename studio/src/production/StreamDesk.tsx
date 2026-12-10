import { useEffect, useRef, useState } from 'react';
import type { StreamItem } from '@yapped/shared';
import { engineFetch } from '../engine';
import { liveCommand, liveOpen, onLiveEvent } from './bus';
import { isTyping, KEY_HELP, keyAction, watchKeyAction, type DeskAction } from './desk-keys';
import { localDay } from './on-air';
import { useLiveProduction } from './prep';
import { addTargets, allowed, budgetLine, canStep, currentItem, currentSegment, itemRows, type ShowView } from './show-view';
import {
  blankFind,
  callbackMark,
  callbackText,
  findRequest,
  findToItem,
  followItem,
  forecastLines,
  nudgeLine,
  nudgeSecOf,
  playingSince,
  shouldSendWatching,
  watchingCommand,
  watchItemOf,
  watchLine,
  youtubeLinkOf,
  type DeskFind,
  type FindForm,
  type HeardItem,
} from './stream-desk';
import { cueWatchWindow, lastWatchState, onWatchKey, onWatchState, openWatchWindow, pauseWatchWindow, playWatchWindow, showInWatchWindow, watchOpen } from './watch-window';
import type { WatchReport } from '../watch/protocol';

type Call = <T>(path: string, body?: unknown) => Promise<T>;

const STATUS_NAMES: Record<string, string> = { pending: 'to come', current: 'on now', done: 'done', skipped: 'skipped', unshowable: 'cannot show' };
const PLAN_NAMES: Record<string, string> = { open: 'Opening', hits: 'News and trends', story: 'Top story', react: 'React', posts: 'Posts', bit: 'Bit', reset: 'Reset', close: 'Close' };

/** A stored screenshot as a data address, fetched with the engine's token (the watch window never talks to the engine). */
async function pictureData(id: string): Promise<string | null> {
  try {
    const res = await engineFetch(`/api/stream/inbox/picture/${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** A file picked in the form, as a data address. */
const fileData = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('That file could not be read.')));
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsDataURL(file);
  });

const findItem = (view: ShowView, id: string): StreamItem | null => {
  for (const segment of view.show.rundown.segments) for (const item of segment.plan?.items ?? []) if (item.id === id) return item;
  return null;
};

/**
 * The stream desk: running the planned stream from the studio, with the keyboard. For the part on now:
 * its items with where each stands, the private notes for the one on (why it is in, the feed's summary,
 * Joel's angle, Gremlin's brief, the beats with a Cue for each timed one), Next and Previous, Skip and
 * Cannot show, Add a find, the watch window and its state, chat pause and raid, Keep as a callback, the
 * part's clock and the voice forecast.
 *
 * Whatever item is on goes up in the watch window, whichever of three places said so last (the answer to
 * a press, the panel's look at the record, the live session's show event: see followItem). The window
 * gets only what viewers may see (watchItemOf). While a clip plays the engine hears so every few seconds,
 * so Gremlin keeps quiet over it; it is told when the clip pauses. Everything here works with no live
 * session: the show's items still move and the watch window still follows.
 */
export function StreamDesk({ view, call, act, status, solo }: { view: ShowView; call: Call; act: (path: string, body?: unknown) => Promise<void>; status: string; solo: string | null }) {
  const showId = view.show.rundown.showId;
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(() => watchOpen());
  const [report, setReport] = useState<WatchReport | null>(() => lastWatchState());
  const [since, setSince] = useState<number | null>(null);
  const [connected, setConnected] = useState(() => liveOpen());
  const [heard, setHeard] = useState<HeardItem | null>(null);
  const [chatMode, setChatMode] = useState<{ mode: string; said: string | null } | null>(null);
  const [forecast, setForecast] = useState<{ lines: string[]; fits: boolean | null } | null>(null);
  const [nudgeSec, setNudgeSec] = useState(90);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<FindForm>(blankFind);
  const [target, setTarget] = useState('');
  const { excluding } = useLiveProduction(status === 'live');

  const lastSent = useRef<{ on: boolean } | null>(null);
  const shown = useRef<string | null | undefined>(undefined);
  const pictures = useRef(new Map<string, string | null>());

  const fail = (err: unknown) => setProblem(err instanceof Error ? err.message : String(err));
  const say = (words: string) => (setProblem(''), setSaid(words));

  // The item on now, as the record says it (an answer to a press or the panel's look) and as the live session says it.
  useEffect(() => setHeard((seen) => followItem(seen, { showId, revision: view.show.state.revision, itemId: view.show.state.itemId ?? null, from: 'record' })), [showId, view]);
  useEffect(
    () =>
      onLiveEvent((event) => {
        if (event.type === 'show' && event.state.showId === showId) setHeard((seen) => followItem(seen, { showId, revision: event.state.revision, itemId: event.state.itemId ?? null, from: 'live' }));
      }),
    [showId],
  );

  // Put it up in the watch window when it changes. An item the record does not hold yet waits for the next look.
  useEffect(() => {
    if (!heard) return;
    const want = heard.itemId;
    if (shown.current === want) return;
    if (want === null) {
      shown.current = null;
      showInWatchWindow(null);
      return;
    }
    const item = findItem(view, want);
    if (!item) return;
    shown.current = want;
    const naming = { publicItem: view.publicItems?.[item.id] ?? null, held: view.show.items?.[item.id]?.held ?? [] };
    void (async () => {
      let picture: string | null = null;
      if (item.picture) {
        if (!pictures.current.has(item.picture.id)) pictures.current.set(item.picture.id, await pictureData(item.picture.id));
        picture = pictures.current.get(item.picture.id) ?? null;
      }
      // (Another item may have gone on while the picture was fetched.)
      if (shown.current === want) showInWatchWindow(watchItemOf(item, naming, picture));
    })();
  }, [heard, view]);

  // The watch window's state: shown on the desk, and passed to the engine while a clip plays.
  useEffect(
    () =>
      onWatchState((next) => {
        const at = Date.now();
        setReport(next);
        setSince((was) => playingSince(was, next, at));
        const command = watchingCommand(next, at);
        if (shouldSendWatching(lastSent.current, command)) {
          liveCommand(command);
          lastSent.current = command;
        }
      }),
    [],
  );

  // The clock, whether the window is still open, and whether Gremlin is connected, every second. A window
  // closed while a clip played tells the engine the clip stopped, so Gremlin is not left waiting.
  useEffect(() => {
    const tick = window.setInterval(() => {
      const at = Date.now();
      setNow(at);
      setConnected(liveOpen());
      const isOpen = watchOpen();
      setOpen(isOpen);
      if (!isOpen) {
        setReport(null);
        setSince(null);
        if (lastSent.current?.on) {
          const off = { type: 'watching' as const, on: false, atEpochMs: at };
          liveCommand(off);
          lastSent.current = off;
        }
      }
    }, 1000);
    return () => window.clearInterval(tick);
  }, []);

  // Chat's mode every few seconds; the voice forecast once a minute (it reads the ledger, and costs nothing).
  const day = view.show.day ?? localDay();
  useEffect(() => {
    const readMode = () => void call<{ mode: string; said: string | null }>('/api/show/chat/mode').then(setChatMode, () => setChatMode(null));
    const readForecast = () =>
      void call<unknown>(`/api/stream/forecast?day=${encodeURIComponent(day)}`).then(
        (answer) => (setForecast(forecastLines(answer)), setNudgeSec(nudgeSecOf(answer))),
        () => setForecast(null),
      );
    readMode();
    readForecast();
    const modeLook = window.setInterval(readMode, 5000);
    const forecastLook = window.setInterval(readForecast, 60_000);
    return () => (window.clearInterval(modeLook), window.clearInterval(forecastLook));
  }, [call, day]);

  const item = currentItem(view);
  const rows = itemRows(view);
  const segment = currentSegment(view);
  const line = budgetLine(view, now);
  const watch = watchLine(open, report, heard?.itemId ?? null);
  const nudge = nudgeLine(since, now, nudgeSec);
  const targets = addTargets(view);
  const chosenTarget = targets.find((s) => s.id === target)?.id ?? targets[0]?.id ?? '';
  const stepping = canStep(view);
  const onAir = view.show.endedAt === null && view.show.state.segmentId !== null;

  const setMode = async (mode: 'open' | 'paused' | 'raid') => {
    try {
      const answer = await call<{ mode: string; said: string | null }>('/api/show/chat/mode', { mode });
      setChatMode(answer);
      say(answer.said ?? 'Chat is open.');
    } catch (err) {
      fail(err);
    }
  };

  const keepCallback = async () => {
    const typed = callbackText(window.prompt('Keep as a callback: a few words to call back to later.'));
    if (!typed) return;
    if ('error' in typed) return setProblem(typed.error);
    try {
      await call('/api/pair/canon', { text: typed.text, from: `show:${showId}` });
      const marked = liveCommand(callbackMark(typed.text, Date.now()));
      say(marked ? `Kept as a callback, and marked in the recording: ${typed.text}` : `Kept as a callback: ${typed.text}. Nothing is recording, so no mark was made.`);
    } catch (err) {
      fail(err);
    }
  };

  const markItem = (itemId: string, mark: 'skipped' | 'unshowable' | 'pending' | 'done') => act('item-status', { itemId, status: mark });

  const run = (action: DeskAction) => {
    if (action === 'callback') return void keepCallback();
    if (action === 'play-pause') {
      const playing = lastWatchState()?.state === 'playing';
      const sent = playing ? pauseWatchWindow() : playWatchWindow();
      if (!sent) setProblem('The watch window is not open. Open it first.');
      return;
    }
    if (action === 'leave-out') {
      const sent = liveCommand({ type: 'mark', kind: excluding ? 'exclude-end' : 'exclude-start', atEpochMs: Date.now() });
      if (!sent) setProblem('Nothing is recording, so there is nothing to leave out.');
      else say(excluding ? 'Leave-out ended here.' : 'Leaving out from here. Press L again to end it.');
      return;
    }
    if (!onAir) return setProblem('The show is not on yet: arm it and press Start, or begin it.');
    if (action === 'next') return void act('item', { step: 1 });
    if (action === 'previous') return void act('item', { step: -1 });
    if (action === 'skip') {
      if (!item) return setProblem('No item is on, so there is nothing to skip.');
      return void markItem(item.id, 'skipped');
    }
  };
  // The keys act on the desk as it is at the moment they are pressed.
  // In the studio window they act only while the show is on, so a key pressed in an ordinary session
  // (today's show chosen, not begun) does nothing; from the watch window they always act.
  const runRef = useRef(run);
  runRef.current = run;
  const onAirRef = useRef(onAir);
  onAirRef.current = onAir;
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (!onAirRef.current) return;
      const action = keyAction(event, { typing: isTyping(document.activeElement as HTMLElement | null) });
      if (!action) return;
      event.preventDefault();
      runRef.current(action);
    };
    window.addEventListener('keydown', down);
    const offKeys = onWatchKey((key) => runRef.current(watchKeyAction(key)));
    return () => (window.removeEventListener('keydown', down), offKeys());
  }, []);

  const addFind = async () => {
    const asked = findRequest(form);
    if ('error' in asked) return setProblem(asked.error);
    if (!chosenTarget) return setProblem('There is no talk part left to add it to.');
    try {
      const { find } = await call<{ find: DeskFind }>('/api/stream/inbox', asked.body);
      await act('item-add', { segmentId: chosenTarget, item: findToItem(find) });
      setForm(blankFind());
      setAdding(false);
      if (find.problem) setSaid(`Added. ${find.problem}`);
    } catch (err) {
      fail(err);
    }
  };

  const pickPicture = async (file: File | undefined) => {
    if (!file) return setForm((f) => ({ ...f, pictureDataUrl: null }));
    try {
      const data = await fileData(file);
      setForm((f) => ({ ...f, pictureDataUrl: data }));
    } catch (err) {
      fail(err);
    }
  };

  const youtube = item ? youtubeLinkOf(item) : null;
  const playing = report?.state === 'playing';

  return (
    <div className="stream-desk">
      <div className="row stream-desk-head">
        <h3>Stream desk</h3>
        {segment ? (
          <span>
            <strong>{segment.title}</strong>
            {segment.plan && <span className="meta"> · {PLAN_NAMES[segment.plan.type] ?? segment.plan.type}</span>}
          </span>
        ) : (
          <span className="meta">{view.show.endedAt !== null ? 'The show is over.' : 'Not begun: arm the show and press Start (or Next segment) to work through its parts.'}</span>
        )}
        {line && <span className={line.over ? 'show-over' : 'meta'}>{line.text}</span>}
      </div>
      {onAir && !connected && solo === null && <p className="meta desk-offline">Gremlin is offline: the desk still works and items still go up, but Gremlin is not told.</p>}
      {forecast && forecast.lines.length > 0 && <p className={forecast.fits === false ? 'meta show-problem' : 'meta'}>{forecast.lines.join(' ')}</p>}
      {(said || problem) && <p className={problem ? 'meta show-problem' : 'meta'}>{problem || said}</p>}
      {segment?.plan?.notes && <p className="meta desk-notes">Your notes: {segment.plan.notes}</p>}

      {rows.length > 0 ? (
        <ol className="desk-items">
          {rows.map((row) => {
            const may = allowed(view, row);
            return (
              <li key={row.item.id} className={`${row.status}${row.current ? ' now' : ''}`}>
                <span className="show-kind">{row.item.kind}{row.item.backup ? ' · stand-in' : ''}</span>
                <span>{row.item.title}</span>
                <span className="meta">
                  {row.item.source} · {STATUS_NAMES[row.status] ?? row.status}
                </span>
                {row.held && <span className="desk-held">{row.held}</span>}
                {may.putOn && <button type="button" className="ghost" onClick={() => void act('item', { itemId: row.item.id })}>Put on</button>}
                {may.skip && <button type="button" className="ghost" onClick={() => void markItem(row.item.id, 'skipped')}>Skip</button>}
                {may.cannotShow && <button type="button" className="ghost" onClick={() => void markItem(row.item.id, 'unshowable')}>Cannot show</button>}
                {may.backOnList && <button type="button" className="ghost" onClick={() => void markItem(row.item.id, 'pending')}>Back on the list</button>}
              </li>
            );
          })}
        </ol>
      ) : (
        segment && <p className="meta">This part has no items{segment.kind === 'challenge' ? ': it is the game' : segment.kind === 'break' ? ': it is a break' : '. Add a find below if you want one'}.</p>
      )}

      {item && (
        <div className="desk-private">
          <p className="meta">Only you see this. Not on the stream, not in the watch window.</p>
          {item.why && <p><strong>Why it is in:</strong> {item.why}</p>}
          {item.summary && <p><strong>What it is:</strong> {item.summary}</p>}
          {item.angle && <p><strong>Your angle:</strong> {item.angle}</p>}
          {item.cohost && <p><strong>Gremlin's take:</strong> {item.cohost}</p>}
          {view.show.items?.[item.id]?.held?.length ? <p className="desk-held">Some of its words are held back from Gremlin and the program.</p> : null}
          {item.beats && item.beats.length > 0 && (
            <ul className="desk-beats">
              {item.beats.map((beat, i) => (
                <li key={i}>
                  {beat.atSec !== undefined && <span className="meta">{Math.floor(beat.atSec / 60)}:{String(beat.atSec % 60).padStart(2, '0')} </span>}
                  {beat.note}
                  {beat.atSec !== undefined && allowed(view, { item, status: 'current', current: true, held: null }).cue && (
                    <button type="button" className="ghost" onClick={() => (cueWatchWindow(beat.atSec!) ? undefined : setProblem('The watch window is not open. Open it first.'))}>
                      Cue
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="row desk-watch">
        <span className={`desk-watch-line ${watch.tone}`}>{watch.text}</span>
        <button type="button" className="ghost" onClick={() => (openWatchWindow() ? (setOpen(true), say('Watch window open. Click it once so its sound can start.')) : setProblem('The browser blocked the watch window. Allow pop-ups for the studio and try again.'))}>
          {open ? 'Bring up watch window' : 'Open watch window'}
        </button>
        {item?.embed && item.rights === 'embed' && open && (
          <button type="button" className="ghost" onClick={() => run('play-pause')}>
            {playing ? 'Pause' : 'Play'}
          </button>
        )}
        {youtube && (
          <a href={youtube} target="_blank" rel="noreferrer">
            Open on YouTube
          </a>
        )}
        {watch.blocked && item && <button type="button" className="ghost" onClick={() => void markItem(item.id, 'unshowable')}>Cannot show</button>}
      </div>
      {nudge && <p className={nudge.nudge ? 'desk-nudge' : 'meta'}>{nudge.text}</p>}

      <div className="row desk-controls">
        <button type="button" className="ghost" disabled={!stepping} onClick={() => run('previous')}>Previous</button>
        <button type="button" disabled={!stepping} onClick={() => run('next')}>Next item</button>
        {item && <button type="button" className="ghost" onClick={() => run('skip')}>Skip</button>}
        {item && <button type="button" className="ghost" onClick={() => void markItem(item.id, 'unshowable')}>Cannot show</button>}
        <button type="button" className={excluding ? 'chip on' : 'chip'} disabled={status !== 'live'} onClick={() => run('leave-out')}>
          {excluding ? 'End leave-out' : 'Leave out'}
        </button>
        <button type="button" className="ghost" onClick={() => void keepCallback()}>Keep as a callback</button>
        {chatMode && chatMode.mode !== 'open' ? (
          <button type="button" className="ghost" onClick={() => void setMode('open')}>Open chat</button>
        ) : (
          <button type="button" className="ghost" onClick={() => void setMode('paused')}>Pause chat</button>
        )}
        {chatMode?.mode !== 'raid' && <button type="button" className="ghost" onClick={() => void setMode('raid')}>Raid 10 min</button>}
        {chatMode?.said && <span className="meta">{chatMode.said}</span>}
        <button type="button" className="ghost" disabled={!targets.length} onClick={() => setAdding((a) => !a)}>Add a find</button>
      </div>

      {adding && (
        <div className="desk-find">
          <input placeholder="Link (https://…)" value={form.url} onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))} />
          <textarea placeholder="Or paste what the post says" rows={3} value={form.text} onChange={(e) => setForm((f) => ({ ...f, text: e.target.value }))} />
          <div className="row">
            <input placeholder="Who wrote it (handle)" value={form.author} onChange={(e) => setForm((f) => ({ ...f, author: e.target.value }))} />
            <input placeholder="Where (X, TikTok, Reddit…)" value={form.via} onChange={(e) => setForm((f) => ({ ...f, via: e.target.value }))} />
            <input placeholder="Your note (only you see it)" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
          </div>
          <div className="row">
            <label>
              Screenshot <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void pickPicture(e.target.files?.[0])} />
            </label>
            <label>
              Add to{' '}
              <select value={chosenTarget} onChange={(e) => setTarget(e.target.value)}>
                {targets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                    {s.id === view.show.state.segmentId ? ' (on now)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => void addFind()}>Add</button>
          </div>
        </div>
      )}
      <p className="meta desk-keys">{KEY_HELP} (while the show is on, and not while typing in a box)</p>
    </div>
  );
}
