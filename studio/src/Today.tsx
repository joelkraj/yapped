import { useEffect, useState } from 'react';
import type { Persona } from '@yapped/shared';
import { ChannelForm, type Channel } from './Channels';
import { MemorySheet } from './Memory';
import { engineFetch } from './engine';
import { FirstUse } from './learning/FirstUse';
import { armNextSession } from './learning/prepared';
import { PhonePlan } from './today/PhonePlan';
import { bestTimesAge } from './today/view';

interface TodayChannel {
  id: string;
  name: string;
  persona: string;
  record: { deckId: string; title: string; format: string; reason: string }[];
  editing: { sessionId: string; step: string }[];
  failed: { sessionId: string; error: string }[];
  waiting: number;
  top: { sessionId: string; id: string; title: string; rank?: number; score?: number }[];
  scheduled: number;
  nextPostAt: string | null;
  postingProblem: string;
  autopost: { on: boolean; perDay: number; today: number };
  /** Views per platform, never added across platforms: each counts a view its own way. */
  results: { posts: number; views: Record<string, number>; unmeasured?: number; best: { title: string; platform: string; views: number } | null };
  picker: { firstPicks: { posted: number; decided: number }; otherPicks: { posted: number; decided: number } };
}

const big = (n: number) => n.toLocaleString();

/** Whether this device can be notified, and whether it already is. iPhones only allow it for an app on the home screen. */
function useNotifications() {
  const able = typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [state, setState] = useState<'unknown' | 'on' | 'off' | 'blocked' | 'unable'>(able ? 'unknown' : 'unable');
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (!able) return;
    if (Notification.permission === 'denied') return setState('blocked');
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.pushManager.getSubscription())
      .then((sub) => setState(sub ? 'on' : 'off'))
      .catch(() => setState('off'));
  }, [able]);
  const turnOn = async () => {
    setProblem('');
    try {
      if ((await Notification.requestPermission()) !== 'granted') return setState('blocked');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { key } = (await (await engineFetch('/api/push/key')).json()) as { key: string };
      const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
      const res = await engineFetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || 'The engine would not take it.');
      setState('on');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  return { state, problem, turnOn };
}

interface ChannelSchedule {
  id: string;
  times: { time: string; busy: number | null }[];
  suggested: string[];
  basedOn: string[];
  /** When Upload-Post was last asked for the busy hours (only on a press), or null. */
  bestTimesAt?: string | null;
  scheduled: { key: string; title: string; at: string; platforms: string[]; auto: boolean; episode: boolean }[];
  results: { time: string; platform: string; posts: number; averageViews: number }[];
}

