import { producerHints, type Hints } from '../today/day';
import type { ShownChallenge } from './prepared-view';

/**
 * The producer's hints for one game: the hook for the first two seconds, the item to bring the heat on, the
 * payoff, what Gremlin will needle Joel about, one true callback and the likely clips. Today shows them on
 * each game's card; Live keeps them up beside the game while it records, where Joel needs them.
 */
export function HintsBlock({ hints, skip = [] }: { hints: Hints; /** Rows already shown elsewhere on the card. */ skip?: string[] }) {
  const rows: [string, string | undefined][] = [
    ['Your play', hints.joelPlay],
    ["Gremlin's play", hints.gremlinPlay],
    ['Hook, first two seconds', hints.hook],
    ['Keep them watching', hints.retention],
    ['Comment bait', hints.comments],
    ['Sub ask', hints.subs],
    ['Your lane', hints.lane],
    ['Rematch', hints.rematch],
    ['Bring the heat on', hints.heat],
    ['Payoff to land', hints.payoff],
    ['Gremlin will needle you about', hints.needle],
    ['True callback', hints.callback],
  ];
  const shown = rows.filter(([label, text]) => text && !skip.includes(label));
  if (!shown.length && !hints.clips.length) return null;
  return (
    <div className="day-hints">
      <dl>
        {shown.map(([label, text]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {hints.clips.length > 0 && (
        <>
          <p className="day-hints-label">Likely clips</p>
          <ul>
            {hints.clips.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** The hints of the game being played, kept up while it records: nothing when it has none Joel may see. */
export function ProducerCard({ challenge }: { challenge: ShownChallenge | null }) {
  if (!challenge) return null;
  const hints = producerHints(challenge);
  if (!hints.open) return null;
  return (
    <section className="panel producer-card">
      <h3>Producer's notes · {challenge.title}</h3>
      <HintsBlock hints={hints} />
    </section>
  );
}
