import { useEffect, useState } from 'react';
import type { PreflightReport } from '@yapped/shared';
import { engineFetch } from '../engine';
import { seeDevices } from '../production/devices';
import { handToLive } from './prepared';
import { phoneLayoutNow } from '../Phone';
import { devicesOk, nextStep, personaFor, reviewVideos, STEP_MARK, STEP_WORD, type FirstUse as Path } from './view';

/**
 * The first-use path (the brief's section 16), worked out by the engine from the records
 * (GET /api/learning/first-use): confirm the mappings and devices, record one directed challenge,
 * review its complete cut and best moment, rehearse a show privately, then choose the publishing policy.
 *
 * Every step is either shown as done from the records or links to where it is done. Nothing here
 * enables a policy, connects an account or starts a stream. The challenge card hands the deck and the
 * produced-challenge preset to the familiar recording screen, where PrepPanel shows the brief, the
 * checks and preflight again and Start works as it always has.
 */

type Tab = 'publish' | 'live' | 'today' | 'learning';
type BriefRow = { id: string; createdAt: string; deckId: string; title: string; preset: string; committed: boolean; blocked: number };
type BriefShown = { id: string; title: string; madeBy: string; briefing: { creator: string }; order: { committedAt?: number | string }; promise?: string };

const STATE_CLASS = { done: 'pass', todo: 'warn', waiting: '', yours: 'warn' } as const;
const ITEM_CLASS = { ok: 'pass', missing: 'fail', unknown: 'warn' } as const;
const ITEM_MARK = { ok: '✓', missing: '✗', unknown: '?' } as const;

const saved = (key: string, fallback = '') => {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
};

/** The last device check on this browser: the camera and mic are this browser's, so the result is kept here. */
const DEVICES_KEY = 'firstUseDevices';
const devicesQuery = () => {
  try {
    const got = JSON.parse(localStorage.getItem(DEVICES_KEY) ?? 'null') as { ok?: unknown; at?: unknown } | null;
    if (!got || typeof got.ok !== 'boolean' || typeof got.at !== 'string') return '';
    return `?devices=${got.ok ? 'ok' : 'fail'}&devicesAt=${encodeURIComponent(got.at)}`;
  } catch {
    return '';
  }
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await engineFetch(path, init ? { ...init, headers: { 'content-type': 'application/json', ...init.headers } } : undefined);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `The engine answered ${res.status}.`);
  return body;
}

