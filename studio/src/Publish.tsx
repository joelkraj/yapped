import { useCallback, useEffect, useState } from 'react';
import type { ApprovalResult, OutboxRow, OutboxView, ProfileView, ReviewCard, StopState } from '@yapped/shared';
import { engineFetch } from './engine';
import { batchFrom, blockingIssues, healthTone, resultLine, rowWhen, splitOutbox, TONE_WORD, whenLabel, type Captions } from './publish-view';

/**
 * Publishing: the profiles and their accounts, the Shorts waiting for review, the outbox, and the two
 * separate ways of stopping (this computer's sending, and what Upload-Post already holds).
 *
 * Opening this tab never sends anything: every read here is read-only. Request details (ids, receipts)
 * stay in the diagnostics drawer, so the everyday view is about accounts and posts, not plumbing.
 */

const nice = (platform: string) => ({ tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' })[platform] ?? platform;
const TONE_COLOR = { good: 'var(--pass)', unknown: '#e9c46a', bad: 'var(--fail)' } as const;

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
  const [words, setWords] = useState<Record<string, Captions>>({});
  const [results, setResults] = useState<ApprovalResult[]>([]);
  const [cancelNote, setCancelNote] = useState<string[]>([]);
  const [drawer, setDrawer] = useState<{ id?: string; body: unknown } | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, r, o] = await Promise.all([call<ProfileView[]>('/api/publishing/profiles'), call<ReviewCard[]>('/api/publishing/review'), call<OutboxView>('/api/publishing/outbox')]);
      setProfiles(p);
      setCards(r);
      setOutbox(o);
      setProblem('');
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

  const batch = batchFrom(cards, chosen, words);
  const approve = () =>
    act('approve', async () => {
      const got = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items: batch });
      setResults(got.results);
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
            {busy === 'approve' ? 'Approving…' : `Approve ${batch.reduce((n, b) => n + b.destinationIds.length, 0)} destination(s)`}
          </button>
        </div>
        {cards.length === 0 && <p className="muted">Nothing waiting.</p>}
        <div className="entries">
          {cards.map((card) => {
            const w = words[card.key] ?? card.captions;
            const setW = (patch: Partial<Captions>) => setWords((all) => ({ ...all, [card.key]: { ...w, ...patch } }));
            const mine = chosen[card.key] ?? [];
            const blockers = blockingIssues(card, w);
            return (
              <div className="entry" key={card.key}>
                <header>
                  <span className="who">{card.title}</span>
                  <span className="muted">
                    {card.profileId ?? 'no profile'} · {card.kind} · rendered {card.rendered.layout}, {(card.rendered.bytes / 1e6).toFixed(1)} MB, {new Date(card.rendered.madeAt).toLocaleString()}
                  </span>
                </header>
                {card.rendered.url && <video src={card.rendered.url} controls preload="none" style={{ width: 160, borderRadius: 8 }} />}
                <label className="field">
                  <span>Caption (TikTok, Instagram)</span>
                  <input value={w.caption} onChange={(e) => setW({ caption: e.target.value })} />
                </label>
                <label className="field">
                  <span>Title (YouTube, Facebook)</span>
                  <input value={w.youtubeTitle} maxLength={100} onChange={(e) => setW({ youtubeTitle: e.target.value })} />
                </label>
                <ul className="saved">
                  {card.targets.map((t) => (
                    <li key={t.destinationId}>
                      <label className="check">
                        <input
                          type="checkbox"
                          disabled={!t.approvable}
                          checked={mine.includes(t.destinationId)}
                          onChange={(e) => setChosen((all) => ({ ...all, [card.key]: e.target.checked ? [...mine, t.destinationId] : mine.filter((x) => x !== t.destinationId) }))}
                        />
                        {nice(t.platform)} → {t.handle ? `@${t.handle}` : 'account unknown'} on {t.uploadPostProfile ?? 'nothing'}
                      </label>
                      <span>
                        {t.visibility} · {whenLabel(t)}
                        {t.existing ? ` · already ${t.existing}` : ''}
                        {t.health !== 'connected' ? ` · ${t.health}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
                {[...blockers, ...card.issues.filter((i) => !(i.blocking && !i.destinationId)).map((i) => `${i.kind === 'editorial' ? 'Editorial' : 'Technical'}: ${i.text}`)].map((text) => (
                  <p key={text} className={blockers.includes(text) ? 'today-note bad' : 'today-note'}>
                    {text}
                  </p>
                ))}
              </div>
            );
          })}
        </div>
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
          <Rows title={`Still on this computer (${parts.local.length})`} rows={parts.local} retry={retry} open={openDrawer} />
          <Rows title={`Handed to Upload-Post (${parts.provider.length})`} rows={parts.provider} retry={retry} open={openDrawer} />
          <Rows title={`Sent, no answer yet (${parts.unknown.length})`} rows={parts.unknown} retry={retry} open={openDrawer} />
          <Rows title={`Finished (${parts.done.length})`} rows={parts.done.slice(0, 30)} retry={retry} open={openDrawer} />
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

function Rows({ title, rows, retry, open }: { title: string; rows: OutboxRow[]; retry(id: string): void; open(id: string): void }) {
  if (!rows.length) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul className="saved">
        {rows.map((r) => (
          <li key={r.id}>
            <strong>
              {r.title} · {r.profileId} · {nice(r.platform)} {r.handle ? `@${r.handle}` : ''}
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
