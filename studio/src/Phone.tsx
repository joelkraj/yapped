import { ChatSource } from './Chat';
import { useEffect, useRef, useState } from 'react';
import type { AuctionState, CaptureReport, DeckSummary, DuelState, GameAction, GameState, LiveModelInfo, Persona, RankingState, WhoAmIState, TopTenState } from '@yapped/shared';
import { LIVE_VOICES } from '@yapped/shared';
import type { SavedRecording } from './live-session';
import { ShortsFeed } from './Shorts';
import { TodaySheet } from './Today';
import { Picture } from './Picture';
import { DenWindow } from './Den';
import { cohostTalking, onPhone, type Line } from './lines';
import { PhoneDirector } from './production/PhoneDirector';
import { PhoneNotes } from './production/PhoneNotes';

/** Whether the studio is on a phone: a narrow screen worked by touch. The full studio can be asked for instead. */
const PHONE_QUERY = '(max-width: 760px), (pointer: coarse) and (max-width: 1024px)';

/** Whether the Live screen is showing its phone layout right now (read once, outside React). */
export function phoneLayoutNow(): boolean {
  try {
    return matchMedia(PHONE_QUERY).matches && sessionStorage.getItem('fullStudio') !== '1';
  } catch {
    return false;
  }
}

export function usePhone(): [boolean, (full: boolean) => void] {
  const query = PHONE_QUERY;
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

/** The formats a new game can be written in. 'mystery' is the auction draft with its category kept from both players. */
export const NEW_GAMES: { id: string; label: string; hint: string }[] = [
  { id: 'mystery', label: 'Mystery draft (secret category)', hint: 'Theme (optional): leave it empty for a surprise' },
  { id: 'blind-auction', label: 'Auction draft', hint: 'Theme: doomsday bunker, NBA starting five…' },
  { id: 'blind-ranking', label: 'Blind ranking', hint: 'Theme: fast food, Marvel villains…' },
  { id: 'who-am-i', label: 'Who am I', hint: 'Theme: basketball players, Disney characters…' },
  { id: 'top-ten', label: 'Guess the top 10', hint: 'Theme: superheroes, video games, countries…' },
  { id: 'scale-battle', label: 'Guessing scale battle', hint: 'Theme: food, animals, NFL players…' },
  { id: 'guess-number', label: 'Guess the number', hint: 'Theme: age, salary, price of a house…' },
];

/** How a deck reads in the game picker. A secret deck arrives with nothing in it to give away. */
export function deckLabel(d: DeckSummary): string {
  switch (d.format) {
    case 'who-am-i':
      return `Who am I: ${d.title} (${d.rounds ?? 3} rounds)`;
    case 'scale-battle':
      return `Scale battle: ${d.noun} (${d.rounds ?? 2} rounds)`;
    case 'guess-number':
      return `Guess the number: ${d.noun} (${d.rounds ?? 2} rounds)`;
    case 'blind-ranking':
      return `Blind ranking: ${d.topic} (${d.slots ?? 5} ranks)`;
    case 'top-ten':
      return `${d.title} (${d.lists.length} lists, one each)`;
    case 'blind-auction':
      return d.secret ? `${d.title} (secret category, $${d.budget} each)` : `${d.style === 'draft' ? 'Draft' : 'Blind auction'}: ${d.title} ($${d.budget} each, ${d.itemsPerGame ?? d.itemCount} items)`;
  }
}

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
  channelId: string;
  /** The channel's name, when there is more than one to tell apart. */
  channelName: string;
  setChannel(channel: { id: string; name: string; persona: string }, many: boolean): void;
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
  /** How Who Am I is played: 'turns' (a card at a time) or 'together' (a card on each head at once). */
  whoStyle: string;
  setWhoStyle(style: string): void;
  record: string;
  setRecord(record: string): void;
  creatorName: string;
  setCreatorName(name: string): void;
  /** Where the cohost hears the stream's chat from: '' for nowhere, 'restream' for every chat Restream gathers. */
  chatSource: string;
  setChatSource(source: string): void;
  /** Whether the cohost may see the camera (a still every few seconds), and whether the voice model in use can see at all. */
  cohostSees: boolean;
  setCohostSees(on: boolean): void;
  canSee: boolean;
  /** Whether the cohost makes small sounds ("mm", a short laugh) while the creator talks. */
  murmurs: boolean;
  setMurmurs(on: boolean): void;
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
  /** Making a new game: the format picked, the theme typed, and whether the engine is writing it now. */
  newGame: string;
  setNewGame(id: string): void;
  theme: string;
  setTheme(theme: string): void;
  writing: boolean;
  writeGame(): void;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/**
 * The studio on a phone: the camera fills the screen, the game sits over the top of it, the cohost and
 * what it is saying sit over the bottom, and one button starts and stops. Everything that is a choice
 * rather than part of the take lives in a sheet behind the gear.
 */
export function PhoneLive(p: PhoneProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [sheet, setSheet] = useState<'none' | 'settings' | 'shorts' | 'today'>('none');
  const [seconds, setSeconds] = useState(0);
  const [reviewing, setReviewing] = useState('');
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

  // Which lines sit beside the cohost's window (see onPhone: nothing moves under a sentence being said).
  const { cohost: cohostLine, you: yourLine, hint } = onPhone(p.lines);
  const talking = cohostTalking(p.lines);
  // A ruling from the producer ("Your $1 doesn't count", "Rank it first") stays up for a few seconds.
  // The phone used to have nowhere to show one.
  const ruling = [...p.lines].reverse().find((line) => line.who === 'producer' && !!line.at && Date.now() - line.at < 6000);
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
        <PhoneDirector live={live} />
        <div className="phone-bar">
          <span className={live ? 'pill rec' : 'pill'}>
            {p.status === 'idle' && `${p.channelName ? `${p.channelName} · ` : ''}${p.record === 'on' ? 'Ready' : 'Not recording'}`}
            {p.status === 'connecting' && 'Connecting…'}
            {live && `${p.record === 'on' ? '● ' : ''}${clock(seconds)}`}
            {p.status === 'saving' && 'Saving…'}
          </span>
          <span className="phone-bar-right">
            {!busy && (
              <button className="pill" onClick={() => setSheet('today')}>
                Today
              </button>
            )}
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
        {(p.game?.format === 'scale-battle' || p.game?.format === 'guess-number') && <DuelHud game={p.game} cohostName={p.cohostName} />}
        {p.game?.format === 'blind-ranking' && <RankingHud game={p.game} cohostName={p.cohostName} />}
        {p.game?.format === 'top-ten' && <TopTenHud game={p.game} cohostName={p.cohostName} />}
        {!p.game && p.status === 'idle' && (
          <button className="pill game-pick" onClick={() => setSheet('settings')}>
            {deck ? deckLabel(deck) : 'No game, just talk'} ▾
          </button>
        )}
        {/* The producer's notes: the hook and both plays before Start, one line to tap while recording. */}
        <PhoneNotes deckId={p.deckId} live={busy} />
      </div>

      <div className="phone-bottom">
        {busy && (
          <div className="phone-talk">
            <DenWindow personaId={p.personaId} talking={talking} game={p.game} />
            <div className="said">
              {cohostLine && (
                <p>
                  <strong>{p.cohostName}</strong> {cohostLine.text}
                </p>
              )}
              {ruling && <p className="ruling">{ruling.text}</p>}
              {yourLine && <p className="mine">{yourLine.text}</p>}
              {hint && <p className="mine">{live ? 'Just talk. Talk over it to cut it off.' : ''}</p>}
            </div>
          </div>
        )}
        {live && p.game?.format === 'who-am-i' && <WhoAmIControls game={p.game} cohostName={p.cohostName} act={p.act} />}
        {live && p.game?.format === 'blind-auction' && <AuctionControls game={p.game} cohostName={p.cohostName} act={p.act} />}
        {live && (p.game?.format === 'scale-battle' || p.game?.format === 'guess-number') && <DuelControls game={p.game} cohostName={p.cohostName} act={p.act} />}
        {live && p.game?.format === 'blind-ranking' && <RankingControls game={p.game} act={p.act} />}
        {live && p.game?.format === 'top-ten' && <TopTenControls game={p.game} cohostName={p.cohostName} act={p.act} />}
        <div className="phone-shutter">
          {p.status === 'idle' ? (
            <button className="shutter" onClick={p.start} disabled={!p.personaId || !p.stage} aria-label={p.deckId ? 'Start the game' : 'Start talking'} />
          ) : (
            <button className="shutter on" onClick={p.end} disabled={p.status === 'saving'} aria-label="End the session" />
          )}
        </div>
        {p.status === 'idle' && <p className="hint">Headphones are best. Tap to start{deck ? ` ${deck.title}` : ''}.</p>}
      </div>

      {sheet === 'shorts' && <ShortsFeed close={() => setSheet('today')} channel={reviewing} />}
      {sheet === 'today' && (
        <TodaySheet
          close={() => setSheet('none')}
          personas={p.personas}
          formats={[...new Set(p.decks.map((d) => d.format))]}
          channelId={p.channelId}
          pick={p.setChannel}
          review={(channel) => {
            setReviewing(channel);
            setSheet('shorts');
          }}
          play={(deckId) => {
            p.setDeckId(deckId);
            setSheet('none');
          }}
        />
      )}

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
            <div className="field">
              <span>Or make a new one. The items stay sealed, so you play it blind.</span>
              <select value={p.newGame} onChange={(e) => p.setNewGame(e.target.value)} disabled={busy || p.writing} aria-label="Format of the new game">
                {NEW_GAMES.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
              <input className="say" value={p.theme} maxLength={60} onChange={(e) => p.setTheme(e.target.value)} disabled={busy || p.writing} placeholder={NEW_GAMES.find((g) => g.id === p.newGame)?.hint} aria-label="Theme of the new game" enterKeyHint="done" />
              <button onClick={p.writeGame} disabled={busy || p.writing || (p.newGame !== 'mystery' && !p.theme.trim())}>
                {p.writing ? 'Writing the game…' : 'Make the game'}
              </button>
            </div>
            {!p.deckId && (
              <label className="field">
                <span>What the show is right now</span>
                <textarea rows={3} value={p.setup} onChange={(e) => p.setSetup(e.target.value)} disabled={busy} />
              </label>
            )}
            {deck?.format === 'who-am-i' && (
              <label className="field">
                <span>How it is played</span>
                <select value={p.whoStyle} onChange={(e) => p.setWhoStyle(e.target.value)} disabled={busy}>
                  <option value="turns">A turn each, with a tally</option>
                  <option value="together">Together, a card on each head</option>
                </select>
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
            <ChatSource value={p.chatSource} onChange={p.setChatSource} disabled={busy} cohost={p.cohostName} />
            <label className="check">
              <input type="checkbox" checked={p.murmurs} onChange={(e) => p.setMurmurs(e.target.checked)} disabled={busy} />
              <span>{p.cohostName} makes small sounds while you talk ("mm", a short laugh)</span>
            </label>
            {p.canSee && (
              <label className="check">
                <input type="checkbox" checked={p.cohostSees} onChange={(e) => p.setCohostSees(e.target.checked)} disabled={busy} />
                <span>{p.cohostName} can see you: a still from the camera every few seconds</span>
              </label>
            )}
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

/** A player's tally in a game played a turn at a time: the questions each card took, or that it was given up on. */
const tallyOf = (list: { questions: number; gaveUp: boolean }[] | undefined) => (list ?? []).map((one) => (one.gaveUp ? 'gave up' : String(one.questions))).join(', ') || '–';

function WhoAmIHud({ game, cohostName }: { game: WhoAmIState; cohostName: string }) {
  const over = game.phase === 'solved' || game.phase === 'finished';
  const won = game.lastResult?.winner;
  if (game.tally) {
    // A turn at a time: one card, on whoever is guessing. Theirs is shown; the creator's own is not until it is settled.
    const mine = game.guesser === 'creator';
    const shown = mine ? game.cards.creator : game.cards.cohost;
    const asked = game.guesser ? game.questions[game.guesser] : 0;
    return (
      <div className="hud">
        <div className="hud-row">
          <div className={over && won ? 'card won wide' : 'card wide'}>
            <Picture item={shown} />
            <span>{game.phase === 'intro' ? 'First card coming up' : mine ? 'You are' : `${cohostName} is`}</span>
            <strong>{game.phase === 'intro' ? '' : (shown?.name ?? '?')}</strong>
          </div>
        </div>
        <p className="hud-line">
          {game.phase === 'asking' && `${mine ? 'You ask' : `${cohostName} asks`} · ${asked} asked · `}
          {over && (won ? `${won === 'creator' ? 'You' : cohostName} got it · ` : `${mine ? 'You' : cohostName} gave up · `)}
          You {tallyOf(game.tally.creator)} | {cohostName} {tallyOf(game.tally.cohost)}
          {game.phase === 'finished' && ' · game over'}
        </p>
      </div>
    );
  }
  return (
    <div className="hud">
      <div className="hud-row">
        <div className={over && won === 'cohost' ? 'card won' : 'card'}>
          <Picture item={game.cards.cohost} />
          <span>{cohostName} is</span>
          <strong>{game.cards.cohost?.name ?? '?'}</strong>
        </div>
        <div className={over && won === 'creator' ? 'card won' : 'card'}>
          <Picture item={game.cards.creator} />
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
  if (game.tally) {
    const mine = game.guesser === 'creator';
    return (
      <div className="chips">
        {asking && <button onClick={() => act({ kind: 'got-it', by: mine ? 'creator' : 'cohost' })}>{mine ? 'I got it' : `${cohostName} got it`}</button>}
        {asking && <button onClick={() => act({ kind: 'give-up' })}>{mine ? 'I give up' : `${cohostName} gives up`}</button>}
        {!asking && <button onClick={() => act({ kind: 'next' })}>Next card</button>}
      </div>
    );
  }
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
        : phase === 'choosing'
          ? game.chooser === 'creator'
            ? `${cohostName} is broke: keep it or give it?`
            : `You are broke: ${cohostName} decides`
          : phase === 'sold' && lastResult
            ? // (In a build-off a thing gone for nothing was handed out, or given away by a player with money to one without: nothing is bid down to $0 there.)
              !game.secret && !lastResult.price
              ? `Handed to ${lastResult.winner === 'creator' ? 'you' : cohostName}`
              : `${lastResult.winner === 'creator' ? 'Yours' : `${cohostName}'s`} for ${lastResult.price ? `$${lastResult.price}` : 'nothing'}`
          : phase === 'sold'
            ? 'No takers'
            : highBid
              ? `$${highBid.amount} · ${highBid.by === 'creator' ? 'you' : cohostName}`
              : 'Open: say a number';
  return (
    <div className="hud">
      <div className="hud-row">
        <div className="card wide">
          <Picture item={current} />
          <span>
            {game.itemNumber > 0 ? `Item ${game.itemNumber}/${game.itemCount}` : game.title} · {headline}
          </span>
          <strong>{current?.name ?? (phase === 'finished' ? (game.secret && game.goal ? `It was: ${game.goal}` : 'Final lineups') : '?')}</strong>
        </div>
      </div>
      {phase === 'finished' ? (
        <div className="hud-row">
          {(['creator', 'cohost'] as const).map((who) => (
            <div key={who} className="card list">
              <span>{who === 'creator' ? 'You' : cohostName}</span>
              <ol>
                {game.players[who].lineup.map((slot) => (
                  <li key={slot.item.id}>
                    <Picture item={slot.item} small />
                    {slot.item.name}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      ) : (
        <p className="hud-line">
          You ${game.players.creator.budget} ({game.players.creator.lineup.length}
          {game.style === 'draft' ? `/${game.slots}` : ''}) · {cohostName} ${game.players.cohost.budget} ({game.players.cohost.lineup.length}
          {game.style === 'draft' ? `/${game.slots}` : ''}){game.secret ? ' · category secret' : ''}
        </p>
      )}
    </div>
  );
}

function AuctionControls({ game, cohostName, act }: { game: AuctionState; cohostName: string; act: (action: GameAction) => void }) {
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
      {game.phase === 'choosing' && game.chooser === 'creator' && (
        <>
          <button className="strong" onClick={() => act({ kind: 'keep' })}>
            Keep it
          </button>
          <button onClick={() => act({ kind: 'give' })}>Give it to {cohostName}</button>
        </>
      )}
      <button onClick={() => act({ kind: 'next' })}>Next item</button>
    </div>
  );
}

/** A duel of secrets over the camera: your own secret, a blank for the cohost's, and the last thing each of you tried. */
function DuelHud({ game, cohostName }: { game: DuelState; cohostName: string }) {
  const over = game.phase === 'solved' || game.phase === 'finished';
  const won = game.lastResult?.winner;
  const last = (who: 'creator' | 'cohost') => {
    const entry = game.tries[who].at(-1);
    return entry ? `${entry.text}${entry.score === null ? '' : ` ${entry.score}`}` : '';
  };
  return (
    <div className="hud">
      <div className="hud-row">
        <div className={over && won === 'creator' ? 'card won' : 'card'}>
          <Picture item={game.secrets.creator} />
          <span>Your secret {game.noun}</span>
          <strong>{game.secrets.creator?.name ?? '?'}</strong>
        </div>
        <div className={over && won === 'cohost' ? 'card won' : 'card'}>
          <Picture item={game.secrets.cohost} />
          <span>
            {cohostName}'s {game.noun}
          </span>
          <strong>{game.secrets.cohost?.name ?? '?'}</strong>
        </div>
      </div>
      <p className="hud-line">
        {game.round > 0 ? `Round ${game.round}/${game.rounds}` : `${game.rounds} rounds`} · You {game.score.creator} – {game.score.cohost} {cohostName}
        {game.phase === 'intro' && ' · secrets coming up'}
        {over && (won ? ` · ${won === 'creator' ? 'you' : cohostName} got it` : ' · skipped')}
        {game.phase === 'finished' && ' · game over'}
      </p>
      {game.phase === 'guessing' && (last('creator') || last('cohost')) && (
        <p className="hud-line">
          {last('creator') && `You tried ${last('creator')}`}
          {last('creator') && last('cohost') && ' · '}
          {last('cohost') && `${cohostName} tried ${last('cohost')}`}
        </p>
      )}
    </div>
  );
}

function DuelControls({ game, cohostName, act }: { game: DuelState; cohostName: string; act: (action: GameAction) => void }) {
  const guessing = game.phase === 'guessing';
  if (game.phase === 'finished') return null;
  return (
    <div className="chips">
      {guessing && <button onClick={() => act({ kind: 'got-it', by: 'creator' })}>I got theirs</button>}
      {guessing && <button onClick={() => act({ kind: 'got-it', by: 'cohost' })}>{cohostName} got mine</button>}
      <button onClick={() => act({ kind: 'next' })}>{guessing ? 'Skip' : 'Next round'}</button>
    </div>
  );
}

/** A blind ranking over the camera: the item being placed, and both boards side by side. */
function RankingHud({ game, cohostName }: { game: RankingState; cohostName: string }) {
  const { phase, current, placed } = game;
  const headline =
    phase === 'intro'
      ? 'First one coming up'
      : phase === 'finished'
        ? 'Locked in'
        : phase === 'placed'
          ? `You ${placed.creator} · ${cohostName} ${placed.cohost}`
          : placed.creator !== null
            ? `Yours is at ${placed.creator}`
            : game.sealed
              ? `🔒 ${cohostName} has locked a rank. Say yours`
              : 'Say a rank, or tap one';
  return (
    <div className="hud">
      <div className="hud-row">
        <div className="card wide">
          <Picture item={current} />
          <span>
            {game.itemNumber > 0 ? `${game.itemNumber}/${game.itemCount}` : game.title} · {headline}
          </span>
          <strong>{current?.name ?? (phase === 'finished' ? 'Whose list is right?' : '?')}</strong>
        </div>
      </div>
      <div className="hud-row">
        {(['creator', 'cohost'] as const).map((who) => (
          <div key={who} className="card list">
            <span>{who === 'creator' ? 'You' : cohostName}</span>
            <ol>
              {game.boards[who].map((slot, i) => (
                <li key={i} className={slot ? '' : 'open'}>
                  <Picture item={slot} small />
                  {slot?.name ?? '—'}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
}

/** How a player did on each list they have had: how many they found, and how many names they got wrong. */
const topTenTally = (rows: { found: number; misses: number; gaveUp: boolean }[]) => rows.map((one) => `${one.found} found, ${one.misses} wrong${one.gaveUp ? ', gave up' : ''}`).join(' · ') || '–';

/**
 * Guess the Top 10 over the camera. While the creator is guessing they see only what they have found;
 * while the cohost is guessing they are shown the whole list, with what it has found so far marked.
 */
function TopTenHud({ game, cohostName }: { game: TopTenState; cohostName: string }) {
  const mine = game.guesser === 'creator';
  const over = game.phase === 'solved' || game.phase === 'finished';
  const got = game.found.filter(Boolean).length;
  const headline =
    game.phase === 'intro'
      ? 'First list coming up'
      : over
        ? `${mine ? 'You' : cohostName} found ${got} of ${game.found.length}`
        : `${mine ? 'Name them' : `${cohostName} is guessing`} · ${got}/${game.found.length} · ${game.misses.length}/${game.missesAllowed} wrong`;
  return (
    <div className="hud">
      <div className="hud-row">
        <div className="card wide">
          <span>
            {game.turn > 0 ? `List ${game.turn}/${game.turns}` : game.title} · {headline}
          </span>
          <strong>{game.phase === 'intro' ? game.title : `Top ${game.found.length} ${game.list}`}</strong>
        </div>
      </div>
      {game.phase !== 'intro' && (
        <div className="hud-row">
          {[0, 1].map((half) => (
            <div key={half} className="card list">
              <ol start={half * Math.ceil(game.found.length / 2) + 1}>
                {game.found.slice(half * Math.ceil(game.found.length / 2), (half + 1) * Math.ceil(game.found.length / 2)).map((slot, i) => {
                  const at = half * Math.ceil(game.found.length / 2) + i;
                  const answer = game.answers?.[at];
                  // Found: its name. Still out, and the creator may see it (the cohost is guessing, or the list is over): its name, dimmed.
                  return (
                    <li key={at} className={slot && !(over && !slot) ? '' : 'open'}>
                      {at + 1}. {slot && (!over || game.found[at]) ? slot.name : (answer?.name ?? '—')}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      )}
      {game.phase === 'guessing' && game.guesser === 'creator' && !!game.hints?.length && <p className="hud-line hud-hint">Hint {game.hints[game.hints.length - 1]}</p>}
      <p className="hud-line">
        {game.misses.length > 0 && `Not on it: ${game.misses.join(', ')} · `}
        You {topTenTally(game.tally.creator)} | {cohostName} {topTenTally(game.tally.cohost)}
        {game.phase === 'finished' && ' · game over'}
      </p>
    </div>
  );
}

function TopTenControls({ game, cohostName, act }: { game: TopTenState; cohostName: string; act: (action: GameAction) => void }) {
  if (game.phase === 'finished') return null;
  const guessing = game.phase === 'guessing';
  return (
    <div className="chips">
      {guessing && game.guesser === 'creator' && <button className="strong" onClick={() => act({ kind: 'hint' })}>Hint</button>}
      {guessing && <button onClick={() => act({ kind: 'give-up' })}>{game.guesser === 'creator' ? 'I give up' : `${cohostName} gives up`}</button>}
      {!guessing && <button onClick={() => act({ kind: 'next' })}>{game.phase === 'intro' ? 'Read the first list' : 'Next list'}</button>}
    </div>
  );
}

function RankingControls({ game, act }: { game: RankingState; act: (action: GameAction) => void }) {
  if (game.phase === 'finished') return null;
  const canPlace = game.phase === 'placing' && game.placed.creator === null;
  return (
    <div className="chips">
      {canPlace &&
        game.boards.creator.map((slot, i) => (
          <button key={i} className="strong" disabled={slot !== null} onClick={() => act({ kind: 'place', rank: i + 1 })} aria-label={`Rank ${i + 1}`}>
            {i + 1}
          </button>
        ))}
      {game.placed.creator !== null && <button onClick={() => act({ kind: 'undo' })}>Undo my rank</button>}
      {!canPlace && <button onClick={() => act({ kind: 'next' })}>Next one</button>}
    </div>
  );
}
