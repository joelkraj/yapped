import { useEffect, useRef, useState } from 'react';
import { engineFetch } from '../engine';
import { FirstUse } from '../learning/FirstUse';
import { handToLive } from '../learning/prepared';
import { phoneLayoutNow } from '../Phone';
import { nextStep, type FirstUse as Path } from '../learning/view';
import { NewDecks } from './NewDecks';
import { PairCard } from './PairCard';
import { PricedPress, StreamPlanCard } from './StreamPlanCard';
import { HintsBlock } from '../production/HintsBlock';
import { Pitches } from './Pitches';
import { Interests } from './Interests';
import { DAY_PATH, paidRows, prepareRequest, prepLine, producerHints, readDay, readinessFor, readinessTags, readPrepResult, send, spentLine, stepLines, stockRows, type DayAnswer, type EngineCall, type Hints, type PrepResult, type Reach } from './day';
import { ASSET_WORD, deckSummary, findTodayBatch, localDay, nextRow, planRows, planSummary, PRESET_WORD, PROFILE_MARK, STYLE_WORD, voiceSummary, waitingLines, type BatchAnswer, type BatchReadiness, type BatchStock, type Headquarters, type PlanRow } from './view';
import './today.css';

/**
 * Today, the studio's front page: the day's recording plan from the producer's batch, what is waiting
 * on Joel, and what there is to work with, with the first-use path and preflight folded underneath.
 *
 * Opening it only reads: GET /api/hq (engine/src/hq), the producer's list of kept batches and today's by
 * id (never GET /api/production/batches/today, which makes a batch when there is none), GET /api/day (when
 * the day was prepared, the paid steps, the stock), tonight's stream plan (StreamPlanCard), the pair record
 * and last night's callbacks (PairCard), the new decks waiting on Joel (NewDecks), and the first-use path's
 * GET. One press, "Prepare today", prepares the whole day for free (POST /api/day/prepare with model false:
 * the pair record, free topics, the games, the stream plan). The presses that spend show the engine's
 * estimate first and need a second press. Nothing here starts a recording, posts, connects an account or asks a
 * provider anything on opening. "Record this" hands the deck, preset and brief to the familiar Live screen (the
 * same hand-over the first-use path uses), where PrepPanel shows the brief and checks and Start works
 * as it always has.
 */

type Place = 'live' | 'today' | 'publish' | 'learning';
type Go = (tab: Place) => void;

/** The button beside a waiting line: by the line, else by where it goes. */
const LINK_WORD: Record<string, string> = { review: 'Review them', publish: 'Open Publishing', live: 'Open Live', learning: 'Open Learning' };

const REFRESH_MS = 15_000;

const formatWord = (format: string) => {
  const word = format.replace(/-/g, ' ');
  return word.charAt(0).toUpperCase() + word.slice(1);
};
/** When a session was recorded, from its id (2026-12-03-20-00-00-bbbbbb is UTC). */
const recordedWhen = (id: string) => new Date(`${id.slice(0, 10)}T${id.slice(11, 19).replace(/-/g, ':')}Z`).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const dayTitle = (day: string) => {
  const at = new Date(`${day}T12:00:00`);
  return Number.isNaN(at.getTime()) ? day : at.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
};

/** Hand a challenge to the Live screen: once, for that deck only (learning/prepared.ts). */
function record(go: Go, deckId: string, preset: string, briefId?: string) {
  handToLive({ deckId, preset, ...(briefId ? { briefId } : {}) }, phoneLayoutNow());
  try {
    // The Live screen opens on the deck it last had: this one.
    localStorage.setItem('deckId', deckId);
  } catch {
    // Then the deck has to be picked by hand; the preset still waits for it.
  }
  go('live');
}

const call: EngineCall = (path, init) => engineFetch(path, init);

