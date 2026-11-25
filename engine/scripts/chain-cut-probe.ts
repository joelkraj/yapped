/**
 * The crash of 2026-11-24, on purpose: a cue from the producer lands on top of an answer the chain
 * cohost is still writing, at several moments (before its first word, while its voice is being
 * fetched, as the voice starts). Each time the engine has to still be standing afterwards.
 *
 *   npx tsx --env-file=<the .env with the keys> scripts/chain-cut-probe.ts [sonnet|haiku]
 *
 * The same case runs with no service at all in test/chain-voice.test.ts (a scripted writer and the
 * silent voice, which fails when stopped the way a request does). With YAPPED_CHAIN_VOICE=silent
 * this script asks only the writer.
 */
import { getPersona } from '../src/cohost/persona.js';
import { openChainCohost, type ChainWriter } from '../src/live/chain-voice.js';

const writer = (['sonnet', 'sol'].includes(process.argv[2] ?? '') ? process.argv[2] : 'haiku') as ChainWriter;
const persona = await getPersona('gremlin');
let unhandled = 0;
process.on('unhandledRejection', (reason) => {
  unhandled += 1;
  console.log('  UNHANDLED:', reason instanceof Error ? reason.name : reason);
});
for (const afterMs of [150, 500, 700, 850, 1000, 1200, 1500]) {
  let replies = 0;
  let errors = 0;
  let finished: (() => void) | null = null;
  const cohost = openChainCohost(writer, persona, 'Tonight: Build your doomsday bunker.', {
    onEvent: (event) => {
      if (event.type === 'cohost-done') {
        replies += 1;
        finished?.();
      } else if (event.type === 'error') errors += 1;
    },
    onAudio: () => undefined,
  }, { instantPlayback: true, game: 'blind-auction' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  cohost.heard!('You paid six for a generator. You are losing the plot here.');
  await new Promise((resolve) => setTimeout(resolve, afterMs));
  // (The sale of a thing it won after a fight, in the game's own words on 2026-11-25.)
  cohost.note('A generator went to you for $6. You won it after a fight. One line about the price or about having it, six words or fewer, starting with "I".', true);
  await Promise.race([new Promise<void>((resolve) => (finished = resolve)), new Promise((resolve) => setTimeout(resolve, 9000))]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  cohost.close();
  console.log(`cue ${afterMs} ms into the answer: ${replies} repl${replies === 1 ? 'y' : 'ies'} finished, ${errors} errors shown, ${unhandled} unhandled so far`);
}
console.log(unhandled ? `FAILED: ${unhandled} failures had nothing waiting on them` : 'OK: nothing failed unwatched');
process.exit(unhandled ? 1 : 0);
