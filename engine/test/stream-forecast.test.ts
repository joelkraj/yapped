import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecast, GEMINI_RATE_PER_HOUR } from '../src/stream/forecast.js';
import { scaleTo } from '../src/stream/template.js';

/**
 * What the stream's live voice will cost, against what is left of the voice budget and a show's ceiling:
 * the parts with Gremlin on count at the measured Gemini Live rate, a break costs nothing, a plan that
 * does not fit says so with both figures, and a voice with no measured rate is never shown as free.
 */

const plenty = { dayUsd: 40, monthUsd: 900 };
const parts = (minutes: number) => scaleTo(minutes).map((p) => ({ kind: p.kind, minutes: p.minutes }));

test('150 minutes with a 5 minute break is 145 minutes of voice, about $14.98, and it fits', () => {
  const said = forecast({ segments: parts(150), ratePerHour: GEMINI_RATE_PER_HOUR, voiceLeft: plenty });
  assert.equal(said.minutesWithVoice, 145);
  assert.equal(said.usd, 14.98);
  assert.equal(said.fits, true);
  assert.equal(said.rateKnown, true);
  assert.match(said.lines[0]!, /^145 minutes with Gremlin on \(the 5 minute break holds no connection\): about \$14\.98 of live voice at \$6\.20 an hour \(Gemini Live, measured November 2026\)\.$/);
  assert.ok(said.lines.some((line) => /^It fits/.test(line)));
});

test('a 5 hour plan against $25 left today does not fit, and the line names $31.00 and $25.00', () => {
  const fiveHours = [
    { kind: 'conversation' as const, minutes: 120 },
    { kind: 'challenge' as const, minutes: 60 },
    { kind: 'chat' as const, minutes: 120 },
  ];
  const said = forecast({ segments: fiveHours, ratePerHour: 6.2, voiceLeft: { dayUsd: 25, monthUsd: 300 } });
  assert.equal(said.usd, 31);
  assert.equal(said.fits, false);
  const line = said.lines.find((one) => one.includes('$31.00') && one.includes('$25.00'));
  assert.ok(line, said.lines.join('\n'));
  assert.match(line, /left today/);
  assert.match(line, /YAPPED_BUDGET_VOICE_DAY/);
});

test('breaks cost nothing, and the month and the show ceiling are each checked', () => {
  const onlyBreaks = forecast({ segments: [{ kind: 'break', minutes: 30 }], voiceLeft: { dayUsd: 0, monthUsd: 0 } });
  assert.equal(onlyBreaks.usd, 0);
  assert.equal(onlyBreaks.minutesWithVoice, 0);
  assert.equal(onlyBreaks.fits, true);

  const month = forecast({ segments: parts(150), voiceLeft: { dayUsd: 40, monthUsd: 10 } });
  assert.equal(month.fits, false);
  assert.ok(month.lines.some((line) => /\$10\.00 is left this month/.test(line)));

  const ceiling = forecast({ segments: [{ kind: 'conversation', minutes: 300 }], voiceLeft: { dayUsd: null, monthUsd: null }, showCeilingUsd: 20 });
  assert.equal(ceiling.fits, false);
  assert.ok(ceiling.lines.some((line) => /a show stops at \$20\.00 \(YAPPED_SHOW_MAX_USD\)/.test(line)));
  assert.ok(ceiling.lines.some((line) => /no daily limit, no monthly limit/.test(line)));
});

test('another voice is said to have no measured rate, with the Gemini figure as a guide, never zero', () => {
  const said = forecast({ segments: parts(150), voiceLeft: plenty, voiceModel: 'chain-sonnet' });
  assert.equal(said.rateKnown, false);
  assert.ok(said.usd > 0);
  assert.match(said.lines[0]!, /the Gemini Live figure, as a guide/);
  assert.ok(said.lines.some((line) => /What chain-sonnet costs an hour is not known yet/.test(line)));
});
