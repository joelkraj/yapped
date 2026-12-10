import { useEffect, useRef, useState } from 'react';
import { engineFetch } from '../engine';
import {
  editRequest,
  estimateRequest,
  estimateView,
  findRequest,
  itemEdits,
  leftOutRows,
  MINUTE_CHOICES,
  planParts,
  planRequest,
  PLAN_PATH,
  PRICED_LABEL,
  pricedRequest,
  readEstimate,
  readPlanAnswer,
  refreshRequest,
  send,
  sheetPath,
  showRequest,
  spentLine,
  VIA_CHOICES,
  type EngineCall,
  type PlanAnswer,
  type PricedWhat,
  type Reach,
  type Request,
  type ShowPurpose,
} from './day';

/**
 * Tonight's stream plan on Today (engine/src/stream: P07): the parts with their minutes, each item with
 * where it is from, what it is and why it is in, what is new since this morning, what is stale, the parts
 * that found nothing, what was left out and why, and Joel's edits. Refresh keeps his edits. The two show
 * buttons make the run-through or tonight's show from the plan; Live then runs it.
 *
 * Opening only reads GET /api/stream/plan. Nothing here spends except "Sharpen tonight's plan with the
 * model", which shows the engine's estimate and budget first and needs a second press.
 */

const call: EngineCall = (path, init) => engineFetch(path, init);
type Go = (tab: 'live') => void;
type Said = { tone: 'pass' | 'warn' | 'bad'; text: string } | null;

/**
 * A press that costs money: the first press asks the engine's estimate and shows its lines, the cost (an
 * unknown one as "N calls of unknown cost", never $0) and the budget sentence; only a second press spends.
 * With no estimate route, or a spent budget, there is nothing to confirm.
 */
export function PricedPress({ what, day, done }: { what: PricedWhat; day: string; done(body: unknown): void }) {
  const [asked, setAsked] = useState<Reach<ReturnType<typeof estimateView>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const ask = async () => {
    setBusy(true);
    setSaid(null);
    const got = await send(call, estimateRequest(what), 'The estimate', readEstimate);
    setAsked(got.kind === 'ok' ? { kind: 'ok', value: estimateView(got.value) } : got);
    setBusy(false);
  };
  const go = async () => {
    setBusy(true);
    const got = await send<Record<string, unknown>>(call, pricedRequest(what, day), what === 'games' ? 'The model\'s prepare' : 'Sharpening', (b) => (b && typeof b === 'object' ? (b as Record<string, unknown>) : null));
    setBusy(false);
    setAsked(null);
    if (got.kind !== 'ok') return setSaid({ tone: 'bad', text: got.why });
    const spent = spentLine((got.value.spent as never) ?? ((got.value.result as { spent?: never } | undefined)?.spent ?? null));
    setSaid({ tone: 'pass', text: `Done.${spent ? ` ${spent}` : ''}` });
    done(got.value);
  };
  return (
    <div className="day-priced">
      {!asked && (
        <button type="button" className="ghost" disabled={busy} onClick={() => void ask()}>
          {busy ? 'Asking for the estimate…' : PRICED_LABEL[what]}
        </button>
      )}
      {asked && asked.kind !== 'ok' && (
        <p className="hq-small hq-bad">
          {asked.why} Nothing was spent.{' '}
          <button type="button" className="hq-link" onClick={() => setAsked(null)}>
            Close
          </button>
        </p>
      )}
      {asked?.kind === 'ok' && (
        <div className="day-estimate">
          <strong>{PRICED_LABEL[what]}</strong>
          {asked.value.lines.map((line, i) => (
            <p key={i} className="hq-small">
              {line}
            </p>
          ))}
          <p className="hq-small">
            <strong>Cost:</strong> {asked.value.cost}
          </p>
          {asked.value.budget && <p className="hq-small muted">{asked.value.budget}</p>}
          {asked.value.blocked ? (
            <p className="hq-small hq-bad">{asked.value.blocked}</p>
          ) : (
            <button type="button" disabled={busy} onClick={() => void go()}>
              {busy ? 'Working…' : 'Yes, spend it'}
            </button>
          )}{' '}
          <button type="button" className="ghost" disabled={busy} onClick={() => setAsked(null)}>
            Not now
          </button>
        </div>
      )}
      {said && <p className={`hq-small ${said.tone === 'bad' ? 'hq-bad' : 'muted'}`}>{said.text}</p>}
    </div>
  );
}