const nice = (platform: string) => ({ tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' })[platform] ?? platform;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * What to do when you sit down: what to record, what is being cut, and which Shorts want a yes.
 * Picking something to record sets the game and closes the sheet, ready for the shutter.
 */
export function TodaySheet({
  close,
  play,
  review,
  pick,
  channelId,
  personas,
  formats,
}: {
  close(): void;
  play(deckId: string): void;
  review(channel: string): void;
  pick(channel: { id: string; name: string; persona: string }, many: boolean): void;
  channelId: string;
  personas: Persona[];
  formats: string[];
}) {
  const [settings, setSettings] = useState<Channel[]>([]);
  /** The channel being edited, 'new' for a new one, or null when the form is shut. */
  const [editing, setEditing] = useState<Channel | 'new' | null>(null);
  const [reload, setReload] = useState(0);
  /** The cohost whose memories are being looked at, or null. */
  const [remembering, setRemembering] = useState<{ persona: string; name: string } | null>(null);
  const [channels, setChannels] = useState<TodayChannel[] | null>(null);
  const [live, setLive] = useState<{ sessions: number; counted: number; unknownCalls?: number; hours: number; usd: number; perHour: number | null } | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const load = () =>
      engineFetch('/api/today')
        .then(async (res) => {
          const body = (await res.json()) as { channels?: TodayChannel[]; live?: typeof live; error?: string };
          if (!res.ok || !body.channels) throw new Error(body.error || 'The engine would not say what is on today.');
          setChannels(body.channels);
          setLive(body.live ?? null);
          setProblem('');
        })
        .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
    void load();
    void engineFetch('/api/channels')
      .then((r) => r.json())
      .then((list: Channel[]) => Array.isArray(list) && setSettings(list))
      .catch(() => undefined);
    // An edit in progress moves on by itself; keep the sheet in step with it.
    const timer = setInterval(() => void load(), 8000);
    return () => clearInterval(timer);
  }, [reload]);

  const notifications = useNotifications();
  const [stock, setStock] = useState<{ status: string; step?: string; channel?: string; error?: string } | null>(null);
  useEffect(() => {
    const load = () =>
      engineFetch('/api/plan/restock')
        .then((r) => r.json())
        .then((state: { status: string; step?: string }) => {
          setStock((was) => {
            // New games have just been finished: show them.
            if (was?.status === 'working' && state.status !== 'working') setReload((n) => n + 1);
            return state;
          });
        })
        .catch(() => undefined);
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);
  const restock = async (channel: string) => {
    const res = await engineFetch('/api/plan/restock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel, count: 3 }) });
    const body = (await res.json().catch(() => ({}))) as { status?: string; step?: string; error?: string };
    setStock(res.ok ? { status: body.status ?? 'working', step: body.step, channel } : { status: 'failed', error: body.error ?? 'That did not work.', channel });
  };
  const [plans, setPlans] = useState<ChannelSchedule[]>([]);
  const [planProblem, setPlanProblem] = useState('');
  useEffect(() => {
    void engineFetch('/api/schedule')
      .then((r) => r.json())
      .then((body: { channels?: ChannelSchedule[] }) => Array.isArray(body.channels) && setPlans(body.channels))
      .catch(() => undefined);
  }, [reload]);
  // The audience's busy hours come from Upload-Post only on this press: opening Today sends nothing.
  const [asking, setAsking] = useState(false);
  const askBestTimes = async () => {
    setAsking(true);
    setPlanProblem('');
    try {
      const res = await engineFetch('/api/schedule/best-times', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { channels?: ChannelSchedule[]; error?: string };
      if (!res.ok) setPlanProblem(body.error || 'That did not work.');
      else if (Array.isArray(body.channels)) setPlans(body.channels);
    } finally {
      setAsking(false);
    }
  };
  const act = async (path: string, body: unknown) => {
    setPlanProblem('');
    const res = await engineFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) setPlanProblem(((await res.json().catch(() => ({}))) as { error?: string }).error || 'That did not work.');
    setReload((n) => n + 1);
  };
  const retry = (sessionId: string) => void engineFetch(`/api/sessions/${sessionId}/produce`, { method: 'POST' });

  if (editing)
    return (
      <ChannelForm
        channel={editing === 'new' ? null : editing}
        personas={personas}
        formats={formats}
        done={(saved) => {
          setEditing(null);
          if (saved) setReload((n) => n + 1);
        }}
      />
    );
  if (remembering) return <MemorySheet persona={remembering.persona} name={remembering.name} close={() => setRemembering(null)} />;
  const many = (channels?.length ?? 0) > 1;

  return (
    <div className="sheet-back" onClick={close}>
      <div className="sheet today" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        {problem && <p className="today-note bad">{problem}</p>}
        <PhonePlan play={play} />
        <details className="today-first-use">
          <summary>First use: five steps</summary>
          <FirstUse
            compact
            recordOnPhone={(deckId, briefId) => {
              // The next take only, and only on this deck: a produced challenge. The take after it is ordinary again.
              armNextSession({ deckId, preset: 'produced-challenge', ...(briefId ? { briefId } : {}) });
              play(deckId);
            }}
          />
          <p className="today-note">The brief, preflight and the videos to review are on the computer's Today tab.</p>
        </details>
        {!channels && !problem && <p className="today-note">Loading…</p>}
        {channels?.map((c) => (
          <section key={c.id} className="today-channel">
            <div className="today-head">
              <h1>{many ? c.name : 'Today'}</h1>
              {many && c.id === channelId && <span className="pill on">Recording here</span>}
              <button
                className="pill"
                onClick={() => {
                  const found = settings.find((s) => s.id === c.id);
                  if (found) setEditing(found);
                }}
              >
                Edit
              </button>
            </div>
            {settings
              .find((s) => s.id === c.id)
              ?.problems.filter((p) => !/Upload-Post/.test(p))
              .map((p) => (
                <p key={p} className="today-note bad">
                  {p}
                </p>
              ))}

            <h2>Record next</h2>
            {c.record.map((idea) => (
              <button
                key={idea.deckId}
                className="today-row"
                onClick={() => {
                  pick(c, many);
                  play(idea.deckId);
                }}
              >
                <strong>{idea.title}</strong>
                <span>{idea.reason}</span>
              </button>
            ))}
            {!c.record.length && <p className="today-note">No games yet.</p>}
            {stock?.status === 'working' && stock.channel === c.id ? (
              <p className="today-note">{stock.step}… This takes a few minutes and carries on if you close this.</p>
            ) : (
              <button className="today-row" onClick={() => void restock(c.id)} disabled={stock?.status === 'working'}>
                <strong>Write 3 new games</strong>
                <span>Fresh themes picked for this channel, each a different kind of game</span>
              </button>
            )}
            {stock?.status === 'failed' && stock.channel === c.id && <p className="today-note bad">{stock.error ?? stock.step}</p>}

            {(c.editing.length > 0 || c.failed.length > 0) && <h2>Being edited</h2>}
            {c.editing.map((e) => (
              <div key={e.sessionId} className="today-row">
                <strong>{e.step}</strong>
                <span>Session {e.sessionId.slice(5, 16)}</span>
              </div>
            ))}
            {c.failed.map((f) => (
              <button key={f.sessionId} className="today-row" onClick={() => retry(f.sessionId)}>
                <strong>Edit failed. Tap to try again</strong>
                <span>{f.error}</span>
              </button>
            ))}

            <h2>To post</h2>
            {c.waiting > 0 ? (
              <button className="today-row go" onClick={() => review(c.id)}>
                <strong>
                  Review {c.waiting} video{c.waiting === 1 ? '' : 's'}
                </strong>
                <span>{c.top[0] ? `Best first: ${c.top[0].title}` : ''}</span>
              </button>
            ) : (
              <p className="today-note">Nothing waiting. Record a session and its Shorts show up here.</p>
            )}
            {(() => {
              const plan = plans.find((p) => p.id === c.id);
              const channel = settings.find((s) => s.id === c.id);
              if (!plan) return <p className="today-note">{c.scheduled ? `${c.scheduled} scheduled. Next goes out ${when(c.nextPostAt!)}.` : 'Nothing scheduled.'}</p>;
              const busy = (n: number | null) => (n === null ? '' : n >= 0.8 ? ' · busy' : n >= 0.5 ? ' · middling' : ' · quiet');
              return (
                <>
                  <h2>Schedule</h2>
                  {plan.scheduled.map((post) => (
                    <div key={post.key} className="today-row schedule-row">
                      <div>
                        <strong>{when(post.at)}</strong>
                        <span>
                          {post.auto ? 'Autopilot · ' : ''}
                          {post.episode ? 'Full episode · ' : ''}
                          {post.title}
                        </span>
                      </div>
                      <button className="pill" onClick={() => void act('/api/posts/cancel', { key: post.key, profileId: c.id })}>
                        Cancel
                      </button>
                    </div>
                  ))}
                  {!plan.scheduled.length && <p className="today-note">Nothing scheduled.</p>}
                  <p className="today-note">
                    Posts go out at {plan.times.map((t) => `${t.time}${busy(t.busy)}`).join(', ') || 'no set times'}
                    {plan.basedOn.length ? ` (how busy your ${plan.basedOn.map(nice).join(' and ')} audience is then)` : '. No platform has told us yet when your audience is around'}.
                  </p>
                  <div className="post-row">
                    <span className="today-note">Busy hours: {bestTimesAge(plan.bestTimesAt ?? null)}</span>
                    <button className="pill" disabled={asking} onClick={() => void askBestTimes()} title="Asks Upload-Post when your audience is online. Nothing is posted or changed.">
                      {asking ? 'Asking…' : 'Ask Upload-Post'}
                    </button>
                  </div>
                  {plan.suggested.length > 0 && channel && (
                    <button className="today-row" onClick={() => void act('/api/channels', { ...channel, posting: { ...channel.posting, times: plan.suggested } })}>
                      <strong>Switch to {plan.suggested.join(', ')}</strong>
                      <span>When your {plan.basedOn.map(nice).join(' and ')} audience is most online. Posts already scheduled keep their times.</span>
                    </button>
                  )}
                  {plan.results.length > 0 && <p className="today-note">Views per post so far: {plan.results.map((r) => `${r.time} ${nice(r.platform)} ${r.averageViews.toLocaleString()} (${r.posts})`).join(', ')}.</p>}
                  {planProblem && <p className="today-note bad">{planProblem}</p>}
                </>
              );
            })()}
            {c.autopost.on && (
              <p className="today-note">
                Autopilot is on: {c.autopost.today} of {c.autopost.perDay} posted for you in the last day.
              </p>
            )}
            {c.postingProblem && <p className="today-note bad">Posting is off: {c.postingProblem}</p>}

            <button className="today-row" onClick={() => setRemembering({ persona: c.persona, name: personas.find((p) => p.id === c.persona)?.name ?? c.persona })}>
              <strong>What {personas.find((p) => p.id === c.persona)?.name ?? 'your cohost'} remembers</strong>
              <span>Read it, take out what is wrong, or tell it something</span>
            </button>

            {(c.results.posts > 0 || c.picker.firstPicks.decided > 0) && <h2>How it is going</h2>}
            {c.results.posts > 0 && (
              <div className="today-row">
                <strong>
                  {Object.keys(c.results.views).length
                    ? Object.entries(c.results.views)
                        .map(([platform, n]) => `${big(n)} ${nice(platform)} views`)
                        .join(', ')
                    : 'No views measured yet'}{' '}
                  on {c.results.posts} post{c.results.posts === 1 ? '' : 's'} this week
                </strong>
                <span>{c.results.best ? `Best: ${c.results.best.title} (${big(c.results.best.views)} on ${nice(c.results.best.platform)})` : 'No numbers back yet'}</span>
              </div>
            )}
            {c.picker.firstPicks.decided > 0 && (
              <p className="today-note">
                You posted {c.picker.firstPicks.posted} of the picker's {c.picker.firstPicks.decided} first picks
                {c.picker.otherPicks.decided > 0 ? `, and ${c.picker.otherPicks.posted} of its ${c.picker.otherPicks.decided} others` : ''}.
              </p>
            )}
          </section>
        ))}
        {live && live.sessions > 0 && (
          <p className="today-note">
            Live voice this week: {live.hours < 1 ? `${Math.round(live.hours * 60)} minutes` : `${live.hours.toFixed(1)} hours`} over {live.sessions} session{live.sessions === 1 ? '' : 's'}, about ${live.usd.toFixed(2)}
            {live.unknownCalls ? ` + ${live.unknownCalls} call${live.unknownCalls === 1 ? '' : 's'} of unknown cost` : ''}
            {live.perHour !== null ? ` ($${live.perHour.toFixed(2)} an hour${live.unknownCalls ? ', not counting those' : ''})` : ''}
            {live.counted < live.sessions ? '. Partly worked out from minutes, not counted by the voice service.' : '.'}
          </p>
        )}
        {notifications.state === 'off' && (
          <button className="today-row" onClick={() => void notifications.turnOn()}>
            <strong>Tell me when my Shorts are ready</strong>
            <span>A notification on this phone when a session has been cut</span>
          </button>
        )}
        {notifications.state === 'on' && <p className="today-note">This phone is told when a session has been cut.</p>}
        {notifications.state === 'blocked' && <p className="today-note">Notifications are blocked for Yapped on this phone. Allow them in the phone's Settings to be told when Shorts are ready.</p>}
        {notifications.state === 'unable' && <p className="today-note">To be told when Shorts are ready, add Yapped to your home screen (Share, then Add to Home Screen) and open it from there.</p>}
        {notifications.problem && <p className="today-note bad">{notifications.problem}</p>}
        {channels && (
          <button className="today-row" onClick={() => setEditing('new')}>
            <strong>Add a channel</strong>
            <span>Another show, with its own cohost, games and accounts</span>
          </button>
        )}
      </div>
    </div>
  );
}