export function FirstUse({ go, compact, recordOnPhone }: { go?: (tab: Tab) => void; compact?: boolean; recordOnPhone?: (deckId: string, briefId?: string) => void }) {
  const [path, setPath] = useState<Path | null>(null);
  const [problem, setProblem] = useState('');
  const [brief, setBrief] = useState<BriefShown | null>(null);
  const [briefNote, setBriefNote] = useState('');
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [busy, setBusy] = useState('');
  const [videos, setVideos] = useState<ReturnType<typeof reviewVideos>>({ complete: null, best: null });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    void call<Path>(`/api/learning/first-use${devicesQuery()}`).then(
      (got) => {
        setPath(got);
        setProblem('');
      },
      (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)),
    );
  }, [reload]);

  const deck = path?.challenge.deck ?? null;
  // The newest produced-challenge brief for the chosen deck, as the creator may see it.
  useEffect(() => {
    setBrief(null);
    setBriefNote('');
    if (!deck || compact) return;
    void call<BriefRow[]>('/api/production/briefs')
      .then(async (all) => {
        const mine = all.filter((b) => b.deckId === deck.id && b.preset === 'produced-challenge').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        if (!mine[0]) return setBriefNote('No brief written for it yet. The Live screen makes one (Make a brief), or the session makes one from the deck when it starts.');
        setBrief(await call<BriefShown>(`/api/production/briefs/${encodeURIComponent(mine[0].id)}`));
      })
      .catch((err: unknown) => setBriefNote(`The brief could not be read: ${err instanceof Error ? err.message : String(err)}`));
  }, [deck?.id, compact]);

  // The complete cut and the best moment, as rendered files.
  useEffect(() => {
    if (!path?.review || compact) return;
    void call<{ sessionId: string; id: string; kind: string; url: string; title?: string }[]>('/api/shorts').then(
      (list) => setVideos(reviewVideos(path.review, list)),
      () => undefined,
    );
  }, [path?.review?.sessionId, compact]);

  if (!path) return problem ? <p className="notice">{problem}</p> : <p className="muted">Working out the first-use path…</p>;

  // Also run from step 1 with no deck: the game checks then say none is chosen, the devices are still opened.
  const runPreflight = async () => {
    setBusy('preflight');
    try {
      // The camera and mic chosen on the Live screen, opened for a moment: the browser's own names come back.
      const cameraId = saved('cameraId');
      const micId = saved('micId');
      const seen = await seeDevices(navigator.mediaDevices, cameraId ? { deviceId: { ideal: cameraId } } : {}, micId ? { deviceId: { ideal: micId } } : {});
      const channel = saved('channelId', 'main');
      // The show's own cohost, as the Live screen sends it: without one the layout cannot be checked.
      const persona = personaFor(path?.channels, channel);
      const got = await call<PreflightReport>('/api/production/preflight', {
        method: 'POST',
        body: JSON.stringify({ ...(deck ? { deckId: deck.id } : {}), profileId: channel, ...(persona ? { persona } : {}), ...(brief ? { briefId: brief.id } : { preset: 'produced-challenge' }), model: saved('liveModelV2', 'gemini'), devices: seen }),
      });
      setReport(got);
      try {
        localStorage.setItem(DEVICES_KEY, JSON.stringify({ ok: devicesOk(got.items), at: new Date().toISOString() }));
      } catch {
        // Then step 1 keeps asking; the report above still shows what was opened.
      }
      setReload((n) => n + 1);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const record = () => {
    if (!deck) return;
    if (recordOnPhone) return recordOnPhone(deck.id, brief?.id);
    handToLive({ deckId: deck.id, preset: 'produced-challenge', ...(brief ? { briefId: brief.id } : {}) }, phoneLayoutNow());
    try {
      // The Live screen opens on the deck it last had: this one.
      localStorage.setItem('deckId', deck.id);
    } catch {
      // Then the deck has to be picked by hand; the preset still waits for it.
    }
    go?.('live');
  };

  const now = nextStep(path.steps);

  return (
    <div className={compact ? 'first-use compact' : 'first-use'}>
      {problem && <p className="notice">{problem}</p>}
      {path.unreadable.length > 0 && !compact && <p className="notice">Could not read: {path.unreadable.join(', ')}.</p>}
      {path.steps.map((step) => (
        <section key={step.id} className={compact ? 'today-channel' : 'panel'}>
          <div className="board-top" style={{ marginBottom: 4 }}>
            <h2 className={STATE_CLASS[step.state]} style={{ margin: 0 }}>
              {STEP_MARK[step.state]} {step.n}. {step.title}
            </h2>
            <span className="muted">
              {STEP_WORD[step.state]}
              {now?.id === step.id ? ' · next' : ''}
            </span>
          </div>
          <p className={compact ? 'today-note' : 'muted'}>{step.summary}</p>

          {!compact && step.items.length > 0 && (
            <ul className="prep-preflight">
              {step.items.map((item, i) => (
                <li key={`${item.label}-${i}`} className={ITEM_CLASS[item.state]}>
                  <strong>
                    {ITEM_MARK[item.state]} {item.label}
                  </strong>{' '}
                  <span>{item.detail}</span>
                  {item.fix && <em> {item.fix}</em>}
                </li>
              ))}
            </ul>
          )}

          {step.id === 'mappings' && !compact && step.items.some((i) => i.label === 'Camera and microphone' && i.state !== 'ok') && (
            <>
              {report && !(deck && path.steps.find((s) => s.id === 'challenge')?.state !== 'done') && (
                <ul className="prep-preflight">
                  {report.items
                    .filter((item) => item.id === 'camera' || item.id === 'mic')
                    .map((item) => (
                      <li key={item.id} className={item.state === 'ok' ? 'pass' : item.state === 'fail' ? 'fail' : 'warn'}>
                        <strong>{item.label}</strong> <span>{item.detail}</span>
                        {item.fix && <em> {item.fix}</em>}
                      </li>
                    ))}
                </ul>
              )}
              <div className="row">
                <button type="button" className="ghost" onClick={() => void runPreflight()} disabled={!!busy}>
                  {busy === 'preflight' ? 'Checking…' : 'Check camera and mic'}
                </button>
              </div>
            </>
          )}

          {step.id === 'challenge' && deck && step.state !== 'done' && (
            <div className={compact ? '' : 'entry'} style={compact ? {} : { marginTop: 8 }}>
              <strong>{deck.title}</strong> <span className="muted">· {deck.format} · produced challenge · {deck.reason}</span>
              {!compact && (
                <>
                  <p className="muted">The producer plans the premise and commits the order before you start. You get an outline, never an item; the cohost plays blind.</p>
                  {brief ? (
                    <div className="prep-brief">
                      <h3>Brief: {brief.title}</h3>
                      <p className="muted">
                        Written by {brief.madeBy === 'plain' ? 'the plain rules on this computer' : brief.madeBy}. {brief.order.committedAt ? 'Order committed.' : 'Order not committed yet: the Live screen asks for it before Start.'}
                      </p>
                      <p className="prep-briefing">{brief.briefing.creator || 'Nothing beyond the rules.'}</p>
                    </div>
                  ) : (
                    briefNote && <p className="muted">{briefNote}</p>
                  )}
                  {report && (
                    <ul className="prep-preflight">
                      {report.items.map((item) => (
                        <li key={item.id} className={item.state === 'ok' ? 'pass' : item.state === 'fail' ? 'fail' : 'warn'}>
                          <strong>{item.label}</strong> <span>{item.detail}</span>
                          {item.fix && <em> {item.fix}</em>}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <div className="row">
                {!compact && (
                  <button type="button" className="ghost" onClick={() => void runPreflight()} disabled={!!busy}>
                    {busy === 'preflight' ? 'Checking…' : 'Run preflight'}
                  </button>
                )}
                <button type="button" onClick={record}>
                  {recordOnPhone ? 'Set it up for the next take' : 'Record it on the Live screen'}
                </button>
              </div>
            </div>
          )}

          {step.id === 'review' && path.review && !compact && (videos.complete || videos.best) && (
            <div className="setup-grid" style={{ marginTop: 8 }}>
              {videos.complete && (
                <figure style={{ margin: 0 }}>
                  <video src={videos.complete.url} controls preload="metadata" style={{ width: '100%', borderRadius: 10 }} />
                  <figcaption className="muted">Complete cut{videos.complete.title ? `: ${videos.complete.title}` : ''}</figcaption>
                </figure>
              )}
              {videos.best && (
                <figure style={{ margin: 0 }}>
                  <video src={videos.best.url} controls preload="metadata" style={{ width: '100%', maxHeight: 480, borderRadius: 10 }} />
                  <figcaption className="muted">Best moment{videos.best.title ? `: ${videos.best.title}` : ''}</figcaption>
                </figure>
              )}
            </div>
          )}

          {step.link && go && step.state !== 'done' && !(step.id === 'challenge' && deck) && (
            <div className="row">
              <button type="button" className="pill" onClick={() => go(step.link!.tab)}>
                {step.link.label}
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
