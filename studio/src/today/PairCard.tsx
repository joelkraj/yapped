import { useEffect, useRef, useState } from 'react';
import { engineFetch } from '../engine';
import { callbackRows, CALLBACKS_PATH, dropCanonRequest, PAIR_PATH, readCallbacks, readPair, scoreLine, send, settleChoices, stakeRequest, type Callback, type EngineCall, type PairView, type Reach, type Request } from './day';

/**
 * Joel and Gremlin on Today (the pair record, engine/src/cohost: P04): the score, the games still to
 * settle with a choice each, the last three receipts, tonight's stake, last night's lines offered as
 * callbacks, and the callbacks kept. Everything shown is from the recordings or Joel's own hand.
 *
 * Opening only reads GET /api/pair and GET /api/day/callbacks. Each press answers with the record as it
 * now stands.
 */

const call: EngineCall = (path, init) => engineFetch(path, init);
const NO_KEY = 'yapped-callbacks-no';

/** Lines Joel said no to, kept on this computer so they are not offered again. */
function refusedLines(): string[] {
  try {
    const got = JSON.parse(localStorage.getItem(NO_KEY) ?? '[]') as unknown;
    return Array.isArray(got) ? got.filter((t): t is string => typeof t === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}

export function PairCard({ day, reload }: { day: string; reload: number }) {
  const [pair, setPair] = useState<Reach<PairView> | null>(null);
  const [callbacks, setCallbacks] = useState<Reach<Callback[]> | null>(null);
  const [refused, setRefused] = useState<string[]>(refusedLines);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState('');
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  useEffect(() => {
    void send(call, { path: PAIR_PATH, method: 'GET' }, 'The score between you and Gremlin', readPair).then((got) => void (!gone.current && setPair(got)));
    void send(call, { path: `${CALLBACKS_PATH}?day=${encodeURIComponent(day)}`, method: 'GET' }, "Last night's callbacks", readCallbacks).then((got) => void (!gone.current && setCallbacks(got)));
  }, [day, reload]);

  const act = async (key: string, request: Request) => {
    setBusy(key);
    setSaid('');
    const got = await send(call, request, 'That change', readPair);
    if (gone.current) return;
    setBusy('');
    if (got.kind === 'ok') setPair(got);
    else setSaid(got.why);
  };
  const no = (text: string) => {
    const next = [...refused, text];
    setRefused(next);
    try {
      localStorage.setItem(NO_KEY, JSON.stringify(next.slice(-200)));
    } catch {
      // Then it is offered again next time; nothing else changes.
    }
  };

  if (!pair) return <p className="muted">Reading the score…</p>;
  if (pair.kind !== 'ok') return <p className={pair.kind === 'absent' ? 'muted' : 'hq-bad'}>{pair.why}</p>;
  const view = pair.value;
  const toSettle = [...view.disputed, ...view.open];
  const offered = callbacks?.kind === 'ok' ? callbackRows(callbacks.value, view.canon, refused) : [];

  return (
    <>
      <p className="day-score">{scoreLine(view)}</p>
      {view.nameNote && <p className="hq-small muted">{view.nameNote}</p>}
      {toSettle.length > 0 && (
        <>
          <h3>Games to settle</h3>
          <ul className="day-items">
            {toSettle.map((row) => (
              <li key={row.sessionId} className="day-item">
                <div>
                  <strong>{row.title}</strong> <span className="muted">· {new Date(row.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                  {row.claim === 'cohost' && <span className="hq-tag warn">Gremlin calls it his</span>}
                  <p className="hq-small muted">{row.why}</p>
                </div>
                <div className="day-item-buttons">
                  {settleChoices(view, row).map((choice) => (
                    <button key={choice.label} type="button" className="ghost day-mini" disabled={!!busy} onClick={() => void act(`${row.sessionId}-${choice.label}`, choice.request)}>
                      {busy === `${row.sessionId}-${choice.label}` ? '…' : choice.label}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {view.receipts.length > 0 && (
        <>
          <h3>Receipts</h3>
          <ul className="day-receipts">
            {view.receipts.slice(0, 3).map((r) => (
              <li key={`${r.sessionId}-${r.text}`} className="hq-small">
                {r.text} <span className="muted">({r.day})</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>On the line tonight</h3>
      <p className="hq-small">{view.stake ? view.stake.text : 'No stake.'}</p>
      <div className="day-row">
        {view.stakes.length > 0 && (
          <select value="" disabled={!!busy} onChange={(e) => e.target.value && void act('stake', stakeRequest(e.target.value))}>
            <option value="">Pick a stake…</option>
            {view.stakes.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        <input placeholder="Or type one" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button
          type="button"
          className="ghost day-mini"
          disabled={!!busy || !typed.trim()}
          onClick={() => {
            void act('stake', stakeRequest(typed.trim()));
            setTyped('');
          }}
        >
          Set
        </button>
        {view.stake && (
          <button type="button" className="ghost day-mini" disabled={!!busy} onClick={() => void act('stake', stakeRequest(null))}>
            No stake
          </button>
        )}
      </div>
      <h3>From last night's stream</h3>
      {!callbacks && <p className="hq-small muted">Reading…</p>}
      {callbacks && callbacks.kind !== 'ok' && <p className={`hq-small ${callbacks.kind === 'absent' ? 'muted' : 'hq-bad'}`}>{callbacks.why}</p>}
      {callbacks?.kind === 'ok' && offered.length === 0 && <p className="hq-small muted">Nothing new to keep.</p>}
      {offered.length > 0 && (
        <ul className="day-items">
          {offered.map((c) => (
            <li key={c.text} className="day-item">
              <div className="hq-small">“{c.text}”</div>
              <div className="day-item-buttons">
                <button type="button" className="ghost day-mini" disabled={!!busy} onClick={() => void act(`keep-${c.text}`, c.keep)}>
                  Keep as a callback
                </button>
                <button type="button" className="ghost day-mini" disabled={!!busy} onClick={() => no(c.text)}>
                  No
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {view.canon.length > 0 && (
        <details className="hq-more">
          <summary>Callbacks kept ({view.canon.length})</summary>
          <ul className="day-items">
            {view.canon.map((c) => (
              <li key={c.id} className="day-item">
                <div className="hq-small">{c.text}</div>
                <button type="button" className="ghost day-mini" disabled={!!busy} onClick={() => void act(`drop-${c.id}`, dropCanonRequest(c.id))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {said && <p className="hq-small hq-bad">{said}</p>}
    </>
  );
}
