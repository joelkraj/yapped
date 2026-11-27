import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { earsArguments, keepEars, readEarsLine, whoAmIHotwords } from '../src/live/ears.js';

// ---------------------------------------------------------------------------------------------
// The engine's side: what the transcriber is started with, and what is made of each line it prints.
// ---------------------------------------------------------------------------------------------

const settings = (values: Record<string, string>) => (name: string) => values[name];

test('the ears are started with the small model for quick readings unless that is switched off', () => {
  assert.deepEqual(earsArguments(settings({})), [String(LIVE_SAMPLE_RATE), 'auto', '--fast=small.en']);
  assert.deepEqual(earsArguments(settings({ YAPPED_EARS_FAST: 'off' })), [String(LIVE_SAMPLE_RATE), 'auto', '--fast=off']);
  assert.deepEqual(earsArguments(settings({ YAPPED_EARS_MODEL: 'large-v3-turbo', YAPPED_EARS_FAST: 'base' })), [String(LIVE_SAMPLE_RATE), 'large-v3-turbo', '--fast=base']);
});

test('what a session expects to hear goes to the ears as one argument, and an auction passes none', () => {
  assert.equal(earsArguments(settings({})).length, 3);
  assert.equal(earsArguments(settings({}), { hotwords: '  ' }).length, 3);
  // A line break in it would end the argument early on the command line.
  assert.equal(earsArguments(settings({}), { hotwords: 'Am I Thor,\n Hulk or Loki?  Do I?' })[3], '--hotwords=Am I Thor, Hulk or Loki? Do I?');
});

test("Who Am I tells the ears the deck's names inside the question a guess is asked as", () => {
  // The measured shape: one question holding every name, ending on two words that are no guess.
  assert.equal(whoAmIHotwords(['Thor', 'Hulk', 'Iron Man', 'Captain Marvel']), 'Am I Thor, Hulk, Iron Man or Captain Marvel? Do I?');
  assert.equal(whoAmIHotwords(['Thor', ' thor ', 'Rocket\nRaccoon', 'Wong, the librarian', '  ']), 'Am I Thor, Rocket Raccoon or Wong the librarian? Do I?');
  assert.equal(whoAmIHotwords(['Thor']), 'Am I Thor? Do I?');
  // No names, no hint: the two words alone would only be something to say back.
  assert.equal(whoAmIHotwords([]), '');
  // A deck far larger than any real one is cut at a name, not in the middle of one by the transcriber.
  const many = whoAmIHotwords(Array.from({ length: 300 }, (_, i) => `Card ${i}`));
  assert.ok(many.endsWith('Card 38 or Card 39? Do I?'));
});

