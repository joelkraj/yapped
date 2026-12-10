import { useEffect, useState } from 'react';
import type { DeckCheck, PreflightReport, ProductionBrief } from '@yapped/shared';
import { engineFetch } from '../engine';
import type { DevicesSeen } from './devices';
import { takePrepared } from '../learning/prepared';
import { findTodayBatch, localDay } from '../today/view';
import { applyProductionChoice, changedFields, setStartBlock, startBlockReason } from './prep';
import { ProducerCard } from './HintsBlock';
import { challengeForDeck, choiceOf, noteSections, whyLine, type ShownBatch, type ShownChallenge } from './prepared-view';

type Preset = { id: string; name: string; about: string };
type BriefRow = { id: string; createdAt: string; deckId: string; title: string; preset: string; madeBy: string; committed: boolean; blocked: number };
type BriefView = ProductionBrief & { view: 'full' | 'creator'; itemCount: number };

const STATE_MARK = { ok: '✓', warn: '!', fail: '✗', unknown: '?' } as const;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await engineFetch(path, init ? { ...init, headers: { 'content-type': 'application/json', ...init.headers } } : undefined);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `The engine answered ${res.status}.`);
  return body;
}

/** The parts of a brief the creator may write over before recording. */
const EDITABLE = [
  ['promise', 'What the viewer is promised'],
  ['rule', 'The one rule'],
  ['opening', 'The opening'],
  ['ending', 'How it ends'],
  ['fallback', 'If the tension never comes'],
] as const;

/**
 * Before recording: the production preset, the prepared brief, and preflight. Shown on the Live screen
 * above the Start button while nothing is live.
 *
 * Folded away unless a preset or a brief is chosen: with neither, the session is an ordinary one and the
 * screen is as it was. A deck check that blocks a produced recording holds Start back, with the reason.
 * Everything shown is the creator's view of the brief (the engine's creatorView): a blind creator never
 * sees an item here.
 */
