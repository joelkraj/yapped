import { useCallback, useEffect, useState } from 'react';
import type { ApprovalResult, OutboxRow, OutboxView, ProfileView, ReviewCard, StopState } from '@yapped/shared';
import { engineFetch } from './engine';
import { batchFrom, blockingIssues, destinationWords, editorialLabel, healthTone, inSection, resultLine, reviewCounts, rowWhen, SECTIONS, keptTypedWords, readTypedWords, splitOutbox, targetNote, TONE_WORD, TYPED_WORDS_KEY, typedOn, whenLabel, withCredits, wordsFor, type Captions, type TypedWords } from './publish-view';

/**
 * Publishing: the profiles and their accounts, the cuts waiting for review (Shorts, hand-cut edits, full
 * episodes and segment videos, each in a section of its own), the outbox, and the two separate ways of
 * stopping (this computer's sending, and what Upload-Post already holds).
 *
 * A cut goes out in two separate steps: "Approve the cut" (editorial approval: it is good, nothing is sent)
 * and then choosing destinations and approving them (publication authorization: only this sends).
 *
 * Opening this tab never sends anything: every read here is read-only. Request details (ids, receipts)
 * stay in the diagnostics drawer, so the everyday view is about accounts and posts, not plumbing.
 */

const nice = (platform: string) => ({ tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' })[platform] ?? platform;
const TONE_COLOR = { good: 'var(--pass)', unknown: '#e9c46a', bad: 'var(--fail)' } as const;

/** What /api/publishing/autopilot-kinds answers: the keeper's state and each profile's autopilot. */
interface AutopilotInfo {
  keeper: { state: string; line: string };
  profiles: { id: string; on: boolean; perDay: number; kinds: string[] }[];
}

/** The kinds autopilot may post, in the words the settings show. Full episodes always wait for Joel. */
const AUTO_KINDS = [
  { kind: 'whole-game', label: 'whole games (and their parts)' },
  { kind: 'moment', label: 'great moments' },
] as const;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await engineFetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `The engine said ${res.status}.`);
  return data;
}