test('a line from the ears is read as ready, heard, or a note for the log', () => {
  assert.deepEqual(readEarsLine('{"ready": true, "device": "cuda", "model": "medium", "fast": "small.en"}'), { kind: 'ready', trace: 'ears ready (medium on cuda, quick readings by small.en)' });
  // Switched off on purpose is not worth a word; a model that would not load is.
  assert.deepEqual(readEarsLine('{"ready": true, "device": "cuda", "model": "medium", "no_fast": "switched off"}'), { kind: 'ready', trace: 'ears ready (medium on cuda)' });
  assert.deepEqual(readEarsLine('{"ready": true, "device": "cuda", "model": "medium", "no_fast": "300 MB free on the graphics card"}'), {
    kind: 'ready',
    trace: 'ears ready (medium on cuda, no quick model: 300 MB free on the graphics card)',
  });
  // The script as it was before the small model says neither, and still reads as ready.
  assert.deepEqual(readEarsLine('{"ready": true, "device": "cpu", "model": "base"}'), { kind: 'ready', trace: 'ears ready (base on cpu)' });

  assert.deepEqual(readEarsLine('{"text": " Seven. ", "final": false, "pause": true, "by": "small.en", "logprob": -0.31, "ms": 52, "audio": 800, "quiet": 200, "behind": 40}'), {
    kind: 'heard',
    text: 'Seven.',
    final: false,
    timing: { ms: 52, audio: 800, quiet: 200, behind: 40, pause: true, by: 'small.en', logprob: -0.31 },
  });
  assert.deepEqual(readEarsLine('{"text": "Seven.", "final": true, "reused": true, "by": "small.en", "logprob": -0.31, "ms": 0, "audio": 1100, "quiet": 500, "behind": 0}'), {
    kind: 'heard',
    text: 'Seven.',
    final: true,
    timing: { ms: 0, audio: 1100, quiet: 500, behind: 0, by: 'small.en', logprob: -0.31, reused: true },
  });
  // The script as it was before 2026-11-25 says less, and is read the same.
  assert.deepEqual(readEarsLine('{"text": "Seven.", "final": true, "ms": 180, "audio": 1100, "quiet": 500, "behind": 180}'), {
    kind: 'heard',
    text: 'Seven.',
    final: true,
    timing: { ms: 180, audio: 1100, quiet: 500, behind: 180 },
  });

  const stopped = readEarsLine('{"no_fast": "CUDA failed with error out of memory"}');
  assert.equal(stopped?.kind, 'trace');
  assert.match(stopped?.kind === 'trace' ? stopped.trace : '', /quick model stopped \(CUDA failed with error out of memory\)/);

  // A reading of nothing, the warm-up, and anything that is not the script's are passed over.
  assert.equal(readEarsLine('{"text": "  ", "final": true}'), null);
  assert.equal(readEarsLine('{"warm": 96, "by": "small.en"}'), null);
  assert.equal(readEarsLine('Traceback (most recent call last):'), null);
  assert.equal(readEarsLine('null'), null);
});

// ---------------------------------------------------------------------------------------------
// The transcriber itself, run as the engine runs it, with a stand-in for Whisper that says which
// model read how much sound. No graphics card and no model are needed, only Python with numpy; where
// there is none (a machine that only builds), these are skipped.
// ---------------------------------------------------------------------------------------------

const SCRIPT = fileURLToPath(new URL('../scripts/whisper-live.py', import.meta.url));
const PYTHON = process.env.YAPPED_PYTHON?.trim() || 'python';
const hasPython = spawnSync(PYTHON, ['-c', 'import numpy'], { windowsHide: true }).status === 0;

// The stand-in (test/fake-whisper/faster_whisper.py): every reading "says" its model, the seconds of
// sound it was given and the cap on its length, "small.en 0.8s cap20". FAKE_* in the environment
// make it fail the ways a real computer does.
const FAKES = fileURLToPath(new URL('./fake-whisper', import.meta.url));

interface Said {
  ready?: boolean;
  model?: string;
  fast?: string;
  no_fast?: string;
  text?: string;
  final?: boolean;
  pause?: boolean;
  reused?: boolean;
  by?: string;
  logprob?: number;
  audio?: number;
  quiet?: number;
  warm?: number;
  error?: string;
  nothing?: boolean;
}

// (A voice is a tone in the speech band the ears listen to, above 250 Hz: see SpeechGate in the script.
// The 220 Hz this was before 2026-11-27, stopped dead, rang on in that band into the next tenth.)
const sound = (seconds: number, loud: boolean): Buffer => {
  const pcm = Buffer.alloc(Math.round(seconds * LIVE_SAMPLE_RATE) * 2);
  if (loud) for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 440) / LIVE_SAMPLE_RATE) * 9000), i * 2);
  return pcm;
};
const voice = (seconds: number) => sound(seconds, true);
const quiet = (seconds: number) => sound(seconds, false);
/**
 * Talk that goes on longer than the five and a half seconds a sound with no gaps in it takes to become
 * the room (see SpeechGate): a voice with the gaps between syllables that real talk has, 0.24 s on and
 * 0.06 s off.
 */
const talk = (seconds: number) => Buffer.concat(Array.from({ length: Math.round(seconds / 0.3) }, () => Buffer.concat([voice(0.24), quiet(0.06)])));

/** Run the transcriber on sound written to it: a buffer is written at once, a number is a wait in ms. */
function listen(steps: (Buffer | number)[], args: string[] = [], env: Record<string, string> = {}): Promise<Said[]> {
  return run(steps, args, env).then(({ said, code, errors }) => (code === 0 ? said : Promise.reject(new Error(`the ears stopped with ${code}: ${errors.slice(-600)}`))));
}

