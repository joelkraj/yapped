import { useState } from 'react';
import type { Persona } from '@yapped/shared';
import { engineFetch } from './engine';
import { MakerSheet } from './Maker';
import { languageText, PersonaVersionNote, usePersonaVersions } from './persona-version';

export interface Channel {
  id: string;
  name: string;
  persona: string;
  creator: string;
  shortsPerSession: number;
  formats?: string[];
  /** How the cohost may talk on this show (engine: channels.ts). Missing: the persona's own. */
  language?: 'clean' | 'soft';
  autopost?: { on: boolean; perDay: number };
  posting: { profile?: string; platforms: string[]; times: string[] };
  problems: string[];
}

const PLATFORMS = [
  ['tiktok', 'TikTok'],
  ['youtube', 'YouTube'],
  ['instagram', 'Instagram'],
  ['facebook', 'Facebook'],
] as const;

/** Add a show, or change one: its name, its cohost, the games it plays, and where and when it posts. */
export function ChannelForm({ channel, personas, formats, done }: { channel: Channel | null; personas: Persona[]; formats: string[]; done(saved: Channel | null): void }) {
  const [name, setName] = useState(channel?.name ?? '');
  const [persona, setPersona] = useState(channel?.persona ?? personas[0]?.id ?? '');
  const [creator, setCreator] = useState(channel?.creator ?? '');
  const [profile, setProfile] = useState(channel?.posting.profile ?? '');
  const [times, setTimes] = useState((channel?.posting.times ?? ['12:00', '17:00', '20:00']).join(', '));
  const [platforms, setPlatforms] = useState<string[]>(channel?.posting.platforms ?? PLATFORMS.map(([id]) => id));
  const [plays, setPlays] = useState<string[]>(channel?.formats ?? []);
  const [auto, setAuto] = useState(channel?.autopost?.on ?? false);
  const [perDay, setPerDay] = useState(String(channel?.autopost?.perDay ?? 3));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [makingCohost, setMakingCohost] = useState(false);
  // Cohosts made while this form is open, which the list it was given does not have yet.
  const [made, setMade] = useState<{ id: string; name: string }[]>([]);
  const versions = usePersonaVersions();
  const flip = (list: string[], item: string) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  const save = async () => {
    setBusy(true);
    setProblem('');
    try {
      const res = await engineFetch('/api/channels', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: channel?.id, name, persona, creator, formats: plays, autopost: { on: auto, perDay: Number(perDay) || 3 }, posting: { profile, platforms, times: times.split(',').map((t) => t.trim()).filter(Boolean) } }),
      });
      const body = (await res.json().catch(() => ({}))) as Channel & { error?: string };
      if (!res.ok) throw new Error(body.error || `The engine said ${res.status}.`);
      done(body);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (makingCohost)
    return (
      <MakerSheet
        done={(id) => {
          setMakingCohost(false);
          if (id) {
            setMade((list) => [...list, { id, name: id }]);
            setPersona(id);
          }
        }}
      />
    );

  return (
    <div className="sheet-back" onClick={() => !busy && done(null)}>
      <div className="sheet today" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2>{channel ? `Edit ${channel.name}` : 'New channel'}</h2>
        <label className="field">
          <span>Name</span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Yapped Gaming" />
        </label>
        <label className="field">
          <span>Cohost</span>
          <select value={persona} onChange={(e) => setPersona(e.target.value)}>
            {[...personas, ...made.filter((m) => !personas.some((p) => p.id === m.id))].map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <PersonaVersionNote versions={versions} personaId={persona} />
        <p className="today-note">{languageText(channel?.language, channel?.id)}</p>
        <button className="today-row" onClick={() => setMakingCohost(true)}>
          <strong>Make a new cohost</strong>
          <span>Describe it, and its personality, voice and art are made for you</span>
        </button>
        <label className="field">
          <span>Your name on this channel</span>
          <input value={creator} maxLength={24} onChange={(e) => setCreator(e.target.value)} placeholder="Joel" />
        </label>
        <div className="field">
          <span>Games it plays (none picked means any)</span>
          <div className="post-row">
            {formats.map((f) => (
              <button key={f} className={plays.includes(f) ? 'pill on' : 'pill'} onClick={() => setPlays(flip(plays, f))}>
                {f.replace(/-/g, ' ')}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Upload-Post profile its accounts are connected to</span>
          <input value={profile} maxLength={80} onChange={(e) => setProfile(e.target.value)} autoCapitalize="none" />
        </label>
        <div className="field">
          <span>Where it posts</span>
          <div className="post-row">
            {PLATFORMS.map(([id, label]) => (
              <button key={id} className={platforms.includes(id) ? 'pill on' : 'pill'} onClick={() => setPlatforms(flip(platforms, id))}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Posting times, 24-hour, separated by commas</span>
          <input value={times} onChange={(e) => setTimes(e.target.value)} inputMode="numeric" />
        </label>
        <div className="field">
          <span>Autopilot</span>
          <div className="post-row">
            <button className={auto ? 'pill' : 'pill on'} onClick={() => setAuto(false)}>
              Off: I tap Post
            </button>
            <button className={auto ? 'pill on' : 'pill'} onClick={() => setAuto(true)}>
              On: post the best for me
            </button>
          </div>
          {auto && (
            <>
              <label className="field">
                <span>At most this many a day</span>
                <input value={perDay} inputMode="numeric" maxLength={2} onChange={(e) => setPerDay(e.target.value.replace(/\D/g, ''))} />
              </label>
              <p className="today-note">After each session, the Shorts the reviewer was happy with go out at the next free posting times, without asking you. Ones it doubted, and full episodes, still wait for your tap.</p>
            </>
          )}
        </div>
        {problem && <p className="today-note bad">{problem}</p>}
        <div className="post-row">
          <button className="pill" disabled={busy} onClick={() => done(null)}>
            Cancel
          </button>
          <button className="pill on" disabled={busy || !name.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
