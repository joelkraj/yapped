// Keys can live in the system environment or in a .env file at the repo root.
// The file has the last word on every key it lists: a filled-in value replaces
// the system one, and a blank value switches the system one off. That way a
// stale system-wide key cannot shadow or outrank the project's keys.
// The file is read in dotenv.ts (which says what is different for the folder
// and the ports); importing it here means a key is never asked for before then.
import './dotenv.js';

export const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;
