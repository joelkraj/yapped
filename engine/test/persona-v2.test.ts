import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Persona } from '@yapped/shared';

// The channels are read from a folder of the test's own, set before the engine is loaded.
const channels = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-v2-channels-'));
fs.writeFileSync(path.join(channels, 'family.json'), JSON.stringify({ name: 'Family', persona: 'gremlin', language: 'clean', posting: { platforms: [], times: [] } }));
process.env.YAPPED_CHANNELS = channels;
delete process.env.YAPPED_PERSONA_VERSION;
delete process.env.YAPPED_LANGUAGE;

const { buildSystemPrompt, getPersona, rehearsal, slipIn } = await import('../src/cohost/persona.js');
const { applyRevision, chosenVersion, personaForSession, readRevision, withLanguage } = await import('../src/cohost/revision.js');
const { createWorn, recentLines, SAID_BEFORE, SAID_LATELY, wornAcross, wornIn, plainOnDeck } = await import('../src/cohost/worn.js');
const { openingOf, openingPauseMs, pauseBeforeReply, MAX_QUIET_BEFORE_REPLY_MS } = await import('../src/cohost/timing.js');
const { repoRoot } = await import('../src/config.js');

const GAMES = ['blind-auction', 'mystery-draft', 'who-am-i', 'who-am-i-turns', 'blind-ranking', 'guess-number', 'scale-battle', undefined] as const;
const v1File = path.join(repoRoot, 'personas', 'gremlin.json');

test('v1 is the persona file as it is, and v2 never changes it', async () => {
  const before = await fsp.readFile(v1File, 'utf8');
  const v1 = await personaForSession('gremlin', { version: 'v1' });
  assert.equal(v1.version, 'v1');
  assert.deepEqual(v1.features, {});
  assert.deepEqual(v1.persona, JSON.parse(before));
  const v2 = await personaForSession('gremlin', { version: 'v2' });
  assert.equal(v2.version, 'v2');
  assert.notDeepEqual(v2.persona, v1.persona);
  // Applying it leaves the persona it was given, and the file, as they were.
  const base = await getPersona('gremlin');
  const copy = structuredClone(base);
  applyRevision(base, (await readRevision('gremlin', 'v2'))!);
  assert.deepEqual(base, copy);
  assert.equal(await fsp.readFile(v1File, 'utf8'), before);
  // The studio edits the file: what it reads is v1.
  assert.deepEqual(await getPersona('gremlin'), JSON.parse(before));
});

test('one setting chooses the version: v2 by default, v1 to go back, the newest for anything unknown', async () => {
  assert.equal(await chosenVersion('gremlin'), 'v2');
  process.env.YAPPED_PERSONA_VERSION = 'v1';
  try {
    assert.equal(await chosenVersion('gremlin'), 'v1');
    assert.equal((await personaForSession('gremlin')).version, 'v1');
    // A session (a test or a replay) can name its own.
    assert.equal(await chosenVersion('gremlin', 'v2'), 'v2');
  } finally {
    delete process.env.YAPPED_PERSONA_VERSION;
  }
  assert.equal(await chosenVersion('gremlin', 'v9'), 'v2');
  assert.equal(await chosenVersion('gremlin', 'V1'), 'v1');
  // A persona with no revision is v1 whatever is asked.
  assert.equal((await personaForSession('squawkbeard', { version: 'v2' })).version, 'v1');
  assert.deepEqual((await personaForSession('gremlin', { version: 'v2' })).features, { wornAcrossDecks: true, expressiveTiming: true });
});

test('a revision line written against a persona that has changed since is an error, not a silent skip', async () => {
  const base = await getPersona('gremlin');
  assert.throws(() => applyRevision(base, { persona: 'gremlin', version: 'v2', replace: [{ field: 'speakingStyle', startsWith: 'No such line', with: 'x' }] }), /no speakingStyle line starts "No such line"/);
});

