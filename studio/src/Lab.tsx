import { useCallback, useEffect, useState } from 'react';
import { engineFetch } from './engine';
import { PERSONAS_CHANGED } from './persona-version';
import type {
  LabConfig,
  LabReveal,
  LabRun,
  LabScore,
  LabVariant,
  LeaderboardRow,
  Persona,
} from '@yapped/shared';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await engineFetch(path, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const shortModel = (model: string) => model.split('/').pop() ?? model;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const percent = (rate: number) => `${Math.round(rate * 100)}%`;
const FUNNY_LABELS = ['Flat', 'Smirk', 'Laugh', 'Would clip'];
const blankScore = (): LabScore => ({ funny: -1, pushedBack: false, inCharacter: false });

export function Lab() {
  const [config, setConfig] = useState<LabConfig | null>(null);
  const [board, setBoard] = useState<LeaderboardRow[]>([]);
  const [scenarioId, setScenarioId] = useState('');
  const [variants, setVariants] = useState<LabVariant[]>([]);
  const [run, setRun] = useState<LabRun | null>(null);
  const [scores, setScores] = useState<Record<string, LabScore>>({});
  const [favourite, setFavourite] = useState<string | null>(null);
  const [reveal, setReveal] = useState<LabReveal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const load = useCallback(async () => {
    const [cfg, rows] = await Promise.all([api<LabConfig>('/api/lab/config'), api<LeaderboardRow[]>('/api/lab/leaderboard')]);
    setConfig(cfg);
    setBoard(rows);
    return cfg;
  }, []);

  useEffect(() => {
    load()
      .then((cfg) => {
        setScenarioId(cfg.scenarios[0]?.id ?? '');
        const persona = cfg.personas[0];
        if (persona) {
          const second = cfg.models.find((m) => m !== persona.model) ?? persona.model;
          setVariants([
            { personaId: persona.id, model: persona.model },
            { personaId: persona.id, model: second },
          ]);
        }
      })
      .catch(fail);
  }, [load]);

  if (!config) return <p className="muted">{error || 'Loading the lab…'}</p>;

  const scenario = config.scenarios.find((s) => s.id === scenarioId);
  const scored = run !== null && run.entries.every((e) => (scores[e.label]?.funny ?? -1) >= 0);

  const setVariant = (index: number, patch: Partial<LabVariant>) =>
    setVariants((list) => list.map((v, i) => (i === index ? { ...v, ...patch } : v)));

  const start = async () => {
    setBusy(true);
    setError('');
    setRun(null);
    setReveal(null);
    setFavourite(null);
    try {
      const result = await api<LabRun>('/api/lab/runs', postJson({ scenarioId, variants }));
      setScores(Object.fromEntries(result.entries.map((e) => [e.label, blankScore()])));
      setRun(result);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!run) return;
    setBusy(true);
    setError('');
    try {
      setReveal(await api<LabReveal>(`/api/lab/runs/${run.runId}/score`, postJson({ scores, favourite })));
      setBoard(await api<LeaderboardRow[]>('/api/lab/leaderboard'));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const setScore = (label: string, patch: Partial<LabScore>) =>
    setScores((all) => ({ ...all, [label]: { ...(all[label] ?? blankScore()), ...patch } }));

  return (
    <div className="lab">
      {!config.llmProvider && (
        <p className="notice">
          No language-model key is set, so runs will fail. Add <code>OPENROUTER_API_KEY</code> or <code>FAL_KEY</code> to a{' '}
          <code>.env</code> file in the yapped folder and restart.
        </p>
      )}

      <section className="panel">
        <h2>1. Set up a blind test</h2>
        <label className="field">
          <span>Scenario</span>
          <select value={scenarioId} onChange={(e) => setScenarioId(e.target.value)}>
            {config.scenarios.map((s) => (
              <option key={s.id} value={s.id}>{s.title}</option>
            ))}
          </select>
        </label>
        {scenario && (
          <div className="scenario">
            <p><strong>Tests:</strong> {scenario.whatItTests}</p>
            <p className="muted">{scenario.setup}</p>
          </div>
        )}

        <h3>Variants to compare</h3>
        {variants.map((variant, i) => (
          <div className="variant" key={i}>
            <select value={variant.personaId} onChange={(e) => setVariant(i, { personaId: e.target.value })} aria-label="Persona">
              {config.personas.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <input
              list="lab-models"
              value={variant.model}
              onChange={(e) => setVariant(i, { model: e.target.value.trim() })}
              aria-label="Model"
              spellCheck={false}
            />
            <button className="ghost" onClick={() => setVariants((list) => list.filter((_, j) => j !== i))} disabled={variants.length <= 1}>
              Remove
            </button>
          </div>
        ))}
        <datalist id="lab-models">
          {config.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <div className="row">
          <button
            className="ghost"
            disabled={variants.length >= 4}
            onClick={() => setVariants((list) => [...list, { personaId: config.personas[0]?.id ?? '', model: config.models[0] ?? '' }])}
          >
            Add variant
          </button>
          <button onClick={() => void start()} disabled={busy || variants.length === 0}>
            {busy && !run ? 'Running…' : 'Run blind test'}
          </button>
          <span className="muted">{config.llmProvider ? `Calls go through ${config.llmProvider}.` : ''}</span>
        </div>
      </section>

      {error && <p className="error">{error}</p>}

      {run && (
        <section className="panel">
          <h2>2. Score it {reveal ? '' : '(you can’t see which is which yet)'}</h2>
          <div className="entries" style={{ gridTemplateColumns: `repeat(${run.entries.length}, minmax(0, 1fr))` }}>
            {run.entries.map((entry) => {
              const who = reveal?.mapping[entry.label];
              const score = scores[entry.label] ?? blankScore();
              return (
                <article className="entry" key={entry.label}>
                  <header>
                    <span className="letter">{entry.label}</span>
                    {who && <span className="who">{shortModel(who.model)}</span>}
                  </header>
                  {entry.turns.map((turn, i) => (
                    <div className="turn" key={i}>
                      <p className="you">{turn.creator}</p>
                      <p className="cohost">
                        <span className="emotion">{turn.emotion}</span> {turn.text}
                      </p>
                    </div>
                  ))}
                  {entry.stats.error && <p className="error">{entry.stats.error}</p>}
                  <p className="stats">
                    {seconds(entry.stats.avgFirstTokenMs)} to first word · {Math.round(entry.stats.avgWords)} words per reply
                    {entry.stats.bannedHits.length > 0 && <> · banned: {entry.stats.bannedHits.join(', ')}</>}
                    {reveal && entry.stats.costUsd !== null && <> · ${entry.stats.costUsd.toFixed(4)}</>}
                    {reveal && !!entry.stats.unpricedTurns && (
                      <>
                        {' '}
                        {entry.stats.costUsd === null ? '· ' : '+ '}
                        {entry.stats.unpricedTurns} {entry.stats.unpricedTurns === 1 ? 'reply' : 'replies'} of unknown cost
                      </>
                    )}
                  </p>
                  <fieldset disabled={!!reveal}>
                    <div className="funny" role="group" aria-label={`How funny was ${entry.label}`}>
                      {FUNNY_LABELS.map((label, value) => (
                        <button
                          key={label}
                          className={score.funny === value ? 'chip on' : 'chip'}
                          onClick={() => setScore(entry.label, { funny: value })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <label className="check">
                      <input type="checkbox" checked={score.pushedBack} onChange={(e) => setScore(entry.label, { pushedBack: e.target.checked })} />
                      Pushed back
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={score.inCharacter} onChange={(e) => setScore(entry.label, { inCharacter: e.target.checked })} />
                      Stayed in character
                    </label>
                    <label className="check">
                      <input type="radio" name="favourite" checked={favourite === entry.label} onChange={() => setFavourite(entry.label)} />
                      Favourite
                    </label>
                  </fieldset>
                </article>
              );
            })}
          </div>
          {!reveal && (
            <div className="row">
              <button onClick={() => void submit()} disabled={busy || !scored}>Save scores and reveal</button>
              {!scored && <span className="muted">Give every column a funny rating first.</span>}
            </div>
          )}
        </section>
      )}

      <section className="panel">
        <h2>Leaderboard</h2>
        {board.length === 0 ? (
          <p className="muted">No scored runs yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Persona</th><th>Model</th><th>Runs</th><th>Favourite</th><th>Funny (0–3)</th>
                  <th>Pushed back</th><th>In character</th><th>First word</th><th>Cost / run</th>
                </tr>
              </thead>
              <tbody>
                {board.map((row) => (
                  <tr key={`${row.personaId}|${row.model}`}>
                    <td>{row.personaId}</td>
                    <td>{shortModel(row.model)}</td>
                    <td>{row.runs}</td>
                    <td>{row.wins}</td>
                    <td>{row.avgFunny.toFixed(1)}</td>
                    <td>{percent(row.pushbackRate)}</td>
                    <td>{percent(row.inCharacterRate)}</td>
                    <td>{seconds(row.avgFirstTokenMs)}</td>
                    <td>{row.avgCostUsd === null ? '—' : `$${row.avgCostUsd.toFixed(4)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <PersonaEditor personas={config.personas} onSaved={() => void load().catch(fail)} />
    </div>
  );
}

function PersonaEditor({ personas, onSaved }: { personas: Persona[]; onSaved: () => void }) {
  const [id, setId] = useState(personas[0]?.id ?? '');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const persona = personas.find((p) => p.id === id);
    if (persona) setText(JSON.stringify(persona, null, 2));
    setStatus('');
  }, [id, personas]);

  const save = async () => {
    try {
      const parsed = JSON.parse(text) as Persona;
      await api<Persona>('/api/lab/personas', { ...postJson(parsed), method: 'PUT' });
      setStatus(`Saved ${parsed.id}. Changing the id saves a copy as a new persona.`);
      onSaved();
      // The cohost pickers' version line looks again: an edit can make v2 fall back to v1 (persona-version.tsx).
      window.dispatchEvent(new Event(PERSONAS_CHANGED));
    } catch (err) {
      setStatus(err instanceof SyntaxError ? `Not valid JSON: ${err.message}` : err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <details className="panel">
      <summary>Edit a persona</summary>
      <div className="row">
        <select value={id} onChange={(e) => setId(e.target.value)} aria-label="Persona to edit">
          {personas.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <button onClick={() => void save()}>Save persona</button>
        <span className="muted">{status}</span>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} rows={24} />
    </details>
  );
}
