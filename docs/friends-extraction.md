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

## What is proven, and by which test

Each line says what it was checked against. "Fixtures/replays" means test data or copies of real
recordings, run offline; nothing here has been played by people on phones.

| Claim | Test | Evidence |
| --- | --- | --- |
| **Decks.** Every deck in `games/decks` passes the core. Its format's own checks apply where the core has the rules (7 ranking and 7 auction decks), and each of those deals for 2 and for 8 seats. The shared shape check applies where it does not (who-am-i, top-ten, guess-number, scale-battle). A new studio format fails the test until it is listed or moved in. | `core/test/decks.test.ts` | tested with fixtures (the repository's 24 decks) |
| **The deck format is versioned.** `DECK_SCHEMA = 1`, and a deck may say `schema`. A deck that leaves it out is version 1. A deck for a version the core does not know is refused (`schema`), and no game is dealt from it. | `core/test/decks.test.ts` | tested with fixtures |
| **Seats.** Both formats play to the end with every seat count from 2 to 8, and refuse 1 and 9. A seat can hold a person or a bot, with a host, an unseated host, or no host. Seat and participant ids say nothing about who sits there. Over 140 random games, no command breaks the rules' invariants: money adds up, no item sits on two boards, a draft never goes past its slots, and no board holds an item not yet named. Every refused command changes nothing. The rules' code names no creator, cohost, Gremlin, Joel or bot. | `core/test/properties.test.ts`, `core/test/boundary.test.ts` | tested with fixtures (70 random games a format, 4,700 to 5,600 commands, about 3,000 of them refused) |
| **Deterministic rules.** The same setup and the same commands at the same times give the same log, byte for byte. A log rebuilds the same state. A game rebuilt from its written-out log at a random point carries on exactly as the original, luck included (the hand-out coin). The same seed deals the same order, and different seeds deal different orders. The generator's numbers are pinned. | `core/test/properties.test.ts`, `core/test/replay.test.ts` | tested with fixtures |
| **Real sessions replay through the core.** 13 of Joel's recorded auctions and drafts and 5 blind rankings replay move for move, and one partial auction (37c146) as far as it goes. Every board and budget the studio published is checked on the way, not only the last. Each record, written back as game events, reads back as version 1 to the same state, with the moves the reader made up still marked as such (see "What these replays needed"). Two recordings do not replay, and the reason for each is pinned (see below). | `engine/test/core-replays.test.ts` (fixtures made by `engine/scripts/core-replays.ts` from a copy of `projects/`), `engine/test/ranking-core.test.ts`, `core/test/auction.test.ts` | tested with real recordings (offline) |
| **Private and public views are separate.** At every step of the 140 random games, no public view and no other seat's view can tell any of these apart from a different one: <br>• items not yet put up<br>• a secret goal before the end<br>• another seat's sealed bid, or whether it was a bid or a pass<br>• another seat's sealed rank<br>The test changes the hidden thing in the authority's state and finds those views unchanged. It also scans them for the hidden item's words. A planted leak of each kind is caught. | `core/test/properties.test.ts`, `core/test/projections.test.ts` | tested with fixtures (about 15,000 hidden things checked) |
| **The core's events carry what the edit needs.** A real session's editorial ledger is built from the core's versioned events and the public view alone, plus the spoken lines. It matches the ledger from the studio's snapshots entry for entry: <br>• the $20 mystery draft of 2026-11-27: 8 choices, 2 claims, and a planted claim the purchase then contradicts, found as the same reversal<br>• the 2026-11-19 ranking: 10 placements<br>• a time of its own for every reveal, sale and hand-out<br>**What this does not show: timing.** An old record has no times but its snapshots', so the reader makes each move at the snapshot that showed it, and the events' times equal the studio's by construction (the test checks that every event sits at a snapshot's time). The one time the core decides is a sale at a bid nobody else can pay, which the studio shows up to 4 s later. When a live core session would sell is not shown: the core's default window (`CLOSE_TIMES.afterMs`, 5 s) is not the studio's (`CLOSE_DEFAULTS.afterItsBidMs`, 8 s, with holds for the ears and the referee), and a test pins the difference. | `engine/test/core-evidence.test.ts` | the ledger's content: tested with real recordings (offline). Live timing: not tested; awaits a studio auction played on the core |
| **The import check stays clean.** The game API and its harness load nothing outside `core/src`, not even a Node built-in, in a process with an empty environment. | `core/test/import-check.test.ts`, `core/test/boundary.test.ts` | tested with fixtures |

