# Makeshift Project: the game system, producer, personalities, and edit

Research completed 2026-11-16. This supersedes the old Yapped comparison in `makeshift-graphics.md`, which predates item pictures, the den, body motion, audio signals, and persistent post-production boards.

## Evidence and limits

- Twelve public Shorts were frame-audited from downloaded footage, with captions and hard-cut timings.
- The latest 100 Shorts published October 26–November 16, 2026 were title-classified into recurring format families. Twenty fact/list/non-game videos were excluded from game-family comparisons and are reported separately below.
- Public views are a current snapshot, not age-normalized velocity. Topics and upload ages differ, so the performance table is directional rather than causal.
- Competitor retention curves, image provenance, formal crew credits, and the exact music/SFX library are not public. The voice introducing items is called the **caller** below; the footage establishes the game-master function, not whether this is a third producer or one of the hosts speaking off-screen.
- The design proposals are original Yapped inferences. They are separated from observed Makeshift behavior.

## What is winning now

| Family | Latest-100 sample | Median current views | Average current views |
|---|---:|---:|---:|
| $20 auction build | 19 | 1.80M | 1.97M |
| Defend/attack | 5 | 933K | 1.11M |
| Choice/elimination | 4 | 849K | 846K |
| Pick a Case | 3 | 724K | 670K |
| Fixed-budget draft | 5 | 459K | 630K |
| Quiz/recall | 5 | 477K | 665K |
| Compare/debate | 13 | 365K | 683K |
| Target total | 5 | 360K | 437K |
| Blind ranking | 9 | 349K | 453K |
| Top 10 | 11 | 269K | 268K |
| Keep/drop build | 1 | 1.97M | 1.97M |
| Fact/list/non-game | 20 | 320K | 378K |

The keep/drop figure is one video, so it is not enough for a format-level conclusion. Roughly same-age examples, published October 20–26, point in the same direction:

