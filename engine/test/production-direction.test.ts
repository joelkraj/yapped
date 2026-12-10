import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AuctionDeck, Deck, GameState, LiveEvent, Opportunity, PresetId, ProductionBrief, Proposal } from '@yapped/shared';

/**
 * Direction during a round (brief 4.3, 4.4, 5.3 and the acceptance cases of section 14): what reaches
 * the creator's monitor and the cohost, when, and what is dropped instead. Driven on a mocked clock with
 * a stand-in board, so a cue that is still being worded when the next round starts, a mute in the middle
 * of that, and a producer that throws can each be made to happen exactly.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-direction-'));
const { createDirection, checkProposal, OCCASIONAL_QUIET_MS } = await import('../src/production/direction.js');
const { plainBrief } = await import('../src/production/brief.js');
const { withRevision } = await import('../src/production/revision.js');
const { decksDir } = await import('../src/game/decks.js');
type Game = import('../src/game/game.js').Game;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type DirectionDeps = import('../src/production/direction.js').DirectionDeps;

const START = Date.parse('2026-12-04T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const realDeck = <D extends Deck = Deck>(id: string): D => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as D;

/** An auction board as the studio sees it, at item `n`, with what each has bought so far. */
function auctionBoard(deck: AuctionDeck, n: number, phase: 'bidding' | 'sold' | 'finished', owned: { creator?: [string, number][]; cohost?: [string, number][] } = {}): GameState {
  const item = (name: string) => deck.items.find((one) => one.name === name)!;
  const lineup = (rows: [string, number][] = []) => ({ budget: 20, lineup: rows.map(([name, price]) => ({ item: item(name), price })) });
  return {
    format: 'blind-auction',
    title: deck.title,
    goal: deck.secret && phase !== 'finished' ? '' : deck.goal,
    secret: !!deck.secret,
    style: 'draft',
    phase,
    chooser: null,
    itemNumber: n,
    itemCount: 8,
    slots: 4,
    current: phase === 'bidding' ? deck.items[n - 1]! : null,
    highBid: null,
    unsold: [],
    players: { creator: lineup(owned.creator), cohost: lineup(owned.cohost) } as never,
    lastResult: null,
  } as unknown as GameState;
}
/** The log entry the game writes for that board. */
const entryOf = (board: GameState, seq: number) => {
  const b = board as unknown as { phase: string; itemNumber: number; current: { name: string } | null; players: Record<string, { lineup: { item: { name: string }; price: number }[] }> };
  return {
    type: 'game',
    format: 'blind-auction',
    phase: b.phase,
    itemNumber: b.itemNumber,
    ...(b.current ? { item: b.current.name } : {}),
    lineups: Object.fromEntries(Object.entries(b.players).map(([who, p]) => [who, p.lineup.map((row) => ({ item: row.item.name, price: row.price }))])),
    seq,
  };
};

