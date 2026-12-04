import type { OutboxItem, StopState } from '@yapped/shared';
import { cancelOne, type DispatchDeps } from './dispatch.js';
import type { Outbox } from './outbox.js';

/**
 * Stopping, kept as two separate things.
 *
 * A local pause keeps this computer from sending anything new. It cannot stop what Upload-Post already
 * holds: a post handed over with a time is posted by Upload-Post's own timer, whatever this computer does.
 * Those are only stopped by cancelling each one there, and only Upload-Post's answer says whether that
 * worked. So the pause never claims everything is stopped while Upload-Post still holds work, or while a
 * request whose answer was lost may have reached it.
 */

/** Held by Upload-Post: a local pause does not stop these. */
export const heldRemotely = (i: OutboxItem) => i.state === 'remotely-scheduled' || i.state === 'processing' || i.state === 'cancel-requested' || (i.state === 'blocked' && !!i.hold?.remoteJobId);

/** What a cancel can still reach: a schedule Upload-Post holds, not a job it is already posting. */
export const cancellable = (i: OutboxItem) => i.state === 'remotely-scheduled' || (i.state === 'blocked' && !!i.hold?.remoteJobId);

export async function stopState(outbox: Outbox): Promise<StopState> {
  const [{ items }, control] = await Promise.all([outbox.list(), outbox.control()]);
  const local = items.filter((i) => i.state === 'ready' || i.state === 'draft').length;
  const sending = items.filter((i) => i.state === 'submitting').length;
  const remote = items.filter(heldRemotely).length;
  const unknown = items.filter((i) => i.state === 'outcome-unknown').length + sending;
  const canCancel = items.filter(cancellable).length;
  const paused = control.paused;
  const notBefore = control.notBefore && Date.parse(control.notBefore) > outbox.now() ? control.notBefore : undefined;
  const everythingStopped = paused && remote === 0 && unknown === 0;
  const parts: string[] = [];
  // The label never says sending is on while a refused key or a requested wait keeps anything from going.
  if (paused) parts.push(local ? `Paused here: ${local} waiting on this computer will not be sent.` : 'Paused here: nothing new is sent.');
  else if (control.authBlocked) parts.push(`Not sending: Upload-Post refused the API key${local ? `, so ${local} waiting here stay here` : ''} until the key is fixed.`);
  else if (notBefore) parts.push(`Waiting: Upload-Post asked for a pause until ${notBefore}${local ? `; ${local} waiting here go after that` : ''}.`);
  else parts.push(local ? `Sending: ${local} waiting here go out as they come due.` : 'Sending is on.');
  if (remote) parts.push(`${remote} already with Upload-Post still go out at their times${paused ? ' — the pause does not stop them; cancel them there to stop them' : ''}.`);
  if (unknown) parts.push(`${unknown} sent with no answer yet: they may already be with Upload-Post.`);
  if (everythingStopped) parts.push('Nothing is with Upload-Post, so nothing will go out.');
  return {
    paused,
    label: parts.join(' '),
    local,
    remote,
    unknown,
    cancellable: canCancel,
    ...(control.authBlocked ? { authBlocked: { at: control.authBlocked.at, detail: control.authBlocked.detail } } : {}),
    ...(notBefore ? { notBefore } : {}),
    everythingStopped,
  };
}

/** Pause or resume this computer's sending. Touches nothing Upload-Post holds. */
export async function setDispatch(outbox: Outbox, paused: boolean): Promise<StopState> {
  await outbox.setPaused(paused);
  return stopState(outbox);
}

export interface CancelReport {
  id: string;
  key: string;
  profileId: string;
  platform: string;
  /** The state Upload-Post's answer left it in: cancelled only when Upload-Post said so. */
  state: OutboxItem['state'];
  ok: boolean;
  detail: string;
}

/**
 * Ask Upload-Post to drop the schedules it holds, one by one, optionally for one profile only. Each answer
 * is reported on its own: a cancel that raced the post going out reports that it went out, and one that
 * got no answer stays visibly unconfirmed. Separate from the pause, and never done by it.
 */
export async function cancelRemote(outbox: Outbox, deps: DispatchDeps, only: { profileId?: string; ids?: string[] } = {}): Promise<CancelReport[]> {
  const { items } = await outbox.list();
  const targets = items.filter(
    (i) => cancellable(i) && (!only.profileId || i.plan.profileId === only.profileId) && (!only.ids || only.ids.includes(i.plan.id)),
  );
  const out: CancelReport[] = [];
  for (const item of targets) {
    const after = (await cancelOne(outbox, item.plan.id, deps).catch(() => undefined)) ?? (await outbox.get(item.plan.id)) ?? item;
    const ok = after.state === 'cancelled';
    const detail = ok
      ? 'Upload-Post cancelled it.'
      : after.state === 'published'
        ? 'Too late: it already went out.'
        : after.state === 'cancel-requested'
          ? 'Asked; Upload-Post has not confirmed it. It is checked again.'
          : after.state === 'remotely-scheduled'
            ? 'Upload-Post would not cancel it, so it still goes out at its time.'
            : `It is now ${after.state}.`;
    out.push({ id: item.plan.id, key: item.plan.key, profileId: item.plan.profileId, platform: item.plan.platform, state: after.state, ok, detail });
  }
  return out;
}
