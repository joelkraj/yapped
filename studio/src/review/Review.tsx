import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApprovalResult, ReviewCard } from '@yapped/shared';
import { engineFetch } from '../engine';
import { editorialLabel, keptTypedWords, readTypedWords, resultLine, stillTyped, targetNote, typedOn, type TypedWords } from '../publish-view';
import { clipBounds, clock, currentRevision, lengthWith, nudge, reviewChoices, setFromPlayhead, startingWords, STATE_WORD, steadyLink, type Captions, type ClipView, type ShowSummary, type ShowView, type Span } from './review-view';
import './review.css';

const REVIEW_WORDS_KEY = 'reviewTypedWordsV2';
/**
 * Where a clip's typed words are kept: under the Short or segment video it sends (session/edit, unique
 * across shows), or, before it can be sent, under its show and clip.
 */
const wordsKey = (sessionId: string, clip: Pick<ClipView, 'entry' | 'approveKey'>) => clip.approveKey ?? `${sessionId}#${clip.entry.id}`;
/** The profiles a card's targets name, for saying which profile's account another destination is. */
const profilesOf = (targets: ReviewCard['targets']) => targets.map((t) => ({ id: t.profileId, name: t.profileName ?? t.profileId }));

/**
 * The long-show review: a show's segments and chapters, the Shorts and segment videos the producer
 * suggests, each playable, the recording around each one, new boundaries kept as revisions (never over
 * anything), going back to any revision, destinations per clip, and one batch approval.
 *
 * Approving here is the Publishing tab's approval, through the same route: it puts the clip in the outbox
 * for the destinations ticked, nothing more. Autopilot is not touched. A new revision is built and rendered
 * by the engine only while the studio is free, so it never renders while Joel records.
 */

