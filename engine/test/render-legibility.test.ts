import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EditDecision } from '@yapped/shared';
import type { SessionEvent } from '../src/render/autoedit.js';
import { finishChain, fitText, SHORT_AUDIO, SHORT_LIMITER, shortMix, textWidth } from '../src/render/render.js';
import { boardGeometry, boardRow } from '../src/render/board.js';
import { boardTitleFit, buildAss, PANEL } from '../src/render/speaker.js';
import { mysteryList, whoAmICards, whoAmIReveals } from '../src/render/studio.js';

const names = { creator: 'Joel', cohost: 'Gremlin' };

function edit(extra: Partial<EditDecision>): EditDecision {
  return { id: 't', title: 'Test', cuts: [{ startSec: 0, endSec: 30 }], captions: [], names, ...extra } as EditDecision;
}

/** Every Dialogue line of a style: its start and end in centiseconds, and its text. */
function dialogues(ass: string, style: string) {
  const cs = (time: string) => {
    const [h, m, s] = time.split(':');
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 100);
  };
  return ass
    .split('\n')
    .filter((line) => line.startsWith('Dialogue:') && line.split(',')[3] === style)
    .map((line) => {
      const parts = line.split(',');
      return { start: cs(parts[1]!), end: cs(parts[2]!), text: parts.slice(9).join(',') };
    });
}

test('two speakers talking over each other get a caption row each, never one spot', () => {
  const ass = buildAss(
    edit({
      captions: [
        { startSec: 1, endSec: 4, text: 'He is the most underrated', speaker: 'creator' },
        { startSec: 2, endSec: 5, text: 'Oh come on', speaker: 'cohost' },
        { startSec: 6, endSec: 8, text: 'Fine', speaker: 'creator' },
      ],
      boards: [{ startSec: 0, endSec: 30, title: 'Ranking', sides: { creator: { name: 'Joel', slots: [] }, cohost: { name: 'Gremlin', slots: [] } } }] as unknown as EditDecision['boards'],
    }),
    [],
  );
  const caps = dialogues(ass, 'Cap');
  assert.equal(caps.length, 3);
  const place = (text: string) => /\\an\d\\pos\(\d+,\d+\)/.exec(text)?.[0] ?? /\\pos\(\d+,\d+\)/.exec(text)![0];
  for (const a of caps) {
    for (const b of caps) {
      if (a === b || a.end <= b.start || b.end <= a.start) continue;
      assert.notEqual(place(a.text), place(b.text), `overlapping captions drawn at one spot: ${a.text} / ${b.text}`);
    }
  }
  // Alone, a caption is back on the first row.
  assert.equal(place(caps[2]!.text), place(caps[0]!.text));
});

test('a caption that overlaps the next by a moment is ended, not stacked', () => {
  const ass = buildAss(edit({ captions: [{ startSec: 1, endSec: 3.1, text: 'one', speaker: 'creator' }, { startSec: 3, endSec: 5, text: 'two', speaker: 'cohost' }] }), []);
  const caps = dialogues(ass, 'Cap');
  assert.equal(caps[0]!.end, caps[1]!.start);
});

test('ranking slot names fit their own row, at least 34 px, and keep their words', () => {
  const labels = ['Time travel', 'Super strength', 'Flying', 'Invisibility', 'Teleportation'];
  const ass = buildAss(
    edit({
      boards: [
        {
          startSec: 0,
          endSec: 30,
          title: 'The bunker you would actually survive in',
          sides: {
            creator: { name: 'Joel', slots: labels.map((label, i) => ({ label, meta: `#${i + 1}` })) },
            cohost: { name: 'Gremlin', slots: labels.map((label) => ({ label })) },
          },
        },
      ] as unknown as EditDecision['boards'],
    }),
    [],
  );
  const geometry = boardGeometry([{ sides: { creator: { slots: labels.map((label, i) => ({ label, meta: `#${i + 1}` })) }, cohost: { slots: labels.map((label) => ({ label })) } } }] as unknown as NonNullable<EditDecision['boards']>);
  // The names (white); the ranks before them are drawn on their own.
  const slots = dialogues(ass, 'BoardSlot').filter((slot) => slot.text.includes('&HFFFFFF&'));
  assert.equal(slots.length, 10);
  for (const slot of slots) {
    const x = Number(/\\pos\((\d+)/.exec(slot.text)![1]);
    const player = x >= 470 ? 'cohost' : 'creator';
    const width = boardRow(player, 0, geometry[player]).labelW;
    // The name is the last override block's text: its size and squeeze, then its lines.
    const name = slot.text.slice(slot.text.lastIndexOf('{'));
    const size = Number(/\\fs(\d+)/.exec(name)![1]);
    assert.ok(size >= 34, `${name} at ${size} px`);
    const squeeze = Number(/\\fscx(\d+)/.exec(name)?.[1] ?? 100) / 100;
    const lines = name.replace(/^\{[^}]*\}/, '').split('\\N');
    for (const line of lines) assert.ok(x + textWidth(line, size) * squeeze <= (player === 'cohost' ? 880 : 450) + 0.5, `"${line}" runs past its half`);
    assert.ok(textWidth(lines[0]!, size) * squeeze <= width + 0.5);
    assert.ok(!name.includes('…'), `cut short: ${name}`);
  }
  const all = slots.map((slot) => slot.text.replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ')).join('|');
  for (const label of labels) assert.ok(all.includes(label.toUpperCase()), `${label} missing from ${all}`);
  // The title is fitted, not cut at 36 characters.
  assert.match(dialogues(ass, 'BoardTitle')[0]!.text, /THE BUNKER YOU WOULD ACTUALLY SURVIVE IN/);
});

test('a long board title keeps its words, at least 34 px, inside the board panel (the progress tag has a row of its own)', () => {
  const fit = boardTitleFit('THE BUNKER YOU WOULD ACTUALLY SURVIVE THE END OF THE WORLD IN');
  assert.equal(fit.lines.join(' '), 'THE BUNKER YOU WOULD ACTUALLY SURVIVE THE END OF THE WORLD IN');
  assert.ok(fit.size >= 34 && fit.lines.length <= 2);
  const half = Math.max(...fit.lines.map((line) => (textWidth(line, fit.size) * fit.scaleX) / 100)) / 2;
  assert.ok(PANEL.mid - half >= PANEL.x && PANEL.mid + half <= PANEL.x + PANEL.w, `title from ${PANEL.mid - half} to ${PANEL.mid + half}`);
});

test('a name too long for any size is cut per line, inside its column', () => {
  const fit = fitText('Supercalifragilisticexpialidocious', { width: 80, size: 24, minSize: 14, maxLines: 2 });
  assert.ok(fit.lines.every((line) => textWidth(line, fit.size) * (fit.scaleX / 100) <= 80.5));
  assert.ok(fit.lines[0]!.endsWith('…'));
});

test('mystery draft lists keep whole names: no cut at 17 characters', () => {
  const list = mysteryList(['A stand-up comedian', 'Your childhood teddy bear', 'Dog'], 4);
  const plain = list.replace(/\{[^}]*\}/g, '').replace(/\\N\\h\\h\\h\\h/g, ' ');
  assert.match(plain, /A stand-up comedian/);
  assert.match(plain, /Your childhood teddy bear/);
  assert.equal(plain.split('\\N').length, 4);
});

