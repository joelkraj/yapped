// Loaded with --import after tsx: every module the process resolves from here on is written to the
// file named in GAME_CORE_LOADED, one URL a line (see import-check.test.ts).
import { register } from 'node:module';

register(new URL('./loaded-modules-hooks.mjs', import.meta.url), { data: { out: process.env.GAME_CORE_LOADED } });