const nice = (platform: string) => ({ tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' })[platform] ?? platform;
const STATUS_WORD = { proposed: 'suggested', alternative: 'alternative', 'below-bar': 'below the bar', 'not-selected': 'not offered' } as const;
type Filter = 'suggested' | 'shorts' | 'segments' | 'all';

/** A signed link held steady across reloads of the show (see steadyLink). */
function useSteadyLink(given: string | null): string | null {
  const held = useRef<string | null>(null);
  held.current = steadyLink(held.current, given);
  return held.current;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await engineFetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `The engine said ${res.status}.`);
  return data;
}

export function Review() {
  const [shows, setShows] = useState<ShowSummary[] | null>(null);
  const [sessionId, setSessionId] = useState('');
  const [show, setShow] = useState<ShowView | null>(null);
  const [cards, setCards] = useState<ReviewCard[]>([]);
  const [problem, setProblem] = useState('');
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState<Filter>('suggested');
  const [segmentFilter, setSegmentFilter] = useState('');
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  // Typed words stay on this device through a reload and a tab change, until a send makes the engine's newer, as on the Publishing tab.
  const [words, setWords] = useState<Record<string, TypedWords>>(() => readTypedWords(sessionStorage.getItem(REVIEW_WORDS_KEY)));
  useEffect(() => {
    try {
      sessionStorage.setItem(REVIEW_WORDS_KEY, JSON.stringify(words));
    } catch {
      // A full or blocked storage only means a reload forgets them.
    }
  }, [words]);
  const [results, setResults] = useState<ApprovalResult[]>([]);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    call<ShowSummary[]>('/api/review/shows')
      .then((list) => {
        setShows(list);
        setSessionId((was) => was || list[0]?.sessionId || '');
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  }, []);

  const load = useCallback(async () => {
    if (!sessionId) return;
    try {
      const [view, review] = await Promise.all([call<ShowView>(`/api/review/show?session=${encodeURIComponent(sessionId)}`), call<ReviewCard[]>('/api/publishing/review')]);
      setShow(view);
      setCards(review);
      // Words sent since with other words go. Of the rest, this show's clips keep theirs (a clip not on the
      // waiting list may be rendering); other shows' clips keep theirs only while they wait to be sent.
      setWords((typed) => keptTypedWords(typed, review, (key) => key.startsWith(`${sessionId}#`) || key.startsWith(`${sessionId}/`)));
      setProblem('');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId]);
  useEffect(() => {
    setShow(null);
    setSelected('');
    void load();
  }, [load]);

  // While a revision is waiting or being made, look again every few seconds.
  const working = !!show?.clips.some((c) => c.revisions.some((r) => r.state === 'queued' || r.state === 'building' || r.state === 'rendering'));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [working, load]);

  const clips = useMemo(() => {
    const all = show?.clips ?? [];
    return all.filter((c) => {
      if (segmentFilter && c.entry.source.segmentId !== segmentFilter) return false;
      if (filter === 'suggested') return c.entry.status === 'proposed' || c.revisions.length > 1;
      if (filter === 'shorts') return c.entry.kind === 'moment';
      if (filter === 'segments') return c.entry.kind === 'segment';
      return true;
    });
  }, [show, filter, segmentFilter]);
  useEffect(() => {
    if (clips.length && !clips.some((c) => c.entry.id === selected)) setSelected(clips[0]!.entry.id);
  }, [clips, selected]);

  const act = async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    setProblem('');
    try {
      await work();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
      await load();
    }
  };

  const shownWords = (clip: ClipView): Captions => {
    const card = cards.find((k) => k.key === clip.approveKey);
    return stillTyped(words[wordsKey(sessionId, clip)], card?.captions) ?? startingWords(clip, card);
  };
  const batch = show ? reviewChoices(show.clips, cards, chosen, Object.fromEntries(show.clips.map((c) => [c.entry.id, shownWords(c)]))) : [];
  const approve = () =>
    act('approve', async () => {
      const got = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items: batch });
      setResults(got.results);
      setChosen({});
    });

  if (!shows) return <div className="lab">{problem ? <p className="notice">{problem}</p> : <p className="muted">Loading…</p>}</div>;
  if (!shows.length)
    return (
      <div className="lab">
        <section className="panel">
          <h2>Nothing to review yet</h2>
          <p className="today-note">A show, or a recording longer than half an hour, gets a review queue when its cut finishes. Shorter sessions are in Publishing.</p>
        </section>
      </div>
    );

  const clip = show?.clips.find((c) => c.entry.id === selected) ?? null;
  const waiting = show?.clips.flatMap((c) => c.revisions.filter((r) => r.state === 'queued')).length ?? 0;

  return (
    <div className="lab review">
      {problem && <p className="notice">{problem}</p>}
      <section className="panel">
        <div className="board-top">
          <h2>{show?.title ?? 'Review'}</h2>
          <select value={sessionId} onChange={(e) => setSessionId(e.target.value)} aria-label="Recording">
            {shows.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.title} · {clock(s.durationSec)} · {s.counts.proposed} Shorts, {s.counts.segments} segments{s.revised ? ` · ${s.revised} changed` : ''}
              </option>
            ))}
          </select>
        </div>
        {show && (
          <>
            <p className="today-note">
              {clock(show.durationSec)} recorded{show.showId ? ` (show ${show.showId})` : ''} · {show.counts.proposed} Shorts suggested, {show.counts.alternatives} alternatives, {show.counts.belowBar} below the bar · {show.counts.segments} segment videos · {show.counts.windows} windows read
              {show.producing && show.producing.status !== 'done' ? ` · the producer: ${show.producing.step}` : ''}
            </p>
            {show.nothing && <p className="today-note bad">{show.nothing}</p>}
            {(waiting > 0 || show.work.waitingForStudio) && <p className="today-note">{waiting || 'A'} revision{waiting === 1 ? '' : 's'} waiting for the studio to be free: nothing renders while you record.</p>}
            <Timeline show={show} segment={segmentFilter} onSegment={(id) => setSegmentFilter((was) => (was === id ? '' : id))} selected={clip} />
          </>
        )}
      </section>

      {show && (
        <div className="review-split">
          <section className="panel review-list">
            <div className="review-filters">
              {(['suggested', 'shorts', 'segments', 'all'] as Filter[]).map((f) => (
                <button key={f} className={f === filter ? 'chip on' : 'chip'} onClick={() => setFilter(f)}>
                  {f === 'suggested' ? 'Suggested' : f === 'shorts' ? 'All Shorts' : f === 'segments' ? 'Segments' : 'Everything'}
                </button>
              ))}
            </div>
            {segmentFilter && (
              <p className="today-note">
                In {show.segments.find((s) => s.id === segmentFilter)?.title}{' '}
                <button className="link" onClick={() => setSegmentFilter('')}>
                  show all
                </button>
              </p>
            )}
            {clips.length === 0 && <p className="muted">Nothing here.</p>}
            <ul className="review-rows">
              {clips.map((c) => {
                const now = currentRevision(c);
                const ticked = (chosen[c.entry.id] ?? []).length;
                return (
                  <li key={c.entry.id} className={c.entry.id === selected ? 'on' : ''}>
                    <button onClick={() => setSelected(c.entry.id)}>
                      <strong>{now.title ?? c.entry.title}</strong>
                      <span>
                        {c.entry.kind === 'segment' ? 'segment' : 'Short'} · {clock(now.startSec)} · {Math.round(now.durationSec)} s · <em className={`st-${c.entry.status}`}>{STATUS_WORD[c.entry.status]}</em>
                        {c.revisions.length > 1 ? ` · revision ${now.n} of ${c.revisions.length}` : ''}
                        {now.state !== 'ready' ? ` · ${STATE_WORD[now.state]}` : ''}
                        {ticked ? ` · ${ticked} ticked` : ''}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          {clip ? (
            <ClipDetail
              key={clip.entry.id}
              show={show}
              clip={clip}
              card={cards.find((k) => k.key === clip.approveKey)}
              chosen={chosen[clip.entry.id] ?? []}
              setChosen={(ids) => setChosen((all) => ({ ...all, [clip.entry.id]: ids }))}
              words={shownWords(clip)}
              setWords={(w) => setWords((all) => ({ ...all, [wordsKey(sessionId, clip)]: typedOn(w, cards.find((k) => k.key === clip.approveKey)?.captions) }))}
              busy={busy}
              act={act}
            />
          ) : (
            <section className="panel">
              <p className="muted">Pick a clip.</p>
            </section>
          )}
        </div>
      )}

      {show && (
        <section className={batch.length ? 'panel review-approve ready' : 'panel review-approve'}>
          <div className="board-top">
            <h2>{batch.length ? `Send ${batch.map((b) => show.clips.find((c) => c.approveKey === `${b.sessionId}/${b.editId}`)?.entry.title ?? b.editId).join(', ')}` : 'Send'}</h2>
            <button className="primary" disabled={!!busy || batch.length === 0} onClick={() => void approve()}>
              {busy === 'approve' ? 'Sending…' : `Send to ${batch.reduce((n, b) => n + b.destinationIds.length, 0)} destination(s) for ${batch.length} clip(s)`}
            </button>
          </div>
          <p className="today-note">
            {batch.length ? '' : 'Approve a cut, then tick its destinations. '}Approving a cut sends nothing. Sending puts it in the outbox for the ticked destinations, exactly as the Publishing tab does; Publishing shows it and can stop it. Autopilot is not changed.
          </p>
          {results.length > 0 && (
            <ul className="saved">
              {results.map((r) => (
                <li key={`${r.key}|${r.destinationId}`} className={r.ok ? 'pass' : 'fail'}>
                  <strong>{r.ok ? 'in the outbox' : 'not sent'}</strong>
                  <span>{resultLine(r)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** The whole recording as a bar: its segments, its chapters, and where the clip picked is. */
function Timeline({ show, segment, onSegment, selected }: { show: ShowView; segment: string; onSegment(id: string): void; selected: ClipView | null }) {
  const total = Math.max(1, show.durationSec);
  const now = selected ? currentRevision(selected) : null;
  return (
    <div className="review-timeline">
      <div className="review-bar">
        {show.segments.map((s) => (
          <button
            key={s.id}
            className={`seg k-${s.kind}${segment === s.id ? ' on' : ''}`}
            style={{ left: `${(s.startSec / total) * 100}%`, width: `${((s.endSec - s.startSec) / total) * 100}%` }}
            title={`${s.title} (${s.kind}) ${clock(s.startSec)}–${clock(s.endSec)}${s.offered ? ', offered as a video of its own' : ''}`}
            onClick={() => onSegment(s.id)}
          >
            <span>{s.title}</span>
          </button>
        ))}
        {show.clips
          .filter((c) => c.entry.kind === 'moment' && c.entry.status === 'proposed')
          .map((c) => (
            <i key={c.entry.id} className="pin" style={{ left: `${(currentRevision(c).startSec / total) * 100}%` }} />
          ))}
        {now && <i className="here" style={{ left: `${(now.startSec / total) * 100}%`, width: `${Math.max(0.3, ((now.endSec - now.startSec) / total) * 100)}%` }} />}
      </div>
      <details>
        <summary>
          Chapters ({show.chapters.length}){show.youtubeChapters ? '' : ' · not in the form YouTube takes'}
        </summary>
        <ol className="review-chapters">
          {show.chapters.map((c) => (
            <li key={c.atSec}>
              <span>{c.clock}</span> {c.title}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function ClipDetail({
  show,
  clip,
  card,
  chosen,
  setChosen,
  words,
  setWords,
  busy,
  act,
}: {
  show: ShowView;
  clip: ClipView;
  card: ReviewCard | undefined;
  chosen: string[];
  setChosen(ids: string[]): void;
  words: Captions;
  setWords(w: Captions): void;
  busy: string;
  act(what: string, work: () => Promise<void>): Promise<void>;
}) {
  const now = currentRevision(clip);
  const [playing, setPlaying] = useState(now.n);
  useEffect(() => setPlaying(now.n), [now.n]);
  const shown = clip.revisions.find((r) => r.n === playing) ?? now;
  const shownUrl = useSteadyLink(shown.url);
  const sourceUrl = useSteadyLink(show.source?.url ?? null);
  const [bounds, setBounds] = useState<Span>(clipBounds(clip));
  const [note, setNote] = useState('');
  useEffect(() => setBounds(clipBounds(clip)), [clip.current, clip.revisions.length]);
  const changed = Math.abs(bounds.startSec - now.startSec) > 0.009 || Math.abs(bounds.endSec - now.endSec) > 0.009;
  const source = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const offset = show.source?.offsetSec ?? 0;
  const seek = (sec: number) => {
    const v = source.current;
    if (!v) return;
    v.currentTime = Math.max(0, sec - offset);
    void v.play().catch(() => undefined);
  };
  const id = clip.entry.id;
  const sessionId = show.sessionId;
  const nextN = Math.max(...clip.revisions.map((r) => r.n)) + 1;
  const length = lengthWith(now.spans, bounds);
  const { entry } = clip;
  const review = entry.rationale.review;

  return (
    <section className="panel review-detail">
      <header className="board-top">
        <h2>{now.title ?? entry.title}</h2>
        <span className="muted">
          {entry.kind === 'segment' ? 'Segment video' : 'Short'} · {STATUS_WORD[entry.status]} · {show.segments.find((s) => s.id === entry.source.segmentId)?.title ?? entry.source.segmentId}
        </span>
      </header>
      {now.titleWas && <p className="today-note">The title was "{now.titleWas}"; the new cut no longer shows what it claimed, so it is the plain one.</p>}

      <div className="review-players">
        <figure>
          {shownUrl ? <video key={shownUrl} src={shownUrl} controls preload="metadata" className={entry.kind === 'segment' ? 'wide' : 'tall'} /> : <div className="review-novideo">{STATE_WORD[shown.state]}</div>}
          <figcaption>
            Revision {shown.n}
            {shown.current ? ' (in use)' : ''} · {clock(shown.startSec, true)}–{clock(shown.endSec, true)} · {Math.round(shown.durationSec)} s
          </figcaption>
        </figure>
        <figure className="review-source">
          {show.source && sourceUrl ? (
            <video
              ref={source}
              src={`${sourceUrl}#t=${Math.max(0, (clip.source?.fromSec ?? 0) - offset).toFixed(2)}`}
              controls
              preload="metadata"
              onTimeUpdate={(e) => setAt(Math.round(((e.target as HTMLVideoElement).currentTime + offset) * 100) / 100)}
            />
          ) : (
            <div className="review-novideo">No preview or camera file to look around in.</div>
          )}
          <figcaption>
            The recording around it ({show.source?.kind ?? 'none'}){at !== null ? ` · at ${clock(at, true)}` : ''}
          </figcaption>
        </figure>
      </div>

      <div className="review-bounds">
        <h3>Where it starts and ends</h3>
        <SourceBar clip={clip} bounds={bounds} at={at} />
        {(['start', 'end'] as const).map((which) => {
          const value = which === 'start' ? bounds.startSec : bounds.endSec;
          const taken = setFromPlayhead(bounds, now.spans, which, at);
          return (
            <div className="review-bound" key={which}>
              <span className="label">{which === 'start' ? 'Start' : 'End'}</span>
              <span className="time">{clock(value, true)}</span>
              {(entry.kind === 'segment' ? [-30, -5, 5, 30] : [-2, -0.5, 0.5, 2]).map((by) => (
                <button key={by} className="chip" onClick={() => setBounds(nudge(bounds, which, by, show.durationSec))}>
                  {by > 0 ? `+${by}` : by} s
                </button>
              ))}
              <button
                className="chip"
                disabled={'why' in taken}
                onClick={() => 'bounds' in taken && setBounds(taken.bounds)}
                title={'why' in taken ? taken.why : `Move the ${which} from ${clock(value, true)} to where the recording player is`}
              >
                Set {which} to playhead{at !== null ? ` ${clock(at, true)}` : ''}
              </button>
              <button className="chip" onClick={() => seek(which === 'start' ? value - 3 : value - 4)} title={which === 'start' ? 'Play from 3 s before the start' : 'Play the last 4 s up to the end'}>
                Hear it
              </button>
              {'why' in taken && at !== null && <span className="why">{taken.why}</span>}
            </div>
          );
        })}
        <div className="review-save">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (optional)" maxLength={200} />
          <button
            className="primary"
            disabled={!changed || !!busy}
            onClick={() =>
              void act('adjust', async () => {
                await call('/api/review/adjust', { sessionId, clipId: id, startSec: bounds.startSec, endSec: bounds.endSec, from: now.n, ...(note.trim() ? { note: note.trim() } : {}) });
                setNote('');
              })
            }
          >
            {busy === 'adjust' ? 'Saving…' : `Save as revision ${nextN} (${Math.round(length)} s)`}
          </button>
          <button className="chip" disabled={!changed} onClick={() => setBounds(clipBounds(clip))}>
            Undo changes
          </button>
        </div>
        <p className="today-note">A new revision is built and rendered beside the others; nothing is written over, and you can go back to any of them.</p>
      </div>

      <h3>Revisions</h3>
      <ul className="saved review-revisions">
        {[...clip.revisions].reverse().map((r) => (
          <li key={r.n} className={r.current ? 'on' : ''}>
            <strong>
              {r.n}. {r.by === 'producer' ? 'The producer\'s cut' : `Your cut${r.parent ? ` from ${r.parent}` : ''}`}
              {r.current ? ' · in use' : ''}
            </strong>
            <span>
              {clock(r.startSec, true)}–{clock(r.endSec, true)} · {Math.round(r.durationSec)} s · {STATE_WORD[r.state]}
              {r.note ? ` · "${r.note}"` : ''}
              {r.error ? ` · ${r.error}` : ''}
              {r.at ? ` · ${new Date(r.at).toLocaleString()}` : ''}{' '}
              {r.url && r.n !== playing && (
                <button className="chip" onClick={() => setPlaying(r.n)}>
                  Play
                </button>
              )}{' '}
              {!r.current && r.state !== 'failed' && (
                <button className="chip" disabled={!!busy} onClick={() => void act('revert', async () => void (await call('/api/review/revert', { sessionId, clipId: id, n: r.n })))}>
                  Use this one
                </button>
              )}
              {r.state === 'failed' && (
                <button className="chip" disabled={!!busy} onClick={() => void act('retry', async () => void (await call('/api/review/retry', { sessionId, clipId: id, n: r.n })))}>
                  Try again
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>

      <h3>Why it was suggested</h3>
      <p className="today-note">
        {entry.rationale.why || '(no reason given)'} <em>({entry.evidence})</em>
      </p>
      {review && (
        <p className="today-note">
          The second reader: hook {review.hook}, payoff {review.payoff}, clarity {review.clarity}, conflict {review.conflict}
          {review.note ? `: ${review.note}` : ''}
        </p>
      )}
      {(entry.rationale.reasons ?? []).filter((r) => r !== entry.rationale.why).length > 0 && <p className="today-note">{(entry.rationale.reasons ?? []).filter((r) => r !== entry.rationale.why).join('; ')}</p>}
      {entry.rationale.marked ? <p className="today-note">You marked {entry.rationale.marked} line(s) of it while recording.</p> : null}
      {entry.lineage.sameExchangeAs.length > 0 && (
        <p className="today-note">
          Mostly the same exchange as: {entry.lineage.sameExchangeAs.map((l) => show.clips.find((c) => c.entry.id === l.id)?.entry.title ?? l.id).join(', ')}
        </p>
      )}
      {entry.rationale.observed.length > 0 && (
        <details>
          <summary>What the game saw inside it ({entry.rationale.observed.length})</summary>
          <ul className="review-observed">
            {entry.rationale.observed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      )}

      <h3>Publishing</h3>
      {clip.notApprovable ? (
        <p className="today-note">{clip.notApprovable}</p>
      ) : !card ? (
        <p className="today-note">Publishing has nothing waiting for revision {now.n}: it was approved or skipped already, or it is still being rendered.</p>
      ) : (
        <>
          {card.cameraOff && <p className="today-note bad">{card.cameraOff}</p>}
          <div className="post-row">
            <span className="today-note">1. The cut: {editorialLabel(card)}</span>
            <button
              className="chip"
              disabled={!!busy}
              onClick={() => void act('editorial', async () => void (await call('/api/publishing/editorial', { sessionId: card.sessionId, editId: card.editId, approved: card.editorial?.state !== 'approved' })))}
            >
              {card.editorial?.state === 'approved' ? 'Take back the approval' : 'Approve the cut'}
            </button>
          </div>
          <p className="today-note">2. Where and when it goes{card.editorial?.state === 'approved' ? '' : ' (after the cut is approved)'}:</p>
          {card.kind !== 'segment' && (
            <label className="field">
              <span>Caption (TikTok, Instagram)</span>
              <input value={words.caption} onChange={(e) => setWords({ ...words, caption: e.target.value })} />
            </label>
          )}
          <label className="field">
            <span>Title (YouTube{card.kind === 'segment' ? '' : ', Facebook'})</span>
            <input value={words.youtubeTitle} maxLength={100} onChange={(e) => setWords({ ...words, youtubeTitle: e.target.value, ...(card.kind === 'segment' ? { caption: e.target.value } : {}) })} />
          </label>
          {card.kind === 'segment' && (
            <label className="field">
              <span>Description (YouTube)</span>
              <textarea value={words.youtubeDescription} rows={3} onChange={(e) => setWords({ ...words, youtubeDescription: e.target.value })} />
            </label>
          )}
          <ul className="saved">
            {card.targets.length === 0 && <li className="muted">Its profile has no destinations. Set them up in Publishing.</li>}
            {card.targets.map((t) => (
              <li key={t.destinationId}>
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={!t.approvable || card.editorial?.state !== 'approved'}
                    checked={chosen.includes(t.destinationId)}
                    onChange={(e) => setChosen(e.target.checked ? [...chosen, t.destinationId] : chosen.filter((x) => x !== t.destinationId))}
                  />
                  {nice(t.platform)} → {t.handle ? `@${t.handle}` : 'account unknown'} ({t.profileName ?? t.profileId})
                </label>
                <span>
                  {t.visibility}
                  {t.intendedAt ? ` · ${t.localTime ?? t.intendedAt} ${t.timezone}` : ' · straight away'}
                  {t.health !== 'connected' ? ` · ${t.health}` : ''}
                  {targetNote(t, profilesOf(card.targets)) ? ` · ${targetNote(t, profilesOf(card.targets))}` : ''}
                </span>
              </li>
            ))}
          </ul>
          {card.issues
            .filter((i) => !(i.kind === 'editorial' && ((i.text === 'No caption yet.' && words.caption.trim()) || (i.text === 'No title yet.' && words.youtubeTitle.trim()))))
            .map((i) => (
              <p key={i.text} className={i.blocking ? 'today-note bad' : 'today-note'}>
                {i.kind === 'editorial' ? 'Editorial' : 'Technical'}: {i.text}
              </p>
            ))}
        </>
      )}
    </section>
  );
}

/** The stretch of recording the source player opens on, with the clip's boundaries (old and new) and the playhead. */
function SourceBar({ clip, bounds, at }: { clip: ClipView; bounds: Span; at: number | null }) {
  const now = currentRevision(clip);
  const from = Math.max(0, Math.min(clip.source?.fromSec ?? now.startSec - 15, bounds.startSec - 5));
  const to = Math.max(clip.source?.toSec ?? now.endSec + 15, bounds.endSec + 5);
  const pct = (sec: number) => `${((sec - from) / Math.max(1, to - from)) * 100}%`;
  return (
    <div className="review-sourcebar" title={`${clock(from)}–${clock(to)}`}>
      {now.kept?.map((k) => <i key={k.startSec} className="kept" style={{ left: pct(k.startSec), width: `calc(${pct(k.endSec)} - ${pct(k.startSec)})` }} />)}
      <i className="was" style={{ left: pct(now.startSec), width: `calc(${pct(now.endSec)} - ${pct(now.startSec)})` }} />
      <i className="new" style={{ left: pct(bounds.startSec), width: `calc(${pct(bounds.endSec)} - ${pct(bounds.startSec)})` }} />
      {at !== null && at >= from && at <= to && <i className="head" style={{ left: pct(at) }} />}
      <span className="from">{clock(from)}</span>
      <span className="to">{clock(to)}</span>
    </div>
  );
}
