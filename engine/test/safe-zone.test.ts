import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EditDecision } from '@yapped/shared';
import type { SessionEvent } from '../src/render/autoedit.js';
import { assBlocks, boxesMeet, insideSafe, MIN_TEXT_PX, SAFE, timesMeet, type Box, type TextBlock } from '../src/render/safe-zone.js';
import { buildAss, CAPTION, captionChunks, CARD, cornerCard, INSET, PANEL, POP_PICTURE, SMALL_CARD, STICKER } from '../src/render/speaker.js';
import { GAME, MYSTERY, STUDIO_CAPTION, studioAss, WHO } from '../src/render/studio.js';
import { textWidth } from '../src/render/render.js';

/**
 * Every word each layout draws, for each game, checked against a phone's safe part of the frame (no words
 * in the top 250 px, the bottom 420 px or the right 170 px), against the smallest readable size (34 px),
 * and, for speech captions, against everything else drawn at the same time. The fixtures are the worst
 * cases the 19 recorded sessions have (longest titles, a top ten, long names, two people talking at once),
 * not the sessions themselves; whether a caption sits on a face is a matter of the camera and is checked
 * on frames of real renders, not here.
 */

const names = { creator: 'Joel', cohost: 'Gremlin' };
const CAPTION_STYLES = new Set(['Cap', 'StudioCap']);

const sentence = 'You really think a superpower is healing when Iron Man has no powers at all and still wins every single fight';
const captions: EditDecision['captions'] = [
  { startSec: 3, endSec: 9, speaker: 'cohost', text: sentence },
  { startSec: 4, endSec: 6, speaker: 'creator', text: 'No way, that is not even close' },
  { startSec: 10, endSec: 13, speaker: 'producer', text: 'First up: the generator.' },
  { startSec: 14, endSec: 15, speaker: 'creator', text: 'Supercalifragilisticexpialidociously' },
  { startSec: 16, endSec: 18, speaker: 'cohost', text: '不客气。 Fine, pizza.' },
];
const edit = (extra: Partial<EditDecision>): EditDecision => ({ id: 't', title: 'Test', cuts: [{ startSec: 0, endSec: 30 }], captions, names, ...extra }) as EditDecision;
const board = (extra: Record<string, unknown>) => ({ startSec: 0, endSec: 30, ...extra }) as unknown as NonNullable<EditDecision['boards']>[number];
const side = (name: string, stat: string, slots: { label: string; meta?: string; picture?: string }[]) => ({ name, stat, slots });

