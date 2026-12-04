/**
 * A game being played: the rules, the log of what has happened, and the state it adds up to.
 *
 * Commands go in one at a time. Each is either refused, and nothing changes, or turned into events that
 * are stamped (version, place in the log, time from the injected clock), applied together and kept. A
 * session can be rebuilt from its log alone, and carries on exactly as the original would have: the luck
 * a move draws comes from the seed and the move's place in the log, not from anything kept in memory.
 */
import { blocking, type DeckIssue } from './deck.js';
import { checkEvent, EVENT_VERSION, EventLogError, type Stamped } from './events.js';
import { createRng } from './rng.js';
import type { CreatedBase, GameTypes, Rules, Setup } from './rules.js';
import { checkSeats, refuse, type Refusal, type SeatId, type Viewer } from './seats.js';

/** Epoch ms. The rules never read the time any other way. */
export type Clock = () => number;

export type Outcome<E extends { type: string }> = { ok: true; events: Stamped<E>[] } | Refusal;

export interface Session<T extends GameTypes> {
  readonly format: string;
  /** Try a move. A refusal changes nothing. */
  command(command: T['command']): Outcome<T['event']>;
  /** Everything that has happened, first event first. Privileged: it holds the deal. */
  events(): readonly Stamped<T['event']>[];
  /** The number of the last event: goes up with every change, so a client can tell an old view from a new one. */
  revision(): number;
  /** The whole state, as the authority holds it. Treat it as read-only. */
  state(): T['state'];
  view(viewer: { kind: 'public' }): T['public'];
  view(viewer: { kind: 'seat'; seat: SeatId }): T['seat'];
  view(viewer: { kind: 'privileged' }): T['privileged'];
  view(viewer: Viewer): T['public'] | T['seat'] | T['privileged'];
}

export type Started<T extends GameTypes> = { ok: true; session: Session<T> } | (Refusal & { issues?: DeckIssue[] });

/** Deal a new game. Refused, with the reason, when the deck, the seats or the setup will not do. */
export function startGame<T extends GameTypes>(rules: Rules<T>, setup: Setup<T['deck'], T['options']>, clock: Clock): Started<T> {
  const issues = rules.checkDeck(setup.deck);
  const blocks = blocking(issues);
  if (blocks.length) return { ...refuse('bad-deck', blocks[0]!.message), issues };
  const seats = checkSeats(setup.seats, rules.players);
  if (seats) return seats;
  if (typeof setup.seed !== 'string' || !setup.seed) return refuse('bad-setup', 'A game needs a seed.');
  if (setup.hosts !== undefined && !(Array.isArray(setup.hosts) && setup.hosts.every((host) => typeof host === 'string' && host))) return refuse('bad-setup', 'Hosts are participant ids.');
  if (setup.order !== undefined && !(Array.isArray(setup.order.ids) && setup.order.ids.every((id) => typeof id === 'string'))) return refuse('bad-setup', 'An order is a list of item ids.');
  // The provenance is written into the recording, so it says only what is true: curated before recording, replayed from one, or the host's own shuffle.
  if (setup.order !== undefined && setup.order.source !== 'curated' && setup.order.source !== 'replay' && setup.order.source !== 'shuffle') return refuse('bad-setup', 'An order is curated, a replay or the host\'s shuffle.');
  const created = rules.create(setup, createRng(setup.seed));
  const first = { ...created, v: EVENT_VERSION, seq: 0, at: clock() } as Stamped<T['event']>;
  return { ok: true, session: open(rules, [first], clock) };
}

/** Rebuild a game from its log and carry on from where it stopped. Throws an EventLogError for a log this code cannot read. */
export function resumeGame<T extends GameTypes>(rules: Rules<T>, log: readonly unknown[], clock: Clock): Session<T> {
  return open(rules, checkLog(rules, log), clock);
}

/** The state a log adds up to. Throws an EventLogError for a log this code cannot read. */
export function replay<T extends GameTypes>(rules: Rules<T>, log: readonly unknown[]): T['state'] {
  return fold(rules, checkLog(rules, log));
}

function checkLog<T extends GameTypes>(rules: Rules<T>, log: readonly unknown[]): Stamped<T['event']>[] {
  const events = log.map((event, seq) => checkEvent(event, seq) as Stamped<T['event']>);
  const first = events[0] as Partial<CreatedBase> | undefined;
  if (!first || first.type !== 'created') throw new EventLogError('not-a-game', 'A game log starts with the deal.');
  if (first.format !== rules.format) throw new EventLogError('wrong-game', `This log is a ${String(first.format)} game, not ${rules.format}.`);
  if (events.slice(1).some((event) => event.type === 'created')) throw new EventLogError('not-a-game', 'A game log has one deal, at the start.');
  return events;
}

function fold<T extends GameTypes>(rules: Rules<T>, events: readonly Stamped<T['event']>[]): T['state'] {
  let state: T['state'] | undefined;
  for (const event of events) state = rules.evolve(state, event);
  return state!;
}

function open<T extends GameTypes>(rules: Rules<T>, log: Stamped<T['event']>[], clock: Clock): Session<T> {
  const events = [...log];
  let state = fold(rules, events);
  const seed = (events[0] as unknown as CreatedBase).seed;

  const view = ((viewer: Viewer) => {
    if (viewer?.kind === 'privileged') return rules.privilegedView(state);
    if (viewer?.kind === 'seat') return rules.seatView(state, viewer.seat);
    return rules.publicView(state);
  }) as Session<T>['view'];

  return {
    format: rules.format,
    command(command) {
      // Commands may come from anywhere (a tap on a phone, a transcript, a model's tool call), so their shape is checked, not assumed.
      if (!command || typeof command !== 'object' || typeof (command as { type?: unknown }).type !== 'string') return refuse('bad-command', 'A command is an object with a type.');
      const now = clock();
      const seq = events.length;
      const decision = rules.decide(state, command, { now, rng: (label) => createRng(`${seed}#${seq}:${label}`) });
      if (!decision.ok) return decision;
      if (decision.events.some((event) => event.type === 'created')) throw new Error(`${rules.format} tried to deal again in the middle of a game.`);
      const stamped = decision.events.map((event, i) => ({ ...event, v: EVENT_VERSION, seq: seq + i, at: now }) as Stamped<T['event']>);
      // All of a command's events land together or none do.
      let next = state;
      for (const event of stamped) next = rules.evolve(next, event);
      state = next;
      events.push(...stamped);
      return { ok: true, events: stamped };
    },
    events: () => [...events],
    revision: () => events.length - 1,
    state: () => state,
    view,
  };
}