function rig(t: TestContext, opts: { preset?: PresetId; deck?: string; opportunities?: Opportunity[]; think?: DirectionDeps['think']; createDirector?: DirectionDeps['createDirector']; noProduction?: boolean; echo?: boolean } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const deck = realDeck<AuctionDeck>(opts.deck ?? 'mystery-b94d');
  const brief: ProductionBrief = plainBrief({ deck, preset: opts.preset ?? 'produced-challenge', cohost: 'gremlin', now: START - 60_000, pictureExists: () => true, id: 'test-brief' });
  if (opts.opportunities) brief.opportunities = opts.opportunities;
  const sent: LiveEvent[] = [];
  const kept: Record<string, unknown>[] = [];
  const asides: [string, string][] = [];
  let cut = 0;
  let quiet = 0;
  let board = auctionBoard(deck, 1, 'bidding');
  const game = withRevision({ state: () => board } as unknown as Game);
  let seq = 0;
  const direction: ReturnType<typeof createDirection> = createDirection({
    connectionId: 'conn',
    production: opts.noProduction ? null : { policy: brief.policy, brief },
    deck,
    cohostName: 'Gremlin',
    send: (event) => void sent.push(event),
    keep: (entry) => void kept.push(entry),
    // With echo, every line it logs comes back to it, as the live session's log hands each entry on.
    log: (entry) => {
      if (opts.echo) direction.observe(entry);
    },
    game: () => game,
    quietFor: () => quiet,
    aside: (text, name) => void asides.push([text, name]),
    cutCohost: () => void (cut += 1),
    ...(opts.think ? { think: opts.think } : {}),
    ...(opts.createDirector ? { createDirector: opts.createDirector } : {}),
  });
  game.revision!(); // the board as it starts is revision 0
  return {
    deck,
    brief,
    direction,
    sent,
    kept,
    asides,
    cut: () => cut,
    setQuiet: (ms: number) => void (quiet = ms),
    /** The board changes and the game publishes it. */
    show(next: GameState) {
      board = next;
      game.revision!();
      direction.observe(entryOf(next, ++seq));
    },
    said(text: string) {
      direction.observe({ type: 'you-text', text, seq: ++seq });
    },
    cues: () => sent.filter((e): e is Extract<LiveEvent, { type: 'direction' }> => e.type === 'direction'),
    outcomes: () => kept.filter((e) => e.type === 'proposal'),
    pass: async (ms: number) => {
      for (let left = ms; left > 0; left -= 250) {
        t.mock.timers.tick(Math.min(250, left));
        await settle();
      }
    },
  };
}

test('a cue still being worded when the next item comes up is discarded, and reaches neither performer', async (t) => {
  let answer!: (text: string | null) => void;
  const run = rig(t, { think: () => new Promise((resolve) => (answer = resolve)) });
  try {
    // The cohost pays $9 of its $20 (the plain brief's "big spend" is $8): the opportunity is seen.
    run.show(auctionBoard(run.deck, 1, 'sold', { cohost: [['A samurai sword', 9]] }));
    assert.equal(run.asides.length, 1, 'the cohost context went at once, at the right revision');
    // While the cue is being worded, the next item is revealed.
    run.show(auctionBoard(run.deck, 2, 'bidding', { cohost: [['A samurai sword', 9]] }));
    answer('Make him defend that sword');
    await run.pass(500);
    assert.deepEqual(run.cues(), [], 'nothing went to the monitor');
    const dropped = run.outcomes().find((e) => e.action === 'cue')!;
    assert.equal(dropped.outcome, 'dropped');
    assert.match(String(dropped.why), /board has moved on/);
    assert.ok(!run.asides.some(([text]) => /defend that/i.test(text)), 'a cue is never handed to the cohost');
  } finally {
    await run.direction.close();
  }
});

test('muting direction while a cue is being worded stops it, and nothing new is offered until unmuted', async (t) => {
  let answer!: (text: string | null) => void;
  const run = rig(t, { think: () => new Promise((resolve) => (answer = resolve)) });
  try {
    run.show(auctionBoard(run.deck, 1, 'sold', { cohost: [['A samurai sword', 9]] }));
    assert.equal(run.direction.command({ type: 'direction-mute', on: true }), true);
    answer('Make him defend that purchase');
    await run.pass(500);
    assert.deepEqual(run.cues().filter((e) => e.cue), []);
    assert.match(String(run.outcomes().find((e) => e.action === 'cue')!.why), /muted while it was being prepared/);
    assert.equal(run.direction.state().directionMuted, true);
    assert.deepEqual(run.asides.at(-1), ['', 'producer-context'], 'context not yet delivered is taken back');
    // The creator buys big while muted: nothing is proposed at all.
    const before = run.outcomes().length;
    run.show(auctionBoard(run.deck, 2, 'sold', { cohost: [['A samurai sword', 9]], creator: [['A bottle of wine', 9]] }));
    await run.pass(500);
    assert.equal(run.outcomes().length, before);
    assert.equal(run.direction.command({ type: 'direction-request' }), true);
    assert.ok(run.sent.some((e) => e.type === 'producer' && /muted/.test(e.text)));
  } finally {
    await run.direction.close();
  }
});

