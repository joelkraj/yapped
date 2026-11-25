import { defaultPort, projectsDir } from './config.js';
import { startEngine } from './server.js';

// One failed call that nothing was waiting on must not end a show: by default Node stops the whole
// engine for it, and the studio is left "saving" to nobody. It is written down and the engine carries on.
process.on('unhandledRejection', (reason) => {
  console.error('[engine] something failed with nothing waiting on it (the engine carries on):', reason);
});

const engine = await startEngine(defaultPort);
console.log(`[engine] listening on http://127.0.0.1:${engine.port}`);
console.log(`[engine] projects folder: ${projectsDir}`);
