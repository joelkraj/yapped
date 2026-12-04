// Lets go of the studio's lease (projects/_leases/studio.json) when it is stuck: an engine that died
// left it held and the checks cannot tell that nothing is recording, so cuts, renders and transcription
// keep waiting. It shows who holds it and what is still being written, and lets go only if nothing is
// (or with --force). Nothing else lets go of the studio on a timer; this is the creator's way out.
// Usage: pnpm --filter @yapped/engine release-studio [--force]
import { readStudioLease, releaseStudioByCreator } from '../src/live/open.js';

const force = process.argv.includes('--force');
const lease = await readStudioLease();
if (lease) {
  const holders = lease.holders.map((holder) => `${holder.kind} ${holder.sessionId}`).join(', ') || 'none';
  console.log(`lease: ${lease.owner.kind} ${lease.owner.sessionId} (pid ${lease.owner.pid}), renewed ${lease.renewedAt}, holders ${holders}${lease.releasedAt ? `, released ${lease.releasedAt} by ${lease.releasedBy ?? 'its holder'}` : ''}`);
}
const result = await releaseStudioByCreator({ force });
for (const busy of result.stillActive) console.log(`still active: ${busy}`);
console.log(result.said);
process.exitCode = result.released || !lease || lease.releasedAt ? 0 : 1;
