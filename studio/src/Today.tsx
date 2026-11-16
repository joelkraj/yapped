import { useEffect, useState } from 'react';
import { engineFetch } from './engine';

interface TodayChannel {
  id: string;
  name: string;
  record: { deckId: string; title: string; format: string; reason: string }[];
  editing: { sessionId: string; step: string }[];
  failed: { sessionId: string; error: string }[];
  waiting: number;
  top: { sessionId: string; id: string; title: string; rank?: number; score?: number }[];
  scheduled: number;
  nextPostAt: string | null;
  postingProblem: string;
  results: { posts: number; views: number; best: { title: string; views: number } | null };
  picker: { firstPicks: { posted: number; decided: number }; otherPicks: { posted: number; decided: number } };
}

const big = (n: number) => n.toLocaleString();

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * What to do when you sit down: what to record, what is being cut, and which Shorts want a yes.
 * Picking something to record sets the game and closes the sheet, ready for the shutter.
 */
export function TodaySheet({ close, play, review }: { close(): void; play(deckId: string): void; review(): void }) {
  const [channels, setChannels] = useState<TodayChannel[] | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const load = () =>
      engineFetch('/api/today')
        .then(async (res) => {
          const body = (await res.json()) as { channels?: TodayChannel[]; error?: string };
          if (!res.ok || !body.channels) throw new Error(body.error || 'The engine would not say what is on today.');
          setChannels(body.channels);
          setProblem('');
        })
        .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
    void load();
    // An edit in progress moves on by itself; keep the sheet in step with it.
    const timer = setInterval(() => void load(), 8000);
    return () => clearInterval(timer);
  }, []);

  const retry = (sessionId: string) => void engineFetch(`/api/sessions/${sessionId}/produce`, { method: 'POST' });

  return (
    <div className="sheet-back" onClick={close}>
      <div className="sheet today" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        {problem && <p className="today-note bad">{problem}</p>}
        {!channels && !problem && <p className="today-note">Loading…</p>}
        {channels?.map((c) => (
          <section key={c.id} className="today-channel">
            {channels.length > 1 && <h1>{c.name}</h1>}

            <h2>Record next</h2>
            {c.record.map((idea) => (
              <button key={idea.deckId} className="today-row" onClick={() => play(idea.deckId)}>
                <strong>{idea.title}</strong>
                <span>{idea.reason}</span>
              </button>
            ))}
            {!c.record.length && <p className="today-note">No games yet. Make one in Settings.</p>}

            {(c.editing.length > 0 || c.failed.length > 0) && <h2>Being edited</h2>}
            {c.editing.map((e) => (
              <div key={e.sessionId} className="today-row">
                <strong>{e.step}</strong>
                <span>Session {e.sessionId.slice(5, 16)}</span>
              </div>
            ))}
            {c.failed.map((f) => (
              <button key={f.sessionId} className="today-row" onClick={() => retry(f.sessionId)}>
                <strong>Edit failed. Tap to try again</strong>
                <span>{f.error}</span>
              </button>
            ))}

            <h2>To post</h2>
            {c.waiting > 0 ? (
              <button className="today-row go" onClick={review}>
                <strong>
                  Review {c.waiting} Short{c.waiting === 1 ? '' : 's'}
                </strong>
                <span>{c.top[0] ? `Best first: ${c.top[0].title}` : ''}</span>
              </button>
            ) : (
              <p className="today-note">Nothing waiting. Record a session and its Shorts show up here.</p>
            )}
            <p className="today-note">{c.scheduled ? `${c.scheduled} scheduled. Next goes out ${when(c.nextPostAt!)}.` : 'Nothing scheduled.'}</p>
            {c.postingProblem && <p className="today-note bad">Posting is off: {c.postingProblem}</p>}

            {(c.results.posts > 0 || c.picker.firstPicks.decided > 0) && <h2>How it is going</h2>}
            {c.results.posts > 0 && (
              <div className="today-row">
                <strong>
                  {big(c.results.views)} views on {c.results.posts} post{c.results.posts === 1 ? '' : 's'} this week
                </strong>
                <span>{c.results.best ? `Best: ${c.results.best.title} (${big(c.results.best.views)})` : 'No numbers back yet'}</span>
              </div>
            )}
            {c.picker.firstPicks.decided > 0 && (
              <p className="today-note">
                You posted {c.picker.firstPicks.posted} of the picker's {c.picker.firstPicks.decided} first picks
                {c.picker.otherPicks.decided > 0 ? `, and ${c.picker.otherPicks.posted} of its ${c.picker.otherPicks.decided} others` : ''}.
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
