# Moving the games to the friends app

The friends app is a separate product: short challenges between friends, people or bots in the seats,
moves made by tapping, and games that work with no AI at all. It is not being built here. What is built
here is the line it will be cut along, so that when it is started the games go with it and nothing of
Joel's studio does. This document is where that line runs today and what is still on the wrong side of it.

The evidence is not the folder name. It is `core/harness/import-check.ts`, which imports the game API by
its package name and plays a ranking and a sealed auction between two phones, and
`core/test/import-check.test.ts`, which runs it in a fresh process with an empty environment (no keys, no
`YAPPED_*`, a home with no `.env`) and lists every module that process loads: the harness and the
package's own `src/` files, and nothing else, not even a Node built-in.

    pnpm --filter @yapped/game-core import-check     # or: cd core && npx tsx harness/import-check.ts
    pnpm --filter @yapped/game-core harness          # two simulated people play a whole game of each

## The package boundary

`core/` is the workspace package `@yapped/game-core`. Its entry is `core/src/index.ts`.

What it holds:

| File | What it is |
| --- | --- |
| `src/seats.ts` | Neutral participant ids and seats, each game's player limits, who may act for a seat, refusals with a code and a plain reason. |
| `src/deck.ts` | Deck checks shared by every game (ids, names, duplicates). |
| `src/rng.ts`, `src/deal.ts` | Luck from a seed (pinned numbers: recorded games replay from them), the shuffle, the asked-for order and the must-have items. |
| `src/rules.ts` | The shape every game's rules take: create from a setup, decide a command into events, apply an event, three views. |
| `src/session.ts` | `startGame`, `resumeGame`, `replay`: a running game that takes commands and keeps its events, time from an injected clock. |
| `src/events.ts` | The event envelope (`v`, `seq`, `at`), one JSON line an event, and a reader that refuses what it cannot read instead of guessing. |
| `src/games/blind-ranking.ts` | Blind ranking for 2 to 8 seats, the studio's place, undo and next, and an optional sealed mode where every rank opens at once. |
| `src/games/auction.ts` | The auction: open or sealed bids by participant and amount, budgets, a close decided by the clock with a bounded hold for a bid being checked, the draft's keep-or-give, the hand-out at the end, a secret goal. |

Dependencies: none. `core/package.json` has no `dependencies`, only the TypeScript tooling to build and
test it, and its source is compiled with no Node or browser types (`core/test/boundary.test.ts` checks
both, and that no rule reads `Date.now`, `Math.random`, the environment, a timer or the network). So it
runs the same in a phone app, a server or a browser.

Who depends on it: the engine (`"@yapped/game-core": "workspace:*"` in `engine/package.json`), through
four files only:

- `engine/src/game/deal.ts`: the studio's dealing, the core's steps with a plain `dice` (Math.random by
  default) so every existing deal draws at the same points as before.
- `engine/src/game/ranking-table.ts`: the studio's blind ranking played on the core's rules.
- `engine/src/game/game-record.ts`: the core's events kept in a recording, and read back.
- `engine/src/game/blind-ranking.ts`: the voice of the game, which makes every move through the table.

The studio (`studio/`) and `shared/` do not import it. Nothing in the core imports the engine, the studio
or `shared/`: the core has its own deck and item types, and the adapter maps the studio's onto them.

## One command, however the move was made

A rank said out loud (`spokenRank`), a tap on the studio's buttons (`onAction`), and the cohost's own
`place_item` call (`onCohostMove`) all become the same command, `{ type: 'place', seat, rank }`; a
take-back is `{ type: 'undo', seat }` and the reader's next item `{ type: 'next' }`. The rules decide
whether it counts and give the reason when it does not, and the studio announces that reason. In the
auction, a bid is `{ type: 'bid', by, amount }` whoever or whatever made it. The rules never know whether
a participant spoke, tapped or was a model.

In the studio the producer moves for both seats as the table, so `by` is not set. The seats keep the
names the studio has always used, `creator` and `cohost`, each its own participant. A friends app gives
each phone its participant id and lets the rules check that a phone only moves its own seat.

## What moves to the friends repository

- The whole of `core/`: source, tests, the two harnesses and the fixtures (two of Joel's recorded games,
  turned into moves; they hold item names and moves, no voice, audio or personal data).
- The decks, as data. The core's checks already pass every ranking and auction deck in this repository
  (`core/test/*.test.ts`), so the friends app can start from the same packs.
- The idea of the three views. The public view is what a room's shared screen shows, a seat view is what
  one phone shows, and the privileged view is for the server and a replay. Items not yet named, sealed
  ranks and bids, and a secret goal never reach the first two (`core/test/projections.test.ts`).

What the friends app has to build for itself, none of which is here: rooms, invitations, accounts,
hosting, transport between phones (LiveKit or otherwise), billing, store apps, and its own screens.

## What stays personal

These stay in this repository and do not move, because they are Joel's production and not the games:

