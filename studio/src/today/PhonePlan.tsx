import { useEffect, useState } from 'react';
import { engineFetch } from '../engine';
import { armNextSession } from '../learning/prepared';
import { findTodayBatch, localDay, nextRow, phonePlanRows, planSummary, type BatchAnswer, type Headquarters } from './view';

/**
 * The producer's plan on the phone's Today sheet: the prepared challenges still to record, each one tap
 * from the shutter. The tap arms the next take only, on that deck only (learning/prepared.ts), and closes
 * the sheet; the take after it is ordinary again. Reads only, like the computer's Today: it never asks
 * the producer's GET .../batches/today, which makes a batch when there is none.
 */
export function PhonePlan({ play }: { play(deckId: string): void }) {
  const [batch, setBatch] = useState<BatchAnswer | null>(null);
  // undefined while asking; null when the records could not be read.
  const [hq, setHq] = useState<Pick<Headquarters, 'decks' | 'recordedBriefs'> | null | undefined>(undefined);

  useEffect(() => {
    let gone = false;
    void findTodayBatch(engineFetch, localDay())
      .then((got) => !gone && setBatch(got))
      .catch(() => !gone && setBatch({ kind: 'none', why: '' }));
    void engineFetch('/api/hq')
      .then(async (res) => (res.ok ? ((await res.json()) as Headquarters) : null))
      .then((got) => !gone && setHq(got))
      .catch(() => !gone && setHq(null));
    return () => {
      gone = true;
    };
  }, []);

  // Nothing prepared (or the producer not there yet): the sheet's own "Record next" carries on as before.
  const rows = phonePlanRows(batch, hq);
  if (!rows) return null;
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
