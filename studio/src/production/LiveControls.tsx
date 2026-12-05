import type { MarkerKind, Participation } from '@yapped/shared';
import { liveCommand } from './bus';
import { onSessionClock, useLiveProduction } from './prep';
import { spendingNote } from './spending-note';

const PARTICIPATION: { id: Participation; name: string }[] = [
  { id: 'active', name: 'Active' },
  { id: 'occasional', name: 'Occasional' },
  { id: 'listening', name: 'Listening (until asked)' },
  { id: 'offstage', name: 'Offstage' },
];

const MARK_NAMES: Record<MarkerKind, string> = {
  mark: 'Mark',
  'bad-take': 'Bad take',
  'exclude-start': 'Leave out from here',
  'exclude-end': 'Leave out until here',
  producer: 'Producer',
  'segment-start': 'Segment',
  'segment-end': 'Segment end',
};

/**
 * During recording: mute the cohost (queued speech too), mark a moment, flag a bad take, leave an
 * interval out of the edit, how the cohost takes part, hold at the next safe boundary, and end.
 *
 * Works in any session (the engine handles these commands whether or not a production is on). Each
 * control is one tap; their state comes back from the engine (the `show` event), so what is shown is
 * what the engine is doing, not what was last pressed. Health and the marks so far are in a folded
 * Diagnostics view, out of the way of the recording.
 */
export function LiveControls(props: { live: boolean; captureStartedAtEpochMs: number | null; onEnd?: () => void }) {
  const { show, markers, health, excluding } = useLiveProduction(props.live);
  if (!props.live) return null;
  // Before the engine has said (it says once one of these is used), the defaults. All of it is the
  // engine's: a hold pressed on the phone shows here, and nothing carries over into the next session
  // (useLiveProduction starts empty each time).
  const cohostMuted = show?.cohostMuted ?? false;
  const participation = show?.participation ?? 'active';
  const held = show?.held ?? false;
  const holding = show?.holding ?? false;
  const mark = (kind: MarkerKind) => liveCommand({ type: 'mark', kind, atEpochMs: Date.now() });
  const hold = () => liveCommand({ type: 'hold', on: !held });
  const last = markers.at(-1);
  const money = spendingNote(health);
  return (
    <div className="live-controls">
      <div className="row">
        <button type="button" className={cohostMuted ? 'stop' : 'ghost'} onClick={() => liveCommand({ type: 'cohost-mute', on: !cohostMuted })}>
          {cohostMuted ? 'Unmute cohost' : 'Mute cohost'}
        </button>
        <select value={participation} onChange={(e) => liveCommand({ type: 'participation', mode: e.target.value as Participation })} aria-label="How the cohost takes part">
          {PARTICIPATION.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="button" className={held ? 'chip on' : 'chip'} onClick={hold}>
          {held ? (holding ? 'Holding · carry on' : 'Holding next · carry on') : 'Hold'}
        </button>
        <button type="button" className="chip" onClick={() => mark('mark')}>
          Mark
        </button>
        <button type="button" className="chip" onClick={() => mark('bad-take')}>
          Bad take
        </button>
        <button type="button" className={excluding ? 'chip on' : 'chip'} onClick={() => mark(excluding ? 'exclude-end' : 'exclude-start')}>
          {excluding ? 'End leave-out' : 'Leave out'}
        </button>
        {props.onEnd && (
          <button type="button" className="stop" onClick={props.onEnd}>
            End
          </button>
        )}
        {last && (
          <span className="muted">
            {MARK_NAMES[last.kind]} {onSessionClock(last.at, props.captureStartedAtEpochMs)}
          </span>
        )}
      </div>
      {money && <p className="muted" style={money.level === 'spent' ? { color: '#e9c46a' } : undefined} title={money.detail}>{money.text}</p>}
      <details className="diagnostics">
        <summary className="muted">Diagnostics</summary>
        <ul className="saved">
          {show && (
            <li>
              Show {show.showId} · segment {show.segmentId} <span>revision {show.revision}</span>
            </li>
          )}
          {health.map((h) => (
            <li key={`${h.component}-${h.id ?? ''}`}>
              {h.component}: {h.detail} <span>{h.state}</span>
            </li>
          ))}
          {markers.map((m) => (
            <li key={m.id}>
              {MARK_NAMES[m.kind]} by {m.by} <span>{onSessionClock(m.at, props.captureStartedAtEpochMs) || new Date(m.at).toLocaleTimeString()}</span>
            </li>
          ))}
          {!show && !health.length && !markers.length && <li className="muted">Nothing yet.</li>}
        </ul>
      </details>
    </div>
  );
}