- Gremlin: its memory, feelings, wants, chemistry, personas and voice (`engine/src/cohost/*`,
  `personas/*`). A bot seat in the friends app is a participant that sends commands; how it decides is
  that app's business.
- Provider tools and prompts: the cohost's tool calls (`place_item`, `bid`, ...), the referee, the
  thinker, the argument writer, and every model, speech and voice provider.
- Speech: the ears, transcription, the reader's lines, turn-taking and the spoken-number readers
  (`spoken.ts`, `player.ts`).
- The creator cues, the producer's pacing and every line the cohost is told.
- OBS, Restream, recording, the cut, the renderers (`render/*`), the edit, Upload-Post and publishing.
- Profile analytics and Joel's interface defaults.

`engine/src/game/blind-ranking.ts` is the line drawn through one game: the cue prose, the timings, the
cohost's sealed rank and the snapshot shapes stay in it; whether a move is legal and what it does to the
boards is the core's.

## Old recordings and ids keep working, through explicit versions

Nothing already recorded is rewritten, and nothing is renamed: project folders, session ids, live-log
names, deck ids and the studio's `creator` and `cohost` stay as they are.

- Every recording still holds the game's snapshots, `{ type: 'game', ...logEntry() }`, in exactly the
  shape the renderers parse (`render/autoedit.ts`, `moments.ts`, `whole-game.ts`). A game on the core
  also keeps the rules' events beside them, one `{ type: 'game-event', format, event }` entry each, with
  the deal first. Readers that do not know that type skip it.
- Each event carries `v` (the event format, now 1) and `seq` (its place in the game's log). A reader
  says which version of a record it read (`engine/src/game/game-record.ts`):
  - version 1: the game-event entries, replayed by the core alone;
  - version 0: snapshots only, which is every recording made before 2026-12-04 and every format not yet
    on the core. A blind ranking's snapshots are read back into the same events by playing their moves
    through the rules. The 2026-11-19 basketball ranking is pinned in `engine/test/ranking-core.test.ts`
    both ways: read as version 0, and its moves played today read as version 1, to the same boards.
  - A version this code does not know, a log cut short of its deal, or a board that does not follow from
    the moves is refused with the reason, never guessed at.
- A new event version means: write the reader for it beside the old one, keep a recorded fixture of the
  old one in the tests, and bump `EVENT_VERSION`. Old logs keep their `v` and keep being read.
- The core's seeded numbers are pinned (`core/test/replay.test.ts`): changing the generator would change
  every seeded deal already played, so it would need a new version too. The studio's own deals are made
  with Math.random as always and recorded as `source: 'shuffle'` with the order itself, so they replay
  from the record, not from a seed.

## Migration order for the other formats

One at a time, each the same way the ranking went: the rules into `core/src/games/` with their own tests
and a replay of a real recording, then a table in the engine that the studio game makes every move
through, with its cues, timings and snapshot shapes left alone, and existing tests green without new
expectations.

1. **Blind ranking.** Done: rules, adapter, record, replay of a real game.
2. **Blind auction / draft.** The rules are in the core (open and sealed bids, budgets, the clock, the
   draft, a secret goal), replayed against the 2026-11-27 $20 mystery draft. The studio's
   `blind-auction.ts` uses only the core's dealing so far; its bids, closes and hand-outs are still its
   own. Next: an auction table like `ranking-table.ts`, with the referee's hold for a spoken bid mapped
   onto the core's bounded hold. It is the biggest game file (about 5,800 lines), so this is the most
   careful step.
3. **Top ten.** Small, one shared list, little hidden state: a quick second migration of a different shape.
4. **Secret duel.** Hidden information per seat: exercises the seat views hardest after the auction.
5. **Who am I, and its turn-based version.** Most of the game is talk judged by a referee model. The
   core gets the turns, the guesses and the secret per seat; the judging stays a participant-side
   decision that arrives as a command (`guess`, `answer`), so the game still works with no model, a
   person judging by tapping yes or no.

With each, the cohost's tool types for that game move behind the engine adapter, and the game's
snapshots stay version 0 readable.

## What is not finished

- Only blind ranking runs on the core in the studio. The auction runs on the core in tests and the
  harnesses, not yet in a recording.
- The studio deals with Math.random, not a seed, so its games replay from their recorded order and
  moves, not by re-dealing from a seed. `GameOptions.dice` and `GameOptions.now` can be handed in (tests
  do), but nothing in the studio hands them in yet.
- The cohost's sealed rank in the studio is the studio's, not the core's sealed mode (that is for a
  friends room where every seat commits blind).
- `player.ts` still keeps its module-level helpers; per-game dice reach the places that draw luck in a
  ranking (`givingGround`, the asker, the openers), and the rest was left where it was so the random
  draws stay in the same places.
- No game on the core has been played on Joel's own set yet: the record path is tested with replays and
  fixtures, not in a live session.
- Nothing about rooms, transport, accounts or a hosted product exists, on purpose.
