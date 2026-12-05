import { useEffect, useRef, useState } from 'react';
import { engineFetch } from '../engine';
import { draftActionPath, draftLine, DRAFTS_PATH, readDrafts, type DraftsAnswer } from './drafts';

/**
 * Today's new decks: decks the producer drafted for this week's topics, or that were imported, waiting
 * for Joel to accept or discard. Opening it only reads (GET /api/production/drafts). Accept puts the deck
 * into the decks and a challenge for it into today's plan, where "Record this" opens the studio with it;
 * discard sets it aside (kept on disk, never drafted again). A 'needs-model' item gets "Write it" when the
 * producer's model is on: that press is the paid part (one deck, one or two calls). Nothing here shows an item or a hidden
 * category: Joel plays these blind.
 */
export function NewDecks({ batchId, changed }: { batchId?: string; changed(): void }) {
  const [answer, setAnswer] = useState<DraftsAnswer | null>(null);
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState<Record<string, { tone: 'pass' | 'fail' | 'warn'; text: string }>>({});
  const [tick, setTick] = useState(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  useEffect(() => {
    engineFetch(DRAFTS_PATH)
      .then(async (res) => readDrafts(res.status, await res.json().catch(() => null)))
      .then((got) => void (!gone.current && setAnswer(got)))
      .catch((err: unknown) => void (!gone.current && setAnswer({ kind: 'error', why: err instanceof Error ? err.message : String(err) })));
  }, [tick]);

  if (!answer) return null;
  if (answer.kind === 'error') return <p className="muted hq-small">New decks: {answer.why}</p>;
  if (!answer.drafts.length) return null;

  const act = async (id: string, action: 'accept' | 'discard' | 'write') => {
    setBusy(id);
    try {
      const res = await engineFetch(draftActionPath(id, action), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(batchId ? { batchId } : {}) });
      const body = (await res.json().catch(() => ({}))) as { error?: string; problem?: string; cards?: number };
      if (!res.ok) setSaid((s) => ({ ...s, [id]: { tone: 'fail', text: body.error ?? `The producer answered ${res.status}.` } }));
      else {
        const told: { tone: 'pass' | 'warn'; text: string } =
          action === 'accept' ? { tone: body.problem ? 'warn' : 'pass', text: body.problem ?? 'Added to the decks and to today\'s plan.' } : action === 'write' ? { tone: 'pass', text: 'Written. Check it, then accept or discard.' } : { tone: 'pass', text: 'Set aside.' };
        setSaid((s) => ({ ...s, [id]: told }));
        changed();
        setTick((n) => n + 1);
      }
    } catch (err) {
      setSaid((s) => ({ ...s, [id]: { tone: 'fail', text: err instanceof Error ? err.message : String(err) } }));
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <h3>New decks for you to accept or discard</h3>
      <p className="muted hq-small">Drafted for this week's topics in formats that already work, or imported. Not playable until you accept one; you will not see the items, so you can still play it blind.</p>
      <div className="hq-list">
        {answer.drafts.map((d) => {
          const line = draftLine(d);
          return (
            <div key={d.id} className="hq-line">
              <div>
                <strong>{line.title}</strong>
                <span className="muted">{line.detail}</span>
                {line.why && <span>{line.why}</span>}
                <span>
                  {line.notes.map((n, i) => (
                    <span key={i} className={`hq-tag ${n.tone}`}>
                      {n.text}
                    </span>
                  ))}
                </span>
                {said[d.id] && <span className={said[d.id]!.tone === 'fail' ? 'hq-bad' : 'muted'}>{said[d.id]!.text}</span>}
              </div>
              <span className="hq-draft-buttons">
                {line.needsModel && answer.modelOn && (
                  <button type="button" disabled={!!busy} onClick={() => void act(d.id, 'write')}>
                    {busy === d.id ? 'Writing…' : 'Write it'}
                  </button>
                )}
                {line.canAccept && (
                  <button type="button" disabled={!!busy} onClick={() => void act(d.id, 'accept')}>
                    {busy === d.id ? 'Adding…' : 'Accept'}
                  </button>
                )}
                <button type="button" className="ghost" disabled={!!busy} onClick={() => void act(d.id, 'discard')}>
                  Discard
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
