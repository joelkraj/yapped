import { useEffect, useState } from 'react';
import { engineFetch } from './engine';

type Kind = 'about-creator' | 'happened' | 'running-bit' | 'cohost-said';
interface Memory {
  id: string;
  kind: Kind;
  text: string;
  at: string;
  uses: number;
}

const KINDS: [Kind, string, string][] = [
  ['about-creator', 'About you', 'Lasting facts about you'],
  ['cohost-said', 'Positions it took', 'What it has argued, and stays consistent with'],
  ['running-bit', 'Running jokes', 'Bits between the two of you'],
  ['happened', 'What happened', 'How past games and moments ended'],
];

const ago = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

/**
 * What a cohost remembers, for the creator to read, correct and add to. The producer whispers these
 * to the cohost during a session; a wrong one here is a wrong thing said on camera.
 */
export function MemorySheet({ persona, name, close }: { persona: string; name: string; close(): void }) {
  const [rows, setRows] = useState<Memory[] | null>(null);
  const [problem, setProblem] = useState('');
  const [kind, setKind] = useState<Kind>('about-creator');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    engineFetch(`/api/memory/${persona}`)
      .then(async (res) => {
        const body = (await res.json()) as Memory[] | { error?: string };
        if (!res.ok || !Array.isArray(body)) throw new Error(('error' in body && body.error) || 'The engine would not say.');
        setRows(body);
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, [persona]);

  const post = async (path: string, body: unknown) => {
    setBusy(true);
    setProblem('');
    try {
      const res = await engineFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || 'That did not work.');
      await load();
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-back" onClick={close}>
      <div className="sheet today" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="today-head">
          <h1>What {name} remembers</h1>
          <button className="pill" onClick={close}>
            Done
          </button>
        </div>
        <p className="today-note">Written after each session, and brought back when it fits what is being said. Take out anything wrong: {name} will say it on camera.</p>
        {problem && <p className="today-note bad">{problem}</p>}
        {!rows && !problem && <p className="today-note">Loading…</p>}
        {rows && !rows.length && <p className="today-note">Nothing yet. It starts remembering after your first session.</p>}

        {KINDS.map(([id, title, hint]) => {
          const mine = (rows ?? []).filter((row) => row.kind === id);
          if (!mine.length) return null;
          return (
            <section key={id} className="today-channel">
              <h2>{title}</h2>
              {mine.map((row) => (
                <div key={row.id} className="today-row schedule-row">
                  <div>
                    <strong className="memory-text">{row.text}</strong>
                    <span>
                      {ago(row.at)}
                      {row.uses ? ` · brought up ${row.uses} time${row.uses === 1 ? '' : 's'}` : ''}
                    </span>
                  </div>
                  <button className="pill" disabled={busy} onClick={() => void post(`/api/memory/${persona}/forget`, { id: row.id })} aria-label={`Forget: ${row.text}`} title={hint}>
                    Forget
                  </button>
                </div>
              ))}
            </section>
          );
        })}

        <h2>Tell {name} something</h2>
        <div className="post-row">
          {KINDS.map(([id, title]) => (
            <button key={id} className={kind === id ? 'pill on' : 'pill'} onClick={() => setKind(id)}>
              {title}
            </button>
          ))}
        </div>
        <label className="field">
          <span>One plain sentence, written to {name} as "you"</span>
          <textarea rows={2} value={text} maxLength={240} onChange={(e) => setText(e.target.value)} placeholder={`Joel is scared of birds and will deny it.`} />
        </label>
        <button
          className="pill on"
          disabled={busy || text.trim().length < 8}
          onClick={() =>
            void post(`/api/memory/${persona}`, { kind, text }).then((ok) => {
              if (ok) setText('');
            })
          }
        >
          Remember this
        </button>
      </div>
    </div>
  );
}