/** A picture file as a data address, for the inbox. */
const asDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The picture could not be read.'));
    reader.readAsDataURL(file);
  });

function AddFind({ day, added }: { day: string; added(): void }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [author, setAuthor] = useState('');
  const [via, setVia] = useState('');
  const [picture, setPicture] = useState<File | null>(null);
  const [said, setSaid] = useState<Said>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const pictureDataUrl = picture ? await asDataUrl(picture) : undefined;
      const req = findRequest({ url, text, author, via, ...(pictureDataUrl ? { pictureDataUrl } : {}) });
      if ('problem' in req) return setSaid({ tone: 'bad', text: req.problem });
      const got = await send(call, req, 'The inbox');
      if (got.kind !== 'ok') return setSaid({ tone: 'bad', text: got.why });
      setUrl('');
      setText('');
      setAuthor('');
      setVia('');
      setPicture(null);
      setSaid({ tone: 'pass', text: `In the inbox. Refresh the plan to have it planned for ${day}, or it waits for the next refresh.` });
      added();
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="hq-more">
      <summary>Add a find</summary>
      <div className="day-find">
        <input placeholder="A link (https://…)" value={url} onChange={(e) => setUrl(e.target.value)} />
        <textarea placeholder="Or the post's words, pasted" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="day-row">
          <input placeholder="Handle (@someone)" value={author} onChange={(e) => setAuthor(e.target.value)} />
          <select value={via} onChange={(e) => setVia(e.target.value)}>
            {VIA_CHOICES.map((v) => (
              <option key={v} value={v}>
                {v || 'Where from'}
              </option>
            ))}
          </select>
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setPicture(e.target.files?.[0] ?? null)} />
        </div>
        <button type="button" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Adding…' : 'Add to the inbox'}
        </button>
        {said && <p className={`hq-small ${said.tone === 'bad' ? 'hq-bad' : 'muted'}`}>{said.text}</p>}
      </div>
    </details>
  );
}

