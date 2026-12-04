# Personal studio: design and working rules

This is the shared design behind the personal-studio build (the brief of 4 December 2026). Every track
builds against it. The status of the work is in `docs/STUDIO-STATUS.md`; this file says how the pieces
fit and who owns what.

## Rules every track keeps

- **Nothing leaves the machine.** No uploads, no public stream, no billing or plan change, no enabling
  autopilot. Tests inject fakes for every network call (`doFetch`, a fake websocket). The real
  Upload-Post, OBS, Restream and voice services are never called by a test.
- **Never read or print `.env`** or any credentials file. New keys are added to `.env.example` only.
- **Never write into the real recordings** under `C:/Users/Yeyian PC/yapped/projects`. Read them for
  fixtures if you must; copy what you need into a scratch folder and point `YAPPED_PROJECTS` there.
  Tests use temporary folders.
- **Never `rm`.** Move things aside. Stage your own files by name.
- **The familiar recording workflow keeps working** after every commit: choose a deck, Start, play,
  End, the recording is written and cut. New behaviour is opt-in (a preset, a show id, a URL
  parameter, an env switch) unless it fixes a reported fault.
- **Existing tests stay green.** A test that pins old behaviour you are deliberately changing is
  updated in the same commit, with the reason in the commit message. The suite has one known flaky
  test (the ears' "a pause reading its model was unsure of" timing test when the whole suite runs at
  once); re-run it alone before treating it as broken.
- **Who Gremlin is stays Joel's call.** Direction and participation change when and whether it speaks,
  never its personality, examples or limits in `personas/gremlin.json`.
- Commit messages read like the repository's: a plain sentence for a title, the why in the body, and
  end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Code comments explain why, in plain words, the way the existing code does.

## The contracts (already on `personal-studio`)

- `shared/src/production.ts`: policy (knowledge, reveal selection, performance, presets,
  participation), order provenance, the preproduction brief and its opportunities and deck checks,
  director cues, markers, the bounded producer actions and proposals, segments, rundowns, show state,
  the public program snapshot and its board, health and preflight.
- `shared/src/index.ts`:
  - New `LiveEvent`s: `direction`, `show`, `health`, `marker`; and `reader` now carries an optional `line` number.
  - New `LiveCommand`s: `direction-dismiss`, `direction-mute`, `direction-request`, `cohost-mute`, `participation`, `hold`, `mark`, `reader-played`, `talk-over`.
  - `AuctionState.closing`, and an optional `by` seat on the `place` and `undo` game actions.
- `engine/src/game/game.ts`:
  - `CueWhen` gains `revision`, `expiresAt` and `segmentId`.
  - `Judgement<T>`, which is yes, no, or unknown. Unknown is never a no.
  - `CloseWindow`.
  - The optional `Set.judgeBidOutcome` and `Set.thinkOutcome`.
  - The optional `Game.revision()`.
  - `GameOptions` gains `production`, `dice`, `now` and `close`.