test('one cue at a time: the next waits for the first to go and for the interval, and a cue that has waited too long is dropped', async (t) => {
  const run = rig(t);
  try {
    const { minIntervalMs, expireMs } = run.brief.policy.cues;
    run.show(auctionBoard(run.deck, 1, 'sold', { creator: [['A samurai sword', 9]] }));
    assert.equal(run.cues().length, 1);
    assert.equal(run.cues()[0]!.cue?.text, 'Sell why you paid that');
    // A second opportunity, on the same board: it waits.
    run.said('I really want the fog machine, it is the best thing here.');
    run.direction.command({ type: 'direction-request' });
    const up = run.cues().filter((e) => e.cue);
    assert.equal(up.length, 2, 'a cue the creator asked for replaces the one up');
    assert.equal(up[1]!.cue?.requested, true);
    await run.pass(expireMs + 500);
    assert.equal(run.cues().at(-1)!.cue, null, 'it goes when it expires');
    // A planned one now, before the interval is up: it waits, and is shown once it has passed.
    run.show(auctionBoard(run.deck, 1, 'sold', { creator: [['A samurai sword', 9]], cohost: [['A bottle of wine', 9]] }));
    const shown = run.cues().filter((e) => e.cue).length;
    assert.ok(minIntervalMs > expireMs);
    await run.pass(minIntervalMs - expireMs - 2000);
    // (Its own life ran out while it waited: a cue is not shown late.)
    assert.equal(run.cues().filter((e) => e.cue).length, shown);
    assert.ok(run.outcomes().some((e) => e.outcome === 'dropped' && /expired|moment passed/.test(String(e.why))));
  } finally {
    await run.direction.close();
  }
});

test('a cue cleared when the board moves on goes once, even when its own log line comes straight back to it', async (t) => {
  const run = rig(t, { echo: true });
  try {
    run.show(auctionBoard(run.deck, 1, 'sold', { creator: [['A samurai sword', 9]] }));
    assert.equal(run.cues().filter((e) => e.cue).length, 1, 'a cue is up');
    // The next item: the cue goes. (Before, clearing it logged a line that cleared it again, until the stack ran out.)
    run.show(auctionBoard(run.deck, 2, 'bidding', { creator: [['A samurai sword', 9]] }));
    assert.equal(run.cues().filter((e) => e.cue === null).length, 1, 'it was taken down once');
  } finally {
    await run.direction.close();
  }
});

test('a producer that throws is switched off, and the round goes on without it', async (t) => {
  const run = rig(t, {
    createDirector: () => ({
      observe: () => {
        throw new Error('the producer fell over');
      },
      tick: () => [],
      request: () => [],
    }),
  });
  try {
    assert.doesNotThrow(() => run.show(auctionBoard(run.deck, 1, 'sold', { cohost: [['A samurai sword', 9]] })));
    const health = run.sent.find((e) => e.type === 'health');
    assert.equal(health?.type === 'health' && health.health.component, 'producer');
    assert.equal(health?.type === 'health' && health.health.state, 'down');
    // Everything else still works: the ledger, the marks, the controls.
    assert.doesNotThrow(() => run.show(auctionBoard(run.deck, 2, 'bidding', { cohost: [['A samurai sword', 9]] })));
    assert.ok(run.direction.ledger().some((e) => e.kind === 'choice'));
    run.direction.command({ type: 'mark', kind: 'mark', atEpochMs: Date.now() });
    assert.equal(run.direction.markers().length, 1);
    run.direction.command({ type: 'direction-request' });
    assert.ok(run.sent.some((e) => e.type === 'producer' && /stopped earlier/.test(e.text)));
  } finally {
    await run.direction.close();
  }
});