- [Build a Car](https://www.youtube.com/shorts/oLpUUmHjfuM): 5.28M current views.
- [Build a Taco](https://www.youtube.com/shorts/qnThtVwOUpQ): 4.00M.
- [Pokémon Defend/Attack](https://www.youtube.com/shorts/y-nxzqIZ6vM): 3.04M.
- [Get Close to 100 Years](https://www.youtube.com/shorts/Ca462_Kk8oI): 2.96M.
- [Pick a Case: Halloween](https://www.youtube.com/shorts/IQz1Ny_TunU): 725K.
- [Top Cat Names](https://www.youtube.com/shorts/tj5O1AbNszA): 245K.
- [Marvel Rated Higher](https://www.youtube.com/shorts/TU5hfADbQcY): 133K.
- [Blind Rank Pet Peeves](https://www.youtube.com/shorts/1JWKxyIx7AM): 129K.

The sensible Yapped flagship is therefore auction/build. It already has the strongest live engine in this repo and is Makeshift's clearest current performer.

## Build a Taco: observed caller cue and state map

| Approx. time | Caller action | Board result |
|---|---|---|
| 0:00 | Introduces chicken | $5; Zach falls $20 → $15 at about 0:05.4. |
| 0:11.3 | Introduces jalapeños | $1 → $3 → $4; Brian falls $20 → $16 at about 0:17.3. |
| 0:18.1 | Introduces steak | $1 → $6 → $7 → $8 → $9; Brian falls $16 → $7 at about 0:26.4. |
| 0:29 | Introduces cheddar | $2 → $3 → $4; the longest argument; Zach falls $15 → $11 at about 0:49.5. |
| 0:50 | Offers a shell change | $2 → $4; Zach falls $11 → $7 at about 0:54.1. |
| 0:56.8 | Introduces lettuce | $1; Brian falls $7 → $6 at about 0:58.8. |
| 0:59.3 | Introduces salsa | $1 → $3; Zach falls $7 → $4 at about 1:03. |
| 1:07.6 | Assigns Brian sour cream | Forced last state; Brian falls $6 → $0 at about 1:09. |

The graphic invariant is stronger than any individual cut:

1. A reveal changes the center item card.
2. A bid changes only the green number on that card.
3. A sale clears the card, deducts the winner's balance, and changes that player's build art on the same beat.
4. Pending bids never alter cash or ownership.
5. Both builds remain visible throughout.

The last six or seven seconds simply hold the final incremental state under reactions. There is no dedicated reveal, winner, receipt, scoring model, or viewer vote. `Build a Car` uses the same state machine for paint, body, and effect changes, which demonstrates that the grammar—not the taco theme—is the reusable asset.

## The editing grammar

Observed across the twelve-video sample:

- Many non-auction formats use a bold white/yellow hook for roughly the first two seconds; Taco and the keep/drop sandwich begin directly on the game board.
- The game board is the viewer's memory and stays in fixed coordinates while centered singles cut beneath it.
- Continuous dialogue is generally not captioned. Text mainly carries prompts and game state: cash, slots, answers, choices, scores.
- Cuts are hard. There are almost no transitions, two-shots, or elaborate camera moves.
- Visible change comes primarily from board-state updates rather than elaborate camera movement.
- The final state is usually just the last gameplay frame, not a separate payoff sequence.

Approximate hard-cut averages:

| Mode | Average shot length |
|---|---:|
| Keep/Cut | 1.25 s |
| Taco auction | 1.43 s |
| Quiz | 1.46 s |
| Defend/Attack | 1.58 s |
| Top 10 and Car | 1.61 s |
| Higher/Lower | 1.72 s |
| Blind ranking | 1.89 s |
| Pick a Case | 2.42 s |
| Fixed-budget draft | 2.58 s |

These are threshold-based scene-detection estimates; graphic changes may slightly affect the cut count. The hosts' long friendship is a production advantage. In a creator interview they describe batch filming, fast-moving edits without dead air, complementary creative/business tendencies, and Top 10 plus Blind Ranking as staple formats: [Makeshift Project interview](https://thebrolletts.beehiiv.com/podcast/s/the_brolletts_with_colt_greg/meet_the_basement_podcasters_going_viral_with_adam_sandler_and_matt_damon_w_makeshift_project).

## Recurring game-family audit in the latest-100 sample

| Family | What the board remembers | Gap Yapped can beat |
|---|---|---|
| Auction build | Two incremental builds, live bid, cash | No lot count, bid leader label, receipts, winner, or real finale. |
| Keep/drop build | One growing build and a trash can | Capacity arrives late; no progress or summary. |
| Fixed-budget draft | Price ladder, cash, current selected row | Previous roster disappears; no matchup or final team. |
| Blind ranking | Fixed 1–5 rail and current card | No final treatment, swap token, or regret recap. |
| Keep/Cut | Green/red rails with four slots each | No evaluation after completion. |
| Defend/Attack | Blue/red rails with five slots each | No power comparison or battle payoff. |
| Top 10 | Two-column blank list filled by correct guesses | Wrong guesses, time, lives, and score are invisible. |
| Pick a Case | Six-case grid reset for each category | Switch token is verbal; accumulated loadout is not persistent. |
| Target total | Picks, then a recap grid with exact values | No projected-total meter or live distance from target. |
| Higher/Lower | Two cards; values replace titles on reveal | No commitment marker, running score, streak, or difficulty ramp. |
| Rapid quiz | Question number and answer text | The three-strike rule and punishment payoff are not tracked. |
| Compare/debate | Options plus spoken result | Directional from one frame-audited comparison plus title classification: commitment and score are often missing. |

These reduce to six reusable primitives rather than twelve bespoke games:

1. Resource draft/auction.
2. Ordered slot commitment.
3. Fixed-capacity bucket assignment.
4. Hidden-choice grid.
5. Guess/reveal board.
6. Numeric target and recap.

Yapped should build primitives with reusable state, editor templates, and deck validators; themes should be data.

## Independent benchmark lessons

Makeshift is not the only useful reference:

- [Game Changer: Sam Says](https://www.youtube.com/watch?v=vT-zZsjwZKk) uses a visible score plus a host who is rule engine, referee, and comic antagonist. Rules escalate, stack, and call back.
- [GMM: International Deep-Fried Foods Taste Test](https://www.youtube.com/watch?v=ZBnWL5f_N2I) uses a stable taste → reason → commit → reveal → measure → score ritual, with distinct crew jobs and earned catch-up tools.
- [Jubilee: Odd Man Out](https://www.youtube.com/watch?v=z5TGgJF7LIo) lets viewers solve the same mystery, deepens evidence in explicit phases, and makes elimination irreversible.
- [Cut: Lineup](https://www.youtube.com/watch?v=KWSDwS4S6Ss) keeps the set visually quiet, asks for a reason before commitment, and lets the consequence plus reaction carry the scene.

The producer should have one primary role per format: playful referee, neutral adjudicator, invisible timekeeper, or interviewer/catalyst. A producer who narrates, jokes, changes rules, judges, and explains graphics at once muddies authority.

## Yapped's superior state cycle

Every format should expose the same semantic spine:

`REVEAL → DELIBERATE → LOCK → RESOLVE → UPDATE → ESCALATE → FINAL`

At every gameplay frame, a muted viewer should be able to answer:

- What is being decided?
- What has each player committed?
- What resource remains?
- How far from the end are we?
- What changed on the last beat?

The editor should consume semantic events, not guess from dialogue or overloaded sound names:

- `item_reveal`
- `bid`
- `lock`
- `sale`
- `round_win`
- `round_reveal`
- `final_reveal`

The producer's spoken vocabulary remains sparse:

- `REVEAL [item]`
- `LOCK?`
- `SOLD [player, amount]`
- `STATE CHECK`
- `TWIST`
- `FINAL`
- `VOTE`

The producer owns truth, timing, and fairness. The players own opinions, strategy, and conflict.

## Personality system

Makeshift's friendship cannot be cloned with more jokes. Yapped's own repeatable trio should be:

- the creator as optimizer/strategist;
- the cohost as high-roller, chaos agent, or contrarian according to its actual persona;
- the producer as dry, consistent referee.

Good producer prompts expose decisions instead of writing banter: “What are you saving for?”, “Are you locking that?”, “You know this leaves you with $2, right?” The cohost should carry a private objective, loss behavior, and grudges across games; the editor should derive poses and reaction holds from the selected persona rather than hardcoding Gremlin into every channel.

A convenience sample of 20 recent comments on the Taco Short concentrated on who won, questionable bid strategy, ingredient taste, and allegiance to one host. The strongest call to action is therefore a concrete judgment (“Who won, and which bid threw it?”), not a generic subscription line.

## Post-production spec

- Fixed board coordinates survive every camera cut.
- Reveal, bid, lock, violation, sale, and final each have a distinct semantic sound/motion family.
- A lock combines state change, motion, and sound on the same frame.
- Dialogue captions are selective and accessible; board text does not duplicate speech.
- Word highlighting follows measured word timing.
- Rapid decisions may cut around 1.2–1.6 seconds; consequential reactions get two to three seconds.
- Final comparison holds at least 2.5 seconds when the source footage allows it.
- End on a precise judgment prompt and a visual state that can loop into the hook.
- Keep essential state away from the right-side and bottom Shorts controls.

Generated build art needs stricter continuity than a stack of unrelated item cards:

1. Pre-author every reachable state or composite transparent layers deterministically.
2. Lock angle, lens, lighting, crop, scale, and background.
3. Keep price, balance, and labels as editable overlays rather than baking them into images.
4. Fail preflight when a required layer/state is missing or visually inconsistent.
5. Treat “AI-generated” as unverified for Makeshift; the finished video does not prove its asset pipeline.

## Recommended pilot

A 65–80 second `Build a X`:

- 0:00–0:01.5 — consequence tease without the answer.
- 0:01.5–0:03 — $20, six lots, disclosed mystery final, audience judges.
- 0:03–0:48 — six reveal/bid/sale/update loops.
- 0:48–0:58 — one announced strategic twist or final lot.
- 0:58–1:08 — side-by-side final build plus itemized receipts.
- 1:08–1:15 — player verdict, specific viewer vote, loop into the opening image.

Quality gates:

- Five cold viewers can explain the win condition after three seconds.
- The full game is understandable muted.
- No balance, slot, owner, or build mismatch survives any cut.
- The final states are inspectable, not flashed.
- Comments debate strategy, winner, and personality rather than rules.

## Implementation status on 2026-11-16

Completed in the first pass:

- auction, blind-ranking, and duel state now become persistent post-production boards;
- auction cash, bid owner, item, receipts, progress, and final vote update from deterministic events;
- the reader is a third `PRODUCER` speaker in the picker and captions, while the camera holds on a player reaction;
- producer-only reveals now participate in cut construction, so keeping the cue cannot silently remove its audio;
- live and post distinguish auction `sale`, ranking `lock`, no-winner `reveal`, and round `win` events and sounds;
- reveal pops come from game events for auction/ranking rather than every later name mention;
- captions carry word timings for active-word highlighting;
- pose selection reads the chosen persona instead of assuming every cohost is Gremlin;
- render integration covers the board, item images, producer caption, avatar, semantic sounds, and final comparison.
- publishing now fails closed when the reviewer vetoes a cut, returns no valid verdict, scores it below 6.5 overall, or gives its hook, payoff, or clarity less than 6.
- board geometry stays fixed as receipts accumulate, and legal six-to-ten-slot rankings use a compact second row rather than silently losing slots.

Added since, on 2026-11-18 (details in `research/live-conversation.md`):

- Who Am I is played two ways, a turn at a time with a tally of questions (the default) or with a card on each head, chosen per session and written into the session's record so the Shorts from each can be compared;
- Guess the Top 10, with its own board on both screens and in the cut video;
- every game now takes the cohost's mood in from its last game and hands it on (`character()`), not only the auction and the ranking.

Next build order:

1. A dedicated build-composition asset model (base canvas, named layers/slots, continuity preflight).
2. A real final-reveal/receipt phase guaranteed by the game state rather than dependent on clip selection.
3. Deck QA for polarity, visual distinction, reveal contrast, balance, recognizability, and argument density.
4. Three low-explanation primitives: Top List, Pick a Case, and Higher/Lower. Top List is built (2026-11-18) as Guess the Top 10 (`engine/src/game/top-ten.ts`, deck `games/decks/top10-starter.json`); Pick a Case and Higher/Lower are not started.
5. One declared strategic token and one disclosed twist per flagship mode, validated in cold-viewer tests.
