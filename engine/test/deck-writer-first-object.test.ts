import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstObject } from '../src/game/deck-writer.js';

test('the deck writer takes the first whole object, even with a note or a second object after it', () => {
  assert.equal(firstObject('Here: {"a":"x}","b":{"c":1}}\n{"note":"extra"}'), '{"a":"x}","b":{"c":1}}');
  assert.equal(firstObject('{"q":"he said \\"hi\\" {"}'), '{"q":"he said \\"hi\\" {"}');
  assert.equal(firstObject('no json'), null);
});
