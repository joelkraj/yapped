import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTyping, keyAction, watchKeyAction } from '../../studio/src/production/desk-keys.js';
import { forwardedKey } from '../../studio/src/watch/protocol.js';

/**
 * The stream desk's keys (studio/src/production/desk-keys.ts): one action per key, nothing while Joel is
 * typing in a box, nothing with a modifier held, and the same action from the watch window.
 */

const free = { typing: false };

test('each key gives its action', () => {
  assert.equal(keyAction({ key: ' ', code: 'Space' }, free), 'play-pause');
  assert.equal(keyAction({ key: 'Spacebar' }, free), 'play-pause', 'an older browser names Space this way');
  assert.equal(keyAction({ key: 'ArrowRight' }, free), 'next');
  assert.equal(keyAction({ key: 'ArrowLeft' }, free), 'previous');
  assert.equal(keyAction({ key: 'l' }, free), 'leave-out');
  assert.equal(keyAction({ key: 'L' }, free), 'leave-out', 'Caps Lock on still counts');
  assert.equal(keyAction({ key: 's' }, free), 'skip');
  assert.equal(keyAction({ key: 'c' }, free), 'callback');
  for (const other of ['a', 'Enter', 'ArrowUp', 'Escape', 'Tab', '1']) assert.equal(keyAction({ key: other }, free), null, other);
});

test('nothing happens while a text field has focus', () => {
  for (const key of [' ', 'ArrowRight', 'ArrowLeft', 'l', 's', 'c']) assert.equal(keyAction({ key }, { typing: true }), null, key);
  assert.equal(keyAction({ key: ' ', code: 'Space' }, { typing: isTyping({ tagName: 'INPUT', type: 'text' }) }), null);
  assert.equal(isTyping({ tagName: 'input' }), true, 'an input with no type is a text box');
  assert.equal(isTyping({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTyping({ tagName: 'SELECT' }), true, 'a list takes the arrow keys');
  assert.equal(isTyping({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTyping({ tagName: 'INPUT', type: 'range' }), true, 'a slider takes the arrow keys');
  assert.equal(isTyping({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(isTyping({ tagName: 'BUTTON' }), false);
  assert.equal(isTyping({ tagName: 'BODY' }), false);
  assert.equal(isTyping(null), false);
});

test('nothing happens with a modifier held, or for a key held down', () => {
  for (const held of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }]) {
    assert.equal(keyAction({ key: ' ', code: 'Space', ...held }, free), null, JSON.stringify(held));
    assert.equal(keyAction({ key: 'ArrowRight', ...held }, free), null, JSON.stringify(held));
    assert.equal(keyAction({ key: 's', ...held }, free), null, JSON.stringify(held));
  }
});

test('a key pressed in the watch window does what it does in the studio', () => {
  for (const key of [' ', 'ArrowRight', 'ArrowLeft', 'l', 's', 'c']) {
    const passed = forwardedKey({ key });
    assert.ok(passed, key);
    assert.equal(watchKeyAction(passed), keyAction({ key }, free), key);
  }
});