function useReads() {
  const [hq, setHq] = useState<Headquarters | null>(null);
  const [day, setDay] = useState<Reach<DayAnswer> | null>(null);
  /** Bumped after a prepare press: the stream plan and the pair card read again. */
  const [prepared, setPrepared] = useState(0);
  const [hqProblem, setHqProblem] = useState('');
  const [batch, setBatch] = useState<BatchAnswer | null>(null);
  const [path, setPath] = useState<Path | null>(null);
  const [tick, setTick] = useState(0);
  // Unmounted: answers still on their way are dropped.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  // A read still on its way is not asked again: on a busy computer (rendering) the records can take
  // longer than the refresh, and asking again would only queue more of the same work.
  const asking = useRef({ hq: false, batch: false, path: false, day: false });

  useEffect(() => {
    const once = (key: keyof typeof asking.current, read: () => Promise<void>) => {
      if (asking.current[key]) return;
      asking.current[key] = true;
      void read().finally(() => (asking.current[key] = false));
    };
    once('hq', () =>
      engineFetch('/api/hq')
        .then(async (res) => {
          const body = (await res.json().catch(() => ({}))) as Headquarters & { error?: string };
          if (!res.ok) throw new Error(body.error ?? `The engine answered ${res.status}.`);
          if (!gone.current) {
            setHq(body);
            setHqProblem('');
          }
        })
        .catch((err: unknown) => void (!gone.current && setHqProblem(err instanceof Error ? err.message : String(err)))),
    );
    once('batch', () =>
      findTodayBatch(engineFetch, localDay())
        .then((got) => void (!gone.current && setBatch(got)))
        .catch((err: unknown) => void (!gone.current && setBatch({ kind: 'error', why: err instanceof Error ? err.message : String(err) }))),
    );
    once('day', () =>
      send(call, { path: `${DAY_PATH}?day=${encodeURIComponent(localDay())}`, method: 'GET' }, "The day's prep", readDay).then((got) => void (!gone.current && setDay(got))),
    );
    once('path', () =>
      engineFetch('/api/learning/first-use')
        .then(async (res) => (res.ok ? ((await res.json()) as Path) : null))
        .then((got) => void (!gone.current && got && setPath(got)))
        .catch(() => undefined),
    );
  }, [tick]);

  // Edits move on by themselves, and a session recorded on the Live screen should show as done on return.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), REFRESH_MS);
    const back = () => document.visibilityState === 'visible' && setTick((n) => n + 1);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
  /** Read everything again now (after Joel accepted a new deck, or the day was prepared: the plan and the decks have changed). */
  const refresh = () => {
    setTick((n) => n + 1);
    setPrepared((n) => n + 1);
  };
  /** Joel's one press: the whole day, free (the pair record, free topics, the games, the stream plan). */
  const prepare = async (): Promise<Reach<PrepResult>> => {
    const got = await send(call, prepareRequest(localDay()), 'Preparing the whole day', readPrepResult);
    if (!gone.current) refresh();
    return got;
  };
  return { hq, hqProblem, batch, day, path, prepare, refresh, prepared };
}

/**
 * The header line, always shown: "Prepared 07:02 (by the morning timer)" or "Not prepared: <why>", with the
 * one button that prepares the day, and under it what the press did, step by step.
 */
function PrepHeader({ day, prepare }: { day: Reach<DayAnswer> | null; prepare(): Promise<Reach<PrepResult>> }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Reach<PrepResult> | null>(null);
  const status = done?.kind === 'ok' ? done.value : day?.kind === 'ok' ? day.value.status : null;
  const line = !day && !done ? { text: 'Asking when today was prepared…', tone: 'warn' as const } : day?.kind === 'absent' && !done ? { text: 'Not prepared: this engine cannot prepare the whole day yet.', tone: 'warn' as const } : day?.kind === 'error' && !done ? { text: `Not prepared: ${day.why}`, tone: 'bad' as const } : prepLine(status);
  const steps = done?.kind === 'ok' ? stepLines(done.value) : [];
  const spent = done?.kind === 'ok' ? spentLine(done.value.spent) : '';
  return (
    <section className="panel day-prep">
      <div className="day-prep-top">
        <strong className={line.tone === 'pass' ? 'day-ok' : line.tone === 'bad' ? 'hq-bad' : ''}>{line.text}</strong>
        <button
          type="button"
          className="ghost"
          title="The score, this week's topics from free feeds, four games and tonight's stream plan, by the plain rules: no model, nothing paid."
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void prepare()
              .then(setDone)
              .finally(() => setBusy(false));
          }}
        >
          {busy ? 'Preparing…' : 'Prepare today'}
        </button>
      </div>
      {done && done.kind !== 'ok' && <p className="hq-small hq-bad">{done.why}</p>}
      {steps.length > 0 && (
        <ul className="day-steps">
          {steps.map((s, i) => (
            <li key={i} className={`hq-small ${s.tone === 'bad' ? 'hq-bad' : s.tone === 'warn' ? 'muted' : ''}`}>
              {s.text}
            </li>
          ))}
        </ul>
      )}
      {spent && <p className="hq-small muted">{spent}</p>}
    </section>
  );
}

