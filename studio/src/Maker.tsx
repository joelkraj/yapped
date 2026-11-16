import { useEffect, useState } from 'react';
import { engineFetch } from './engine';
import { useEngineImage } from './Picture';

interface Making {
  id: string;
  name: string;
  look: string;
  status: 'writing' | 'painting-look' | 'look-ready' | 'painting' | 'done' | 'failed' | 'none';
  step: string;
  skipped: string[];
  error?: string;
}

async function call(path: string, body?: unknown): Promise<Making> {
  const res = await engineFetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const got = (await res.json().catch(() => ({}))) as Making & { error?: string };
  if (!res.ok) throw new Error(got.error || `The engine said ${res.status}.`);
  return got;
}

/**
 * Make a new cohost from a description. The engine writes who it is and paints one picture; you say
 * yes or ask for another; then it paints the rest, which takes a few minutes and can be left running.
 */
export function MakerSheet({ done }: { done(personaId: string | null): void }) {
  const [description, setDescription] = useState('');
  const [making, setMaking] = useState<Making | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // The picture's address changes each time it is repainted, so the old one is not shown from memory.
  const [version, setVersion] = useState(0);
  const look = useEngineImage(making && making.status !== 'painting-look' && making.status !== 'writing' ? `/api/art/${making.id}/look.png?v=${version}` : null);

  const working = making?.status === 'painting-look' || making?.status === 'painting';
  useEffect(() => {
    if (!making || !working) return;
    const timer = setInterval(() => {
      call(`/api/personas/make/${making.id}`)
        .then((next) => {
          if (next.status === 'look-ready' && making.status === 'painting-look') setVersion((v) => v + 1);
          setMaking(next);
        })
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [making, working]);

  const run = (work: () => Promise<Making>) => {
    setBusy(true);
    setProblem('');
    work()
      .then(setMaking)
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="sheet-back" onClick={() => !busy && !working && done(making?.status === 'done' ? making.id : null)}>
      <div className="sheet today" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2>{making ? making.name : 'New cohost'}</h2>

        {!making && (
          <>
            <label className="field">
              <span>Who is it? A sentence or two: what it is, its attitude, what it cares about.</span>
              <textarea rows={4} value={description} maxLength={1200} onChange={(e) => setDescription(e.target.value)} placeholder="A washed-up pirate parrot who thinks every game is rigged against him and bets treasure he doesn't have." />
            </label>
            <p className="today-note">Writing it and painting the first picture takes about a minute.</p>
          </>
        )}

        {making && (
          <>
            {look ? <img className="maker-look" src={look} alt={`What ${making.name} looks like`} /> : <div className="maker-look blank">{making.status === 'failed' ? '' : 'Painting…'}</div>}
            <p className="today-note">{making.look}</p>
            {working && <p className="today-note">{making.step}. You can close this; it carries on.</p>}
            {making.status === 'done' && <p className="today-note">{making.skipped.length ? `Finished, but these moods could not be painted: ${making.skipped.join(', ')}.` : 'Finished: every pose and its room are painted.'}</p>}
            {making.status === 'failed' && <p className="today-note bad">{making.error ?? making.step}</p>}
          </>
        )}
        {problem && <p className="today-note bad">{problem}</p>}

        <div className="post-row">
          <button className="pill" disabled={busy} onClick={() => done(making?.status === 'done' ? making.id : null)}>
            {making?.status === 'done' ? 'Use this cohost' : 'Close'}
          </button>
          {!making && (
            <button className="pill on" disabled={busy || description.trim().length < 8} onClick={() => run(() => call('/api/personas/make', { description }))}>
              {busy ? 'Writing…' : 'Create'}
            </button>
          )}
          {(making?.status === 'look-ready' || making?.status === 'failed') && (
            <>
              <button className="pill" disabled={busy} onClick={() => run(() => call(`/api/personas/make/${making.id}/look`, {}))}>
                Another look
              </button>
              {look && (
                <button className="pill on" disabled={busy} onClick={() => run(() => call(`/api/personas/make/${making.id}/art`, {}))}>
                  {making.status === 'failed' ? 'Try the art again' : 'Paint the rest'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