export function StreamPlanCard({ day, reload, go }: { day: string; reload: number; go: Go }) {
  const [answer, setAnswer] = useState<Reach<PlanAnswer> | null>(null);
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState<Said>(null);
  const [madeShow, setMadeShow] = useState<ShowPurpose | null>(null);
  const [tick, setTick] = useState(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  useEffect(() => {
    void send(call, { path: `${PLAN_PATH}?day=${encodeURIComponent(day)}`, method: 'GET' }, "Tonight's stream plan", readPlanAnswer).then((got) => void (!gone.current && setAnswer(got)));
  }, [day, reload, tick]);

  /** One change: the answer carries the plan as it now stands. */
  const act = async (key: string, request: Request, what: string, after?: (body: PlanAnswer) => void) => {
    setBusy(key);
    setSaid(null);
    const got = await send(call, request, what, readPlanAnswer);
    if (gone.current) return;
    setBusy('');
    if (got.kind !== 'ok') return setSaid({ tone: 'bad', text: got.why });
    // (The stream plan as it now stands; an answer without one leaves the card as it was.)
    const { plan: now } = got.value;
    if (now) setAnswer(got);
    after?.(got.value);
  };
  const makeShow = async (purpose: ShowPurpose) => {
    setBusy(purpose);
    setSaid(null);
    const got = await send<{ said?: string }>(call, showRequest(day, purpose), 'Making a show', (b) => (b && typeof b === 'object' ? (b as { said?: string }) : null));
    if (gone.current) return;
    setBusy('');
    if (got.kind !== 'ok') return setSaid({ tone: 'bad', text: got.why });
    setMadeShow(purpose);
    setSaid({ tone: 'pass', text: `${purpose === 'tonight' ? "Tonight's show" : 'The run-through'}: ${got.value.said ?? 'made'}` });
    setTick((n) => n + 1);
  };
  const printSheet = async () => {
    setSaid(null);
    try {
      const res = await engineFetch(sheetPath(day));
      const text = await res.text();
      if (!res.ok) {
        let why = text;
        try {
          why = (JSON.parse(text) as { error?: string }).error ?? text;
        } catch {
          // Plain text as it is.
        }
        return setSaid({ tone: 'bad', text: res.status === 404 && why === 'not found' ? 'The run sheet is not in this engine yet.' : why });
      }
      window.open(URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })), '_blank');
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof Error ? err.message : String(err) });
    }
  };

  if (!answer) return <p className="muted">Reading tonight's plan…</p>;
  if (answer.kind !== 'ok') return <p className={answer.kind === 'absent' ? 'muted' : 'hq-bad'}>{answer.why}</p>;
  const { plan, forecast } = answer.value;
  if (!plan) {
    return (
      <>
        <p className="muted">No stream planned for tonight yet. Prepare today plans it, or plan it now at:</p>
        <div className="day-row">
          {MINUTE_CHOICES.map((m) => (
            <button key={m} type="button" className="ghost" disabled={!!busy} onClick={() => void act(`plan-${m}`, planRequest(day, m), 'Planning the stream')}>
              {busy === `plan-${m}` ? 'Planning…' : `${m} min`}
            </button>
          ))}
        </div>
        {said && <p className={`hq-small ${said.tone === 'bad' ? 'hq-bad' : 'muted'}`}>{said.text}</p>}
      </>
    );
  }
  const parts = planParts(plan);
  const left = leftOutRows(plan);
  const fresh = parts.reduce((n, p) => n + p.fresh.length, 0);
  const edit = (key: string, e: Record<string, unknown>) => void act(key, editRequest(day, e), 'That change');

  const itemRow = (part: (typeof parts)[number], row: (typeof parts)[number]['items'][number]) => {
    const segment = plan.segments.find((s) => s.id === part.id)!;
    const { item } = row;
    return (
      <li key={item.id} className={`day-item${item.stale ? ' stale' : ''}${item.backup ? ' backup' : ''}`}>
        <div>
          <strong>{item.title}</strong> <span className="muted">· {item.source}</span>
          {row.tags.map((t) => (
            <span key={t} className={`hq-tag ${t.startsWith('Stale') ? 'warn' : ''}`}>
              {t}
            </span>
          ))}
          {item.summary && <p className="hq-small">{item.summary}</p>}
          {item.text && !item.summary && <p className="hq-small">“{item.text}”{item.author ? ` ${item.author}` : ''}</p>}
          <p className="hq-small muted">Why: {item.why}</p>
        </div>
        <div className="day-item-buttons">
          {itemEdits(segment, row.index).map((e) => (
            <button key={e.label} type="button" className="ghost day-mini" disabled={!!busy} onClick={() => edit(`${item.id}-${e.label}`, e.edit)}>
              {busy === `${item.id}-${e.label}` ? '…' : e.label}
            </button>
          ))}
        </div>
      </li>
    );
  };

  return (
    <>
      <p className="muted hq-summary">
        {plan.title} · {plan.minutes} min · {plan.segments.length} parts
        {plan.refreshedAt ? ` · refreshed ${new Date(plan.refreshedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}
        {plan.madeBy === 'rules+model' ? ' · sharpened by the model' : ' · by the plain rules'}
        {fresh ? ` · ${fresh} new since this morning` : ''}
      </p>
      {plan.problems.length > 0 && (
        <ul className="day-problems">
          {plan.problems.map((p) => (
            <li key={p} className="hq-bad hq-small">
              {p}
            </li>
          ))}
        </ul>
      )}
      <div className="day-parts">
        {parts.map((part) => (
          <section key={part.id} className="day-part">
            <h3>
              {part.title} <span className="muted">· {part.minutes} min</span>
            </h3>
            {part.problem && <p className="hq-small hq-bad">{part.problem}</p>}
            {part.game && (
              <p className="hq-small">
                Game: {part.game.title}
                {part.game.hooks[0] ? <span className="muted"> · hook: “{part.game.hooks[0]}”</span> : null}
              </p>
            )}
            {part.notes && <p className="hq-small muted">Notes: {part.notes}</p>}
            {part.items.length > 0 && <ul className="day-items">{part.items.map((row) => itemRow(part, row))}</ul>}
            {part.fresh.length > 0 && (
              <>
                <p className="hq-small day-fresh">New since this morning</p>
                <ul className="day-items">{part.fresh.map((row) => itemRow(part, row))}</ul>
              </>
            )}
          </section>
        ))}
      </div>
      {left.length > 0 && (
        <details className="hq-more">
          <summary>Left out, and why ({left.length})</summary>
          <ul className="day-items">
            {left.map((l) => (
              <li key={l.candidateId} className="day-item">
                <div>
                  <strong>{l.title}</strong> <span className="muted">· {l.source}</span>
                  <p className="hq-small muted">{l.why}</p>
                </div>
                <button type="button" className="ghost day-mini" disabled={!!busy} onClick={() => edit(`restore-${l.candidateId}`, l.edit)}>
                  {busy === `restore-${l.candidateId}` ? '…' : 'Restore'}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {forecast && (
        <div className={`day-forecast${forecast.fits ? '' : ' bad'}`}>
          {forecast.lines.map((line, i) => (
            <p key={i} className="hq-small">
              {line}
            </p>
          ))}
        </div>
      )}
      <div className="day-row">
        <button type="button" className="ghost" disabled={!!busy} onClick={() => void act('refresh', refreshRequest(day), 'Refreshing the plan', () => setSaid({ tone: 'pass', text: 'Refreshed. Your edits are kept.' }))}>
          {busy === 'refresh' ? 'Refreshing…' : 'Refresh'}
        </button>
        <label className="hq-small">
          Length{' '}
          <select value={(MINUTE_CHOICES as readonly number[]).includes(plan.minutes) ? plan.minutes : ''} disabled={!!busy} onChange={(e) => e.target.value && edit('minutes', { op: 'minutes', minutes: Number(e.target.value) })}>
            {!(MINUTE_CHOICES as readonly number[]).includes(plan.minutes) && <option value="">{plan.minutes} min</option>}
            {MINUTE_CHOICES.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="ghost" onClick={() => void printSheet()}>
          Print run sheet
        </button>
      </div>
      <div className="day-row">
        <button type="button" className="ghost" disabled={!!busy} onClick={() => void makeShow('run-through')}>
          {busy === 'run-through' ? 'Making…' : 'Make a run-through show'}
        </button>
        <button type="button" disabled={!!busy} onClick={() => void makeShow('tonight')}>
          {busy === 'tonight' ? 'Making…' : "Make tonight's show"}
        </button>
        {madeShow && (
          <button type="button" className="ghost" onClick={() => go('live')}>
            Open Live to run it
          </button>
        )}
      </div>
      {said && <p className={`hq-small ${said.tone === 'bad' ? 'hq-bad' : 'muted'}`}>{said.text}</p>}
      <AddFind day={day} added={() => undefined} />
      <PricedPress what="sharpen" day={day} done={() => setTick((n) => n + 1)} />
    </>
  );
}