test('context naming a thing not yet revealed reaches only a cohost the policy lets know it', async (t) => {
  const tiger: Opportunity = { id: 'tiger', when: { kind: 'spend-over', player: 'cohost', amount: 5 }, cohost: 'Save money: the pet tiger is still to come.', why: 'test' };
  const parents: Opportunity = { id: 'parents', when: { kind: 'spend-over', player: 'creator', amount: 5 }, cohost: 'These are things to bring to meet your partner\'s parents.', cue: 'Ask what the theme is', why: 'test' };
  // Produced challenge: the cohost plays blind.
  const blind = rig(t, { opportunities: [tiger, parents] });
  try {
    blind.show(auctionBoard(blind.deck, 1, 'sold', { cohost: [['A samurai sword', 9]], creator: [['A bottle of wine', 9]] }));
    assert.deepEqual(blind.asides, []);
    const dropped = blind.outcomes().filter((e) => e.action === 'cohost-context');
    assert.equal(dropped.length, 2);
    for (const one of dropped) assert.match(String(one.why), /something it may not know yet/);
    // (The creator's cue says nothing secret, and goes.)
    assert.equal(blind.cues()[0]?.cue?.text, 'Ask what the theme is');
  } finally {
    await blind.direction.close();
    t.mock.timers.reset();
  }
  // Planned entertainment: the cohost is coached, and may be told.
  const coached = rig(t, { preset: 'planned-entertainment', opportunities: [tiger] });
  try {
    coached.show(auctionBoard(coached.deck, 1, 'sold', { cohost: [['A samurai sword', 9]] }));
    assert.deepEqual(coached.asides, [['Save money: the pet tiger is still to come.', 'producer-context']]);
  } finally {
    await coached.direction.close();
  }
});

test('once a thing has been revealed, naming it is no longer a leak', async (t) => {
  const after: Opportunity = { id: 'sword', when: { kind: 'spend-over', player: 'cohost', amount: 5 }, cohost: 'You paid a lot for the samurai sword. Say why, once.', why: 'test' };
  const run = rig(t, { opportunities: [after] });
  try {
    run.show(auctionBoard(run.deck, 1, 'sold', { cohost: [['A samurai sword', 9]] }));
    assert.deepEqual(run.asides, [['You paid a lot for the samurai sword. Say why, once.', 'producer-context']]);
    // A memory of another game that names something still to come is cut down to what may be said.
    const memory = 'You maintained that the draft was a combat draft and that the samurai sword was the right pick. You still think the pet tiger would have won it.';
    assert.equal(run.direction.forCohost(memory), 'You maintained that the draft was a combat draft and that the samurai sword was the right pick.');
  } finally {
    await run.direction.close();
  }
});

test('proposals are checked against the show, the segment, the revision, the clock, the phase and the recipient', () => {
  const base: Proposal = {
    id: 'p1', showId: 's', segmentId: 'g', revision: 3, because: [], recipient: 'creator', priority: 'normal', createdAt: 0, expiresAt: 10_000, phase: 'bidding', knowledge: 'outline',
    action: { kind: 'cue', cue: { id: 'p1', showId: 's', segmentId: 'g', revision: 3, text: 'Explain your choice', createdAt: 0, expiresAt: 10_000, because: [] } },
  };
  const at = { showId: 's', segmentId: 'g', revision: 3, phase: 'bidding', now: 1000, knowledge: { creator: 'outline', cohost: 'blind' } as const, directionMuted: false, leaks: () => false };
  assert.equal(checkProposal(base, at), null);
  assert.match(checkProposal(base, { ...at, showId: 'other' })!, /another show/);
  assert.match(checkProposal(base, { ...at, segmentId: 'other' })!, /another segment/);
  assert.match(checkProposal(base, { ...at, revision: 4 })!, /moved on/);
  assert.match(checkProposal(base, { ...at, now: 10_000 })!, /expired/);
  assert.match(checkProposal(base, { ...at, phase: 'sold' })!, /another phase/);
  assert.match(checkProposal(base, { ...at, knowledge: { creator: 'blind', cohost: 'blind' } })!, /checked for outline/);
  assert.match(checkProposal(base, { ...at, directionMuted: true })!, /muted/);
  assert.match(checkProposal(base, { ...at, leaks: () => true })!, /give the creator something/);
  const long = { ...base, action: { kind: 'cue' as const, cue: { ...(base.action as { cue: never }).cue as object, text: 'Ask him about the thing he said a minute ago please' } } } as Proposal;
  assert.match(checkProposal(long, at)!, /3 to 7 words/);
  // Only the narrow actions are carried out here; a scene or an advance is refused, whoever asks.
  assert.match(checkProposal({ ...base, recipient: 'program', action: { kind: 'scene', scene: 'break' } }, at)!, /not something the producer may do/);
  assert.match(checkProposal({ ...base, recipient: 'cohost' }, at)!, /for the creator, not the cohost/);
});

