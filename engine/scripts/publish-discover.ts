/**
 * Which accounts can the Upload-Post key reach? A safe first look, before anything is ever posted.
 *
 *   npx tsx scripts/publish-discover.ts            # look only: writes nothing, here or at Upload-Post
 *   npx tsx scripts/publish-discover.ts --record   # look, then store what was seen, as the Publish tab does
 *   npx tsx scripts/publish-discover.ts --json     # the whole report as JSON, for keeping beside evidence
 *
 * It runs the same discovery the engine's /api/publishing/discover route runs, which sends exactly one
 * request: a GET of Upload-Post's profile list. Nothing is posted, scheduled, cancelled or changed at
 * Upload-Post, with or without --record.
 *
 * Without --record nothing is written here either. Opening the publishing records normally carries the
 * old posts file over and brings the channels in, and both of those write, so the look is made on a
 * throwaway copy of the records in the system's temp folder instead. With --record it opens the real
 * records and stores what it saw, exactly as the route does: that is what makes a destination
 * "connected", and a different account behind a destination holds the work approved for the old one.
 * A recorded run is also kept as the publish keeper's account check (see src/publish/keeper.ts).
 *
 * The key is read the way the engine reads it (UPLOAD_POST_API_KEY, from the environment or .env). It is
 * never printed. Without one the script refuses to run rather than report every account as missing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DiscoveryReport } from '@yapped/shared';
import { env } from '../src/env.js';
import { discover } from '../src/publish/discovery.js';
import { noteAccountCheck } from '../src/publish/keeper.js';
import { migrateLegacyPosts } from '../src/publish/legacy.js';
import { defaultTimezone } from '../src/publish/profiles.js';
import { bringInChannels, legacyPostsFile, openPublishing, publishing, publishingDir, type Publishing } from '../src/publish/service.js';

type Fetch = typeof fetch;

export interface DiscoverDeps {
  doFetch: Fetch;
  apiKey: string | undefined;
  log: (line: string) => void;
  /** Where the throwaway copy for a look-only run goes. */
  tempRoot?: string;
}

/** A copy of the publishing records to look through, so a look-only run leaves the real ones untouched. */
async function lookOnlyCopy(tempRoot: string): Promise<{ pub: Publishing; root: string }> {
  const root = fs.mkdtempSync(path.join(tempRoot, 'yapped-discover-'));
  const from = publishingDir();
  // Another process's lock file is not copied: in the copy nobody else holds it, and it would only make
  // this run wait for a lock that can never be let go.
  if (fs.existsSync(from)) fs.cpSync(from, root, { recursive: true, filter: (src) => path.basename(src) !== '.lock' });
  const pub = openPublishing(root);
  await migrateLegacyPosts(pub.outbox, legacyPostsFile(), { timezone: defaultTimezone(env('YAPPED_TIMEZONE')) });
  await bringInChannels(pub);
  return { pub, root };
}

const STATE: Record<string, string> = { connected: 'connected', 'reauth-required': 'connected, needs signing in again', disconnected: 'disconnected' };

/** The report in words: what Upload-Post has, then each destination here, then what is not set up. */
export function describe(report: DiscoveryReport): string[] {
  const out: string[] = [];
  out.push(`Upload-Post profiles the key reaches: ${report.uploadPostProfiles.length || 'none'}`);
  for (const profile of report.uploadPostProfiles) {
    const accounts = report.accounts.filter((a) => a.uploadPostProfile === profile);
    out.push(`  ${profile}${report.unclaimed.includes(profile) ? '  (no destination here uses it)' : ''}`);
    if (!accounts.length) out.push('    no platform accounts connected');
    for (const a of accounts) out.push(`    ${a.platform}: ${a.handle ? `@${a.handle}` : (a.displayName ?? 'unnamed')}, ${STATE[a.state] ?? a.state}`);
  }

  const byProfile = new Map<string, DiscoveryReport['destinations']>();
  for (const d of report.destinations) byProfile.set(d.profileId, [...(byProfile.get(d.profileId) ?? []), d]);
  out.push('', `Destinations here: ${report.destinations.length || 'none'}`);
  for (const [profileId, list] of [...byProfile].sort(([a], [b]) => a.localeCompare(b))) {
    out.push(`  ${profileId}`);
    for (const d of list) {
      const shift = d.change === 'none' ? '' : report.recorded ? `  [${d.change}]` : `  [would be: ${d.change}]`;
      out.push(`    ${d.platform}: ${d.before} -> ${d.after}${shift}. ${d.detail}`);
      if (d.held.length) out.push(`      held for a person: ${d.held.join(', ')}`);
    }
  }

  const unconfigured = report.destinations.filter((d) => !d.uploadPostProfile);
  const missing = report.destinations.filter((d) => d.uploadPostProfile && d.change === 'not-found');
  const signIn = report.destinations.filter((d) => d.after === 'reauth-required' || d.after === 'disconnected');
  out.push('', 'Not set up:');
  if (!unconfigured.length && !missing.length && !signIn.length && !report.unclaimed.length) out.push('  nothing: every destination has an account behind it');
  for (const d of unconfigured) out.push(`  ${d.id}: no Upload-Post profile is named for it (posting.profile in its channel file; UPLOAD_POST_PROFILE for main)`);
  for (const d of missing) out.push(`  ${d.id}: ${d.detail}`);
  for (const d of signIn.filter((d) => d.change !== 'not-found')) out.push(`  ${d.id}: ${STATE[d.after]} at Upload-Post`);
  for (const p of report.unclaimed) out.push(`  ${p}: an Upload-Post profile no show here posts to`);
  return out;
}

/** Run it; the exit code is the answer: 0 looked, 1 Upload-Post could not be read, 2 not set up to look. */
export async function main(argv: string[], deps: DiscoverDeps): Promise<number> {
  const unknown = argv.filter((a) => !['--record', '--json'].includes(a));
  if (unknown.length) {
    deps.log(`Unknown argument: ${unknown.join(' ')}. Use --record to store what is seen, --json for the whole report.`);
    return 2;
  }
  const record = argv.includes('--record');
  if (!deps.apiKey) {
    deps.log('Refusing to look: no Upload-Post API key is set up (UPLOAD_POST_API_KEY in .env). Nothing was sent.');
    return 2;
  }

  let pub: Publishing;
  let copy: string | undefined;
  if (record) pub = await publishing();
  else ({ pub, root: copy } = await lookOnlyCopy(deps.tempRoot ?? os.tmpdir()));

  const report = await discover({ profiles: pub.profiles, outbox: pub.outbox, apiKey: deps.apiKey, doFetch: deps.doFetch }, { record });
  // A recorded check is also the publish keeper's say-so (projects/_publishing/keeper.json): a pass lets it
  // send approved posts by itself, a failure stops it until the next pass.
  if (record) noteAccountCheck(report, 'account-check', publishingDir());
  if (argv.includes('--json')) {
    deps.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }
  if (!report.ok) {
    deps.log(`Could not read the accounts: ${report.error}`);
    return 1;
  }
  for (const line of describe(report)) deps.log(line);
  deps.log('');
  deps.log(
    record
      ? `Recorded in ${publishingDir()}. Destinations shown as connected can now be posted to.`
      : `Looked only: nothing was stored (the look used a throwaway copy at ${copy}). Run with --record to store it.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2), { doFetch: (...args) => fetch(...args), apiKey: env('UPLOAD_POST_API_KEY'), log: (line) => console.log(line) })
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