test('v2 prompt: grudging credit, one question tied to what just happened, an opinion when the game stalls; v1 has none of it', async () => {
  const v1 = (await personaForSession('gremlin', { version: 'v1' })).persona;
  const v2 = (await personaForSession('gremlin', { version: 'v2' })).persona;
  const CREDIT = /now and then you give them the credit, and you hate it/;
  const STALL = /When the game stalls \(they are thinking, nothing on the table is moving/;
  const ASK = /One question, then you stop and let them answer.*Never two questions in a row, never a question about what comes next in the game, and never a question in place of your own opinion/;
  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const where = `${game ?? 'talk'}${chain ? ' (chain)' : ''}`;
      const one = buildSystemPrompt(v1, 'setup', 'voice', game, { chain });
      const two = buildSystemPrompt(v2, 'setup', 'voice', game, { chain });
      for (const rule of [CREDIT, STALL, ASK]) {
        assert.match(two, rule, where);
        assert.doesNotMatch(one, rule, where);
      }
      // v1's question line is swapped, not kept beside v2's: it is asked for once.
      assert.equal(two.split('About one line in five is a short real question').length, 2, where);
      assert.doesNotMatch(two, /about one line in five is a short real question, about their pick or about them/, where);
      // What stays the same, said once as in v1: the relationship, the soft swears, the hurry rule.
      assert.equal(two.split('teasing between friends').length, 2, where);
      assert.equal(two.split('- You swear the way a streamer who has to keep it clean does').length, 2, where);
      assert.ok(two.includes('"damn", "damn it"'), where);
      // Nothing it is told to say is reassurance about time, or quoted from the new rules.
      assert.doesNotMatch(two, /plenty of time|no rush|take your time/i, where);
      // Still not agreeable: the roast and the soreness are there as in v1.
      assert.match(two, /Best friends roast each other properly/, where);
      assert.match(two, /When you are behind you get sore, and you say so/, where);
    }
  }
  // The new rules quote no line to be said back.
  const added = v2.speakingStyle.filter((line) => !v1.speakingStyle.includes(line));
  assert.equal(added.length, 3);
  for (const line of added) assert.doesNotMatch(line, /"/);
  // The short prompt has them too.
  process.env.YAPPED_PROMPT = 'short';
  try {
    const short = buildSystemPrompt(v2, 'setup', 'voice', 'blind-auction');
    assert.match(short, /hate doing it/);
    assert.match(short, /When the game stalls, talk about the thing on the table or about yourself/);
  } finally {
    delete process.env.YAPPED_PROMPT;
  }
});

test('v2 examples: credit for a good pass and a question about their pick in the auction, credit for a right answer in the guessing games', async () => {
  const v1 = (await personaForSession('gremlin', { version: 'v1' })).persona;
  const v2 = (await personaForSession('gremlin', { version: 'v2' })).persona;
  const auction = buildSystemPrompt(v2, 'setup', 'voice', 'blind-auction');
  assert.match(auction, /When THEY passed and left you paying too much: "\.\.\.yeah\. Good pass\. I hate it\."/);
  assert.match(auction, /When asking about their pick: "(?:Wait, why that one\?|Since when do you like those\?)"/);
  assert.match(auction, /When the game stalls and you have a thought: "/);
  assert.doesNotMatch(buildSystemPrompt(v1, 'setup', 'voice', 'blind-auction'), /Good pass|asking about their pick|the game stalls and you have a thought/);
  for (const game of ['guess-number', 'scale-battle']) assert.match(buildSystemPrompt(v2, 'setup', 'voice', game), /When THEY locked in the right answer: "Fine\. That was right\. Don't\."/, game);
  assert.doesNotMatch(buildSystemPrompt(v2, 'setup', 'voice', 'who-am-i'), /locked in the right answer|Good pass/);
  // A stall planted as an earlier exchange is answered with a thought of its own, never by pressing them.
  for (let i = 0; i < 200; i++) {
    for (const turn of rehearsal(v2, 100, 'blind-auction')) {
      if (/^I'm still mad about the last one\.$|^I think I'd actually want that one\.$/.test(turn.cohost)) assert.ok(['Uhh. Hang on.', 'Let me think about this one.'].includes(turn.creator), turn.creator);
    }
  }
  // Its new lines are not slips.
  for (const line of v2.spokenExamples!.slice(-5)) assert.equal(slipIn(line.replace(/^\[[^\]]+\]\s*/, ''), v2), null, line);
});

test('language: soft by default, clean for a family profile, and a real swearer kept to stand-ins on a soft one', async () => {
  const v2 = await personaForSession('gremlin');
  assert.equal(v2.language, null);
  assert.equal(v2.persona.swears, 'soft');
  const family = await personaForSession('gremlin', { channel: 'family' });
  assert.equal(family.language, 'clean');
  assert.equal(family.version, 'v2');
  assert.equal(family.persona.swears, false);
  for (const game of GAMES) {
    const prompt = buildSystemPrompt(family.persona, 'setup', 'voice', game);
    assert.doesNotMatch(prompt, /You swear the way a streamer|"damn"|"heck"|"freaking"/, game ?? 'talk');
    assert.match(prompt, /This show is for a family audience: no swear words of any kind, not even the mild ones that stand in for them/, game ?? 'talk');
    // Its online words stay.
    assert.match(prompt, /You are online all day/, game ?? 'talk');
  }
  const loud = { ...(await getPersona('gremlin')), swears: true } as Persona;
  assert.equal(withLanguage(loud, 'soft').swears, 'soft');
  assert.equal(withLanguage(loud, null).swears, true);
  // The main channel takes YAPPED_LANGUAGE.
  process.env.YAPPED_LANGUAGE = 'clean';
  try {
    assert.equal((await personaForSession('gremlin')).language, 'clean');
  } finally {
    delete process.env.YAPPED_LANGUAGE;
  }
});

/** A session log as the live session writes one. */
const log = (persona: string | null, title: string, format: string, lines: string[]) =>
  [
    ...(persona ? [{ t: 0, type: 'session', persona, title }] : []),
    { t: 1, type: 'game', format, title, phase: 'intro' },
    ...lines.map((text, i) => ({ t: 2 + i, type: 'cohost-said', text })),
  ]
    .map((row) => JSON.stringify(row))
    .join('\n') + '\n';