test('offstage: no line is asked for, started or heard, and there is a way back', async (t) => {
  const run = rig(t, { noProduction: true });
  try {
    const calls: unknown[][] = [];
    const raw: LiveCohost = {
      appendAudio: () => undefined,
      sendText: (text) => void calls.push(['sendText', text]),
      note: (...args) => void calls.push(['note', ...args]),
      interject: (text) => void calls.push(['interject', text]),
      creatorTalkingFor: () => 0,
      interrupted: () => undefined,
      floorBusy: () => false,
      quietSince: () => 0,
      close: () => undefined,
      heard: (text, answer) => void calls.push(['heard', text, answer]),
      sayNow: (line) => (calls.push(['sayNow', line]), true),
    };
    const cohost = run.direction.guard(raw);
    // Active, as an ordinary session: everything passes through untouched.
    cohost.note('Bid on it.', true, 0, false, true);
    assert.deepEqual(calls.at(-1), ['note', 'Bid on it.', true, 0, false, true]);
    cohost.note('Context.');
    assert.deepEqual(calls.at(-1), ['note', 'Context.']);
    run.direction.command({ type: 'participation', mode: 'offstage' });
    cohost.note('Bid on it.', true, 0, false, true);
    assert.deepEqual(calls.at(-1), ['note', 'Bid on it.', false, 0, false, true], 'still told, never asked');
    cohost.interject('Wait!');
    assert.deepEqual(calls.at(-1), ['note', 'Wait!', false]);
    assert.equal(cohost.sayNow!('Five.'), false);
    cohost.heard!('Gremlin, what do you think?');
    assert.deepEqual(calls.at(-1), ['heard', 'Gremlin, what do you think?', false]);
    cohost.sendText('What do you think?');
    assert.equal(calls.at(-1)![0], 'note');
    assert.equal(run.direction.mayStartItself(), false);
    assert.equal(run.direction.mayReact(), false);
    // A reply its own voice starts anyway is never heard.
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 4, latencyMs: null }), true);
    assert.equal(run.direction.drops({ type: 'cohost-text', delta: 'Hi' }), true);
    assert.equal(run.direction.audible(), false);
    assert.equal(run.direction.drops({ type: 'cohost-done' }), true);
    assert.ok(run.kept.some((e) => e.type === 'held-back' && e.why === 'offstage'));
    // Brought back.
    run.direction.command({ type: 'participation', mode: 'active' });
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 5, latencyMs: null }), false);
    assert.equal(run.direction.mayStartItself(), true);
    const shows = run.sent.filter((e) => e.type === 'show');
    assert.deepEqual(shows.map((e) => e.type === 'show' && e.state.participation), ['offstage', 'active']);
  } finally {
    await run.direction.close();
  }
});

test('listening: quiet until invited by name or asked a question; occasional: answers, and starts things only after a long quiet', async (t) => {
  const run = rig(t, { noProduction: true });
  try {
    run.direction.command({ type: 'participation', mode: 'listening' });
    run.said('So anyway the stream starts at eight.');
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 1, latencyMs: null }), true);
    run.direction.drops({ type: 'cohost-done' });
    run.said('Gremlin, back me up here.');
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 2, latencyMs: null }), false);
    run.direction.drops({ type: 'cohost-done' });
    await run.pass(25_000);
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 3, latencyMs: null }), true, 'an invitation does not last forever');
    run.direction.drops({ type: 'cohost-done' });
    run.direction.command({ type: 'participation', mode: 'occasional' });
    run.direction.observe({ type: 'cohost-said', text: 'I said what I said.', seq: 99 });
    assert.equal(run.direction.mayStartItself(), false);
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 4, latencyMs: null }), false, 'it still answers');
    await run.pass(OCCASIONAL_QUIET_MS);
    assert.equal(run.direction.mayStartItself(), true);
  } finally {
    await run.direction.close();
  }
});

