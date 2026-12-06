import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askFaces, facesMode } from '../src/render/faces.js';

const keep = (names: string[]) => {
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
};

test('YAPPED_EDIT_FACES: blank keeps the model, "quick" asks Gemini only, "off" asks nothing', () => {
  const restore = keep(['YAPPED_EDIT_FACES']);
  try {
    delete process.env.YAPPED_EDIT_FACES;
    assert.equal(facesMode(), 'model');
    process.env.YAPPED_EDIT_FACES = '';
    assert.equal(facesMode(), 'model');
    process.env.YAPPED_EDIT_FACES = 'off';
    assert.equal(facesMode(), 'off');
    process.env.YAPPED_EDIT_FACES = 'Rules';
    assert.equal(facesMode(), 'off');
    process.env.YAPPED_EDIT_FACES = 'quick';
    assert.equal(facesMode(), 'quick');
    process.env.YAPPED_EDIT_FACES = 'something else';
    assert.equal(facesMode(), 'model');
  } finally {
    restore();
  }
});

test('with the faces off, or quick with no Gemini key, no model is asked and the rules take every turn', async () => {
  const restore = keep(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'FAL_KEY']);
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error('no calls in this test');
  }) as typeof fetch;
  try {
    // (A router key set: "off" and "quick" must not reach it.)
    process.env.OPENROUTER_API_KEY = 'test-not-a-key';
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    assert.equal(await askFaces('system', 'user', 500, 'off'), null);
    assert.equal(await askFaces('system', 'user', 500, 'quick'), null);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
    restore();
  }
});