export function PrepPanel(props: { idle: boolean; deckId: string; personaId: string; channelId: string; devices?: { model: string; see: () => Promise<DevicesSeen> } }) {
  const { idle, deckId, personaId, channelId, devices } = props;
  const [presets, setPresets] = useState<Preset[]>([]);
  const [preset, setPreset] = useState('');
  const [briefs, setBriefs] = useState<BriefRow[]>([]);
  const [briefId, setBriefId] = useState('');
  const [brief, setBrief] = useState<BriefView | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<DeckCheck[]>([]);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  /** Today's batch from the producer, and the prepared challenge behind the chosen brief, both as Joel may see them. */
  const [today, setToday] = useState<ShownBatch | null>(null);
  const [behind, setBehind] = useState<ShownChallenge | null>(null);
  const produced = !!(preset || briefId);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setProblem('');
    try {
      await fn();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  useEffect(() => {
    void call<Preset[]>('/api/production/presets').then(setPresets, () => setPresets([]));
    // Today's batch only if the producer has already made one: opening the Live screen reads and never
    // writes (GET .../batches/today would make a batch and its briefs; that waits for a press on Today).
    void findTodayBatch(engineFetch, localDay()).then(
      (found) => setToday(found.kind === 'batch' ? ({ ...found.batch, view: 'creator' } as ShownBatch) : null),
      () => setToday(null),
    );
  }, []);
  // A different game: its own briefs and checks, and nothing chosen for the last one carried over.
  useEffect(() => {
    // A session prepared on the Today screen arrives with its preset (and brief) already chosen, once.
    const prepared = takePrepared(deckId);
    if (prepared) setPreset(prepared.preset);
    setBriefId(prepared?.briefId ?? '');
    setBrief(null);
    setReport(null);
    setChecks([]);
    if (!deckId) return;
    void call<BriefRow[]>('/api/production/briefs').then((all) => setBriefs(all.filter((one) => one.deckId === deckId)), () => setBriefs([]));
    void call<DeckCheck[]>(`/api/production/decks/${encodeURIComponent(deckId)}/checks`).then(setChecks, () => setChecks([]));
  }, [deckId]);
  // The chosen brief, as the creator may see it.
  useEffect(() => {
    setBehind(null);
    if (briefId) void call<ShownChallenge>(`/api/production/prepared/${encodeURIComponent(briefId)}`).then(setBehind, () => setBehind(null));
    if (!briefId) return setBrief(null);
    void run('brief', async () => {
      const got = await call<BriefView>(`/api/production/briefs/${encodeURIComponent(briefId)}`);
      setBrief(got);
      setPreset(got.policy.preset);
    });
  }, [briefId]);
  useEffect(() => setDraft(brief ? Object.fromEntries(EDITABLE.map(([key]) => [key, brief[key]])) : {}), [brief]);
  // What the next session is opened with, and whether Start must wait.
  useEffect(() => applyProductionChoice({ preset: deckId ? preset : '', briefId: deckId ? briefId : '' }), [preset, briefId, deckId]);
  const shownChecks = brief ? brief.checks : checks;
  const blockReason = deckId ? startBlockReason(shownChecks, produced) : null;
  useEffect(() => setStartBlock(idle ? blockReason : null), [idle, blockReason]);
  useEffect(() => () => setStartBlock(null), []);

  if (!deckId) return null;
  // The game's own notes, from the chosen brief or today's batch: kept up while it records.
  const playing = behind ?? challengeForDeck(today, deckId);
  // While recording, the notes sit right above the game board (Live.tsx, PhoneNotes wide).
  if (!idle) return null;

  const makeBrief = () =>
    run('making', async () => {
      const made = await call<BriefView>('/api/production/briefs', { method: 'POST', body: JSON.stringify({ deckId, preset: preset || 'produced-challenge', cohost: personaId, ...(channelId ? { profileId: channelId } : {}) }) });
      setBriefs((list) => [{ id: made.id, createdAt: made.createdAt, deckId, title: made.title, preset: made.policy.preset, madeBy: made.madeBy, committed: made.order.source !== 'curated' || !!made.order.committedAt, blocked: made.checks.filter((c) => c.severity === 'block').length }, ...list]);
      setBriefId(made.id);
      setBrief(made);
    });
  const saveEdits = () =>
    run('saving', async () => {
      if (!brief) return;
      // (Read field by field by name: the brief is a plain record for that, which its interface type does not say.)
      const edit = changedFields(brief as unknown as Readonly<Record<string, unknown>>, draft, EDITABLE.map(([key]) => key));
      if (!Object.keys(edit).length) return;
      setBrief(await call<BriefView>(`/api/production/briefs/${encodeURIComponent(brief.id)}`, { method: 'PATCH', body: JSON.stringify(edit) }));
    });
  const commitOrder = () =>
    run('committing', async () => {
      if (!brief) return;
      setBrief(await call<BriefView>(`/api/production/briefs/${encodeURIComponent(brief.id)}/order`, { method: 'POST', body: '{}' }));
    });
  const runPreflight = () =>
    run('preflight', async () => {
      // The chosen camera and microphone, opened for a moment: what the browser gave, by its own names.
      const seen = devices ? await devices.see() : null;
      setReport(
        await call<PreflightReport>('/api/production/preflight', {
          method: 'POST',
          body: JSON.stringify({ deckId, persona: personaId, ...(channelId ? { profileId: channelId } : {}), ...(briefId ? { briefId } : preset ? { preset } : {}), ...(devices && seen ? { model: devices.model, devices: seen } : {}) }),
        }),
      );
    });
  const offered = challengeForDeck(today, deckId);
  const useOffered = () => {
    if (!offered) return;
    const choice = choiceOf(offered);
    setPreset(choice.preset);
    setBriefId(choice.briefId);
    // (Listed with the deck's briefs, so the Brief menu can show it.)
    setBriefs((list) => (list.some((b) => b.id === choice.briefId) ? list : [{ id: choice.briefId, createdAt: offered.createdAt, deckId, title: offered.title, preset: choice.preset, madeBy: offered.madeBy, committed: true, blocked: 0 }, ...list]));
  };
  const edited = brief && EDITABLE.some(([key]) => (draft[key] ?? '') !== brief[key]);
  const needsCommit = brief && brief.policy.reveal === 'curated' && !brief.order.committedAt;

  return (
    <>
    <ProducerCard challenge={playing} />
    <details className="panel prep" open={produced}>
      <summary>Production {produced ? `· ${presets.find((p) => p.id === preset)?.name ?? preset}${briefId ? ' · brief' : ''}` : offered ? '· prepared for today' : '· none (plays as before)'}</summary>
      {offered && offered.briefId !== briefId && (
        <div className="prep-offer">
          <p>
            <strong>Prepared for today:</strong> {offered.title} · {offered.styleLabel ?? offered.style} · about {offered.minutes} min
          </p>
          {whyLine(offered) && <p className="muted">{whyLine(offered)}</p>}
          <div className="row">
            <button type="button" onClick={useOffered} disabled={!!busy}>
              Use it
            </button>
          </div>
        </div>
      )}
      <div className="setup-grid" style={{ marginTop: 12 }}>
        <label className="field">
          <span>Preset</span>
          <select
            value={preset}
            onChange={(e) => {
              setPreset(e.target.value);
              if (brief && brief.policy.preset !== e.target.value) setBriefId('');
            }}
          >
            <option value="">None: an ordinary session</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {produced && (
          <label className="field">
            <span>Brief</span>
            <select value={briefId} onChange={(e) => setBriefId(e.target.value)}>
              <option value="">Made on the spot from the deck</option>
              {briefs
                .filter((b) => !preset || b.preset === preset)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} · {new Date(b.createdAt).toLocaleString()}
                    {b.committed ? '' : ' · order not committed'}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {preset && <p className="muted">{presets.find((p) => p.id === preset)?.about}</p>}

      {produced && (
        <div className="row">
          <button type="button" className="ghost" onClick={makeBrief} disabled={!!busy}>
            {busy === 'making' ? 'Writing the brief…' : brief ? 'Make a new brief' : 'Make a brief'}
          </button>
          {needsCommit && (
            <button type="button" onClick={commitOrder} disabled={!!busy}>
              {busy === 'committing' ? 'Committing…' : 'Commit the order'}
            </button>
          )}
          {brief?.order.committedAt && <span className="muted">Order committed {new Date(brief.order.committedAt).toLocaleString()}</span>}
          <button type="button" className="ghost" onClick={runPreflight} disabled={!!busy}>
            {busy === 'preflight' ? 'Checking…' : 'Run preflight'}
          </button>
        </div>
      )}
      {problem && <p className="error">{problem}</p>}

      {produced && shownChecks.some((c) => c.severity !== 'info') && (
        <ul className="prep-checks">
          {shownChecks
            .filter((c) => c.severity !== 'info')
            .map((c, i) => (
              <li key={`${c.code}-${i}`} className={c.severity === 'block' ? 'fail' : 'warn'}>
                <strong>{c.severity === 'block' ? 'Blocks recording' : 'Worth a look'}</strong> {c.message}
              </li>
            ))}
        </ul>
      )}

      {brief && (
        <div className="prep-brief">
          <h3>{brief.title}</h3>
          <p className="muted">
            Written by {brief.madeBy === 'plain' ? 'the plain rules on this computer' : brief.madeBy}. {brief.view === 'creator' ? 'Shown as you may see it: no items, no order.' : `${brief.itemCount} items.`}
          </p>
          <h3>Your briefing</h3>
          <p className="prep-briefing">{brief.briefing.creator || 'Nothing beyond the rules.'}</p>
          {behind && noteSections(behind).length > 0 && (
            <details>
              <summary>The producer's notes{behind.view === 'creator' ? ' (as you may see them)' : ''}</summary>
              {noteSections(behind).map((section) => (
                <div key={section.title}>
                  <h4>{section.title}</h4>
                  <ul className="prep-notes">
                    {section.lines.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </details>
          )}
          <details>
            <summary>Edit the plan</summary>
            {EDITABLE.map(([key, label]) => (
              <label key={key} className="field" style={{ marginTop: 8 }}>
                <span>{label}</span>
                <textarea rows={2} value={draft[key] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} style={{ marginTop: 0 }} />
              </label>
            ))}
            <div className="row">
              <button type="button" onClick={saveEdits} disabled={!edited || !!busy}>
                {busy === 'saving' ? 'Saving…' : 'Save the plan'}
              </button>
            </div>
          </details>
        </div>
      )}

      {report && (
        <ul className="prep-preflight">
          {report.items.map((item) => (
            <li key={item.id} className={item.state === 'ok' ? 'pass' : item.state === 'fail' ? 'fail' : 'warn'}>
              <strong>
                {STATE_MARK[item.state]} {item.label}
              </strong>{' '}
              <span>{item.detail}</span>
              {item.fix && <em> {item.fix}</em>}
            </li>
          ))}
        </ul>
      )}
    </details>
    </>
  );
}