test('the emergency mute stops what is playing, holds back what comes next, and lifts', async (t) => {
  const run = rig(t, { noProduction: true });
  try {
    run.direction.command({ type: 'cohost-mute', on: true });
    assert.equal(run.cut(), 1, 'the reply playing is stopped where it stands');
    assert.equal(run.direction.audible(), false);
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 7, latencyMs: null }), true);
    run.direction.drops({ type: 'cohost-done' });
    assert.equal(run.direction.mayReact(), false);
    run.direction.command({ type: 'cohost-mute', on: false });
    assert.equal(run.direction.audible(), true);
    assert.equal(run.direction.drops({ type: 'cohost-start', reply: 8, latencyMs: null }), false);
  } finally {
    await run.direction.close();
  }
});

test('hold lets the game run to its next safe boundary and stops it there until released', async (t) => {
  const run = rig(t, { noProduction: true });
  try {
    run.direction.command({ type: 'hold', on: true });
    assert.equal(run.direction.ticks(), true, 'mid-bid: it plays on to the sale');
    run.show(auctionBoard(run.deck, 1, 'sold', { creator: [['A samurai sword', 3]] }));
    assert.equal(run.direction.ticks(), false);
    assert.equal(run.direction.ticks(), false);
    assert.ok(run.sent.some((e) => e.type === 'producer' && /Holding here/.test(e.text)));
    run.direction.command({ type: 'hold', on: false });
    assert.equal(run.direction.ticks(), true);
  } finally {
    await run.direction.close();
  }
});

test('marks, bad takes and exclusions go on the session clock, into the log and into editorial.json with the ledger', async (t) => {
  const run = rig(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-editorial-'));
  run.direction.attach(dir, START);
  await run.pass(10_000);
  run.direction.command({ type: 'mark', kind: 'exclude-start', atEpochMs: Date.now() - 500 });
  run.show(auctionBoard(run.deck, 1, 'bidding'));
  run.said('I don\'t want a samurai sword.');
  run.show(auctionBoard(run.deck, 1, 'sold', { creator: [['A samurai sword', 3]] }));
  await run.pass(5_000);
  run.direction.command({ type: 'mark', kind: 'exclude-end', atEpochMs: Date.now() });
  run.direction.command({ type: 'mark', kind: 'bad-take', atEpochMs: Date.now(), note: '  coughed  ' });
  // A press stamped with a clock far from this one is taken as pressed now; a kind of the producer's own is not the creator's to make.
  run.direction.command({ type: 'mark', kind: 'mark', atEpochMs: 0 });
  run.direction.command({ type: 'mark', kind: 'segment-start', atEpochMs: Date.now() });
  const all = run.kept.filter((e) => e.type === 'marker');
  // The producer marked the callback it saw for the edit; the rest are the creator's.
  assert.ok(all.some((e) => (e.marker as { by: string; note: string }).by === 'producer' && /^callback: a claim was contradicted/.test((e.marker as { note: string }).note)));
  const markers = all.filter((e) => (e.marker as { by: string }).by === 'creator');
  assert.deepEqual(markers.map((e) => (e.marker as { kind: string }).kind), ['exclude-start', 'exclude-end', 'bad-take', 'mark']);
  assert.equal(markers[0]!.atSessionSec, 9.5);
  assert.equal((markers[2]!.marker as { note: string }).note, 'coughed');
  assert.equal(run.sent.filter((e) => e.type === 'marker').length, 4);
  await run.direction.close();
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'editorial.json'), 'utf8'));
  assert.deepEqual(record.exclusions.map((e: { fromSec: number; toSec: number }) => [e.fromSec, e.toSec]), [[9.5, 15]]);
  const reversal = record.ledger.find((e: { kind: string }) => e.kind === 'reversal');
  assert.ok(reversal, 'the claim and the purchase that contradicts it');
  assert.match(reversal.interpretation, /callback/);
  assert.equal(reversal.refs.length, 2);
  assert.ok(reversal.refs.every((ref: string) => /^conn#\d+$/.test(ref)));
});
