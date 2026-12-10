import { useEffect, useState } from 'react';
import { engineFetch } from '../engine';
import { producerHints } from '../today/day';
import { findTodayBatch, localDay } from '../today/view';
import { HintsBlock } from './HintsBlock';
import { productionParams } from './bus';
import { challengeForDeck, type ShownBatch, type ShownChallenge } from './prepared-view';

/**
 * The producer's notes on the phone. Before Start: the hook, your play and Gremlin's, over the camera, with
 * the rest a tap away. While recording: one small line (your play) that opens every note on a tap and
 * closes on another, so the camera stays clear at arm's length. Reads only, like the computer's PrepPanel:
 * the brief armed from Today when there is one, else this deck's game in today's list.
 */
export function PhoneNotes({ deckId, live, wide = false }: { deckId: string; live: boolean; /** The computer: room for every note, open while recording, right above the board. */ wide?: boolean }) {
  const [today, setToday] = useState<ShownBatch | null>(null);
  const [behind, setBehind] = useState<ShownChallenge | null>(null);
  const [open, setOpen] = useState(wide);

  useEffect(() => {
    let gone = false;
    void findTodayBatch(engineFetch, localDay()).then(
      (found) => !gone && setToday(found.kind === 'batch' ? ({ ...found.batch, view: 'creator' } as ShownBatch) : null),
      () => !gone && setToday(null),
    );
    return () => {
      gone = true;
    };
  }, [deckId]);

  // The brief armed from Today is read while idle: the arm is taken off once the session opens, and the
  // notes must stay up for the whole take.
  useEffect(() => {
    if (live) return;
    let gone = false;
    const briefId = productionParams().brief;
    setBehind(null);
    if (briefId && deckId)
      void engineFetch(`/api/production/prepared/${encodeURIComponent(briefId)}`)
        .then(async (res) => (res.ok ? ((await res.json()) as ShownChallenge) : null))
        .then((got) => !gone && setBehind(got && got.deckId === deckId ? got : null), () => !gone && setBehind(null));
    return () => {
      gone = true;
    };
  }, [deckId, live]);

  useEffect(() => setOpen(wide), [live, deckId, wide]);

  const playing = behind ?? challengeForDeck(today, deckId);
  if (!deckId || !playing) return null;
  const hints = producerHints(playing);
  if (!hints.open) return null;

  if (live && !open)
    return (
      <button type="button" className="phone-notes-line" onClick={() => setOpen(true)} aria-label="Show the producer's notes">
        <span>Your play</span> {hints.joelPlay ?? hints.hook ?? 'Producer notes'}
      </button>
    );

  return (
    <div className={wide ? 'panel live-notes' : `phone-notes${live ? ' over' : ''}`}>
      <div className="phone-notes-head">
        <strong>{playing.title}</strong>
        {(live || open) && (
          <button type="button" className="pill" onClick={() => setOpen(false)}>
            {live ? 'Hide' : 'Less'}
          </button>
        )}
      </div>
      {hints.hook && <p className="phone-notes-hook">“{hints.hook}”</p>}
      {hints.joelPlay && (
        <p>
          <span className="you">Your play</span> {hints.joelPlay}
        </p>
      )}
      {hints.gremlinPlay && (
        <p>
          <span className="gremlin">Gremlin</span> {hints.gremlinPlay}
        </p>
      )}
      {open ? (
        <div className="phone-notes-all">
          <HintsBlock hints={hints} skip={['Your play', "Gremlin's play", 'Hook, first two seconds']} />
        </div>
      ) : (
        <button type="button" className="phone-notes-more" onClick={() => setOpen(true)}>
          All notes ▾
        </button>
      )}
    </div>
  );
}
