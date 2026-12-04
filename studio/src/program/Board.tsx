import type { PublicBoard } from '@yapped/shared';

type Slot = PublicBoard['sides'][number]['items'][number];

/** One thing on a side: its picture, its name and its price or rank. An open rank is drawn empty. */
function Item({ slot, media }: { slot: Slot; media: (path: string) => string }) {
  return (
    <li className={slot.name ? 'p-slot' : 'p-slot open'}>
      {slot.picture ? <img src={media(slot.picture)} alt="" /> : <span className="p-slot-blank" />}
      <span className="p-slot-name">{slot.name}</span>
      {slot.meta && <em>{slot.meta}</em>}
    </li>
  );
}

/** The thing on the block or being placed: big, with its picture. */
export function Current({ board, media }: { board: PublicBoard | null; media: (path: string) => string }) {
  const current = board?.current;
  return (
    <section className="p-current">
      {board?.progress && <div className="p-progress">{board.progress}</div>}
      {current ? (
        <>
          {current.picture ? <img src={media(current.picture)} alt="" /> : <div className="p-current-blank" />}
          <h2>{current.name}</h2>
        </>
      ) : (
        <h2 className="p-current-title">{board?.title ?? ''}</h2>
      )}
      {board?.note && <p className="p-note">{board.note}</p>}
    </section>
  );
}

/**
 * The public board: each player's side with what they have, and the score. Only what the engine's
 * projection put in it exists here (see engine/src/show/program.ts): nothing is hidden by the page.
 */
export function Board({ board, media, final }: { board: PublicBoard; media: (path: string) => string; final?: boolean }) {
  return (
    <section className={final ? 'p-board final' : 'p-board'}>
      {final && <h2 className="p-board-title">{board.title}</h2>}
      <div className="p-sides">
        {board.sides.map((side, i) => (
          <div className="p-side" key={i}>
            <header>
              <strong>{side.name}</strong>
              {side.stat && <span>{side.stat}</span>}
            </header>
            <ol>
              {side.items.map((slot, j) => (
                <Item key={j} slot={slot} media={media} />
              ))}
            </ol>
          </div>
        ))}
      </div>
      {final && board.note && <p className="p-note">{board.note}</p>}
    </section>
  );
}
