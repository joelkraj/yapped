import { useCallback, useEffect, useState } from 'react';
import { engineFetch } from '../engine';

/**
 * The morning pitch (engine: production/pitches.ts). The producer pitches about twenty games; Joel ticks
 * the ones he likes, and the rest count as passed. Only the liked ones are written. Fewer than four
 * liked today: the producer pitches more. Picks and passes go into his interest memory.
 */

type PitchState = 'open' | 'liked' | 'passed' | 'building' | 'built' | 'failed';
interface Pitch {
  id: string;
  round: number;
  format: string;
  theme: string;
  trend?: string;
  interest?: string;
  why: string;
  state: PitchState;
  deckId?: string;
  problem?: string;
}
interface PitchDay {
  day: string;
  pitches: Pitch[];
  working: string | null;
}
interface Answer {
  minimum: number;
  pitches: PitchDay | null;
  /** Picks written and not recorded yet, from any day (GET only). */
  waiting?: { deckId: string; theme: string; day: string }[];
}

const FORMAT_WORD: Record<string, string> = { 'who-am-i': 'Who am I', 'blind-ranking': 'Blind ranking', 'blind-auction': 'Auction', 'guess-number': 'Guess the number', 'scale-battle': 'Scale battle', 'top-ten': 'Guess the top 10' };

async function ask(path: string, init?: RequestInit): Promise<Answer> {
  const res = await engineFetch(path, init);
  const body = (await res.json().catch(() => ({}))) as Answer & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `The engine said ${res.status}`);
  return body;
}

export function Pitches({ onBuilt, shown = [], onRecord }: { onBuilt(): void; /** Decks already in the games list above. */ shown?: string[]; onRecord?(deckId: string): void }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  const load = useCallback(() => ask('/api/pitches').then(setAnswer, (err: Error) => setProblem(err.message)), []);
  useEffect(() => void load(), [load]);
  const day = answer?.pitches ?? null;
  const working = !!day && (!!day.working || day.pitches.some((p) => p.state === 'liked' || p.state === 'building'));
  // While the producer writes the picks, look again every few seconds; once done, Today reads the new games.
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => {
      void ask('/api/pitches').then((next) => {
        setAnswer(next);
        const still = next.pitches && (next.pitches.working || next.pitches.pitches.some((p) => p.state === 'liked' || p.state === 'building'));
        if (!still) onBuilt();
      });
    }, 4000);
    return () => clearInterval(t);
  }, [working, onBuilt]);

  const run = async (what: string, fn: () => Promise<Answer>) => {
    setBusy(what);
    setProblem('');
    try {
      const next = await fn();
      setAnswer((was) => ({ ...next, waiting: next.waiting ?? was?.waiting }));
      setTicked(new Set());
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };
  const pitch = (fresh = false) => run('pitching', () => ask('/api/pitches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fresh }) }));
  const open = day?.pitches.filter((p) => p.state === 'open') ?? [];
  const send = () =>
    run('sending', () =>
      ask('/api/pitches/choose', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ liked: [...ticked], passed: open.filter((p) => !ticked.has(p.id)).map((p) => p.id) }),
      }),
    );
  const minimum = answer?.minimum ?? 4;
  const wanted = day?.pitches.filter((p) => ['liked', 'building', 'built'].includes(p.state)) ?? [];
  const toggle = (id: string) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // Enough picked games still to record: the new pitches fold away until Joel wants more.
  const waiting = answer?.waiting ?? [];
  const enough = waiting.length >= minimum && !working && !ticked.size;
  // Every pick not in the games list above, so none is out of sight: they lead the next days, in this order.
  const later = waiting.filter((w) => !shown.includes(w.deckId));
  const others = later.length > 0 && (
    <section className="panel">
      <h2>Your other picks · {later.length} up next</h2>
      <p className="muted hq-small">Written and waiting. Four go on each day's list, these first, in this order; or record one now.</p>
      <div className="hq-list">
        {later.map((w) => (
          <div key={w.deckId} className="hq-line">
            <div>
              <strong>{w.theme}</strong>
              <span className="muted">picked {w.day}</span>
            </div>
            {onRecord && (
              <button type="button" className="ghost" onClick={() => onRecord(w.deckId)}>
                Record this
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
  if (enough && !wanted.length)
    return (
      <>
        {others}
        <details className="panel pitches">
          <summary>
            Pick more games · you still have {waiting.length} picked game{waiting.length === 1 ? '' : 's'} to record, so there's no need today
          </summary>
          {body()}
        </details>
      </>
    );
  return (
    <>
      {others}
      <section className="panel pitches">{body()}</section>
    </>
  );

  function body() {
  return (
    <>
      <h2>Pick today's games</h2>
      {!day && (
        <>
          <p className="muted">The producer pitches about 20 games from this week's topics and what you're into. You tick the ones you like; only those get written.</p>
          <button type="button" onClick={() => void pitch()} disabled={!!busy}>
            {busy === 'pitching' ? 'Pitching…' : 'Pitch me today\'s games'}
          </button>
        </>
      )}
      {day && (
        <>
          <p className="muted">
            You've picked {wanted.length} of the {minimum} a day.{' '}
            {open.length > 0 && 'Tick what you like; whatever you leave unticked counts as a pass.'}
            {day.working && <strong> {day.working}…</strong>}
          </p>
          {open.length > 0 && (
            <div className="pitch-grid">
              {open.map((p) => (
                <button type="button" key={p.id} className={`pitch${ticked.has(p.id) ? ' on' : ''}`} onClick={() => toggle(p.id)} aria-pressed={ticked.has(p.id)}>
                  <span className="pitch-top">
                    <strong>{p.theme}</strong>
                    <span className="pitch-tick">{ticked.has(p.id) ? '✓' : '+'}</span>
                  </span>
                  <span className="muted">{FORMAT_WORD[p.format] ?? p.format}{p.trend ? ` · this week: ${p.trend}` : ''}{p.interest ? ` · yours: ${p.interest}` : ''}</span>
                  {p.why && <span>{p.why}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="row" style={{ marginTop: 10 }}>
            {open.length > 0 && (
              <button type="button" onClick={() => void send()} disabled={!!busy}>
                {busy === 'sending' ? 'Sending…' : ticked.size ? `Build my ${ticked.size} pick${ticked.size === 1 ? '' : 's'}` : 'Pass on all of these'}
              </button>
            )}
            <button type="button" className="ghost" onClick={() => void pitch(true)} disabled={!!busy || working}>
              {busy === 'pitching' ? 'Pitching…' : open.length ? 'Pitch me different ones' : 'Pitch me more'}
            </button>
          </div>
          {wanted.length + day.pitches.filter((p) => p.state === 'failed').length > 0 && (
            <ul className="pitch-picked">
              {day.pitches
                .filter((p) => ['liked', 'building', 'built', 'failed'].includes(p.state))
                .map((p) => (
                  <li key={p.id}>
                    <strong>{p.theme}</strong> <span className="muted">({FORMAT_WORD[p.format] ?? p.format})</span>{' '}
                    {p.state === 'built' ? <span className="hq-tag pass">Written · waiting to be played</span> : p.state === 'failed' ? <span className="hq-tag fail" title={p.problem}>Could not be written</span> : <span className="hq-tag warn">{p.state === 'building' ? 'Writing now' : 'Waiting to be written'}</span>}
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
      {problem && <p className="hq-bad">{problem}</p>}
    </>
  );
  }
}
