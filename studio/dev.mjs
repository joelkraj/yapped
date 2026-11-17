// Run the studio two ways at once while developing: the dev server for this computer's browser, and a
// build that is redone on every change. The phone loads the built copy through the engine, so without
// the second one the phone falls behind every time the studio changes.
import { spawn } from 'node:child_process';

const run = (args) => spawn('npx', ['vite', ...args], { stdio: 'inherit', shell: true });
const children = [run([]), run(['build', '--watch'])];
const stop = () => {
  for (const child of children) child.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', (code) => code && process.exit(code));
