import { defaultPort, whereLines } from './config.js';
import { EXIT, appendCrash, crashEntry, crashLogFile, noteCrash, startFailure } from './crash-log.js';

// One failed call that nothing was waiting on must not end a show: by default Node stops the whole
// engine for it, and the studio is left "saving" to nobody. It is written down and the engine carries on.
process.on('unhandledRejection', (reason) => {
  console.error('[engine] something failed with nothing waiting on it (the engine carries on):', reason);
});

// An error thrown where nothing could catch it leaves the engine in a state nobody can vouch for, so it
// stops. Before it does, what happened goes into the crash log (projects/_logs/crash.log), because the
// terminal it was printed in may be gone by the time anyone looks. Ending with 1 is what tells the
// supervisor (scripts/run-engine.ts, `pnpm engine:forever`) to start it again.
process.on('uncaughtException', (err) => {
  console.error(`[engine] ${noteCrash('uncaughtException', err)}`);
  process.exit(EXIT.crashed);
});

// Which copy of Yapped this is: there can be more than one checkout on this computer, and only one has
// the real .env and the recordings. Never a key from the file.
for (const line of whereLines()) console.log(`[engine] ${line}`);

try {
  // (Loaded here and not at the top, so an engine that cannot even be loaded is said and written down
  // like any other start that failed.)
  const { startEngine } = await import('./server.js');
  const engine = await startEngine(defaultPort);
  console.log(`[engine] listening on http://127.0.0.1:${engine.port}`);
} catch (err) {
  // A port that is taken or is not a port is Joel's to change: it is said plainly and is not a crash.
  const failure = startFailure(err, defaultPort);
  const written = failure.crash && appendCrash(crashEntry('start', err));
  console.error(`[engine] ${failure.said}${written ? ` It is written down in ${crashLogFile()}.` : ''}`);
  process.exit(failure.exit);
}
