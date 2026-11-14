import { defaultPort, projectsDir } from './config.js';
import { startEngine } from './server.js';

const engine = await startEngine(defaultPort);
console.log(`[engine] listening on http://127.0.0.1:${engine.port}`);
console.log(`[engine] projects folder: ${projectsDir}`);
