import { useEffect, useRef, useState } from 'react';
import type { AuctionState, CaptureReport, DeckSummary, GameAction, GameState, LiveModelInfo, Persona, WhoAmIState } from '@yapped/shared';
import { LIVE_VOICES } from '@yapped/shared';
import type { SavedRecording } from './live-session';

/** Whether the studio is on a phone: a narrow screen worked by touch. The full studio can be asked for instead. */
export function usePhone(): [boolean, (full: boolean) => void] {
  const query = '(max-width: 760px), (pointer: coarse) and (max-width: 1024px)';
  const [narrow, setNarrow] = useState(() => matchMedia(query).matches);
  const [full, setFull] = useState(() => sessionStorage.getItem('fullStudio') === '1');
  useEffect(() => {
    const media = matchMedia(query);
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return [
    narrow && !full,
    (wanted) => {
      sessionStorage.setItem('fullStudio', wanted ? '1' : '0');
      setFull(wanted);
    },
  ];
}

export const deckLabel = (d: DeckSummary) => (d.format === 'who-am-i' ? `Who am I: ${d.title}` : `Blind auction: ${d.title}`);

type Line = { who: 'you' | 'cohost' | 'producer' | 'reader'; text: string; open: boolean };

export interface PhoneProps {
  status: 'idle' | 'connecting' | 'live' | 'saving';
  error: string;
  notes: string[];
  lines: Line[];
  game: GameState | null;
  cohostName: string;
  persona: Persona | undefined;
  personas: Persona[];
  personaId: string;
  setPersonaId(id: string): void;
  decks: DeckSummary[];
  deckId: string;
  setDeckId(id: string): void;
  models: LiveModelInfo[];
  model: string;
  setModel(id: string): void;
  voice: string;
  setVoice(voice: string): void;
  reads: string;
  setReads(reads: string): void;
  record: string;
  setRecord(record: string): void;
  creatorName: string;
  setCreatorName(name: string): void;
  setup: string;
  setSetup(setup: string): void;
  ease: number;
  changeEase(value: number): void;
  pace: number;
  changePace(value: number): void;
  start(): void;
  end(): void;
  act(action: GameAction): void;
  result: { report: CaptureReport | null; saved: SavedRecording | null } | null;
  clearResult(): void;
  /** The camera and mic, open for as long as the screen is. */
  stage: MediaStream | null;
  stageProblem: string;
  openStage(): void;
  flip(): void;
  mirrored: boolean;
  openFullStudio(): void;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/**
 * The studio on a phone: the camera fills the screen, the game sits over the top of it, the cohost and
 * what it is saying sit over the bottom, and one button starts and stops. Everything that is a choice
 * rather than part of the take lives in a sheet behind the gear.
 */
export function PhoneLive(p: PhoneProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [sheet, setSheet] = useState<'none' | 'settings'>('none');
  const [seconds, setSeconds] = useState(0);
  const live = p.status === 'live';
  const busy = p.status !== 'idle';

  useEffect(() => {
    if (video.current && video.current.srcObject !== p.stage) video.current.srcObject = p.stage;
  }, [p.stage]);

  useEffect(() => {
    if (!live) return setSeconds(0);
    const began = Date.now();
    const timer = setInterval(() => setSeconds((Date.now() - began) / 1000), 500);
    return () => clearInterval(timer);
  }, [live]);

  const spoken = p.lines.filter((line) => (line.who === 'cohost' || line.who === 'you') && line.text);
  const cohostLine = spoken.filter((line) => line.who === 'cohost').at(-1);
  const yourLine = spoken.at(-1)?.who === 'you' ? spoken.at(-1) : undefined;
  const talking = !!p.lines.at(-1) && p.lines.at(-1)!.who === 'cohost' && p.lines.at(-1)!.open;
  const deck = p.decks.find((d) => d.id === p.deckId);

  return (
    <div className="phone">
      <video ref={video} className={p.mirrored ? 'phone-cam mirrored' : 'phone-cam'} autoPlay muted playsInline />
      {!p.stage && (
        <div className="phone-nocam">
          <p>{p.stageProblem || 'Yapped needs your camera and microphone.'}</p>
          <button onClick={p.openStage}>Turn on camera</button>
        </div>
      )}

      <div className="phone-top">
        <div className="phone-bar">
          <span className={live ? 'pill rec' : 'pill'}>
            {p.status === 'idle' && (p.record === 'on' ? 'Ready' : 'Ready · not recording')}
            {p.status === 'connecting' && 'Connecting…'}
            {live && `${p.record === 'on' ? '● ' : ''}${clock(seconds)}`}
            {p.status === 'saving' && 'Saving…'}
          </span>
          <span className="phone-bar-right">
            <button className="round" onClick={p.flip} disabled={busy} aria-label="Flip the camera">
              ⟲
            </button>
            <button className="round" onClick={() => setSheet('settings')} aria-label="Settings">
              ⚙
            </button>
          </span>
        </div>
        {p.error && <p className="toast bad">{p.error}</p>}
        {p.notes.map((note) => (
          <p key={note} className="toast">
            {note}
          </p>
        ))}
        {p.game?.format === 'who-am-i' && <WhoAmIHud game={p.game} cohostName={p.cohostName} />}
        {p.game?.format === 'blind-auction' && <AuctionHud game={p.game} cohostName={p.cohostName} />}
        {!p.game && p.status === 'idle' && (
          <button className="pill game-pick" onClick={() => setSheet('settings')}>
            {deck ? deckLabel(deck) : 'No game, just talk'} ▾
          </button>
        )}
      </div>

      <div className="phone-bottom">
        {busy && (
          <div className="phone-talk">
            <img className={talking ? 'face talking' : 'face'} src="/icon-192.png" alt="" />
            <div className="said">
              {cohostLine && (
                <p>
                  <strong>{p.cohostName}</strong> {cohostLine.text}
                </p>
              )}
              {yourLine && <p className="mine">{yourLine.text}</p>}
              {!cohostLine && !yourLine && <p className="mine">{live ? 'Just talk. Talk over it to cut it off.' : ''}</p>}
            </div>
          </div>
        )}
        {live && p.game?.format === 'who-am-i' && <WhoAmIControls game={p.game} cohostName={p.cohostName} act={p.act} />}
        {live && p.game?.format === 'blind-auction' && <AuctionControls game={p.game} act={p.act} />}
        <div className="phone-shutter">
          {p.status === 'idle' ? (
            <button className="shutter" onClick={p.start} disabled={!p.personaId || !p.stage} aria-label={p.deckId ? 'Start the game' : 'Start talking'} />
          ) : (
            <button className="shutter on" onClick={p.end} disabled={p.status === 'saving'} aria-label="End the session" />
          )}
        </div>
        {p.status === 'idle' && <p className="hint">Headphones are best. Tap to start{deck ? ` ${deck.title}` : ''}.</p>}
      </div>

      {sheet === 'settings' && (
        <div className="sheet-back" onClick={() => setSheet('none')}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <h2>Game</h2>
            <label className="field">
              <span>What you are playing</span>
              <select value={p.deckId} onChange={(e) => p.setDeckId(e.target.value)} disabled={busy}>
                <option value="">No game, just talk</option>
                {p.decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {deckLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            {!p.deckId && (
              <label className="field">
                <span>What the show is right now</span>
                <textarea rows={3} value={p.setup} onChange={(e) => p.setSetup(e.target.value)} disabled={busy} />
              </label>
            )}
            {deck?.format === 'blind-auction' && (
              <label className="field">
                <span>Who reads the items</span>
                <select value={p.reads} onChange={(e) => p.setReads(e.target.value)} disabled={busy}>
                  <option value="reader">A reader's voice</option>
                  <option value="cohost">{p.cohostName} reads them, and plays</option>
                </select>
              </label>
            )}
            <label className="field slider">
              <span>
                Producer pace: <strong>{p.pace}</strong>
              </span>
              <input type="range" min={1} max={100} value={p.pace} onChange={(e) => p.changePace(Number(e.target.value))} />
            </label>

            <h2>Cohost</h2>
            <label className="field">
              <span>Who</span>
              <select value={p.personaId} onChange={(e) => p.setPersonaId(e.target.value)} disabled={busy}>
                {p.personas.map((persona) => (
                  <option key={persona.id} value={persona.id}>
                    {persona.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>What it calls you</span>
              <input value={p.creatorName} maxLength={24} onChange={(e) => p.setCreatorName(e.target.value)} disabled={busy} placeholder="A name or nickname" />
            </label>
            <label className="field">
              <span>Voice model</span>
              <select value={p.model} onChange={(e) => p.setModel(e.target.value)} disabled={busy}>
                {p.models.map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.ready}>
                    {m.label}
                    {m.ready ? '' : ' (no key)'}
                  </option>
                ))}
              </select>
            </label>
            {p.model === 'grok' && (
              <label className="field">
                <span>Voice</span>
                <select value={p.voice} onChange={(e) => p.setVoice(e.target.value)} disabled={busy}>
                  <option value="">Its own ({p.persona?.liveVoice ?? 'rex'})</option>
                  {LIVE_VOICES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field slider">
              <span>
                How easily you talk over it: <strong>{p.ease}</strong>
              </span>
              <input type="range" min={1} max={100} value={p.ease} onChange={(e) => p.changeEase(Number(e.target.value))} />
            </label>

            <h2>Recording</h2>
            <label className="check">
              <input type="checkbox" checked={p.record === 'on'} onChange={(e) => p.setRecord(e.target.checked ? 'on' : 'off')} disabled={busy} />
              Record this session to my computer
            </label>
            <div className="row">
              <button onClick={() => setSheet('none')}>Done</button>
              <button className="ghost" onClick={p.openFullStudio}>
                Open the full studio
              </button>
            </div>
          </div>
        </div>
      )}

      {p.result && (
        <div className="sheet-back">
          <div className="sheet">
            <div className="sheet-grip" />
            <h2>{p.result.saved?.onTimeline ? 'Saved to your computer' : 'Recording incomplete'}</h2>
            <ul className="saved">
              <li>
                <strong>Camera</strong>
                <span>{p.result.report ? `${p.result.report.cam.width}×${p.result.report.cam.height}, ${clock(p.result.report.cam.durationSec)}` : 'not saved'}</span>
              </li>
              <li>
                <strong>Your mic</strong>
                <span>{p.result.report ? clock(p.result.report.mic.durationSec) : 'not saved'}</span>
              </li>
              <li>
                <strong>{p.cohostName}</strong>
                <span>{p.result.saved ? clock(p.result.saved.cohostVoiceSec) : 'not saved'}</span>
              </li>
            </ul>
            {p.result.report?.checks.filter((c) => !c.pass).map((c) => (
              <p key={c.name} className="error">
                {c.name}: {c.detail}
              </p>
            ))}
            <p className="meta">{p.result.saved?.projectDir ?? p.result.report?.projectDir ?? 'Nothing was written.'}</p>
            <div className="row">
              <button onClick={p.clearResult}>Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function WhoAmIHud({ game, cohostName }: { game: WhoAmIState; cohostName: string }) {
  const over = game.phase === 'solved' || game.phase === 'finished';
  const won = game.lastResult?.winner;
  return (
    <div className="hud">
      <div className="hud-row">
        <div className={over && won === 'cohost' ? 'card won' : 'card'}>
          <span>{cohostName} is</span>
          <strong>{game.cards.cohost?.name ?? '?'}</strong>
        </div>
        <div className={over && won === 'creator' ? 'card won' : 'card'}>
          <span>You are</span>
          <strong>{game.cards.creator?.name ?? '?'}</strong>
        </div>
      </div>
      <p className="hud-line">
        {game.round > 0 ? `Round ${game.round}/${game.rounds}` : `${game.rounds} rounds`} · You {game.score.creator} – {game.score.cohost} {cohostName}
        {game.phase === 'intro' && ' · cards coming up'}
        {over && (won ? ` · ${won === 'creator' ? 'you' : cohostName} got it` : ' · skipped')}
        {game.phase === 'finished' && ' · game over'}
      </p>
    </div>
  );
}

function WhoAmIControls({ game, cohostName, act }: { game: WhoAmIState; cohostName: string; act: (action: GameAction) => void }) {
  const asking = game.phase === 'asking';
  if (game.phase === 'finished') return null;
  return (
    <div className="chips">
      {asking && <button onClick={() => act({ kind: 'got-it', by: 'creator' })}>I got mine</button>}
      {asking && <button onClick={() => act({ kind: 'got-it', by: 'cohost' })}>{cohostName} got it</button>}
      <button onClick={() => act({ kind: 'next' })}>{asking ? 'Skip' : 'Deal the cards'}</button>
    </div>
  );
}

function AuctionHud({ game, cohostName }: { game: AuctionState; cohostName: string }) {
  const { current, highBid, phase, lastResult } = game;
  const headline =
    phase === 'intro'
      ? 'First item coming up'
      : phase === 'finished'
        ? 'Auction over'
        : phase === 'sold' && lastResult
          ? `${lastResult.winner === 'creator' ? 'Yours' : `${cohostName}'s`} for $${lastResult.price}`
          : phase === 'sold'
            ? 'No takers'
            : highBid
              ? `$${highBid.amount} · ${highBid.by === 'creator' ? 'you' : cohostName}`
              : 'Open: say a number';
  return (
    <div className="hud">
      <div className="hud-row">
        <div className="card wide">
          <span>
            {game.itemNumber > 0 ? `Item ${game.itemNumber}/${game.itemCount}` : game.title} · {headline}
          </span>
          <strong>{current?.name ?? (phase === 'finished' ? 'Final lineups' : '?')}</strong>
        </div>
      </div>
      <p className="hud-line">
        You ${game.players.creator.budget} ({game.players.creator.lineup.length}) · {cohostName} ${game.players.cohost.budget} ({game.players.cohost.lineup.length})
      </p>
    </div>
  );
}

function AuctionControls({ game, act }: { game: AuctionState; act: (action: GameAction) => void }) {
  const minimum = (game.highBid?.amount ?? 0) + 1;
  const [amount, setAmount] = useState(minimum);
  useEffect(() => setAmount(minimum), [minimum]);
  const bidding = game.phase === 'bidding';
  if (game.phase === 'finished') return null;
  return (
    <div className="chips">
      {bidding && (
        <>
          <button onClick={() => setAmount((value) => Math.max(minimum, value - 1))} aria-label="Lower">
            −
          </button>
          <button className="strong" onClick={() => act({ kind: 'bid', amount })} disabled={amount > game.players.creator.budget}>
            Bid ${amount}
          </button>
          <button onClick={() => setAmount((value) => Math.min(game.players.creator.budget, value + 1))} aria-label="Raise">
            +
          </button>
          {game.highBid?.by === 'cohost' && <button onClick={() => act({ kind: 'let-go' })}>Let it go</button>}
        </>
      )}
      <button onClick={() => act({ kind: 'next' })}>Next item</button>
    </div>
  );
}
