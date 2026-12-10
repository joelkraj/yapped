import { useEffect, useState } from 'react';
import { engineFetch } from '../engine';

/**
 * What the producer knows Joel is into (engine: creator/interests.ts), learned from his profile, every
 * session and his morning picks. He can say "love it", "not into it" or forget a row, and add one.
 */

type Kind = 'confirmed' | 'observed' | 'inferred' | 'temporary' | 'dislike' | 'unexplored';
interface Interest {
  id: string;
  topic: string;
  category: string;
  kind: Kind;
  confidence: number;
  source: string;
  lastSeen: string;
  evidence: { at: string; said: string }[];
}
interface InterestFile {
  updatedAt: string;
  interests: Interest[];
}

const KIND_WORD: Record<Kind, string> = { confirmed: 'Yours', observed: 'Seen in sessions', inferred: 'Probably', temporary: 'Right now', dislike: 'Not into', unexplored: 'Untried' };
const SHOWN: Kind[] = ['confirmed', 'observed', 'temporary', 'dislike'];

export function Interests() {
  const [file, setFile] = useState<InterestFile | null>(null);
  const [find, setFind] = useState('');
  const [adding, setAdding] = useState('');
  const [problem, setProblem] = useState('');
  const load = () =>
    void engineFetch('/api/interests')
      .then((r) => r.json() as Promise<InterestFile | null>)
      .then(setFile, () => setFile(null));
  useEffect(load, []);
  const act = async (path: string, init: RequestInit) => {
    setProblem('');
    const res = await engineFetch(path, { headers: { 'content-type': 'application/json' }, ...init });
    if (!res.ok) setProblem(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The engine said ${res.status}`);
    load();
  };
  const rows = file?.interests ?? [];
  const q = find.trim().toLowerCase();
  const shown = (q ? rows.filter((r) => r.topic.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)) : rows.filter((r) => SHOWN.includes(r.kind) || r.source !== 'profile')).sort(
    (a, b) => SHOWN.indexOf(a.kind) - SHOWN.indexOf(b.kind) || b.lastSeen.localeCompare(a.lastSeen),
  );
  return (
    <details className="panel interests">
      <summary>What you're into · {rows.length} on file{file ? `, updated ${file.updatedAt.slice(0, 10)}` : ''}</summary>
      <p className="muted">From your profile, every game, stream and hangout, and your morning picks. The producer uses it to pitch and plan; Gremlin knows the main ones.</p>
      <div className="row" style={{ gap: 8 }}>
        <input placeholder="Find one (all 600+ are searchable)" value={find} onChange={(e) => setFind(e.target.value)} />
        <input placeholder="Add something you're into" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button type="button" disabled={!adding.trim()} onClick={() => void act('/api/interests', { method: 'POST', body: JSON.stringify({ topic: adding, kind: 'confirmed' }) }).then(() => setAdding(''))}>
          Add
        </button>
      </div>
      <ul className="interest-list">
        {shown.slice(0, 80).map((r) => (
          <li key={r.id}>
            <span>
              <strong>{r.topic}</strong> <span className={`hq-tag ${r.kind === 'dislike' ? 'fail' : r.kind === 'confirmed' ? 'pass' : 'warn'}`}>{KIND_WORD[r.kind]}</span>{' '}
              <span className="muted" title={r.evidence.map((e) => `${e.at.slice(0, 10)}: ${e.said}`).join('\n')}>{r.evidence.at(-1)?.said}</span>
            </span>
            <span className="row" style={{ gap: 4 }}>
              {r.kind !== 'confirmed' && <button type="button" className="ghost" onClick={() => void act(`/api/interests/${r.id}`, { method: 'POST', body: JSON.stringify({ kind: 'confirmed' }) })}>Love it</button>}
              {r.kind !== 'dislike' && <button type="button" className="ghost" onClick={() => void act(`/api/interests/${r.id}`, { method: 'POST', body: JSON.stringify({ kind: 'dislike' }) })}>Not into it</button>}
              <button type="button" className="ghost" onClick={() => void act(`/api/interests/${r.id}`, { method: 'DELETE' })}>Forget</button>
            </span>
          </li>
        ))}
      </ul>
      {problem && <p className="hq-bad">{problem}</p>}
    </details>
  );
}