### The recordings that replay, and the two that do not

`engine/scripts/core-replays.ts <copy of projects>` replays every recorded auction and ranking it finds
and prints one line each. Run on 2026-12-04 over a copy, it gave these results.

**Replay move for move: 13 auctions and drafts.**

- `2026-11-17-23-19-24-703ecf`
- `2026-11-18-22-16-51-b6e509`
- `2026-11-20-20-07-01-9b32f8`
- `2026-11-21-04-29-10-b52951`
- `2026-11-21-04-32-50-e01270`
- `2026-11-21-06-18-50-8d258f`
- `2026-11-21-06-24-47-76bd04`
- `2026-11-24-21-09-53-9463bd`
- `2026-11-25-03-13-11-41a022`
- `2026-11-25-03-20-26-d7678f`
- `2026-11-25-03-26-18-217a85`
- `2026-11-27-19-39-08-f9340e`
- `2026-11-27-19-46-20-6b90ef`

They include bunker drafts, mystery drafts with a secret goal and a $0 opening, and a Bond draft.

**Replay move for move: 5 rankings.**

- `2026-11-17-16-52-12-731f3d`
- `2026-11-17-23-15-30-ff9026`
- `2026-11-19-02-44-39-13dad1`
- `2026-11-19-03-30-29-b10a77`
- `2026-11-19-03-35-00-424877`

Short or partial auction sessions also replay as far as they go (the script prints them; one, `2026-11-17-15-44-25-37c146`, is a fixture because it needed the table, below). Partial ranking sessions do not: see "Do not replay".

**What these replays needed.**

- **A missed bid, in three of them** (703ecf, 9b32f8, 8d258f). The high bidder (the cohost) said a number over its own bid, after Joel had spoken. The studio's board takes that number as the answer to a bid of Joel's that the ears missed (`blind-auction.ts`, "A number above its own"). The reader puts that missed bid in a dollar under and counts it. The rules never let a seat outbid itself.
- **A give-up, in most of them.** Where the studio sold a lot before the rules' window ran out, the reader puts the losing seat down as letting it go (`pass`), so the rules sell when the studio did. Nothing in the record says the seat did: in the 2026-11-27 mystery draft all 6 sales are of this kind, one of them 15 ms short of the window, with Joel's only line in that span a thank-you.
- **Both kinds are marked.** Each made-up bid or pass is listed in the record's `inferred` (by `seq`, with its kind and why), and `gameEventEntries` writes the mark onto the game-event entry, so a log written back still says which moves were never seen. An edit or caption must not present a marked move as something Joel or Gremlin said or did. The sale a made-up pass brings about was seen and is not marked. Tested in `engine/test/core-replays.test.ts` (every fixture: one mark per counted missed bid and give-up, marks survive the write-back; and the 23.004 s pass in the mystery draft by name). Written back bare (`gameEventEntry` without the mark), the log cannot tell, so the reader's own writer should be used.
- **How each sale closed** is counted for every record:
  - the clock
  - the other seat giving up
  - nobody could pay more
  - the table closing early

  None of the 13 complete auctions needed the table. One partial session did: `2026-11-17-15-44-25-37c146` (16 snapshots, first afternoon of spoken bids) settled one lot that way (`settled.table = 1`). It is a fixture and pinned in `engine/test/core-replays.test.ts`.
- **The leftovers.** The order of leftovers handed out unseen, and the studio's coin between two level seats, were never recorded. The reader would try up to 24 orders and 16 seeds. Every recording replayed on the first.

**Do not replay.**

- **`2026-11-17-16-56-36-b5596f`** (bunker draft). At 21.9 s Joel said "I bid $1" over the cohost's $1. That is not a bid under any rules, and the cohost answered "I'll go two", over its own $1. The studio of that afternoon let it, and there is no room for a missed bid between $1 and $2. The rules refuse it. So has the studio since "Fix what the first two real games on spoken bids got wrong" (932a26a, the same day).
- **`2026-11-17-15-41-53-cae512`** (ranking). The session stopped on its fourth item of five. The fifth item was never named, so its place in the order is unknown and is not made up. The other short ranking sessions are refused for the same reason (`3772c9` named 1 of its 5 items).