export function Publish() {
  const [profiles, setProfiles] = useState<ProfileView[] | null>(null);
  const [cards, setCards] = useState<ReviewCard[]>([]);
  const [outbox, setOutbox] = useState<OutboxView | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  // Typed words stay on this device through a reload and a tab change, until a send makes the engine's newer (see wordsFor).
  const [words, setWords] = useState<Record<string, TypedWords>>(() => readTypedWords(sessionStorage.getItem(TYPED_WORDS_KEY)));
  useEffect(() => {
    try {
      sessionStorage.setItem(TYPED_WORDS_KEY, JSON.stringify(words));
    } catch {
      // A full or blocked storage only means a reload forgets them.
    }
  }, [words]);
  const [results, setResults] = useState<ApprovalResult[]>([]);
  const [cancelNote, setCancelNote] = useState<string[]>([]);
  const [drawer, setDrawer] = useState<{ id?: string; body: unknown } | null>(null);
  const [auto, setAuto] = useState<AutopilotInfo | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, r, o] = await Promise.all([call<ProfileView[]>('/api/publishing/profiles'), call<ReviewCard[]>('/api/publishing/review'), call<OutboxView>('/api/publishing/outbox')]);
      setProfiles(p);
      setCards(r);
      setWords((typed) => keptTypedWords(typed, r));
      setOutbox(o);
      setProblem('');
      // An engine from before the keeper answers 404 here: the rest of the tab still works.
      setAuto(await call<AutopilotInfo>('/api/publishing/autopilot-kinds').catch(() => null));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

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

  const batch = batchFrom(cards, chosen, Object.fromEntries(cards.map((card) => [card.key, wordsFor(card, words)])));
  const counts = reviewCounts(cards);
  const approve = () =>
    act('approve', async () => {
      const got = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items: batch });
      setResults(got.results);
      // The ticks go (each sent destination now shows its state); the caption and title stay for a retry.
      setChosen({});
    });
  const setPaused = (paused: boolean) => act('dispatch', async () => void (await call<StopState>('/api/publishing/dispatch', { paused })));
  const cancelRemote = () => {
    // Only schedules can be cancelled. A job Upload-Post is already working on still posts, and is said so.
    const n = outbox?.stop.cancellable ?? 0;
    const busyThere = (outbox?.stop.remote ?? 0) - n;
    const rest = busyThere > 0 ? ` ${busyThere} more ${busyThere === 1 ? 'is' : 'are'} already being posted or waiting on an earlier cancel, and cannot be cancelled from here.` : '';
    if (!window.confirm(`Ask Upload-Post to cancel the ${n} scheduled post${n === 1 ? '' : 's'} it holds? Each is only cancelled if Upload-Post says so.${rest}`)) return;
    void act('cancel', async () => {
      const got = await call<{ reports: { key: string; platform: string; ok: boolean; detail: string }[] }>('/api/publishing/cancel-remote', { confirm: true });
      setCancelNote(got.reports.map((r) => `${r.key} ${nice(r.platform)}: ${r.detail}`));
    });
  };
  const discover = () => act('discover', async () => void (await call('/api/publishing/discover', { record: true })));
  const keyFixed = () => act('key', async () => void (await call('/api/publishing/key-fixed', {})));
  const retry = (id: string) => act('retry', async () => void (await call('/api/publishing/retry', { id })));
  const takeBack = (id: string) => {
    if (!window.confirm('Take back this one post? Only this account\'s post is cancelled; the same video on other accounts is left alone.')) return;
    void act('cancel-one', async () => void (await call('/api/publishing/cancel', { id })));
  };
  const setEditorial = (card: ReviewCard, approved: boolean) => act(`editorial-${card.key}`, async () => void (await call('/api/publishing/editorial', { sessionId: card.sessionId, editId: card.editId, approved })));
  const saveLongTimes = (profileId: string, text: string) =>
    act('long-times', async () => void (await call('/api/publishing/long-times', { profileId, longTimes: text.split(/[,\s]+/).filter(Boolean) })));
  const saveKinds = (profileId: string, kinds: string[]) => act('kinds', async () => void (await call('/api/publishing/autopilot-kinds', { profileId, kinds })));
  const openDrawer = async (id?: string) => {
    try {
      setDrawer({ ...(id ? { id } : {}), body: await call(`/api/publishing/diagnostics${id ? `?id=${encodeURIComponent(id)}` : ''}`) });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  if (!profiles) return <div className="lab">{problem ? <p className="notice">{problem}</p> : <p className="muted">Loading…</p>}</div>;
  const parts = outbox ? splitOutbox(outbox.rows) : null;

  return (
    <div className="lab today">
      {problem && <p className="notice">{problem}</p>}

      <section className="panel">
        <div className="board-top">
          <h2>Profiles</h2>
          <button className="pill" disabled={!!busy} onClick={() => void discover()} title="Reads which accounts Upload-Post has connected. Changes nothing there.">
            {busy === 'discover' ? 'Checking…' : 'Check accounts with Upload-Post'}
          </button>
        </div>
        <div className="entries">
          {profiles.map((p) => (
            <div className="entry" key={p.id}>
              <header>
                <span className="who">{p.name}</span>
                <span className="muted">
                  {p.timezone} · {p.approval} approval · autopilot {p.autopilotOn ? 'on' : 'off'} · {p.visibility}
                </span>
              </header>
              <p className="today-note">{p.standingLabel}</p>
              <LongTimes profile={p} busy={!!busy} save={saveLongTimes} />
              <AutoKinds kinds={auto?.profiles.find((a) => a.id === p.id)?.kinds} busy={!!busy} save={(kinds) => saveKinds(p.id, kinds)} />
              <ul className="saved">
                {p.destinations.length === 0 && <li className="muted">No destinations.</li>}
                {p.destinations.map((d) => {
                  const tone = healthTone(d);
                  return (
                    <li key={d.id}>
                      <strong>
                        {nice(d.platform)} {d.handle ? `@${d.handle}` : ''}
                      </strong>
                      <span>
                        <b style={{ color: TONE_COLOR[tone] }}>{TONE_WORD[tone]}</b> · {d.uploadPostProfile ?? 'no Upload-Post profile'} · {d.healthLabel}
                        {d.replaced ? ` · account replaced ${d.replaced.at}` : ''}
                        {d.sameAccountAs?.length ? ` · the same account as ${d.sameAccountAs.map((id) => destinationWords(id, profiles)).join(', ')}: a video goes to it once` : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="board-top">
          <h2>Waiting for review ({cards.length})</h2>
          <button className="pill on" disabled={!!busy || batch.length === 0} onClick={() => void approve()}>
            {busy === 'approve' ? 'Sending…' : `Send to ${batch.reduce((n, b) => n + b.destinationIds.length, 0)} destination(s)`}
          </button>
        </div>
        <p className="today-note">
          {counts.editorial} cut{counts.editorial === 1 ? '' : 's'} to approve, {counts.authorize} approved and waiting for destinations. Approving a cut sends nothing; only "Send" does, to the destinations you tick.
        </p>
        {cards.length === 0 && <p className="muted">Nothing waiting.</p>}
        {SECTIONS.map((section) => {
          const mine = inSection(cards, section.id);
          if (!mine.length) return null;
          return (
            <div key={section.id}>
              <h3>
                {section.title} ({mine.length})
              </h3>
              <div className="entries">
                {mine.map((card) => (
                  <ReviewEntry
                    key={card.key}
                    card={card}
                    busy={!!busy}
                    words={wordsFor(card, words)}
                    setWords={(w) => setWords((all) => ({ ...all, [card.key]: typedOn(w, card.captions) }))}
                    chosen={chosen[card.key] ?? []}
                    setChosen={(ids) => setChosen((all) => ({ ...all, [card.key]: ids }))}
                    setEditorial={(approved) => void setEditorial(card, approved)}
                  />
                ))}
              </div>
            </div>
          );
        })}
        {results.length > 0 && (
          <ul className="saved">
            {results.map((r) => (
              <li key={`${r.key}|${r.destinationId}`} className={r.ok ? 'pass' : 'fail'}>
                <strong>{r.ok ? 'sent' : 'not sent'}</strong>
                <span>{resultLine(r)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {outbox && parts && (
        <section className="panel">
          <div className="board-top">
            <h2>Outbox</h2>
            <button className="pill" onClick={() => void openDrawer()}>
              Diagnostics
            </button>
          </div>
          <p className={outbox.stop.everythingStopped ? 'today-note' : outbox.stop.paused ? 'today-note bad' : 'today-note'}>{outbox.stop.label}</p>
          {auto && <p className={auto.keeper.state === 'refused' ? 'today-note bad' : 'today-note'}>{auto.keeper.line}</p>}
          {outbox.summary.authBlocked && (
            <div className="post-row">
              <p className="today-note bad">Upload-Post refused the API key: {outbox.summary.authBlocked.detail}</p>
              <button className="pill" disabled={!!busy} onClick={() => void keyFixed()} title="After fixing UPLOAD_POST_API_KEY in .env. One request checks it; a second refusal stops sending again.">
                {busy === 'key' ? 'Trying…' : 'Key fixed: let sending go again'}
              </button>
            </div>
          )}
          {outbox.summary.notBefore && <p className="today-note">Upload-Post asked to wait until {new Date(outbox.summary.notBefore).toLocaleTimeString()}.</p>}
          <div className="post-row">
            <button className="pill" disabled={!!busy} onClick={() => void setPaused(!outbox.stop.paused)}>
              {outbox.stop.paused ? 'Resume sending from this computer' : 'Stop sending from this computer'}
            </button>
            <button className="pill" disabled={!!busy || outbox.stop.cancellable === 0} onClick={cancelRemote}>
              {busy === 'cancel' ? 'Cancelling…' : `Cancel what Upload-Post holds (${outbox.stop.cancellable})`}
            </button>
          </div>
          {cancelNote.length > 0 && (
            <ul className="saved">
              {cancelNote.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <Rows title={`Still on this computer (${parts.local.length})`} rows={parts.local} retry={retry} open={openDrawer} takeBack={takeBack} />
          <Rows title={`Handed to Upload-Post (${parts.provider.length})`} rows={parts.provider} retry={retry} open={openDrawer} takeBack={takeBack} />
          <Rows title={`Sent, no answer yet (${parts.unknown.length})`} rows={parts.unknown} retry={retry} open={openDrawer} takeBack={takeBack} />
          <Rows title={`Finished (${parts.done.length})`} rows={parts.done.slice(0, 30)} retry={retry} open={openDrawer} takeBack={takeBack} />
        </section>
      )}

      {drawer && (
        <div className="sheet-back" style={{ position: 'fixed' }} onClick={() => setDrawer(null)}>
          <div className="sheet today" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <h2>Diagnostics{drawer.id ? `: ${drawer.id}` : ''}</h2>
            <p className="today-note">Request ids, keys and the provider's receipts, with anything secret left out.</p>
            <pre style={{ maxHeight: '60vh', overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(drawer.body, null, 2)}</pre>
            <button className="pill" onClick={() => setDrawer(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const RETRYABLE = ['auth', 'refused', 'unconfigured', 'disconnected'];

const TAKE_BACK = ['ready', 'draft', 'remotely-scheduled', 'blocked'];

function Rows({ title, rows, retry, open, takeBack }: { title: string; rows: OutboxRow[]; retry(id: string): void; open(id: string): void; takeBack(id: string): void }) {
  if (!rows.length) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul className="saved">
        {rows.map((r) => (
          <li key={r.id}>
            <strong>
              {r.title} · {r.profileId} · {nice(r.platform)} {r.handle ? `@${r.handle}` : ''} {r.uploadPostProfile ? `(${r.uploadPostProfile})` : ''}
            </strong>
            <span>
              {r.state}
              {r.test ? ' (private test)' : ''}
              {r.auto ? ' (autopilot)' : ''} · {rowWhen(r)}
              {r.hold ? ` · held: ${r.hold.detail} ${r.hold.action}` : r.detail ? ` · ${r.detail}` : ''}
              {r.url ? ' · ' : ''}
              {r.url && (
                <a href={r.url} target="_blank" rel="noreferrer">
                  link
                </a>
              )}{' '}
              {(r.state === 'failed' || (r.hold && RETRYABLE.includes(r.hold.reason))) && (
                <button className="pill" onClick={() => retry(r.id)}>
                  Try again
                </button>
              )}{' '}
              {TAKE_BACK.includes(r.state) && (
                <button className="pill" onClick={() => takeBack(r.id)} title="Cancels this destination's post only.">
                  Take back
                </button>
              )}{' '}
              <button className="pill" onClick={() => open(r.id)}>
                Details
              </button>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const LONG = new Set(['episode', 'segment']);

/** One cut waiting for review: its editorial step, then where and when it goes. */
function ReviewEntry(props: { card: ReviewCard; busy: boolean; words: Captions; setWords(w: Captions): void; chosen: string[]; setChosen(ids: string[]): void; setEditorial(approved: boolean): void }) {
  const { card, words: w, chosen } = props;
  const setW = (patch: Partial<Captions>) => props.setWords({ ...w, ...patch });
  const blockers = blockingIssues(card, w);
  const approved = card.editorial?.state === 'approved';
  const long = LONG.has(card.kind);
  // Credit lines owed for CC BY / BY-SA deck pictures this cut shows, and those its description lacks.
  const credits = card.credits ?? [];
  const owed = credits.filter((line) => !w.youtubeDescription.includes(line));
  const own = card.targets.filter((t) => !t.other);
  const others = card.targets.filter((t) => t.other);
  const known = card.targets.map((t) => ({ id: t.profileId, name: t.profileName ?? t.profileId }));
  const box = (t: ReviewCard['targets'][number]) => (
    <li key={t.destinationId}>
      <label className="check">
        <input
          type="checkbox"
          disabled={!t.approvable || !approved}
          checked={chosen.includes(t.destinationId)}
          onChange={(e) => props.setChosen(e.target.checked ? [...chosen, t.destinationId] : chosen.filter((x) => x !== t.destinationId))}
        />
        {nice(t.platform)} → {t.handle ? `@${t.handle}` : 'account unknown'} on {t.uploadPostProfile ?? 'nothing'}
      </label>
      <span>
        {t.visibility} · {whenLabel(t)}
        {t.health !== 'connected' ? ` · ${t.health}` : ''}
        {targetNote(t, known) ? ` · ${targetNote(t, known)}` : ''}
      </span>
    </li>
  );
  return (
    <div className="entry">
      <header>
        <span className="who">{card.title}</span>
        <span className="muted">
          {card.profileId ?? 'no profile'} · {card.kind} · rendered {card.rendered.layout}, {(card.rendered.bytes / 1e6).toFixed(1)} MB, {new Date(card.rendered.madeAt).toLocaleString()}
        </span>
      </header>
      {card.cameraOff && <p className="today-note bad">{card.cameraOff}</p>}
      {card.rendered.url ? <video src={card.rendered.url} controls preload="none" style={{ width: long ? 320 : 160, borderRadius: 8 }} /> : <p className="muted">Watch it in the Review tab.</p>}
      <div className="post-row">
        <span className="today-note">1. The cut: {editorialLabel(card)}</span>
        <button className="pill" disabled={props.busy} onClick={() => props.setEditorial(!approved)}>
          {approved ? 'Take back the approval' : 'Approve the cut'}
        </button>
      </div>
      <p className="today-note">2. Where and when it goes{approved ? '' : ' (after the cut is approved)'}:</p>
      {!long && (
        <label className="field">
          <span>Caption (TikTok, Instagram)</span>
          <input value={w.caption} onChange={(e) => setW({ caption: e.target.value })} />
        </label>
      )}
      <label className="field">
        <span>Title (YouTube{long ? '' : ', Facebook'})</span>
        <input value={w.youtubeTitle} maxLength={100} onChange={(e) => setW({ youtubeTitle: e.target.value, ...(long ? { caption: e.target.value } : {}) })} />
      </label>
      {(long || credits.length > 0) && (
        <label className="field">
          <span>Description (YouTube{credits.length > 0 ? ', with the picture credits' : ''})</span>
          <textarea value={w.youtubeDescription} rows={3} onChange={(e) => setW({ youtubeDescription: e.target.value })} />
        </label>
      )}
      {owed.length > 0 && (
        <div className="post-row">
          <span className="today-note bad">It shows {owed.length === 1 ? 'a picture' : `${owed.length} pictures`} under CC BY / BY-SA whose credit is not in the description.</span>
          <button className="pill" onClick={() => setW({ youtubeDescription: withCredits(w.youtubeDescription, owed) })}>
            Add the credits
          </button>
        </div>
      )}
      <ul className="saved">{own.map(box)}</ul>
      {others.length > 0 && (
        <details>
          <summary className="muted">Also send to another profile&apos;s account ({others.filter((t) => t.approvable).length} possible)</summary>
          <ul className="saved">{others.map(box)}</ul>
        </details>
      )}
      {[...blockers, ...card.issues.filter((i) => !(i.blocking && !i.destinationId) && i.text !== card.cameraOff && !(i.text.startsWith('The description does not credit') && owed.length === 0)).map((i) => `${i.kind === 'editorial' ? 'Editorial' : 'Technical'}: ${i.text}`)].map((text) => (
        <p key={text} className={blockers.includes(text) ? 'today-note bad' : 'today-note'}>
          {text}
        </p>
      ))}
    </div>
  );
}

/** Which kinds of Short this profile's autopilot may post. Shown whether autopilot is on or off; ticking never switches it on. */
function AutoKinds({ kinds, busy, save }: { kinds: string[] | undefined; busy: boolean; save(kinds: string[]): void }) {
  if (!kinds) return null;
  return (
    <div className="post-row">
      <span className="today-note">Autopilot may post:</span>
      {AUTO_KINDS.map(({ kind, label }) => (
        <label className="check" key={kind}>
          <input type="checkbox" disabled={busy} checked={kinds.includes(kind)} onChange={(e) => save(e.target.checked ? [...kinds, kind] : kinds.filter((k) => k !== kind))} />
          {label}
        </label>
      ))}
      <span className="muted">Never anything below the bar, never a full episode.</span>
    </div>
  );
}

/** A profile's own times for long videos (episodes, segment videos), kept apart from its Shorts times. */
function LongTimes({ profile, busy, save }: { profile: ProfileView; busy: boolean; save(profileId: string, text: string): void }) {
  const [text, setText] = useState('');
  return (
    <div className="post-row">
      <label className="field">
        <span>Long-video times ({profile.timezone})</span>
        <input placeholder={(profile.longTimes ?? []).join(', ') || 'none: straight away'} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button className="pill" disabled={busy || !text.trim()} onClick={() => save(profile.id, text)}>
        Save
      </button>
    </div>
  );
}
