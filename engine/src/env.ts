import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { repoRoot } from './config.js';

// Keys can live in the system environment or in a .env file at the repo root.
// The file has the last word on every key it lists: a filled-in value replaces
// the system one, and a blank value switches the system one off. That way a
// stale system-wide key cannot shadow or outrank the project's keys.
const envFile = path.join(repoRoot, '.env');
if (fs.existsSync(envFile)) {
  for (const [name, value] of Object.entries(parseEnv(fs.readFileSync(envFile, 'utf8')))) {
    if (value?.trim()) process.env[name] = value.trim();
    else delete process.env[name];
  }
}

export const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;
