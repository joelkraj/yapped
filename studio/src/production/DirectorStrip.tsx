import { useEffect, useState } from 'react';
import { liveCommand } from './bus';
import { cueSecondsLeft, useLiveProduction } from './prep';

/**
 * During recording: the one private cue from the producer, with Dismiss and Mute direction. Never
 * spoken and never on the program. Quiet when there is no cue: a line of small buttons, nothing more.
 */
export function DirectorStrip(props: { live: boolean }) {
  const { cue, show } = useLiveProduction(props.live);
  const [now, setNow] = useState(Date.now());
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!cue) return;
    setMore(false);
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [cue]);
  // (Only under a production does the engine say where the show stands: no producer, no strip.)
  if (!props.live || !show) return null;
  const muted = show.directionMuted;
  const left = cue ? cueSecondsLeft(cue, now) : 0;
  return (
    <div className={cue && left > 0 ? 'director on' : 'director'}>
      {cue && left > 0 ? (
        <>
          <strong className="director-cue" onClick={() => setMore((m) => !m)}>
            {cue.text}
          </strong>
          <span className="muted">{left}s</span>
          {more && cue.context && <span className="muted director-more">{cue.context}</span>}
          <button type="button" className="chip" onClick={() => liveCommand({ type: 'direction-dismiss', id: cue.id })}>
            Dismiss
          </button>
        </>
      ) : (
        <span className="muted">{muted ? 'Direction muted' : 'No cue'}</span>
      )}
      <span className="director-right">
        {!muted && (
          <button type="button" className="chip" onClick={() => liveCommand({ type: 'direction-request' })}>
            Suggest something
          </button>
        )}
        <button type="button" className={muted ? 'chip on' : 'chip'} onClick={() => liveCommand({ type: 'direction-mute', on: !muted })}>
          {muted ? 'Unmute direction' : 'Mute direction'}
        </button>
      </span>
    </div>
  );
}