/** What stands in the way of a game, in one plain line (the technical detail stays in the card's fold). */
function issueLine(ready: ReturnType<typeof readinessFor>, row: PlanRow): string {
  const out: string[] = [];
  if (ready && !ready.brief) out.push('no brief saved');
  if (ready?.pictures === 'missing' || ready?.pictures === 'fixable' || row.needs.some((a) => a.state === 'missing')) out.push('some pictures missing, name cards stand in');
  else if (ready?.pictures === 'fallback') out.push('name cards stand in for some pictures');
  return out.length ? out.join(' · ') : '';
}

const SHORT_PRESET: Record<string, string> = { 'produced-challenge': 'Challenge', 'blind-challenge': 'Blind challenge' };

/** One game of the day: what it is, the hook, your play and Gremlin's, and the button; the rest folded. */
function PlanCard({ row, index, next, go, readiness }: { row: PlanRow; index: number; next: boolean; go: Go; readiness?: BatchReadiness }) {
  const ready = readinessFor(readiness, row.challenge.id);
  const hints = producerHints(row.challenge);
  const c = row.challenge;
  const why = c.why?.[0];
  const issue = issueLine(ready, row);
  const press = () => record(go, c.deckId, c.preset, c.briefId);
  if (row.state === 'recorded')
    return (
      <article className="g-card recorded">
        <div className="g-head">
          <span className="g-num done">✓</span>
          <div className="g-title">
            <strong>{c.title}</strong>
            <span className="g-meta">Recorded {row.sessions.map(recordedWhen).join(', ')} · its edit shows under Waiting on you</span>
          </div>
          {/* A take that went wrong, or was cut off, is played again from the same brief. */}
          <button type="button" className="ghost" onClick={press}>
            Record again
          </button>
        </div>
      </article>
    );
  return (
    <article className={`g-card ${row.state}${next ? ' next' : ''}`}>
      <div className="g-head">
        <span className="g-num">{index + 1}</span>
        <div className="g-title">
          <strong>{c.title}</strong>
          <span className="g-meta">
            <span className="g-chip">{formatWord(c.format)}</span>
            {SHORT_PRESET[c.preset] ?? PRESET_WORD[c.preset] ?? c.preset}
            {STYLE_WORD[c.style] ? ` · ${STYLE_WORD[c.style]}` : ''}
            {c.minutes ? ` · ~${c.minutes} min` : ''}
          </span>
        </div>
        {row.state === 'ready' ? (
          <button type="button" className={next ? 'g-go' : 'ghost'} onClick={press}>
            {next ? 'Record now' : 'Record'}
          </button>
        ) : (
          <span className="hq-tag fail">Held back</span>
        )}
      </div>
      {row.state === 'blocked' && row.why && <p className="g-issue bad">{row.why}</p>}
      {row.state === 'ready' && (
        <>
          {hints.open && hints.hook && <p className="g-hook">“{hints.hook}”</p>}
          {!hints.open && row.hooks.shown.length > 0 && <p className="g-hook">“{row.hooks.shown[0]}”</p>}
          {hints.open && (hints.joelPlay || hints.gremlinPlay) && (
            <div className="g-plays">
              {hints.joelPlay && (
                <div className="g-play you">
                  <span>Your play</span>
                  <p>{hints.joelPlay}</p>
                </div>
              )}
              {hints.gremlinPlay && (
                <div className="g-play gremlin">
                  <span>Gremlin's play</span>
                  <p>{hints.gremlinPlay}</p>
                </div>
              )}
            </div>
          )}
          {!hints.open && hints.hidden && <p className="g-quiet">{hints.hidden}</p>}
        </>
      )}
      {issue && <p className="g-issue">{issue}</p>}
      <details className="g-more">
        <summary>Producer notes, briefing and checks</summary>
        {hints.open && <HintsBlock hints={hints} skip={['Your play', "Gremlin's play", 'Hook, first two seconds']} />}
        {why && (
          <p className="hq-why">
            {why.text} <span className="muted">({why.source})</span>
          </p>
        )}
        {c.briefing?.creator && (
          <>
            <p className="day-hints-label">Your briefing</p>
            <p className="prep-briefing">{c.briefing.creator}</p>
          </>
        )}
        {!hints.open && row.hooks.hidden > 0 && (
          <details className="hq-more">
            <summary>Show {row.hooks.hidden} hook{row.hooks.hidden === 1 ? '' : 's'} (may name items you'll be dealt)</summary>
            <ul>
              {c.hooks.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="hq-assets">
          {ready && readinessTags(ready).map((t, i) => (
            <span key={i} className={`hq-tag ${t.tone}`}>
              {t.text}
            </span>
          ))}
          {row.needs.map((a, i) => (
            <span key={`n${i}`} className={`hq-tag ${a.state === 'missing' ? 'fail' : 'warn'}`} title={ASSET_WORD[a.state]}>
              {a.detail}
            </span>
          ))}
        </div>
      </details>
    </article>
  );
}

/** One stock line per kind; a kind with no unplayed deck in the warning colour, with what to do. */
function StockLines({ stock }: { stock: BatchStock | null | undefined }) {
  const rows = stockRows(stock);
  if (!rows.length) return null;
  return (
    <div className="day-stock">
      <h3>Decks left to play</h3>
      <ul>
        {rows.map((r) => (
          <li key={r.text} className={`hq-small${r.warn ? ' day-warn' : ''}`}>
            {r.text}
            {r.advice ? <span className="muted"> · {r.advice}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Plan({ hq, hqFailed, batch, dayStock, go, refresh }: { hq: Headquarters | null; hqFailed: boolean; batch: BatchAnswer | null; dayStock: BatchStock | null; go: Go; refresh(): void }) {
  // Wait for both answers: a plan shown before the records are read could offer a deck that is gone.
  if (!batch || (!hq && !hqFailed)) return <p className="muted">Asking the producer for today's plan…</p>;
  if (batch.kind !== 'batch' || !batch.batch.challenges.length) {
    const ideas = hq?.ideas ?? [];
    return (
      <>
        <p className={batch.kind === 'error' ? 'hq-bad' : 'muted'}>{batch.kind === 'batch' ? 'The producer prepared nothing for today.' : batch.why}</p>
        {batch.kind === 'none' && batch.canPrepare && <p className="muted hq-small">Prepare today, at the top, makes four games by the plain rules: no model, nothing paid.</p>}
        <details className="hq-more">
        <summary>Decks left, other games to record, and new decks to accept</summary>
        <StockLines stock={(batch.kind === 'batch' ? batch.stock : null) ?? dayStock} />
        {ideas.length > 0 && (
          <>
            <h3>Or record one of these as a produced challenge</h3>
            <div className="hq-list">
              {ideas.map((idea, i) => (
                <div key={idea.deckId} className="hq-line">
                  <div>
                    <strong>{idea.title}</strong>
                    <span className="muted">
                      {formatWord(idea.format)} · {idea.reason}
                    </span>
                  </div>
                  <button type="button" className={i === 0 && !(batch.kind === 'none' && batch.canPrepare) ? '' : 'ghost'} onClick={() => record(go, idea.deckId, 'produced-challenge')}>
                    Record this
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        <NewDecks changed={refresh} />
        </details>
      </>
    );
  }
  const carried = batch.kind === 'batch' && batch.carried;
  const rows = planRows(batch.batch, hq).filter((r) => !carried || r.state !== 'recorded');
  const next = nextRow(rows);
  const unavailable = batch.batch.sources.filter((s) => s.state !== 'used');
  return (
    <>
      {carried && <p className="hq-small">Still up from {dayTitle(batch.batch.day)}: the games you have not recorded yet. Today's list is made at 06:00, with your picks first.</p>}
      <p className="muted hq-summary">
        {planSummary(rows)}
        {hq && batch.batch.day && batch.batch.day !== hq.day ? ` · prepared for ${dayTitle(batch.batch.day)}` : ''}
      </p>
      <div className="hq-cards">
        {rows.map((row, i) => (
          <PlanCard key={row.challenge.id} row={row} index={i} next={row === next} go={go} readiness={batch.readiness} />
        ))}
      </div>
      {!next && rows.every((r) => r.state === 'recorded') && <p className="muted">Everything prepared for today is recorded.</p>}
      <details className="hq-more">
        <summary>Decks left, new decks to accept, and where the plan came from</summary>
        {batch.readiness && batch.readiness.lines.length > 0 && <p className="muted hq-small">{batch.readiness.lines.filter((l) => !/unplayed deck/.test(l)).join(' ')}</p>}
        <StockLines stock={batch.stock ?? dayStock} />
        <NewDecks batchId={batch.batch.id} changed={refresh} />
        {batch.batch.sources.length > 0 && (
          <p className="muted hq-small">
            Researched from {batch.batch.sources.filter((s) => s.state === 'used').map((s) => s.name).join(', ') || 'nothing it could reach'}
            {unavailable.length ? `. Not reached: ${unavailable.map((s) => `${s.name} (${s.state})`).join(', ')}` : ''}.
          </p>
        )}
      </details>
    </>
  );
}

function Kit({ hq, go }: { hq: Headquarters; go: Go }) {
  const decks = deckSummary(hq.decks);
  const voices = voiceSummary(hq.voices);
  const held = hq.decks.filter((d) => d.blocked.length);
  const thin = hq.decks.filter((d) => !d.blocked.length && d.pictures && d.pictures.missing > 0);
  return (
    <div className="hq-kit">
      <section className="panel">
        <h2>To record with</h2>
        <p className="hq-small">{decks.text}</p>
        {held.length > 0 && (
          <p className="hq-small">
            <span className="hq-tag fail">Held back</span> {held.map((d) => d.title).join(', ')}: {[...new Set(held.flatMap((d) => d.blocked.map((b) => b.message)))].join(' ')}
          </p>
        )}
        {thin.length > 0 && (
          <details className="hq-more">
            <summary>Pictures missing in {thin.length} deck{thin.length === 1 ? '' : 's'}</summary>
            <ul>
              {thin.map((d) => (
                <li key={d.id}>
                  {d.title}: {d.pictures!.missing} of {d.pictures!.ready + d.pictures!.missing}
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className={`hq-small ${voices.ok ? '' : 'hq-bad'}`}>{voices.text}</p>
      </section>
      <section className="panel">
        <h2>Publishing profiles</h2>
        {hq.profiles.length === 0 && <p className="muted hq-small">No profile recorded yet.</p>}
        <ul className="hq-profiles">
          {hq.profiles.map((p) => {
            const mark = PROFILE_MARK[p.state] ?? { word: p.state, tone: 'warn' as const };
            return (
              <li key={p.id} title={p.label}>
                <strong>{p.name}</strong> <span className={`hq-tag ${mark.tone}`}>{mark.word}</span>
                {p.destinations.length > 0 && (
                  <span className="muted hq-small">
                    {' '}
                    {p.destinations.map((d) => `${d.platform}${d.trusted ? ' ✓' : ' ?'}`).join(' · ')}
                  </span>
                )}
                {p.autopilotOn && <span className="hq-tag warn">Autopilot on</span>}
              </li>
            );
          })}
        </ul>
        <p className="muted hq-small">As the records say. Only a check in Publishing (read-only, on your tap) can call an account connected.</p>
        <button type="button" className="ghost" onClick={() => go('publish')}>
          Open Publishing
        </button>
      </section>
      <section className="panel">
        <h2>Shows</h2>
        {hq.shows.length === 0 && <p className="muted hq-small">No show planned. Plan one in the Show panel on the Live screen; a new show starts in rehearsal.</p>}
        {hq.shows.map((s) => (
          <div key={s.id} className="hq-show">
            <strong>{s.title}</strong>{' '}
            <span className={`hq-tag ${s.state === 'running' ? 'warn' : ''}`}>{s.state === 'running' ? 'On now' : 'Planned'}</span>
            {s.rehearsal && <span className="hq-tag">Rehearsal</span>}
            <p className="muted hq-small">
              {s.segments.map((g) => g.title).join(' → ') || 'No segments yet'}
              {s.minutes ? ` · about ${s.minutes} min` : ''}
            </p>
          </div>
        ))}
        {hq.shows.length > 0 && (
          <button type="button" className="ghost" onClick={() => go('live')}>
            Open the Live screen
          </button>
        )}
      </section>
    </div>
  );
}

export function Today({ go }: { go: Go }) {
  const { hq, hqProblem, batch, day, path, prepare, refresh, prepared } = useReads();
  const today = localDay();
  const paid = day?.kind === 'ok' ? paidRows(day.value.paid) : [];
  const [setupOpen, setSetupOpen] = useState(false);
  const waiting = hq ? waitingLines(hq) : [];
  const step = path ? nextStep(path.steps) : null;
  const done = path?.steps.filter((s) => s.state === 'done').length ?? 0;

  return (
    <div className="hq">
      <div className="hq-date">
        <h2>{hq ? dayTitle(hq.day) : 'Today'}</h2>
        {step && (
          <button type="button" className="hq-link" onClick={() => setSetupOpen(true)}>
            First use: {done} of {path!.steps.length} done · next: {step.title}
          </button>
        )}
      </div>
      {hqProblem && <p className="notice">{hqProblem}</p>}

      <PrepHeader day={day} prepare={prepare} />

      <section className="panel hq-plan">
        <h2>Today's games</h2>
        <Plan hq={hq} hqFailed={!!hqProblem} batch={batch} dayStock={day?.kind === 'ok' ? day.value.stock : null} go={go} refresh={refresh} />
        <PricedPress what="games" day={today} done={refresh} />
      </section>

      <Pitches onBuilt={refresh} shown={batch?.kind === 'batch' ? batch.batch.challenges.map((c) => c.deckId) : []} onRecord={(deckId) => record(go, deckId, 'produced-challenge')} />

      {hq && waiting.length > 0 && (
        <section className="panel">
          <h2>Waiting on you</h2>
          <div className="hq-list">
            {waiting.map((w) => (
              <div key={w.key} className={`hq-line ${w.tone}`}>
                <div>
                  <strong>{w.text}</strong>
                  {w.detail && <span className="muted">{w.detail}</span>}
                </div>
                {/* The long-show Review tab is named in the line itself; the shell decides which tabs it has. */}
                {w.link && w.link !== 'review' && (
                  <button type="button" className={w.tone === 'go' ? '' : 'ghost'} onClick={() => go(w.link as Place)}>
                    {LINK_WORD[w.key] ?? LINK_WORD[w.link]}
                  </button>
                )}
              </div>
            ))}
          </div>
          {hq.inventory.tooShort > 0 && <p className="muted hq-small">{hq.inventory.tooShort} test recordings too short to cut are left out.</p>}
        </section>
      )}

      <details className="panel hq-rest">
        <summary>More: tonight's stream, you and Gremlin, your interests, kit and costs</summary>
      <section className="panel">
        <h2>Tonight's stream</h2>
        <StreamPlanCard day={today} reload={prepared} go={go} />
      </section>

      <section className="panel">
        <h2>You and Gremlin</h2>
        <PairCard day={today} reload={prepared} />
      </section>

      <Interests />

      <details className="panel day-money">
        <summary>What costs money today{paid.length ? ` · ${paid.length} paid steps` : ''}</summary>
        {!day && <p className="muted hq-small">Reading…</p>}
        {day && day.kind !== 'ok' && <p className={`hq-small ${day.kind === 'absent' ? 'muted' : 'hq-bad'}`}>{day.why}</p>}
        {day?.kind === 'ok' && paid.length === 0 && <p className="muted hq-small">The engine listed no paid steps.</p>}
        {paid.length > 0 && (
          <table className="day-paid">
            <thead>
              <tr>
                <th>Step</th>
                <th>When it runs</th>
                <th>Cost</th>
                <th>Key</th>
                <th>Without it</th>
              </tr>
            </thead>
            <tbody>
              {paid.map((p) => (
                <tr key={p.step}>
                  <td>{p.step}</td>
                  <td>{p.when}</td>
                  <td>{p.cost}</td>
                  <td>{p.key}</td>
                  <td>{p.fallback}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>

      {hq && <Kit hq={hq} go={go} />}
      </details>

      <details className="panel hq-setup" open={setupOpen} onToggle={(e) => setSetupOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Set-up, first use and preflight{path ? ` · ${done} of ${path.steps.length} done` : ''}</summary>
        {/* Mounted only when opened: the path's own reads and the preflight button live inside it. */}
        {setupOpen && <FirstUse go={go} />}
      </details>

      {hq && hq.unreadable.length > 0 && <p className="muted hq-small">Could not read: {hq.unreadable.slice(0, 6).join(', ')}{hq.unreadable.length > 6 ? ` and ${hq.unreadable.length - 6} more` : ''}.</p>}
    </div>
  );
}