const top10 = (labels: string[]) => labels.map((label, i) => ({ label, meta: `#${i + 1}` }));
const speakerCases: Record<string, EditDecision> = {
  'blind ranking (pictures, sealed, footer)': edit({
    hook: { text: 'Blind ranking: Basketball players', sub: 'Human vs AI' },
    boards: [
      board({ title: 'Basketball players, greatest to worst', progress: 'PICK 5 / 5', center: { label: 'Kobe Bryant', meta: 'LOCK IT IN' }, sealed: 'cohost', footer: 'FINAL RANKINGS | WHICH LIST WINS?', sides: { creator: side('Joel', '5 / 5 LOCKED', top10(['Michael Jordan', 'LeBron James', 'Larry Bird', 'Kobe Bryant', 'Allen Iverson']).map((slot) => ({ ...slot, picture: 'x.jpg' }))), cohost: side('Gremlin', 'RANK SEALED', top10(['Michael Jordan', 'LeBron James', 'Allen Iverson', 'Larry Bird', 'Kobe Bryant']).map((slot) => ({ ...slot, picture: 'x.jpg' }))) } }),
    ],
  }),
  'guess the top 10': edit({
    hook: { text: 'Guess the top 10', sub: 'Human vs List' },
    boards: [
      board({ title: 'GUESS THE TOP 10', progress: 'GREMLIN GUESSING', center: { label: 'biggest cities in America by population', meta: 'NOT ON IT: San Francisco, Boston, Washington' }, sides: { creator: side('Joel', '4 / 10 • 6 WRONG', top10(['Alaska', 'Texas', 'California', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'Wyoming'])), cohost: side('Gremlin', '4 / 10 • 2 WRONG', top10(['New York', 'OPEN', 'Chicago', 'OPEN', 'OPEN', 'Philadelphia', 'OPEN', 'San Diego', 'OPEN', 'OPEN'])) } }),
    ],
  }),
  'guess the number': edit({
    hook: { text: 'Guess the salary', sub: 'Rich AI vs Broke Human' },
    stamps: [{ atSec: 12, kind: 'yes' }],
    boards: [board({ title: 'Guess the salary', progress: 'ROUND 1 / 2', center: { label: 'EXACT NUMBER WINS' }, mode: 'duel', sides: { creator: side('Joel', '0 PT • 1 TRIES', [{ label: '$18k', meta: 'SECRET' }, { label: '$120,000', meta: 'GUESS' }]), cohost: side('Gremlin', '0 PT • 3 TRIES', [{ label: '$2 million', meta: 'SECRET' }, { label: '20', meta: 'GUESS' }, { label: '25000', meta: 'GUESS' }, { label: '2500000', meta: 'GUESS' }]) } })],
  }),
  'scale battle': edit({
    hook: { text: 'Guessing scale battle: gas station snack', sub: 'Human vs AI' },
    boards: [board({ title: 'Guessing scale battle: gas station snack', progress: 'ROUND 1 / 2', center: { label: 'CLOSER = HOTTER' }, sides: { creator: side('Joel', '0 PT • 2 TRIES', [{ label: 'Funyuns', meta: 'SECRET', picture: 'x.jpg' }, { label: 'a chip', meta: '70' }, { label: 'Doritos', meta: '60' }]), cohost: side('Gremlin', '0 PT • 7 TRIES', [{ label: 'Nachos with cheese', meta: 'SECRET', picture: 'x.jpg' }, { label: "Jack Link's", meta: '10' }, { label: 'pepperoni sticks', meta: '10' }, { label: 'beef sticks', meta: '5' }, { label: 'bacon jerky', meta: 'GUESS' }]) } })],
  }),
  'bunker build, speaker fallback': edit({
    builds: [{ player: 'creator', file: 'b.png', startSec: 0, endSec: 30 }] as never,
    boards: [board({ title: 'Build your doomsday bunker', progress: 'ITEM 2 / 8', center: { label: 'A water filter', meta: 'HIGH BID $5' }, sides: { creator: side('Joel', '$8 LEFT', [{ label: 'A doctor' }]), cohost: side('Gremlin', '$4 LEFT', [{ label: 'A karate guy' }]) } })],
  }),
  'Who Am I, speaker fallback (cards, den, stamps, pops)': edit({
    hook: { text: 'Guess your Marvel character', sub: 'Human vs AI' },
    shots: [
      { startSec: 0, endSec: 8, on: 'creator' },
      { startSec: 8, endSec: 20, on: 'cohost' },
      { startSec: 20, endSec: 30, on: 'creator' },
    ],
    labels: [{ startSec: 0, endSec: 30, creator: 'Guardians of the Galaxy Vol. 3 Rocket Raccoon', cohost: 'Iron Man', creatorPicture: 'a.jpg', cohostPicture: 'b.jpg', score: { creator: 1, cohost: 0 } }] as never,
    stamps: [
      { atSec: 5, kind: 'no' },
      { atSec: 11, kind: 'yes' },
    ],
    pops: [{ atSec: 22, picture: 'c.jpg' }] as never,
  }),
  // (Review, 2026-12-05: with a board, a second speaker's row stood on a picture popping up, and no case
  // had both a board and a pop. The two captions at 3-9 and 4-6 overlap; the pop comes at 4.)
  'top ten with a picture popping up while two talk': edit({
    pops: [{ atSec: 4, picture: 'c.jpg' }] as never,
    stamps: [{ atSec: 5, kind: 'no' }],
    boards: [board({ title: 'GUESS THE TOP 10', progress: 'JOEL GUESSING', center: { label: 'biggest states by size' }, sides: { creator: side('Joel', '3 / 10', top10(['Alaska', 'Texas', 'California', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN'])), cohost: side('Gremlin', 'UP NEXT', top10(Array.from({ length: 10 }, () => 'OPEN'))) } })],
  }),
};

const ev = (t: number, extra: Partial<SessionEvent>): SessionEvent => ({ t, type: 'game', ...extra }) as SessionEvent;
const studioCases: Record<string, { edit: EditDecision; events: SessionEvent[] }> = {
  'bunker build (open auction)': {
    edit: edit({ shots: [{ startSec: 3, endSec: 9, on: 'cohost' }, { startSec: 10, endSec: 16, on: 'creator' }] }),
    events: [
      ev(0, { format: 'blind-auction', title: 'Build the bunker you would actually survive the end of the world in', phase: 'bidding', item: 'A water filter', budgets: { creator: 20, cohost: 20 } as never, highBid: { by: 'creator', amount: 12 } }),
      ev(20, { format: 'blind-auction', phase: 'sold', item: 'A water filter', budgets: { creator: 8, cohost: 20 } as never }),
    ],
  },
  'mystery draft (six long names a side)': {
    edit: edit({}),
    events: [
      ev(0, { format: 'blind-auction', secret: true, category: "things to bring to meet your partner's parents for the very first time", slots: 6, title: 'Mystery $20 draft', phase: 'bidding', item: 'Your childhood teddy bear from the attic', budgets: { creator: 20, cohost: 20 } as never, highBid: { by: 'cohost', amount: 18 } } as never),
      ev(10, { format: 'blind-auction', secret: true, phase: 'sold', lineups: { creator: Array.from({ length: 6 }, () => ({ item: 'Your childhood teddy bear from the attic', price: 3 })), cohost: Array.from({ length: 6 }, () => ({ item: 'A homemade lasagne with extra cheese', price: 3 })) } as never } as never),
      ev(25, { format: 'blind-auction', secret: true, phase: 'finished' } as never),
    ],
  },
  'Who Am I (score, reveal, stamps)': {
    edit: edit({
      shots: [{ startSec: 3, endSec: 9, on: 'cohost' }],
      stamps: [
        { atSec: 5, kind: 'no' },
        { atSec: 12, kind: 'yes' },
      ],
    }),
    events: [
      ev(0, { format: 'who-am-i', title: 'Guess your Marvel character from the whole cinematic universe', phase: 'asking', score: { creator: 0, cohost: 0 } } as never),
      ev(12, { format: 'who-am-i', phase: 'solved', score: { creator: 1, cohost: 0 }, lastResult: { creator: 'Guardians of the Galaxy Rocket Raccoon', winner: 'creator' } } as never),
      ev(22, { format: 'who-am-i', phase: 'asking', score: { creator: 1, cohost: 0 } } as never),
    ],
  },
};

const describe = (block: TextBlock) => `${block.style} "${block.text.slice(0, 50)}" at (${Math.round(block.x0)},${Math.round(block.y0)})-(${Math.round(block.x1)},${Math.round(block.y1)}) ${block.startSec}-${block.endSec}s`;

function check(name: string, ass: string, pictures: (Box & { what: string })[]) {
  const blocks = assBlocks(ass);
  assert.ok(blocks.length > 0, `${name}: nothing drawn`);
  // (2 px for the estimate: libass's own line height differs from the font size by a pixel or two.)
  const outside = blocks.filter((block) => !insideSafe(block, 2));
  assert.deepEqual(outside.map(describe), [], `${name}: drawn outside the phone's safe frame (${JSON.stringify(SAFE)})`);
  const small = blocks.filter((block) => !block.drawing && block.minSize < MIN_TEXT_PX);
  assert.deepEqual(small.map(describe), [], `${name}: text under ${MIN_TEXT_PX} px`);
  const squeezed = blocks.filter((block) => !block.drawing && block.minScaleX < 70);
  assert.deepEqual(squeezed.map(describe), [], `${name}: text squeezed sideways under 70%`);
  // A name is never cut short, except on the small card in the corner, which only reminds the viewer of the
  // name the big card on the head showed in full (200 px wide: a 40-letter name cannot fit at 34 px).
  const cut = blocks.filter((block) => block.text.includes('…') && !(block.style === 'CardName' && block.x1 - block.x0 < 220));
  assert.deepEqual(cut.map(describe), [], `${name}: a name cut short`);
  const caps = blocks.filter((block) => CAPTION_STYLES.has(block.style));
  assert.ok(caps.length > 0, `${name}: no speech captions`);
  for (const cap of caps) {
    for (const other of blocks) {
      if (other === cap || !timesMeet(cap, other) || !boxesMeet(cap, other)) continue;
      // Two captions at once are stacked, never on one spot.
      assert.ok(CAPTION_STYLES.has(other.style) && other.y0 !== cap.y0, `${name}: caption ${describe(cap)} covers ${describe(other)}`);
      assert.ok(!boxesMeet(cap, other), `${name}: two captions drawn over each other: ${describe(cap)} / ${describe(other)}`);
    }
    for (const picture of pictures) assert.ok(!boxesMeet(cap, picture), `${name}: caption ${describe(cap)} covers the ${picture.what}`);
    // English only, short lines: never more than two lines of speech.
    assert.ok(!/[　-鿿]/.test(cap.text), `${name}: not English: ${cap.text}`);
    assert.ok(cap.text.split('\\N').length <= (cap.style === 'Cap' ? 3 : 2), `${name}: too many lines: ${cap.text}`);
  }
}

for (const [name, cut] of Object.entries(speakerCases)) {
  test(`speaker layout, ${name}: every word inside the phone's safe frame, at least 34 px, captions over nothing`, () => {
    const hasBoard = (cut.boards?.length ?? 0) > 0;
    const pictures: (Box & { what: string })[] = [];
    if (hasBoard) pictures.push({ what: 'board', x0: PANEL.x, y0: PANEL.top, x1: PANEL.x + PANEL.w, y1: PANEL.bottom });
    if (cut.labels?.length) pictures.push({ what: 'card on the head', x0: (1080 - CARD.w) / 2, y0: CARD.y, x1: (1080 + CARD.w) / 2, y1: CARD.y + CARD.w + CARD.band });
    // The other player, small in the corner, and their small card: the sticker in the creator's shot, the inset in the cohost's.
    const mode = hasBoard ? 'board' : 'plain';
    pictures.push({ what: 'cohost sticker', x0: STICKER.x, y0: STICKER.y[mode], x1: STICKER.x + STICKER.size[mode], y1: STICKER.y[mode] + STICKER.size[mode] });
    pictures.push({ what: 'creator inset', x0: INSET[mode].x, y0: INSET[mode].y, x1: INSET[mode].x + INSET[mode].w + 12, y1: INSET[mode].y + INSET[mode].h + 12 });
    if (cut.labels?.length) {
      for (const shotOf of ['creator', 'cohost'] as const) {
        const at = cornerCard(shotOf, hasBoard);
        pictures.push({ what: `small card in the ${shotOf}'s shot`, x0: at.x, y0: at.y, x1: at.x + SMALL_CARD.w, y1: at.y + SMALL_CARD.w + SMALL_CARD.band });
      }
    }
    if (cut.pops?.length) pictures.push({ what: 'picture pop', x0: (1080 - POP_PICTURE.size) / 2, y0: POP_PICTURE.middleY - POP_PICTURE.size / 2, x1: (1080 + POP_PICTURE.size) / 2, y1: POP_PICTURE.middleY + POP_PICTURE.size / 2 });
    const ass = buildAss(cut, cut.shots ?? [], true);
    check(name, ass, pictures);
    // A tick or a cross is never on a face. (Where the faces are, from frames of real renders, 2026-12-05,
    // with room round them: with a board, the creator's face in the camera above it (b7c11c, 5718f1) and
    // the cohost's, sitting high (b7c11c); without one, the creator's face in the middle of a full-frame
    // camera (b7c11c's framing; e1f767's camera is so close that his face is the whole frame, and nothing
    // can miss it), and the cohost's, lower when cards are on the heads (e1f767). The stamp stood at y 600
    // and 900, on the creator's mouth or eye and the cohost's face.)
    const faces: (Box & { what: string })[] = hasBoard
      ? [
          { what: "creator's face", x0: 250, y0: 250, x1: 830, y1: 700 },
          { what: "cohost's face", x0: 370, y0: 250, x1: 820, y1: 690 },
        ]
      : [
          { what: "creator's face", x0: 250, y0: 400, x1: 830, y1: 1180 },
          { what: "cohost's face", x0: 350, y0: cut.labels?.length ? 750 : 350, x1: 940, y1: cut.labels?.length ? 1300 : 900 },
        ];
    for (const stamp of assBlocks(ass).filter((block) => block.style === 'Stamp' && block.drawing && !block.text.includes('m 12 44'))) {
      for (const face of faces) assert.ok(!boxesMeet(stamp, face), `${name}: ${describe(stamp)} is on the ${face.what}`);
    }
  });
}

for (const [name, { edit: cut, events }] of Object.entries(studioCases)) {
  test(`studio layout, ${name}: every word inside the phone's safe frame, at least 34 px, captions over nothing`, () => {
    const { ass } = studioAss({ edit: cut, events, durationSec: 30, items: [] });
    const pictures: (Box & { what: string })[] = [];
    if (name.startsWith('bunker')) {
      pictures.push({ what: 'thing on the block', x0: GAME.itemX - GAME.item / 2, y0: GAME.itemY, x1: GAME.itemX + GAME.item / 2, y1: GAME.itemY + GAME.item });
      pictures.push({ what: 'builds', x0: GAME.creatorX, y0: GAME.buildY, x1: GAME.cohostX + GAME.build, y1: GAME.buildY + GAME.build });
    }
    if (name.startsWith('mystery')) pictures.push({ what: 'thing on the block', x0: (1080 - MYSTERY.item) / 2, y0: MYSTERY.itemY, x1: (1080 + MYSTERY.item) / 2, y1: MYSTERY.itemY + MYSTERY.item });
    if (name.startsWith('Who')) {
      pictures.push({ what: 'revealed card', x0: WHO.reveal.x, y0: WHO.reveal.y, x1: WHO.reveal.x + WHO.reveal.size, y1: WHO.reveal.y + WHO.reveal.size });
      // The card over each head, at the close shots' size: from 175 to 473 down the frame.
      pictures.push({ what: 'card on the head', x0: 262, y0: 175, x1: 757, y1: 473 });
    }
    check(name, ass, pictures);
  });
}

test('a long sentence is captioned a short piece at a time, each while its own words are said', () => {
  const words = sentence.split(' ').map((text, i) => ({ text, startSec: 3 + i * 0.25, endSec: 3 + i * 0.25 + 0.2 }));
  const chunks = captionChunks({ startSec: 3, endSec: 9, speaker: 'cohost', text: sentence, words });
  assert.ok(chunks.length >= 2, `${chunks.length} pieces`);
  assert.equal(chunks.map((chunk) => chunk.text).join(' '), sentence);
  for (const [i, chunk] of chunks.entries()) {
    assert.ok(chunk.lines.length <= CAPTION.maxLines);
    for (const line of chunk.lines) assert.ok(textWidth(line, CAPTION.size) <= CAPTION.width + 0.5, `"${line}" is too wide`);
    // On when its first word is said, off when the next piece's is.
    assert.equal(chunk.startSec, i === 0 ? 3 : chunk.words![0]!.startSec);
    if (i + 1 < chunks.length) assert.equal(chunk.endSec, chunks[i + 1]!.startSec);
  }
  assert.equal(chunks.at(-1)!.endSec, 9);
  // Without the words' times, the pieces share the caption's time by their letters, in order, end to end.
  const plain = captionChunks({ startSec: 0, endSec: 6, speaker: 'creator', text: sentence });
  assert.ok(plain.length >= 2);
  plain.forEach((chunk, i) => i > 0 && assert.equal(chunk.startSec, plain[i - 1]!.endSec));
  assert.ok(STUDIO_CAPTION.size >= 56 && CAPTION.size >= 56, 'speech is large enough to read on a phone');
});

test('the studio puts its speech captions on by default (YAPPED_CAPTIONS=off takes them away)', () => {
  const { ass } = studioAss({ edit: studioCases['bunker build (open auction)']!.edit, events: studioCases['bunker build (open auction)']!.events, durationSec: 30, items: [] });
  assert.match(ass, /StudioCap,,0,0,0,,\{\\an[28]\\pos/);
  // In a close shot the caption is at the top of the frame (the face is low in it), in the wide shot under the pair.
  const caps = assBlocks(ass).filter((block) => block.style === 'StudioCap');
  assert.ok(caps.some((cap) => cap.y0 >= SAFE.top && cap.y1 < 600), 'a close-shot caption at the top');
  assert.ok(caps.some((cap) => cap.y1 > 900 && cap.y1 <= GAME.titleY - 30), 'a wide-shot caption under the pair');
  // The creator's close shot (10-16) keeps its captions under the pair, on his chest: at the top they sat
  // on his forehead (37c146). The cohost's (3-9) has them at the top.
  const inCreatorShot = caps.filter((cap) => cap.startSec >= 10 && cap.endSec <= 16);
  assert.ok(inCreatorShot.length > 0);
  for (const cap of inCreatorShot) assert.ok(cap.y1 > 900, `${describe(cap)} is not under the pair`);
  const inCohostShot = caps.filter((cap) => cap.startSec >= 3 && cap.endSec <= 9);
  assert.ok(inCohostShot.length > 0);
  for (const cap of inCohostShot) assert.ok(cap.y1 < 600, `${describe(cap)} is not at the top`);
  const before = process.env.YAPPED_CAPTIONS;
  process.env.YAPPED_CAPTIONS = 'off';
  try {
    assert.doesNotMatch(studioAss({ edit: studioCases['bunker build (open auction)']!.edit, events: studioCases['bunker build (open auction)']!.events, durationSec: 30, items: [] }).ass, /StudioCap,,/);
  } finally {
    if (before === undefined) delete process.env.YAPPED_CAPTIONS;
    else process.env.YAPPED_CAPTIONS = before;
  }
});

test("a studio caption cut by a change of shot never blinks into the other place for a moment", () => {
  // (b5596f's water Short: "I'll go four." at the top for the cohost's close shot, then 0.18 s at the
  // bottom when the shot cut back mid-line; 6 such jumps under 0.25 s across the 9 renders.)
  const cut = edit({
    captions: [
      { startSec: 7.4, endSec: 8.4, speaker: 'cohost', text: "I'll go four." },
      { startSec: 11.9, endSec: 13, speaker: 'creator', text: 'Take it for seven.' },
    ],
    shots: [
      { startSec: 3, endSec: 8.22, on: 'cohost' },
      { startSec: 12, endSec: 16, on: 'cohost' },
    ],
  });
  const caps = assBlocks(studioAss({ edit: cut, events: studioCases['bunker build (open auction)']!.events, durationSec: 30, items: [] }).ass).filter((block) => block.style === 'StudioCap');
  for (const cap of caps) assert.ok(cap.endSec - cap.startSec >= 0.3, `${describe(cap)} is up for a moment only`);
  // Each line is in one place, whole: at the top, since part of it is in the cohost's close shot.
  assert.equal(caps.length, 2);
  for (const cap of caps) assert.ok(cap.y1 < 600, describe(cap));
});

test("in the mystery draft two people talking at once both keep their words, one row each", () => {
  // (b6e509: one row only, a second speaker took the first one's place, and the cohost's "You are just
  // bidding" and the creator's "I didn't have to." were never shown.)
  const cut = edit({
    captions: [
      { startSec: 4.8, endSec: 6.5, speaker: 'creator', text: 'Six, six, six.' },
      { startSec: 5.5, endSec: 6.3, speaker: 'cohost', text: 'You are just bidding me up.' },
      { startSec: 9, endSec: 9.8, speaker: 'creator', text: "I didn't have to." },
      { startSec: 9.2, endSec: 10.4, speaker: 'producer', text: 'The rest get handed out.' },
    ],
  });
  const { ass } = studioAss({ edit: cut, events: studioCases['mystery draft (six long names a side)']!.events, durationSec: 30, items: [] });
  const shown = assBlocks(ass).filter((block) => block.style === 'StudioCap');
  const words = shown.map((block) => block.text.replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ')).join(' ');
  for (const said of ['Six, six, six.', 'You are just bidding', 'me up.', "I didn't have to.", 'The rest get handed']) assert.ok(words.includes(said), `"${said}" is missing: ${words}`);
  // "Six, six, six." stays up while it is said, not cut short by the cohost.
  const six = shown.find((block) => block.text.includes('Six'))!;
  assert.ok(six.endSec >= 6.4, describe(six));
});

test('a word too long for a caption line is broken with a hyphen, never squeezed under 70% or cut', () => {
  const junk = 'https://www.example.com/a-very-long-address-that-nobody-could-read-in-one-line';
  for (const words of [undefined, [{ text: junk, startSec: 1, endSec: 3 }]]) {
    const chunks = captionChunks({ startSec: 1, endSec: 3, speaker: 'creator', text: junk, ...(words ? { words } : {}) });
    const text = chunks.map((chunk) => chunk.lines.join('')).join('').replace(/-(?=.)/g, (dash, at, all) => (junk[all.slice(0, at).replace(/-$/, '').length] === '-' ? dash : ''));
    assert.ok(chunks.flatMap((chunk) => chunk.lines).join('').replace(/[-]/g, '').includes(junk.replace(/[-]/g, '').slice(0, 20)));
    assert.ok(text.length > 0);
    for (const chunk of chunks) {
      assert.ok(!chunk.lines.join('').includes('…'), 'cut short');
      assert.ok((chunk.fit?.scaleX ?? 100) >= 70, `squeezed to ${chunk.fit?.scaleX}%`);
      for (const line of chunk.lines) assert.ok(textWidth(line, chunk.fit?.size ?? CAPTION.size) * ((chunk.fit?.scaleX ?? 100) / 100) <= CAPTION.width + 0.5, `"${line}" is too wide`);
    }
    if (words) for (const chunk of chunks) assert.ok(chunk.startSec >= 1 && chunk.endSec <= 3);
  }
});

test('the price tag shows what a thing was won for, and keeps it up long enough to read', () => {
  // (b6e509's tiger: the cohost bid $5, the creator said "Six, six, six" and won it for $6, which no bid in
  // the record carried: the tag said $5 to the end. b5596f's water: the winning $7 was up for 0.27 s.)
  const events = [
    ev(0, { format: 'blind-auction', secret: true, category: 'things', slots: 6, title: 'Mystery $20 draft', phase: 'bidding', item: 'A pet tiger', budgets: { creator: 12, cohost: 5 } as never } as never),
    ev(3, { format: 'blind-auction', secret: true, phase: 'bidding', item: 'A pet tiger', highBid: { by: 'cohost', amount: 5 }, budgets: { creator: 12, cohost: 5 } as never } as never),
    ev(8, { format: 'blind-auction', secret: true, phase: 'sold', item: 'A pet tiger', budgets: { creator: 6, cohost: 5 } as never } as never),
    ev(12, { format: 'blind-auction', secret: true, phase: 'bidding', item: 'Water', budgets: { creator: 6, cohost: 5 } as never } as never),
    ev(14, { format: 'blind-auction', secret: true, phase: 'bidding', item: 'Water', highBid: { by: 'creator', amount: 4 }, budgets: { creator: 6, cohost: 5 } as never } as never),
    ev(14.2, { format: 'blind-auction', secret: true, phase: 'sold', item: 'Water', budgets: { creator: 2, cohost: 5 } as never } as never),
  ];
  const cut = edit({ captions: [{ startSec: 5, endSec: 6.6, speaker: 'creator', text: 'Six, six, six.' }] });
  const { ass, onBlock } = studioAss({ edit: cut, events, durationSec: 30, items: [] });
  const tiger = onBlock.filter((span) => span.value.item === 'A pet tiger');
  const six = tiger.find((span) => span.value.price === 6);
  assert.ok(six, `no $6 on the tag: ${JSON.stringify(tiger.map((span) => span.value.price))}`);
  // From the line it was said in, to the sale.
  assert.ok(Math.abs(six.startSec - 5.12) < 0.05 && six.endSec >= 8 - 0.01, JSON.stringify(six));
  assert.match(ass, /\$6/);
  const water = onBlock.filter((span) => span.value.item === 'Water').at(-1)!;
  assert.equal(water.value.price, 4);
  assert.ok(water.endSec - water.startSec >= 1.2 - 0.01, JSON.stringify(water));
  // When the cut goes past the sale, the price still has its moment in the finished Short.
  const gapped = studioAss({ edit: { ...cut, cuts: [{ startSec: 0, endSec: 13.4 }, { startSec: 16, endSec: 30 }] }, events, durationSec: 30, items: [] }).onBlock.filter((span) => span.value.item === 'Water').at(-1)!;
  assert.ok(Math.abs(gapped.endSec - (16 + 1.2 - (13.4 - gapped.startSec))) < 0.02, JSON.stringify(gapped));
  // A sale the record already carries is not added again.
  assert.equal(onBlock.filter((span) => span.value.item === 'Water' && span.value.price === 4).length, 1);
});
