import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONTEXT_CHARS, contextBlock } from '../src/cohost/context.js';
import { itemText } from '../src/cohost/stream-setup.js';

/**
 * A stream item is handed to the cohost under its own heading, whole: a news story's numbers are its
 * facts ("3 million views" is what the story is about), so it is not put through the filter that keeps
 * an audience's counts away from the show's story and the producer's notes. It has a size of its own.
 */

test("an item's text keeps '3 million views' and is cut at 1,500 characters", () => {
  const story = 'The clip got 3 million views in a day, and the channel went viral overnight.';
  const long = `${story} ${'Then the comments argued about it for hours, and nobody backed down. '.repeat(40)}`;
  const block = contextBlock('item', long);
  assert.ok(block.includes('3 million views'), 'the number stays');
  assert.ok(block.includes('went viral'));
  const [heading, ...rest] = block.split('\n');
  assert.match(heading!, /^WHAT IS ON NOW/);
  const body = rest.join('\n');
  assert.ok(body.length <= 1500, `cut to the size (${body.length})`);
  assert.ok(body.length > 1400, 'not cut short of it');
  assert.equal(CONTEXT_CHARS.item, 1500);
});

test('the same words under the show heading still lose the count, as before', () => {
  const block = contextBlock('show', 'The clip got 3 million views in a day. They argued about pineapple.');
  assert.equal(block.includes('3 million views'), false);
  assert.ok(block.includes('pineapple'));
});

test('itemText: the title, source, summary, a post in quotes with its author, the position and untimed beats, within 1,500', () => {
  const text = itemText({
    id: 'one',
    kind: 'post',
    title: 'A creator says Shorts are dead',
    source: 'X',
    author: '@somebody',
    via: 'X',
    text: 'Shorts are dead and 3 million views means nothing now.',
    summary: 'A long post arguing that short videos have stopped paying.',
    cohost: 'Probably wrong: you think it is sour grapes.',
    beats: [{ note: 'the bit about money', atSec: 40 }, { note: 'the last line' }],
  });
  assert.ok(text.includes('"A creator says Shorts are dead", from X.'));
  assert.ok(text.includes('@somebody wrote on X: "Shorts are dead and 3 million views means nothing now."'));
  assert.ok(text.includes('What it is: A long post'));
  assert.ok(text.includes('Your position on it: Probably wrong'));
  assert.ok(text.includes('Worth stopping on: the bit about money; the last line.'));
  assert.equal(/\b40\b/.test(text), false, 'no times: it cannot see where a clip is');

  const huge = itemText({ id: 'two', kind: 'headline', title: 'T', source: 'S', summary: 'A sentence that goes on. '.repeat(200) });
  assert.ok(huge.length <= 1500);
});
