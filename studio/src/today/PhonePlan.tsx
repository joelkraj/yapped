import { useEffect, useState } from 'react';
import { engineFetch } from '../engine';
import { armNextSession } from '../learning/prepared';
import { nextRow, planRows, planSummary, readBatch, type BatchAnswer, type Headquarters } from './view';

/**
 * The producer's plan on the phone's Today sheet: the prepared challenges still to record, each one tap
 * from the shutter. The tap arms the next take only, on that deck only (learning/prepared.ts), and closes
 * the sheet; the take after it is ordinary again. Reads only, like the computer's Today.
 */
export function PhonePlan({ play }: { play(deckId: string): void }) {
  const [batch, setBatch] = useState<BatchAnswer | null>(null);
  const [hq, setHq] = useState<Pick<Headquarters, 'decks' | 'recordedBriefs'> | null>(null);

  useEffect(() => {
    let gone = false;
    void engineFetch('/api/production/batches/today')
      .then(async (res) => !gone && setBatch(readBatch(res.status, await res.json().catch(() => null))))
      .catch(() => !gone && setBatch({ kind: 'none', why: '' }));
    void engineFetch('/api/hq')
      .then(async (res) => (res.ok ? ((await res.json()) as Headquarters) : null))
      .then((got) => !gone && got && setHq(got))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  // Nothing prepared (or the producer not there yet): the sheet's own "Record next" carries on as before.
  if (batch?.kind !== 'batch' || !batch.batch.challenges.length) return null;
  const rows = planRows(batch.batch, hq);
  const next = nextRow(rows);
  const open = rows.filter((r) => r.state === 'ready').slice(0, 3);
  return (
    <section className="today-channel">
      <div className="today-head">
        <h1>Today's plan</h1>
      </div>
      <p className="today-note">{planSummary(rows)}</p>
      {open.map((row) => (
        <button
          key={row.challenge.id}
          className={row === next ? 'today-row go' : 'today-row'}
          onClick={() => {
            armNextSession({ deckId: row.challenge.deckId, preset: row.challenge.preset, ...(row.challenge.briefId ? { briefId: row.challenge.briefId } : {}) });
            play(row.challenge.deckId);
          }}
        >
          <strong>{row.challenge.title}</strong>
          <span>{row.challenge.why?.[0]?.text ?? ''}{row.needs.length ? ` · ${row.needs[0]!.detail}` : ''}</span>
        </button>
      ))}
      {!open.length && <p className="today-note">Everything prepared for today is recorded or held back. The computer's Today says why.</p>}
    </section>
  );
}
