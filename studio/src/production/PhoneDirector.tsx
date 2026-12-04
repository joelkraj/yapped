import { liveCommand } from './bus';
import { cueSecondsLeft, useLiveProduction } from './prep';

/**
 * The phone's version of the director strip and the most urgent controls: the cue, Mark, and mute the
 * cohost. A phone is held at arm's length mid-take, so these are the three things worth a tap there.
 */
export function PhoneDirector(props: { live: boolean }) {
  const { cue, show } = useLiveProduction(props.live);
  if (!props.live) return null;
  const showing = cue && cueSecondsLeft(cue, Date.now()) > 0 ? cue : null;
  const cohostMuted = show?.cohostMuted ?? false;
  return (
    <div className="phone-director">
      {showing && (
        <button type="button" className="phone-cue" onClick={() => liveCommand({ type: 'direction-dismiss', id: showing.id })} aria-label="Dismiss the cue">
          {showing.text}
        </button>
      )}
      <span className="phone-director-buttons">
        <button type="button" className="pill" onClick={() => liveCommand({ type: 'mark', kind: 'mark', atEpochMs: Date.now() })}>
          Mark
        </button>
        <button type="button" className={cohostMuted ? 'pill bad' : 'pill'} onClick={() => liveCommand({ type: 'cohost-mute', on: !cohostMuted })}>
          {cohostMuted ? 'Unmute' : 'Mute'}
        </button>
      </span>
    </div>
  );
}