test('Who Am I cards follow the round, not the first card of the session', () => {
  const labels = [
    { startSec: 6.4, endSec: 62, creatorPicture: 'who-marvel/iron-man.jpg', cohostPicture: 'who-marvel/loki.jpg' },
    { startSec: 62, endSec: 106.8, creatorPicture: 'who-marvel/venom.jpg', cohostPicture: 'who-marvel/thanos.jpg' },
    { startSec: 106.8, endSec: 186.9, creatorPicture: 'who-marvel/ant-man.jpg', cohostPicture: 'who-marvel/deadpool.jpg' },
  ] as NonNullable<EditDecision['labels']>;
  const cards = whoAmICards(labels, 214);
  const on = (player: string, at: number) => cards.find((card) => card.player === player && card.spans.some((span) => span.startSec <= at && at < span.endSec))?.picture;
  assert.equal(on('creator', 3), 'who-marvel/iron-man.jpg');
  assert.equal(on('creator', 80), 'who-marvel/venom.jpg');
  assert.equal(on('cohost', 150), 'who-marvel/deadpool.jpg');
  assert.equal(on('cohost', 200), 'who-marvel/deadpool.jpg');
  // A turn where only one of them has a card: the other wears none.
  const turns = whoAmICards([{ startSec: 10, endSec: 138, creatorPicture: 'r.jpg' }, { startSec: 138, endSec: 267, cohostPicture: 'i.jpg' }] as NonNullable<EditDecision['labels']>, 300);
  assert.equal(turns.find((card) => card.player === 'creator')!.spans.at(-1)!.endSec, 138);
});

test('Who Am I reveals: each card given away, solved or given up, once', () => {
  const game = [
    { t: 6, type: 'game', phase: 'asking', lastResult: null },
    { t: 54, type: 'game', phase: 'solved', lastResult: { winner: 'creator', creator: 'Iron Man', cohost: 'Loki' } },
    { t: 62, type: 'game', phase: 'asking', lastResult: { winner: 'creator', creator: 'Iron Man', cohost: 'Loki' } },
    { t: 267, type: 'game', phase: 'finished', lastResult: { winner: null, cohost: 'Iron Man' } },
  ] as SessionEvent[];
  assert.deepEqual(whoAmIReveals(game), [
    { atSec: 54, card: 'Iron Man', untilSec: 62 },
    { atSec: 267, card: 'Iron Man', untilSec: null },
  ]);
});

test('every Short ends in a limiter under -1 dBFS that only takes peaks off, after its loudness is set', () => {
  const limit = Number(/limit=([\d.]+)/.exec(SHORT_LIMITER)![1]);
  assert.ok(limit <= 10 ** (-1 / 20), `limit ${limit}`);
  assert.match(SHORT_LIMITER, /level=0/);
  // The mix itself is unlimited (float samples); the finishing pass sets one gain, then limits.
  assert.match(shortMix(['[ca]', '[x]']), /amix=inputs=2:duration=first:normalize=0\[aout\]$/);
  assert.match(finishChain(3), /^volume=3\.00dB,aresample=192000,alimiter=.*level=0.*,aresample=48000$/);
  // 192k AAC put back up to 1.9 dB over the limiter on clipped speech.
  assert.ok(Number.parseInt(SHORT_AUDIO[SHORT_AUDIO.indexOf('-b:a') + 1]!, 10) >= 256);
});
