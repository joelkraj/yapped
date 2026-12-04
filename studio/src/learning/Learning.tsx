import { useEffect, useState } from 'react';
import { engineFetch } from '../engine';
import {
  cellText,
  inspectionLines,
  nice,
  publishedText,
  rateText,
  sampleNote,
  STATE_SHORT,
  timeText,
  uncertaintyText,
  windowCellText,
  WINDOW_WORD,
  type CellState,
  type GroupOutcome,
  type LearningSnapshot,
  type ReviewFlag,
  type TimeUse,
} from './view';

/**
 * Learning: what the published Shorts and Joel's own review say, as the five questions of the brief.
 *
 * Opening it reads; it never writes, posts or fetches a provider (GET /api/learning/snapshot). A number
 * is shown only when the platform measured it: everything else says unavailable and why. Joel's taste is
 * kept apart from the platforms' numbers, and a proposal always carries its reason and how unsure it is.
 */

const FLAG_WORD: Record<ReviewFlag, string> = { clarity: 'Unclear', ending: 'Weak ending', pace: 'Pace', other: 'Other reasons', 'no-reason': 'No reason given' };

function Groups({ title, groups }: { title: string; groups: GroupOutcome[] }) {
  if (!groups.length) return null;
  return (
    <>
      <h3>{title}</h3>
      {groups.map((g) => (
        <details key={g.value} className="entry" style={{ marginBottom: 8 }}>
          <summary>
            {g.value} <span className="muted">· {sampleNote(g)}</span>
          </summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Number</th>
                  <th>At</th>
                  <th>{g.enough ? 'Result' : 'Result (not compared)'}</th>
                </tr>
              </thead>
              <tbody>
                {g.cells.map((c) => (
                  <tr key={`${c.platform}-${c.metric}-${c.window}`}>
                    <td>{nice(c.platform)}</td>
                    <td title={c.meaning}>{c.metric}</td>
                    <td>{WINDOW_WORD[c.window]}</td>
                    <td className={c.median === null ? 'muted' : ''}>{cellText(c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
    </>
  );
}

function Time({ label, t }: { label: string; t: TimeUse }) {
  return (
    <li>
      <strong>
        {label}: {timeText(t)}
      </strong>{' '}
      <span className="muted">{t.why}</span>
    </li>
  );
}

export function Learning() {
  const [snap, setSnap] = useState<LearningSnapshot | null>(null);
  const [problem, setProblem] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    void engineFetch('/api/learning/snapshot')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as LearningSnapshot & { error?: string };
        if (!res.ok || !body.answers) throw new Error(body.error || `The engine said ${res.status}.`);
        setSnap(body);
        setProblem('');
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  }, [reload]);

  if (!snap) return <div className="lab">{problem ? <p className="notice">{problem}</p> : <p className="muted">Loading…</p>}</div>;
  const { formats, review, experiments, clips, time } = snap.answers;

  return (
    <div className="lab learning">
      {problem && <p className="notice">{problem}</p>}
      <div className="row" style={{ marginTop: 0 }}>
        <span className="muted">As of {new Date(snap.at).toLocaleString()}. Read only: nothing here posts or asks a platform anything.</span>
        <button className="pill" onClick={() => setReload((n) => n + 1)}>
          Read again
        </button>
      </div>
      {snap.unreadable.length > 0 && <p className="notice">Could not read: {snap.unreadable.join(', ')}. Those records are left out, not taken as empty.</p>}

      <section className="panel">
        <h2>1. Which formats and premises earn a response, per profile?</h2>
        <p className="muted">Each platform counts in its own way, so nothing is added across platforms. A number is shown only when it was measured; a measured zero is a real zero.</p>
        {!formats.length && <p className="muted">No profile has published anything yet.</p>}
        {formats.map((p) => (
          <div key={p.profileId} className="entry" style={{ marginTop: 12 }}>
            <header>
              <span className="who">{p.name ?? p.profileId}</span>{' '}
              <span className="muted">
                · {p.published} published, {p.trains} usable for learning
                {Object.keys(p.excludedReasons).length > 0 &&
                  `; left out: ${Object.entries(p.excludedReasons)
                    .map(([why, n]) => `${n} ${why}`)
                    .join(', ')}`}
              </span>
            </header>
            {p.note && <p className="muted">{p.note}</p>}
            {p.longVideos > 0 && <p className="muted">{p.longVideos} long video{p.longVideos === 1 ? '' : 's'} (episodes or show segments) left out: they are not compared with Shorts.</p>}
            <Groups title="By format" groups={p.byFormat} />
            <Groups title="By premise" groups={p.byPremise} />
          </div>
        ))}
      </section>

      <section className="panel">
        <h2>2. Which cuts lose clarity or end weakly, by Joel's review?</h2>
        <p className="muted">{review.source}</p>
        <p>
          {review.posted} posted, {review.rejected} rejected. {review.duplicates > 0 && `${review.duplicates} Skips only removed a repeat and say nothing about the cut. `}
          {review.skipsWithoutVerdict > 0 && `${review.skipsWithoutVerdict} Skips have no recorded reason.`}
        </p>
        <ul className="saved">
          {(Object.keys(FLAG_WORD) as ReviewFlag[]).map((flag) => (
            <li key={flag}>
              <details>
                <summary>
                  {FLAG_WORD[flag]}: {review.flagged[flag]?.length ?? 0}
                </summary>
                <ul>
                  {(review.flagged[flag] ?? []).map((c, i) => (
                    <li key={`${c.title}-${i}`}>
                      <strong>{c.title}</strong> <span className="muted">({c.channel})</span> {c.why || <em className="muted">no reason written</em>}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>3. Which opening, length or presentation change to try next?</h2>
        {!experiments.proposals.length && <p className="muted">Nothing to propose yet. One post is never a strategy.</p>}
        {experiments.proposals.map((e, i) => (
          <div key={i} className="entry" style={{ marginBottom: 8 }}>
            <strong>
              Try ({e.change}): {e.try}
            </strong>
            <p>{e.why}</p>
            <p className="muted">{uncertaintyText(e)}</p>
            {e.caveats.length > 0 && (
              <ul>
                {e.caveats.map((c) => (
                  <li key={c} className="muted">
                    {c}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {experiments.notProposed.length > 0 && (
          <details>
            <summary>Looked at and not proposed ({experiments.notProposed.length})</summary>
            <ul>
              {experiments.notProposed.map((n, i) => (
                <li key={i}>
                  <strong>{n.change}</strong> <span className="muted">{n.why}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="panel">
        <h2>4. Usable and accepted clips per recording hour</h2>
        <p className="muted">Usable means the editor finished rendering it, not that anyone watched it. Accepted means Joel approved it himself (tests and autopilot left out).</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Show</th>
                <th>Sessions</th>
                <th>Hours</th>
                <th>Usable</th>
                <th>Below the picker's bar</th>
                <th>Accepted</th>
                <th>Usable rate</th>
                <th>Accepted rate</th>
              </tr>
            </thead>
            <tbody>
              {clips.map((c) => (
                <tr key={c.channel}>
                  <td>{c.channel}</td>
                  <td>
                    {c.sessions}
                    {c.sessionsWithoutLength > 0 && <span className="muted"> ({c.sessionsWithoutLength} with no known length)</span>}
                  </td>
                  <td>{c.recordedHours}</td>
                  <td>{c.usable}</td>
                  <td>{c.belowBar}</td>
                  <td>{c.accepted}</td>
                  <td>{rateText(c.usablePerHour)}</td>
                  <td>{rateText(c.acceptedPerHour)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!clips.length && <p className="muted">No session has been cut into Shorts yet.</p>}
      </section>

      <section className="panel">
        <h2>5. How much of Joel's time goes on preparation, review and correction?</h2>
        <ul className="saved">
          <Time label="Preparation" t={time.preparation} />
          <Time label="Review" t={time.review} />
          <Time label="Correction" t={time.correction} />
        </ul>
        {time.review.sittings > 0 && (
          <p className="muted">
            {time.review.sittings} review sitting{time.review.sittings === 1 ? '' : 's'}, {time.review.unmeasuredSittings} of them a single decision with no length.
          </p>
        )}
      </section>

      <section className="panel">
        <details>
          <summary>Every publication ({snap.publications.length})</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Post</th>
                  <th>Profile</th>
                  <th>Platform</th>
                  <th>Published</th>
                  <th>Format · preset</th>
                  {(['24h', '72h', '7d'] as const).map((w) => (
                    <th key={w}>{WINDOW_WORD[w]}</th>
                  ))}
                  <th>Learns from it?</th>
                </tr>
              </thead>
              <tbody>
                {snap.publications.map((p) => (
                  <tr key={p.intentId}>
                    <td title={p.key}>{p.packaging.title}</td>
                    <td>{p.profileName ?? p.profileId}</td>
                    <td>{nice(p.platform)}</td>
                    <td>{publishedText(p)}</td>
                    <td>
                      {p.format.value ?? 'unknown'} · {p.production.preset ?? 'ordinary session'}
                    </td>
                    {(['24h', '72h', '7d'] as const).map((w) => {
                      const cells = p.windows.filter((c) => c.window === w);
                      return (
                        <td key={w} className={cells.some((c) => c.state === 'measured') ? '' : 'muted'}>
                          {cells.length ? cells.map((c) => `${c.metric} ${windowCellText(c)}`).join('; ') : 'unavailable: nothing to read'}
                        </td>
                      );
                    })}
                    <td>{p.trains ? 'yes' : `no: ${p.excluded.join(', ')}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        {snap.untrained.length > 0 && (
          <details>
            <summary>Published but never learned from ({snap.untrained.length})</summary>
            <ul>
              {snap.untrained.map((u) => (
                <li key={u.intentId}>
                  {u.key} on {nice(u.platform)}: <span className="muted">{u.reasons.join(' ')}</span>
                  {u.inspection && (
                    <ul>
                      {inspectionLines(u.inspection).map((line) => (
                        <li key={line} className="muted">
                          {line}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        <details>
          <summary>What each label means</summary>
          <ul>
            {(Object.keys(snap.states) as CellState[]).map((s) => (
              <li key={s}>
                <strong>{STATE_SHORT[s]}</strong> <span className="muted">{snap.states[s]}</span>
              </li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}