- `engine/src/live/socket.ts`: each kept entry carries `seq`, and the connection has a `connectionId`
  (its live log's name). `<connectionId>#<seq>` names an exact event for ledgers, markers and edits.
- `engine/src/server.ts` hands any request its earlier routes did not take to `handleProduction`
  (`engine/src/production/routes.ts`), `handlePublishing` (`engine/src/publish/routes.ts`) and
  `handleShow` (`engine/src/show/routes.ts`), after the guard. Each track adds its routes in its own
  module.
- Studio:
  - `studio/src/production/bus.ts` carries every live event to the production components. It also gives them `liveCommand()` and the next session's extra URL parameters (`setProductionParam`), and `LiveHandle.command()` sends any command.
  - Stub components are mounted and wait to be filled in: `PrepPanel` (above Start), `DirectorStrip` and `LiveControls` (under Start), `ShowPanel` (above the boards) and `PhoneDirector` (phone top bar).
  - A `Publish` tab (`#publish`).

## A show

A show (a production session) is one capture plus a rundown plus any number of live connections:

- **Capture** is the creator's camera and mic, recorded continuously into one project folder as today. The
  project's session clock (camera start) is the show's timeline.
- **Rundown**: segments (challenge, conversation, chat, break), each with an optional deck and brief, a time
  budget, how the cohost takes part, and a program scene. Kept in `projects/_shows/<showId>/show.json`
  with a log of what actually happened.
- **Live connections**: one `/ws/live` socket per segment, opened with `show=<id>&segment=<id>` (and
  `brief=`/`preset=` for a challenge). A segment change closes the segment's socket at a legal boundary
  and opens the next one while the capture keeps running. The show does not depend on any one socket: a
  dropped connection is a new connection epoch in the same show. Each connection writes its own lane of
  cohost audio and events into the project, timed against the same session clock. The project is composed
  (one `cohost-voice.wav`, one sorted `events/session.jsonl`) when the capture finishes, from every sealed
  lane, and can be composed again (idempotent).
- **Ordinary sessions** (no `show` parameter) behave exactly as before: one connection, one lane,
  composed and cut when it ends.

The show's identity, rundown, current segment, participation and a compact story-so-far survive
connection changes. The story is a summary of the show so far. It is checked against sealed decks before it
is handed to the cohost.

## Who knows what

- The producer sees the whole prepared deck.
- Each performer gets a briefing within their knowledge level.
- The competitive blind presets never give the cohost a cue, direction, memory or summary that names an
  unrevealed item, a hidden category or an answer. Proposals carry the recipient's knowledge level and
  are checked when they are made and again just before they go out.
- What was actually briefed is written into the project (`production.json`) and the log, so the
  packaging can describe the experience truthfully.

## Bounded direction

The creative producer proposes and never executes. A proposal is stamped with:

- show
- segment
- revision
- source events
- recipient
- priority
- created time
- expiry
- phase
- knowledge level

The session validates it twice: on receipt, and again just before it acts.

The allowed actions are exactly those in `ProducerAction`. The producer cannot:

- change a score
- bypass the game's legal-move checks
- publish anything
- touch OBS beyond selecting a preconfigured scene
- run any command

A manual override bumps the show revision, and every queued action made at an older revision is dropped.

If the producer is slow or fails, the game and the recording carry on. The worst case is a missed
suggestion. No model work runs in the microphone path.

## Who owns what (wave 1)

| Track | Branch | Owns |
|---|---|---|
| Speech reliability (M1 5.1) | `ps/speech` | `shared/src/speech.ts`, `live/mic-voice.ts`, studio talk-over (`studio/src/talk-over.ts`, the talk-over parts of `live-session.ts`), the auction close window and referee handling in `game/blind-auction.ts`, `game/referee.ts`, `game/think.ts`, `game/player.ts`, the stray-subtitle path in `socket.ts`, the latency report |
| Durable recording and long sessions (M1 6, M5) | `ps/recording` | `live/recording.ts`, `live/open.ts` (the lease), `project.ts`, recovery, `live/disk.ts`, the session lifespan, the bounded arrays in `socket.ts`, heard-span accounting (`chain-voice.ts` spans, the played/interrupted parts of `live-session.ts`), the endurance harness |
| Publishing (M3) | `ps/publish` | `posting.ts`, `channels.ts`, `autopilot.ts`, `schedule.ts`, `plan.ts`, `today.ts`, `engine/src/publish/*`, `studio/src/Publish.tsx` and the publishing screens |
| Directed production (M2 4, 5.2, 5.3) | `ps/direct` | `engine/src/production/*`, participation, the director, mutes, markers and the ledger in `socket.ts`, `cohost/*` (show story, memory bounds, directed-segment hygiene), the named notes in the voice adapters, knowledge filtering in the games, deck checks in `game/decks.ts`, the studio components `PrepPanel`, `DirectorStrip`, `LiveControls` and `PhoneDirector` |
| Program, OBS and shows (M2 projection, M4) | `ps/show` | `engine/src/show/*` (program projection, the program listener, OBS control, shows and rundowns, health), the program tap in `socket.ts`, chat approval and budget, the program page (a second Vite entry), `ShowPanel`, the segment flow in `Live.tsx` |
| Portable game core (M2 13, M7) | `ps/core` | a new workspace package `core/` (`@yapped/game-core`), `game/deal.ts`, the blind-ranking adapter, `docs/friends-extraction.md` |

Where two tracks must touch one file (`socket.ts`, `live-session.ts`, `blind-auction.ts`, `chain-voice.ts`,
`Live.tsx`, `server.ts`), keep the edit small and local. Put the logic in your own module and call it from
one place. Do not reformat or move code you do not need to change. The branches are merged in turn and
conflicts resolved by hand.

## Evidence labels

Every claim of done carries one of these labels:

- **implemented**
- **tested with fixtures/replays**
- **tested with actual providers/devices**
- **awaiting Joel's performance review**

A mocked connector is never "connected". A synthetic conversation is never "entertaining".

## Fixtures

Recorded sessions to copy from (read-only, never written):

- `projects/2026-11-27-19-46-20-6b90ef`: the latest $20 mystery draft, Gemini, with builds, edits and an episode.
- `projects/2026-11-27-19-39-08-f9340e`: the same format on chain-sonnet.
- `projects/2026-11-19-03-35-00-424877`: a blind ranking, small.
- `projects/2026-11-21-01-07-14-0130bf`: Who Am I.
- `projects/2026-11-25-03-00-54-02fc58` with `_live-logs/2026-11-25T03-00-54-805Z.jsonl`: an interrupted session with a zeroed mic header and no cohost track.

The live logs are in `projects/_live-logs/`, and `projects/_render-fixture` is a synthetic project.
