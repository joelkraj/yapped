import { useEffect, useState } from 'react';
import { engineFetch } from './engine';

interface Status {
  configured: boolean;
  connected: boolean;
  redirect: string;
}

/**
 * Whether the cohost hears the stream's chat, and from where. The chat comes through Restream, which
 * gathers the chats of every place the stream goes out to; the creator signs in to it once.
 */
export function ChatSource({ value, onChange, disabled, cohost }: { value: string; onChange(value: string): void; disabled: boolean; cohost: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState('');
  const load = () =>
    engineFetch('/api/restream')
      .then(async (res) => (res.ok ? setStatus((await res.json()) as Status) : undefined))
      .catch(() => undefined);
  useEffect(() => {
    if (value !== 'restream') return;
    void load();
    // They sign in on another tab: look again when they come back to this one.
    const back = () => void load();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [value]);

  const ask = async (path: string) => {
    setProblem('');
    try {
      const res = await engineFetch(path, { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string } & Partial<Status>;
      if (!res.ok) throw new Error(body.error || 'That did not work.');
      if (body.url) window.open(body.url, '_blank', 'noopener');
      else if (typeof body.connected === 'boolean') setStatus(body as Status);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <label className="field">
        <span>Stream chat</span>
        <select value={value === 'restream' ? 'restream' : ''} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
          <option value="">{cohost} does not hear the chat</option>
          <option value="restream">Through Restream: every chat in one</option>
        </select>
      </label>
      {value === 'restream' && status && !status.configured && (
        <p className="today-note">
          Restream is not set up yet. Make an app at developers.restream.io, give it the redirect address <strong>{status.redirect}</strong>, and put its two keys in .env as RESTREAM_CLIENT_ID and RESTREAM_CLIENT_SECRET.
        </p>
      )}
      {value === 'restream' && status?.configured && !status.connected && (
        <p className="today-note">
          <button className="pill on" onClick={() => void ask('/api/restream/sign-in')}>
            Sign in to Restream
          </button>{' '}
          Once, on this computer. {cohost} hears nothing until you do.
        </p>
      )}
      {value === 'restream' && status?.connected && (
        <p className="today-note">
          Signed in to Restream. Keep the TikTok chat open yourself: Restream does not always pass it on.{' '}
          <button className="pill" disabled={disabled} onClick={() => void ask('/api/restream/sign-out')}>
            Sign out
          </button>
        </p>
      )}
      {problem && <p className="today-note bad">{problem}</p>}
    </>
  );
}
