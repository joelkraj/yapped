import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DeckSummary, HealthState, PresetId } from '@yapped/shared';
import { engineFetch } from '../engine';
import { deckLabel } from '../Phone';
import { cameraWindowState, openCameraWindow, showInCameraWindow } from './camera-window';
import { chatLine, localDay, panelShown, showOptions, SOLO_BANNER, windowWarning, type CameraWindowState } from './on-air';
import { liveCommand } from './bus';
import { showFlow } from './segment-flow';
import { blankSegment, broadcastAllowed, budgetLine, chipName, chipTone, hasStreamPlan, movedOrder, newShowRequest, PARTICIPATIONS, rundownRows, SCENES, STREAM_CONFIRM, type ChatCandidate, type DraftSegment, type PreflightView, type ShowSummary, type ShowView } from './show-view';
import { StreamDesk } from './StreamDesk';
import './show-panel.css';

type Status = 'idle' | 'connecting' | 'live' | 'saving';

/** Read an engine route; a refusal comes back as the engine's own sentence. */
async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await engineFetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The engine answered ${res.status}.`);
  return data;
}

/**
 * The show: its rundown of segments with the one on now and its time, skip, extend, reorder and advance,
 * the program scene (only the five Yapped scenes), health, approved chat for the program, and the
 * broadcast preflight with a Start broadcast button that needs a deliberate confirm.
 *
 * It shows when a show made for today exists, while a show is armed, or with ?show=1 or ?obs=1 as
 * before; otherwise nothing shows and nothing changes. Arming a show makes the next Start open its current
 * segment; from then on each segment change closes the live connection at a legal boundary and opens the
 * next one, while the recording keeps running (see segment-flow.ts). If Gremlin's voice cannot be kept
 * up, the show goes solo: the recording and the camera carry on and the desk says so, with Retry.
 */
export function ShowPanel({ status, camera, recording, chatSource = '', solo = null }: { status: Status; camera?: RefObject<MediaStream | null>; recording?: string | null; chatSource?: string; solo?: string | null }) {
  const search = useMemo(() => new URLSearchParams(window.location.search), []);
  const [shows, setShows] = useState<DayShow[]>([]);
  const refreshList = useCallback(() => void call<DayShow[]>('/api/show/shows').then(setShows, () => undefined), []);
  useEffect(refreshList, [refreshList]);
  const [cameraState, setCameraState] = useState<CameraWindowState>(() => cameraWindowState());
  useEffect(() => {
    const look = window.setInterval(() => setCameraState(cameraWindowState()), 2000);
    return () => window.clearInterval(look);
  }, []);

  // A camera window left open follows each session's camera, and goes black between them. A solo show
  // stays 'live', so its camera stays up while Gremlin's voice is down.
  useEffect(() => {
    if (status === 'live') showInCameraWindow(camera?.current ?? null);
    else if (status === 'idle') showInCameraWindow(null);
  }, [status, camera]);

  const on = panelShown({ flagShow: search.get('show') === '1', flagObs: search.get('obs') === '1', armed: showFlow.armed() !== null, shows, today: localDay() });
  if (!on) return null;
  const warning = windowWarning(cameraState, showFlow.armed() !== null);
  return (
    <section className="panel show-panel">
      <ShowDesk status={status} recording={recording ?? null} shows={shows} refreshList={refreshList} chatSource={chatSource} solo={solo} />
      <div className="row">
        <button type="button" className="ghost" onClick={() => (openCameraWindow(camera?.current ?? null), setCameraState(cameraWindowState()))}>
          Camera window for OBS
        </button>
        <p className="meta">Keep it open and uncovered while recording: OBS takes the camera from this window, and shows nothing if it is closed.</p>
      </div>
      {warning && <p className="meta show-problem">{warning}</p>}
    </section>
  );
}

/** Chat flags that the engine refuses to put on the program: a link, abuse, someone's personal details. */
const CANNOT_SHOW = new Set(['link', 'abuse', 'personal']);

/** A show as the list gives it; `day` is the local day it was made for, when it was made for one. */
type DayShow = ShowSummary & { day?: string };

function ShowDesk({ status, recording, shows, refreshList, chatSource, solo }: { status: Status; recording: string | null; shows: DayShow[]; refreshList: () => void; chatSource: string; solo: string | null }) {
  const [chosen, setChosen] = useState('');
  const [view, setView] = useState<ShowView | null>(null);
  const [armed, setArmed] = useState(false);
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [health, setHealth] = useState<HealthState[]>([]);
  const [chat, setChat] = useState<ChatCandidate[]>([]);
  const [programUrl, setProgramUrl] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<PreflightView | null>(null);
  const [ticked, setTicked] = useState(false);
  const [building, setBuilding] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [chatOff, setChatOff] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => void call<{ link: { url: string } | null }>('/api/show/program').then((r) => setProgramUrl(r.link?.url ?? null), () => undefined), []);

  const load = useCallback(async (id: string) => {
    if (!id) return setView(null);
    const next = await call<ShowView>(`/api/show/shows/${id}`);
    setView(next);
    // The panel's look also moves the segment flow on, for a change made while no connection was open.
    if (showFlow.armed()?.showId === id) void showFlow.onState(next.show.state, next.show.rundown.segments);
  }, []);

  // Today's show is chosen for you once, when nothing else is (choosing 'No show' afterwards sticks).
  const picked = useRef(false);
  useEffect(() => {
    if (picked.current || chosen || armed) return;
    const today = localDay();
    const mine = shows.find((s) => s.day === today && s.endedAt === null);
    if (!mine) return;
    picked.current = true;
    setChosen(mine.showId);
    void load(mine.showId).catch(() => undefined);
  }, [shows, chosen, armed, load]);

  // The armed show's options, as the next connection reads them (where the cohost reads chat from).
  const rehearsal = view?.show.rehearsal ?? null;
  useEffect(() => {
    showOptions.chatOff = chatOff;
    showOptions.rehearsal = armed && rehearsal !== null ? rehearsal : null;
  }, [armed, rehearsal, chatOff]);

  // The show, health and chat are looked at every few seconds; the clock every second.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const look = window.setInterval(() => {
      if (chosen) void load(chosen).catch(() => undefined);
      void call<HealthState[]>(`/api/show/health${recording ? `?recording=${encodeURIComponent(recording)}` : ''}`).then(setHealth, () => setHealth([]));
      void call<ChatCandidate[]>('/api/show/chat').then(setChat, () => undefined);
    }, 4000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(look);
    };
  }, [chosen, recording, load]);

  const act = async (path: string, body: unknown = {}) => {
    setProblem('');
    try {
      const next = await call<ShowView>(`/api/show/shows/${chosen}/${path}`, body);
      setView(next);
      setSaid(next.said);
      if (armed) void showFlow.onState(next.show.state, next.show.rundown.segments);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  const arm = async () => {
    if (!view) return;
    setProblem('');
    try {
      const begun = view.show.state.segmentIndex < 0 ? await call<ShowView>(`/api/show/shows/${chosen}/begin`, {}) : view;
      setView(begun);
      showOptions.rehearsal = begun.show.rehearsal;
      showOptions.chatOff = chatOff;
      showFlow.arm({ showId: chosen, segments: begun.show.rundown.segments, presets: begun.show.presets }, begun.show.state);
      setArmed(true);
      setSaid(status === 'live' ? 'Armed. The session open now is not part of the show; the next Start is.' : 'Armed: Start opens the segment on now.');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  const disarm = () => {
    showOptions.rehearsal = null;
    showFlow.disarm();
    setArmed(false);
    setSaid('Not armed: Start is an ordinary session again.');
  };

  const checkPreflight = async () => {
    setTicked(false);
    try {
      setPreflight(await call<PreflightView>(`/api/show/preflight?show=${encodeURIComponent(chosen)}${recording ? `&recording=${encodeURIComponent(recording)}` : ''}`));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  const startBroadcast = async () => {
    if (!preflight || !broadcastAllowed(preflight, view, ticked, Date.now())) return;
    const where = preflight.destinations?.filter((d) => d.enabled).map((d) => `${d.name} (${d.platform})`).join(', ') || 'wherever Restream is set to send it';
    // The second, deliberate step: nothing goes public on one click.
    if (!window.confirm(`Go live now? The program will be streamed to: ${where}.`)) return;
    try {
      await call('/api/show/broadcast/start', { show: chosen, recording, confirm: STREAM_CONFIRM });
      setSaid('OBS is streaming. Check each destination for yourself: Yapped cannot see whether they are live.');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setTicked(false);
      setPreflight(null);
    }
  };

  const retry = async () => {
    setRetrying(true);
    try {
      await showFlow.retry();
    } finally {
      setRetrying(false);
    }
  };

  // A chat line Joel picks goes on the program, and is handed to Gremlin to answer (now, or at the next
  // pause while a clip plays). With no live session it is only put on the program.
  const approve = async (c: ChatCandidate) => {
    setProblem('');
    try {
      await call(`/api/show/chat/${c.id}/approve`, {});
      const handed = liveCommand({ type: 'chat', who: c.who, text: c.text, picked: true });
      setSaid(handed ? `${c.who}'s line is on the program, and Gremlin has it to answer.` : `${c.who}'s line is on the program. Gremlin is offline, so it was not handed on.`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
    void call<ChatCandidate[]>('/api/show/chat').then(setChat, () => undefined);
  };

  const line = view ? budgetLine(view, now) : null;
  const chatSays = view ? chatLine(health, { rehearsal: view.show.rehearsal, chatOff }, chatSource) : null;
  const rows = view ? rundownRows(view) : [];
  const destinations = preflight?.destinations ?? null;

  return (
    <>
      <div className="row show-head">
        <h2>Show</h2>
        <select value={chosen} disabled={armed} onChange={(e) => (setChosen(e.target.value), setPreflight(null), void load(e.target.value).catch((err: Error) => setProblem(err.message)))}>
          <option value="">No show (an ordinary session)</option>
          {shows.map((s) => (
            <option key={s.showId} value={s.showId}>
              {s.title} · {new Date(s.createdAt).toLocaleDateString()}
              {s.endedAt ? ' (over)' : ''}
            </option>
          ))}
        </select>
        {view && !armed && view.show.endedAt === null && <button type="button" onClick={() => void arm()}>Arm show</button>}
        {armed && <button type="button" className="ghost" onClick={disarm}>Disarm</button>}
        <button type="button" className="ghost" disabled={armed} onClick={() => setBuilding((b) => !b)}>
          New show
        </button>
        {programUrl && (
          <a href={programUrl} target="_blank" rel="noreferrer">
            Program preview
          </a>
        )}
      </div>
      {building && <Builder onMade={(id) => (setBuilding(false), refreshList(), setChosen(id), void load(id))} />}
      {(said || problem) && <p className={problem ? 'meta show-problem' : 'meta'}>{problem || said}</p>}
      {armed && solo !== null && (
        <div className="row show-solo" role="status">
          <strong>{SOLO_BANNER}</strong>
          {solo && <span className="meta">{solo}</span>}
          <span className="meta">Gremlin is tried again every minute.</span>
          <button type="button" className="ghost" disabled={retrying} onClick={() => void retry()}>
            {retrying ? 'Trying…' : 'Retry'}
          </button>
        </div>
      )}

      {health.length > 0 && (
        <div className="show-chips">
          {health.map((h, i) => (
            <span key={`${h.component}-${h.id ?? i}`} className={`show-chip ${chipTone(h.state)}`} title={h.detail}>
              {chipName(h, destinations)}: {h.state}
            </span>
          ))}
        </div>
      )}

      {view && (
        <>
          <div className="row">
            <strong>{view.show.rundown.title}</strong>
            {line && <span className={line.over ? 'show-over' : 'meta'}>{line.text}</span>}
            {view.show.pending && <span className="meta">Waiting for {view.show.pending.waiting ?? 'a good moment'}…</span>}
            {view.show.endedAt !== null && <span className="meta">The show is over.</span>}
          </div>
          <ol className="show-rundown">
            {rows.map((row) => (
              <li key={row.segment.id} className={`${row.status}${row.current ? ' now' : ''}`}>
                <span className="show-kind">{row.segment.kind}</span>
                <span>{row.segment.title}</span>
                <span className="meta">
                  {row.segment.budgetSec ? `${Math.round((row.segment.budgetSec + (view.show.progress[row.segment.id]?.extendedSec ?? 0)) / 60)} min` : 'no budget'} · {row.segment.participation} · {row.status}
                </span>
                {row.canExtend && <button type="button" className="ghost" onClick={() => void act('extend', { segmentId: row.segment.id, seconds: 60 })}>+1 min</button>}
                {row.canSkip && <button type="button" className="ghost" onClick={() => void act('skip', { segmentId: row.segment.id })}>Skip</button>}
                {row.canMove && (
                  <>
                    <button type="button" className="ghost" aria-label="Earlier" onClick={() => { const order = movedOrder(view, row.segment.id, -1); if (order) void act('reorder', { order }); }}>↑</button>
                    <button type="button" className="ghost" aria-label="Later" onClick={() => { const order = movedOrder(view, row.segment.id, 1); if (order) void act('reorder', { order }); }}>↓</button>
                  </>
                )}
              </li>
            ))}
          </ol>
          {view.show.endedAt === null && view.show.state.segmentIndex >= 0 && (
            <div className="row">
              <button type="button" onClick={() => void act('advance')}>Next segment</button>
              {view.show.pending && <button type="button" className="ghost" onClick={() => void act('cancel-advance')}>Call it off</button>}
              {view.show.controlled ? (
                <button type="button" className="ghost" onClick={() => void act('release')}>Give control back</button>
              ) : (
                <button type="button" className="ghost" onClick={() => void act('take-control')}>Take control</button>
              )}
              <label>
                Scene{' '}
                <select value={view.show.state.scene} onChange={(e) => void act('scene', { scene: e.target.value })}>
                  {SCENES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Cohost{' '}
                <select value={view.show.state.participation} onChange={(e) => void act('participation', { participation: e.target.value })}>
                  {PARTICIPATIONS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input type="checkbox" checked={view.show.autoAdvance} onChange={(e) => void act('auto-advance', { on: e.target.checked })} /> Move on when time is up
              </label>
            </div>
          )}

          <div className="row">
            <label>
              <input type="checkbox" checked={view.show.rehearsal} onChange={(e) => (setPreflight(null), void act('rehearsal', { on: e.target.checked }))} /> Rehearsal: record only, never stream
            </label>
            <label>
              <input type="checkbox" checked={chatOff} onChange={(e) => setChatOff(e.target.checked)} /> Chat off for this show
            </label>
            {chatSays && <span className="meta">{chatSays}{armed && status === 'live' ? ' (a change counts from the next part)' : ''}</span>}
            <button type="button" className="ghost" onClick={() => void checkPreflight()}>Broadcast preflight</button>
          </div>
          {hasStreamPlan(view) && <StreamDesk view={view} call={call} act={act} status={status} solo={armed ? solo : null} />}
          {preflight && (
            <div className="show-preflight">
              <ul>
                {preflight.items.map((item) => (
                  <li key={item.id} className={item.state}>
                    <strong>{item.label}</strong> {item.detail}
                    {item.fix && <span className="meta"> {item.fix}</span>}
                  </li>
                ))}
              </ul>
              <label>
                <input type="checkbox" checked={ticked} disabled={!preflight.canStart || view.show.rehearsal} onChange={(e) => setTicked(e.target.checked)} /> I mean to go live to the destinations above
              </label>
              <button type="button" className="show-go-live" disabled={!broadcastAllowed(preflight, view, ticked, now)} onClick={() => void startBroadcast()}>
                Start broadcast
              </button>
            </div>
          )}
        </>
      )}

      {chat.length > 0 && (
        <details className="show-chat">
          <summary>Chat for the program ({chat.filter((c) => c.status === 'waiting').length} waiting)</summary>
          <ul>
            {chat.slice(0, 12).map((c) => (
              <li key={c.id}>
                <strong>{c.who}</strong>
                {c.platform ? ` (${c.platform})` : ''}: {c.text}
                {c.flags.length > 0 && <span className="meta"> held back from the cohost: {c.flags.join(', ')}</span>}
                {c.status === 'shown' ? (
                  <span className="meta"> on the program</span>
                ) : (
                  <>
                    {!c.flags.some((flag) => CANNOT_SHOW.has(flag)) && <button type="button" className="ghost" onClick={() => void approve(c)}>Show</button>}
                    <button type="button" className="ghost" onClick={() => void call<ChatCandidate[]>(`/api/show/chat/${c.id}/dismiss`, {}).then(setChat, () => undefined)}>Dismiss</button>
                  </>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="ghost" onClick={() => void call('/api/show/program/chat', { clear: true })}>Take chat off the program</button>
        </details>
      )}
    </>
  );
}

/** A short rundown, made by hand: kinds, titles, a deck for a challenge, budgets and the cohost's part. */
function Builder({ onMade }: { onMade: (showId: string) => void }) {
  const [title, setTitle] = useState('');
  const [rows, setRows] = useState<DraftSegment[]>([blankSegment('challenge'), blankSegment('conversation')]);
  const [preset, setPreset] = useState<PresetId | ''>('');
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => void call<DeckSummary[]>('/api/games/decks').then(setDecks, () => undefined), []);
  const change = (i: number, patch: Partial<DraftSegment>) => setRows((all) => all.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const make = async () => {
    try {
      const made = await call<ShowView>('/api/show/shows', newShowRequest(title, rows, preset));
      onMade(made.show.rundown.showId);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="show-builder">
      <input placeholder="Show title" value={title} onChange={(e) => setTitle(e.target.value)} />
      {rows.map((row, i) => (
        <div key={i} className="row">
          <select value={row.kind} onChange={(e) => change(i, { kind: e.target.value as DraftSegment['kind'] })}>
            <option value="challenge">Challenge</option>
            <option value="conversation">Conversation</option>
            <option value="chat">Chat</option>
            <option value="break">Break</option>
          </select>
          <input placeholder="Title" value={row.title} onChange={(e) => change(i, { title: e.target.value })} />
          {row.kind === 'challenge' && (
            <select value={row.deckId} onChange={(e) => change(i, { deckId: e.target.value })}>
              <option value="">Choose a deck</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {deckLabel(d)}
                </option>
              ))}
            </select>
          )}
          <input className="show-minutes" placeholder="min" inputMode="decimal" value={row.budgetMin} onChange={(e) => change(i, { budgetMin: e.target.value })} />
          <select value={row.participation} onChange={(e) => change(i, { participation: e.target.value as DraftSegment['participation'] })}>
            {PARTICIPATIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button type="button" className="ghost" onClick={() => setRows((all) => all.filter((_, j) => j !== i))} disabled={rows.length === 1}>
            Remove
          </button>
        </div>
      ))}
      <div className="row">
        <button type="button" className="ghost" onClick={() => setRows((all) => [...all, blankSegment()])}>Add segment</button>
        <label>
          Challenge preset{' '}
          <select value={preset} onChange={(e) => setPreset(e.target.value as PresetId | '')}>
            <option value="">None (as today)</option>
            <option value="blind-challenge">Blind challenge</option>
            <option value="produced-challenge">Produced challenge</option>
            <option value="planned-entertainment">Planned entertainment</option>
          </select>
        </label>
        <button type="button" onClick={() => void make()}>Make show</button>
      </div>
      {problem && <p className="meta show-problem">{problem}</p>}
    </div>
  );
}
