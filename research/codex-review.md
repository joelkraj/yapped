# Review of Codex's game and editing work

Reviewed 2026-11-16 by Claude: everything Codex changed in `engine/src/game`, `engine/src/render`, `shared/src/index.ts`, `studio/src/live-session.ts` and their tests, both what is in commit 4740ef5 and what is still uncommitted.

## State

- It builds and all 157 tests pass.
- One Short was rebuilt and rendered with the new code and looked right: the word-by-word caption highlight works, and the cards, pictures and score still land where they should.
- No auction or ranking session exists to test the new game board on, so `gameBoardsFor` and the board drawing in `speaker.ts` are untested on real footage.

## One real problem: the new gate throws away most Shorts

`passesEditorialGate` in `moments.ts` now drops a cut unless the reviewer says `post: true`, the average mark is at least 6.5, and hook, payoff and clarity are each at least 6. Before, a cut was dropped only when the reviewer said not to post it and it averaged under 6.5.

Run on the two real sessions:

| Session | Proposed | Kept by the new gate | Kept before |
|---|---|---|---|
| 2026-11-15 (Thanos, 522 s) | 4 | 1 | 3 |
| 2026-11-16 (214 s) | 3 | 0 | not run |

That works against the plan. The creator wants several candidates per session and picks by tapping Post or Skip, and those taps are what teach the picker. A session that yields nothing teaches nothing. `research/clip-picking.md` also found that absolute scores drift between sessions and should rank, not gate.

Suggested change: keep every cut that has at least two lines, rank them, and carry the gate's answer as a flag on the Short ("below the bar") for the review feed to show. Drop a cut only when the reviewer returns no verdict at all.

## What the reviewer keeps saying

In both sessions the reviewer's complaint is the same: the cut "opens with no context" ("Am I able to fly?" with nothing before it). That is the picker choosing where to start, not something a gate can fix. The reviewer may already add a `setup` run from earlier in the session, but only when that run is under 8 sentences and ends before the cut. Worth checking why it is rarely used, and whether the opening title (the game's name and the stake) should count as the context.

## Smaller things

- `FINAL_HOLD` went from 0.35 s to 2.5 s. It is capped by the next word, so it did not lengthen the Short I rendered, but a Short that ends in silence now holds 2.5 s on its last frame. On a looping Short that is dead air; 0.6 to 0.8 s would still let the ending land.
- The sound names changed from one `sale` to `sale`, `lock`, `win` and `reveal`. Old recordings only have `sale`, and both `pickerGameBeats` and `buildEdit` handle that. Good.
- Reader lines are now their own speaker, `producer`. `engine/src/episode.ts` (full episodes) does not know this yet: it draws reader lines as the cohost's.
- When both players talk at once, their two captions are drawn on top of each other in the same place. This was already so before Codex's changes.

## Working in the same folder

Codex and Claude are editing the same checkout. One of Claude's commits (4740ef5) swept Codex's unfinished files in by mistake. A separate git worktree or branch for Codex would stop that.
