/**
 * Who is playing.
 *
 * A participant is a person or a bot, known by an id the rules never interpret. A seat is their place
 * at the table, and the rules keep everything by seat: a participant who drops and comes back (or is
 * replaced) finds the seat's board where they left it. Nothing here says whether a seat is a person
 * tapping, a person speaking or a model choosing: all three send the same commands.
 */

export type ParticipantId = string;
export type SeatId = string;

export interface Seat {
  id: SeatId;
  participant: ParticipantId;
  /** What to call them on a board. */
  name?: string;
}

/** How many seats a game can be played with. */
export interface PlayerLimits {
  min: number;
  max: number;
}

/** Who a projection is for. Public is what anyone, the seats included, may see. */
export type Viewer = { kind: 'public' } | { kind: 'seat'; seat: SeatId } | { kind: 'privileged' };

/** A command the rules would not take, with a code for code and a reason for people. */
export interface Refusal {
  ok: false;
  code: string;
  reason: string;
}

export const refuse = (code: string, reason: string): Refusal => ({ ok: false, code, reason });

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** What is wrong with a seating for a game with these limits, or null when nothing is. */
export function checkSeats(seats: unknown, limits: PlayerLimits): Refusal | null {
  if (!Array.isArray(seats)) return refuse('bad-seats', 'The seats must be a list.');
  if (seats.length < limits.min) return refuse('too-few-seats', `This game needs at least ${limits.min} players.`);
  if (seats.length > limits.max) return refuse('too-many-seats', `This game takes at most ${limits.max} players.`);
  const ids = new Set<string>();
  const people = new Set<string>();
  for (const seat of seats as Partial<Seat>[]) {
    if (!seat || !text(seat.id) || !text(seat.participant)) return refuse('bad-seats', 'Every seat needs an id and a participant.');
    if (seat.name !== undefined && typeof seat.name !== 'string') return refuse('bad-seats', `Seat ${seat.id}'s name must be text.`);
    if (ids.has(seat.id)) return refuse('bad-seats', `Two seats are called ${seat.id}.`);
    // One participant, one seat: otherwise a single tap could move two boards.
    if (people.has(seat.participant)) return refuse('bad-seats', `${seat.participant} has two seats.`);
    ids.add(seat.id);
    people.add(seat.participant);
  }
  return null;
}

/**
 * Who a command acts as. A participant acts for their own seat. The table (a command with no `by`: the
 * authority's own timer or referee) and a host may act for any seat they name, which is how a misheard
 * move is put right by hand. Naming none, a host with a seat of their own (the creator in the studio)
 * acts for it, and the table acts for nobody in particular.
 *
 * In a networked game the authority sets `by` from the connection a command came in on: a client cannot
 * leave it out to pass as the table.
 */
export type Acting = { ok: true; table: boolean; seat: SeatId | null };

export function acting(seats: readonly Seat[], hosts: readonly ParticipantId[], by: unknown, seat: unknown): Acting | Refusal {
  if (by !== undefined && !text(by)) return refuse('bad-command', 'A command is made by a participant id.');
  if (seat !== undefined && !text(seat)) return refuse('bad-command', 'A seat is named by its id.');
  const table = by === undefined || hosts.includes(by);
  if (table) {
    if (seat === undefined) return { ok: true, table, seat: seats.find((entry) => by !== undefined && entry.participant === by)?.id ?? null };
    if (!seats.some((entry) => entry.id === seat)) return refuse('no-such-seat', `There is no seat ${seat}.`);
    return { ok: true, table, seat };
  }
  const own = seats.find((entry) => entry.participant === by);
  if (!own) return refuse('not-seated', 'You do not have a seat in this game.');
  if (seat !== undefined && seat !== own.id) return refuse('not-yours', 'You can only move for your own seat.');
  return { ok: true, table, seat: own.id };
}