test('worn across decks: a run said in two of its recent sessions on any deck is rested, and comes back after a rest', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'persona-v2-logs-'));
  const write = (n: number, ...args: Parameters<typeof log>) => fsp.writeFile(path.join(dir, `2026-12-0${Math.floor(n / 10) + 1}T0${n % 10}-00-00-000Z.jsonl`), log(...args));
  await write(0, 'gremlin', 'Bunker', 'blind-auction', ['Says the guy who paid nine for a rope.', 'Who wants that?']);
  await write(1, 'gremlin', 'Pizza draft', 'blind-auction', ['Says the guy who bid on a toaster.', "I don't know, I feel like it's fine."]);
  await write(2, null, 'Snacks', 'blind-ranking', ["I don't know, I feel like that's a two.", 'Who wants that, honestly?']);
  await write(3, 'squawkbeard', 'Ships', 'blind-auction', ['Says the guy who sails.', 'Says the guy who rows.']);
  await write(4, 'gremlin', 'Who Am I', 'who-am-i', ['Am I a villain?', 'Am I a villain?']);
  const recent = await recentLines(dir, { persona: 'gremlin' });
  // Squawkbeard's and the Who Am I session are not its; one with no persona written (before 2026-11-25) is.
  assert.equal(recent.length, 3);
  const plain = plainOnDeck(['Bunker', 'rope', 'toaster']);
  const lately = wornAcross(recent, plain);
  assert.ok(lately.has('says the guy'));
  assert.ok(lately.has('who wants that'));
  // Everyday talk is never rested: its hedges are the creator's decision.
  assert.ok(![...lately].some((run) => /don't know|feel like/.test(run)), [...lately].join(', '));
  // The per-deck memory alone finds none of these: each deck was played once.
  assert.equal(wornIn(recent.slice(0, 1), plain).size, 0);
  // After a rest (three newer sessions without it, read three at a time), the line is free again.
  for (const n of [5, 6, 7]) await write(n, 'gremlin', 'Bunker', 'blind-auction', ['That rope is ugly.', 'I want the radio.']);
  const later = wornAcross(await recentLines(dir, { persona: 'gremlin', most: 3 }), plain);
  assert.ok(!later.has('says the guy'));
  // The note it is told says which: this deck, or its last few games.
  const worn = createWorn(new Set(['big fire and']), lately);
  const stale = worn.said('Says the guy who never wins.');
  assert.equal(stale, 'says the guy');
  assert.equal(worn.note(stale!), SAID_LATELY);
  assert.equal(worn.note('big fire and'), SAID_BEFORE);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('timing hint: moves and reactions go out at once, a hesitation waits a little and a reluctant concession longer', () => {
  for (const quick of ['Six.', "I'll go four.", 'Take it.', 'Oh, come on.', 'That one is mine.', 'No. No way.', "That's the whole game right there.", 'Wait, why that one?', 'Fine, ten, I don\'t care.']) assert.equal(openingOf(quick), 'quick', quick);
  for (const reluctant of ['...yeah. Good pass. I hate it.', 'Fine. That was right.', '...okay, that\'s a steal.', 'I hate that that was smart.', "Okay, you're right.", 'Ugh. Fair enough.']) assert.equal(openingOf(reluctant), 'reluctant', reluctant);
  for (const hesitant of ["I don't know if it's worth that.", 'Hmm. Maybe.', 'Well. I mean, sure.', 'I guess.']) assert.equal(openingOf(hesitant), 'hesitant', hesitant);
  assert.equal(openingPauseMs('Fine. That was right.'), 1000);
  assert.equal(openingPauseMs('Hmm. Maybe.'), 600);
  assert.ok(openingPauseMs('Hmm. Maybe.') >= 400 && openingPauseMs('Fine.') <= 1200);
  // Honoured only where the version keeps it, never for a move, never while a move is open on the board.
  const base = { hintMs: 1000, on: true, gameMove: false, phase: 'sold', quietMs: 600 };
  assert.equal(pauseBeforeReply(base), 1000);
  assert.equal(pauseBeforeReply({ ...base, on: false }), 0);
  assert.equal(pauseBeforeReply({ ...base, gameMove: true }), 0);
  for (const phase of ['bidding', 'choosing', 'placing', 'guessing', 'asking']) assert.equal(pauseBeforeReply({ ...base, phase }), 0, phase);
  assert.equal(pauseBeforeReply({ ...base, phase: undefined }), 1000);
  // Never past a long quiet: a slow voice or a line of its own is not held at all.
  assert.equal(pauseBeforeReply({ ...base, quietMs: MAX_QUIET_BEFORE_REPLY_MS - 300 }), 300);
  assert.equal(pauseBeforeReply({ ...base, quietMs: Infinity }), 0);
  // A hint out of range is held to the longest pause.
  assert.equal(pauseBeforeReply({ ...base, hintMs: 9000 }), 1000);
});