**Not tried.** The auction recordings of 2026-11-14 and 2026-11-15 logged snapshots without a `format`, in an older shape. The reader does not take them, and they were not tried.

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
    An auction's snapshots are read the same way (`readAuctionRecord`), with the missed bids and the
    unrecorded hand-out order and coin handled as described above; 18 real games are pinned in
    `engine/test/core-replays.test.ts`.
  - A version this code does not know, a log cut short of its deal, or a board that does not follow from
    the moves is refused with the reason, never guessed at.
- A new event version means: write the reader for it beside the old one, keep a recorded fixture of the
  old one in the tests, and bump `EVENT_VERSION`. Old logs keep their `v` and keep being read.
- The core's seeded numbers are pinned (`core/test/replay.test.ts`): changing the generator would change
  every seeded deal already played, so it would need a new version too. The studio's own deals are made
  with Math.random as always and recorded as `source: 'shuffle'` with the order itself, so they replay
  from the record, not from a seed.
- Decks are versioned the same way: `DECK_SCHEMA` (now 1), a deck's optional `schema`, and a deck of
  an unknown version refused. A new deck format means a new check beside the old one, as for events.
- A change in what a command does is not a new event version when every event still means what it
  did. On 2026-12-04 the auction's end changed from handing every leftover out in one move to one
  leftover a move (`next`), so each has its own time, as the studio's reader names them. The events are
  the same types, and a log written the old way still replays to the same state.

## Migration order for the other formats

One at a time, each the same way the ranking went: the rules into `core/src/games/` with their own tests
and a replay of a real recording, then a table in the engine that the studio game makes every move
through, with its cues, timings and snapshot shapes left alone, and existing tests green without new
expectations.

1. **Blind ranking.** Done: rules, adapter, record, replay of a real game.
2. **Blind auction / draft.** The rules are in the core (open and sealed bids, budgets, the clock, the
   draft, a secret goal), replayed against 13 recorded auctions and drafts. The studio's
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

   Not done on 2026-12-04, after a look at whether it was cheap. It was not cheap enough to be worth
   it yet:
   - **The recordings cannot test the rules.** The 18 recorded Who Am I sessions hold question
     counts, the cohost's "learned" answers, guesses and scores, but not the questions as moves. A
     replay would re-add counters, and would prove little about the rules.
   - **There are two different games.** The race (11-15/16) and the turns (11-21) differ in rounds,
     whose go it is and when a round ends. Both would be needed.
   - **Judging is the game.** Whether a guess or an answer counts is the referee model's call, and it
     stays outside the core.
   - **The studio files are large.** `who-am-i.ts` and `who-am-i-turns.ts` are about 4,400 lines, and
     the studio may not change in this step.

   What the friends app needs from it is a new privacy shape. Your own card is hidden from you and
   shown to everyone else, so the public view is not "what anyone may see". That is the reason to do
   it next, with its own property test in `core/test/properties.test.ts`.

With each, the cohost's tool types for that game move behind the engine adapter, and the game's
snapshots stay version 0 readable.

## What is not finished

- Only blind ranking runs on the core in the studio. The auction runs on the core in tests and the
  harnesses, and old auction recordings are read through it (`readAuctionRecord`), but a live auction
  does not record game events yet.
- The editing ledger still reads the studio's snapshots. `engine/test/core-evidence.test.ts` shows the
  core's events would give the same ledger, but nothing in the edit reads them yet. When it does, it
  must skip or label the moves marked `inferred`, and it must not take a replayed record's times as the
  core's own timing (they are copied from the studio's board).
- A studio auction played on the core must hand the core the studio's close windows (8 s after a bid of
  the cohost's, holds for the ears and the referee); the core's default is 5 s, which would sell sooner
  than Joel is used to. Pinned in `engine/test/core-evidence.test.ts`.
- Who Am I, top ten, guess the number, scale battle and secret duel are not in the core: their decks
  pass the shared shape check only.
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