/** The same, for a run that is meant to end the ears: what they said, and how they ended. */
function run(steps: (Buffer | number)[], args: string[] = [], env: Record<string, string> = {}): Promise<{ said: Said[]; code: number | null; errors: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [SCRIPT, String(LIVE_SAMPLE_RATE), 'auto', ...args], { windowsHide: true, env: { ...process.env, ...env, PYTHONPATH: FAKES, PYTHONDONTWRITEBYTECODE: '1' } });
    const said: Said[] = [];
    let rest = '';
    let errors = '';
    const feed = async () => {
      for (const step of steps) {
        if (typeof step === 'number') await new Promise((done) => setTimeout(done, step));
        else child.stdin.write(step);
      }
      child.stdin.end();
    };
    child.stdout.on('data', (data: Buffer) => {
      rest += data.toString();
      const lines = rest.split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const one = JSON.parse(line) as Said;
        said.push(one);
        if (one.ready) void feed();
      }
    });
    child.stderr.on('data', (data: Buffer) => (errors += data.toString()));
    child.on('error', reject);
    child.on('exit', (code) => resolve({ said, code, errors }));
  });
}

/** Wait until `check` holds, and fail with `what` (and the ears' notes) if it has not in 20 s. */
async function until(check: () => boolean, what: () => string): Promise<void> {
  for (const end = Date.now() + 20_000; !check(); ) {
    if (Date.now() > end) throw new Error(`timed out: ${what()}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const heard = (said: Said[]) => said.filter((line) => typeof line.text === 'string');
const pauses = (said: Said[]) => heard(said).filter((line) => line.pause && !line.final);
const finals = (said: Said[]) => heard(said).filter((line) => line.final);

const ears = { skip: hasPython ? false : 'no Python with numpy on this machine' };

test('a short line is read once, by the small model at its pause, and that reading is the final one', ears, async () => {
  // All of it arrives at once, as it does when a reading was running while he spoke: the quiet after
  // the line is already queued when its pause is reached. Read in one go, that used to run straight
  // on to the final, and the pause was never read.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])]);
  assert.equal(said[0]?.fast, 'small.en');
  assert.deepEqual(
    heard(said).map((line) => [line.text, line.final, line.pause === true, line.reused === true, line.by, line.quiet]),
    [
      // 0.1 s of the room before him, his 0.6 s, and the 0.2 s of quiet that make a pause: 12 + 10 a second.
      ['small.en 0.9s cap21', false, true, false, 'small.en', 200],
      ['small.en 0.9s cap21', true, false, true, 'small.en', 500],
    ],
  );
});

test('a line of 1.6 s or less at its pause is the small model’s, a longer one the main model’s', ears, async () => {
  const short = await listen([Buffer.concat([quiet(0.5), voice(1.3), quiet(1)])]);
  assert.deepEqual(pauses(short).map((line) => line.text), ['small.en 1.6s cap28']);
  assert.deepEqual(finals(short).map((line) => [line.text, line.reused]), [['small.en 1.6s cap28', true]]);
  const longer = await listen([Buffer.concat([quiet(0.5), voice(1.4), quiet(1)])]);
  assert.deepEqual(pauses(longer).map((line) => line.text), ['medium 1.7s cap29']);
  assert.deepEqual(finals(longer).map((line) => [line.text, line.reused, line.by]), [['medium 1.7s cap29', true, 'medium']]);
});

test('the cap on a reading goes by how much sound there is, and never past 96', ears, async () => {
  const said = await listen([Buffer.concat([quiet(0.5), talk(12), quiet(1)])]);
  assert.deepEqual(finals(said).map((line) => line.text), ['medium 12.3s cap96']);
});

test('when he goes on after a pause, the line is known by its last pause and not its first', ears, async () => {
  // The first pause is read (nothing after it has arrived yet), then he goes on.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.5), quiet(0.2)]), 800, Buffer.concat([voice(0.5), quiet(1)])]);
  assert.deepEqual(pauses(said).map((line) => line.text), ['small.en 0.8s cap20', 'small.en 1.5s cap27']);
  assert.deepEqual(finals(said).map((line) => [line.text, line.reused]), [['small.en 1.5s cap27', true]]);
});

test('a pause that is already over when it is reached is not read', ears, async () => {
  // Everything is queued: by the time the first pause is reached, the sound after it shows he went on.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.5), quiet(0.3), voice(0.5), quiet(1)])]);
  assert.deepEqual(pauses(said).map((line) => line.text), ['small.en 1.6s cap28']);
  assert.deepEqual(finals(said).map((line) => [line.text, line.reused]), [['small.en 1.6s cap28', true]]);
});

test('while he is still talking the sentence so far is read by the small model, and the long line by the main one', ears, async () => {
  const talk: (Buffer | number)[] = [quiet(0.5)];
  for (let i = 0; i < 25; i++) talk.push(voice(0.1), 100);
  const said = await listen([...talk, quiet(1)]);
  const passing = heard(said).filter((line) => !line.final && !line.pause);
  assert.ok(passing.length >= 1, 'no reading was made while he talked');
  assert.ok(passing.every((line) => line.by === 'small.en'), 'a reading in passing was made by the main model');
  // The card is woken as he starts, by the model that will have to be quick.
  assert.equal(said.find((line) => line.warm !== undefined)?.by, 'small.en');
  assert.deepEqual(pauses(said).map((line) => line.text), ['medium 2.8s cap40']);
  assert.deepEqual(finals(said).map((line) => [line.text, line.reused, line.by]), [['medium 2.8s cap40', true, 'medium']]);
});

test('with the small model switched off every reading is the main model’s, and the pause is still reused', ears, async () => {
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], ['--fast=off']);
  assert.equal(said[0]?.fast, undefined);
  assert.equal(said[0]?.no_fast, 'switched off');
  assert.deepEqual(heard(said).map((line) => [line.text, line.final, line.reused === true]), [
    ['medium 0.9s cap21', false, false],
    ['medium 0.9s cap21', true, true],
  ]);
});

test('a small model that is not on this computer, or has no room on the card, is done without', ears, async () => {
  const missing = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_MISSING: 'small.en' });
  assert.equal(missing[0]?.ready, true);
  assert.equal(missing[0]?.no_fast, 'small.en would not load (no small.en on this computer)');
  assert.deepEqual(finals(missing).map((line) => line.text), ['medium 0.9s cap21']);
  const full = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_CARD_FREE_MB: '300' });
  assert.equal(full[0]?.no_fast, '300 MB free on the graphics card');
  assert.deepEqual(finals(full).map((line) => line.text), ['medium 0.9s cap21']);
});

test('a small model that fails in the middle of a session hands every reading to the main one', ears, async () => {
  // Its first reading is the warm-up when it loads; the second is his line.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1.5), voice(0.6), quiet(1)])], [], { FAKE_BREAKS: 'small.en:2' });
  assert.equal(said[0]?.fast, 'small.en');
  assert.equal(said.filter((line) => line.no_fast && !line.ready).length, 1);
  assert.deepEqual(finals(said).map((line) => [line.text, line.reused]), [
    ['medium 0.9s cap21', true],
    ['medium 0.9s cap21', true],
  ]);
});

test('a pause reading its model was unsure of is still said, and the line is read again when it is over', ears, async () => {
  // "Yup." came out of the small model as "Nope", and it said so itself: -1.19 where a sure reading is
  // above -0.6. The line's final reading is then the main model's, with the half second of quiet that
  // ended it (his 0.6 s, the room before it, and that half second): what every line had before.
  const unsure = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_UNSURE: 'small.en' });
  assert.deepEqual(
    heard(unsure).map((line) => [line.text, line.final, line.pause === true, line.reused === true, line.by, line.logprob]),
    [
      ['small.en 0.9s cap21', false, true, false, 'small.en', -1.2],
      ['medium 1.2s cap24', true, false, false, 'medium', -0.2],
    ],
  );
  // The same for a long line the main model was unsure of at its pause, with the ears keeping up: the
  // rest of the quiet comes after the pause is read. (With it already queued there, the pause's reading
  // is the final one: see "a long line whose end is already queued", 2026-11-25.)
  const mumbled = await listen([Buffer.concat([quiet(0.5), voice(2.5), quiet(0.2)]), 300, quiet(0.8)], [], { FAKE_UNSURE: 'medium' });
  // (Only the pause and the final: the 2.5 s can reach the script in pieces, and a reading in passing
  // then comes between them in about one run of eight, as it did with this line written all at once.)
  assert.deepEqual(heard(mumbled).filter((line) => line.pause || line.final).map((line) => [line.text, line.final, line.reused === true]), [
    ['medium 2.8s cap40', false, false],
    ['medium 3.1s cap43', true, false],
  ]);
});

test('a line the small model hears nothing in at its pause is read by the main model when it is over', ears, async () => {
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_HEARS_NOTHING: 'small.en' });
  assert.deepEqual(heard(said).map((line) => [line.text, line.final, line.reused === true, line.by]), [['medium 1.2s cap24', true, false, 'medium']]);
  // And a sound that is nothing to either model, at the pause or after, is never said.
  assert.deepEqual(heard(await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_HEARS_NOTHING: 'small.en,medium' })), []);
});

test("'tiny' is never loaded", ears, async () => {
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], ['--fast=tiny.en']);
  assert.equal(said[0]?.fast, 'small.en');
  assert.deepEqual(finals(said).map((line) => line.text), ['small.en 0.9s cap21']);
});

test('what the session expects goes with the reading of a short line, and with no other', ears, async () => {
  const hint = `--hotwords=${whoAmIHotwords(['Thor', 'Hulk', 'Loki'])}`;
  // A guess is a short line: both models are given the names for it.
  assert.deepEqual(finals(await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [hint])).map((line) => line.text), ['small.en 0.9s cap21 hot']);
  assert.deepEqual(finals(await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [hint], { FAKE_UNSURE: 'small.en' })).map((line) => line.text), ['medium 1.2s cap24 hot']);
  // A longer line is his talk: with the names in front of it the main model put words of its own over
  // two mumbled answers ("Do I?", "I don't know."). And the sentence so far is never given them.
  const talk: (Buffer | number)[] = [quiet(0.5)];
  for (let i = 0; i < 25; i++) talk.push(voice(0.1), 100);
  const said = heard(await listen([...talk, quiet(1)], [hint]));
  assert.ok(said.length >= 3 && said.every((line) => !line.text?.endsWith(' hot')), 'a long line or a reading in passing was given the hint');
});

// ---------------------------------------------------------------------------------------------
// What the review of 2026-11-25 found, kept as the tests that showed it.
// ---------------------------------------------------------------------------------------------

test('a reading the card cannot make loses that reading, not the ears', ears, async () => {
  // The card fills mid-session: the small model fails at his line's pause and the main model, tried at
  // once on the same full card, fails too. That second failure used to end the script, and on the
  // chain nothing else hears him.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1.5), voice(0.6), quiet(1)])], [], { FAKE_BREAKS: 'small.en:2,medium:2-2' });
  assert.equal(said.filter((line) => line.no_fast && !line.ready).length, 1);
  assert.deepEqual(said.filter((line) => line.error).map((line) => [line.error, line.by]), [['CUDA failed with error out of memory', 'medium']]);
  assert.deepEqual(finals(said).map((line) => [line.text, line.reused === true]), [
    ['medium 1.2s cap24', false],
    ['medium 0.9s cap21', true],
  ]);
  // The same with the reading nobody uses, made as he starts to talk.
  const talk: (Buffer | number)[] = [quiet(0.5)];
  for (let i = 0; i < 6; i++) talk.push(voice(0.1), 100);
  const warmed = await listen([...talk, quiet(1)], [], { FAKE_BREAKS: 'small.en:2,medium:2-2' });
  assert.equal(warmed.find((line) => line.warm !== undefined)?.by, 'medium');
  assert.equal(warmed.filter((line) => line.error).length, 1);
  assert.equal(finals(warmed).length, 1);
});

test('a main model that keeps failing ends the ears, for the engine to open them again', ears, async () => {
  const line = Buffer.concat([voice(0.6), quiet(1)]);
  const { said, code } = await run([Buffer.concat([quiet(0.5), line, line, line, line])], ['--fast=off'], { FAKE_BREAKS: 'medium:2' });
  assert.equal(code, 3);
  assert.equal(said.filter((one) => one.error).length, 5);
  assert.deepEqual(heard(said), []);
});

test('ears that die in the middle of a session are opened again', ears, async () => {
  // A crash in the card's own code takes the process with it, past any try. The ears used to stay
  // shut for the rest of the session.
  const mark = path.join(os.tmpdir(), `yapped-ears-died-${process.pid}-${Date.now()}`);
  const said: string[] = [];
  const notes: string[] = [];
  const opened = keepEars(PYTHON, [SCRIPT, String(LIVE_SAMPLE_RATE), 'auto', '--fast=off'], (text, final) => void (final && said.push(text)), (what) => void notes.push(what), {
    ...process.env,
    PYTHONPATH: FAKES,
    PYTHONDONTWRITEBYTECODE: '1',
    FAKE_DIES: 'medium:2',
    FAKE_DIES_ONCE: mark,
  });
  assert.ok(opened);
  const readies = () => notes.filter((what) => what.startsWith('ears ready')).length;
  try {
    const line = Buffer.concat([quiet(0.5), voice(0.6), quiet(1)]);
    await until(() => readies() === 1, () => notes.join(' | '));
    opened.hear(line); // its pause is the reading that takes the process down
    await until(() => readies() === 2, () => notes.join(' | '));
    opened.hear(line);
    await until(() => said.length === 1, () => notes.join(' | '));
    assert.deepEqual(said, ['medium 0.9s cap21']);
    assert.equal(notes.filter((what) => /^ears stopped/.test(what)).length, 1);
  } finally {
    opened.close();
    fs.rmSync(mark, { force: true });
  }
});

test('a sound the small model wrote down and the main model hears nothing in is closed with an empty final', ears, async () => {
  // A sigh: small.en wrote "Sigh." unsure at the pause, medium read nothing when it was over, and no
  // final came to say the pause's words were not his.
  const said = await listen([Buffer.concat([quiet(0.5), voice(0.6), quiet(1)])], [], { FAKE_UNSURE: 'small.en', FAKE_HEARS_NOTHING: 'medium' });
  assert.deepEqual(
    heard(said).map((line) => [line.text, line.final, line.pause === true, line.nothing === true]),
    [
      ['small.en 0.9s cap21', false, true, false],
      ['', true, false, true],
    ],
  );
});

test('the closing line of a sound that was nothing, and a reading that failed, are read', () => {
  assert.deepEqual(readEarsLine('{"text": "", "final": true, "nothing": true, "by": "medium", "ms": 310, "audio": 1200, "quiet": 500, "behind": 0}'), {
    kind: 'heard',
    text: '',
    final: true,
    timing: { ms: 310, audio: 1200, quiet: 500, behind: 0, by: 'medium', nothing: true },
  });
  const failed = readEarsLine('{"error": "CUDA failed with error out of memory", "by": "medium"}');
  assert.equal(failed?.kind, 'trace');
  assert.match(failed?.kind === 'trace' ? failed.trace : '', /a reading by medium failed \(CUDA failed with error out of memory\)/);
});

test('a long line whose end is already queued at its pause is read once, sure of it or not', ears, async () => {
  // Behind: the quiet that ends the line is here when its pause is reached. The main model read it
  // unsure at the pause and then read the same words again, with 0.3 s more quiet, at once.
  const said = await listen([Buffer.concat([quiet(0.5), voice(2.5), quiet(1)])], [], { FAKE_UNSURE: 'small.en,medium' });
  assert.deepEqual(heard(said).filter((line) => line.pause || line.final).map((line) => [line.text, line.final, line.reused === true]), [
    ['medium 2.8s cap40', false, false],
    ['medium 2.8s cap40', true, true],
  ]);
});
