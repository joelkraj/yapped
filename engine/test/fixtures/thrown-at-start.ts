// An error thrown where nothing can catch it, a moment after the engine's entry (src/main.ts) has begun:
// what a fault in the middle of a show looks like to the engine. crash-log.test.ts loads this in front of
// the real engine to see what the engine itself then does (write it down, say so, end with 1).
// Usage: node --import tsx --import <this file, as a file: address> src/main.ts
//
// It throws as soon as either is true, which is long before the engine has loaded its server and so
// before it listens or starts anything:
// - the engine has put its own handler for such an error in place (one more than there was when this
//   file was loaded), or
// - the engine has printed its first line. Without this one, an engine whose handler had gone missing
//   would start for real and run until the limit below.
// If neither happens in half a minute the engine's entry no longer does what this file knows about, and
// it ends with 97 so that the test fails instead of waiting for ever.
const before = process.listenerCount('uncaughtException');
const loadedAt = Date.now();
let begun = false;

const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
  if (String(chunk).includes('[engine] Running from:')) begun = true;
  return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
}) as typeof process.stdout.write;

const watch = setInterval(() => {
  if (begun || process.listenerCount('uncaughtException') > before) {
    clearInterval(watch);
    throw new Error('thrown by a test where nothing catches it');
  }
  if (Date.now() - loadedAt > 30_000) {
    console.error('The engine never got as far as its first line, so nothing was thrown at it.');
    process.exit(97);
  }
}, 1);
