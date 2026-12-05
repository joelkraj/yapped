# The private performance cues, replayed on Joel's sessions

What this is: the director's private cues (the short lines on Joel's monitor during a produced recording)
replayed against the session logs of his real recordings, to see when each cue would have gone up, for how
long, how it sat against his speech, and whether it was likely useful or a distraction. The rules were then
tuned and the same replay run again.

Status labels used below: **implemented**, **tested with fixtures/replays**, **tested with real recordings
(offline)**, **awaiting Joel's performance review**. Nothing here was tried live; no model, voice or
other paid service was called.

## Method

- **Sessions.** Every game session among the 236 live logs in `projects/_live-logs/` (14 to 27 Nov) that had
  at least 20 lines and a deck that could be found (from the project folder with the same timestamp, or the
  log's session entry). There were 37 sessions and 177.5 minutes of game. All were read from a scratch copy,
  never from `projects/`.
- **Replay.** `engine/scripts/cue-eval.ts` feeds each log's entries, in order and at their own times, to
  the real `createDirection` and director under mock timers. It does this with the plain brief of each
  preset: Blind challenge, Produced challenge and Planned entertainment. It also does it with the brief the
  showrunner prepares for a directed challenge on that deck (`prepared-directed`). The game board at each
  moment is rebuilt from the log's `game` entries.
- **Joel's speech.** The log has `you-start`/`you-stop` and the ears' timings. Joel's speech ended at
  `t - (quiet + behind)/1000`, and its length is about `(audio - quiet)/1000`. These give his speaking
  spans to within a few hundred ms. The live mic signal (`micQuietFor`) is simulated from the same spans.
  **This matters for reading the results:** "over Joel" is graded on those same spans, so with the mic
  stand-in on, a cue held for 0.7 s of mic quiet can never go up inside a graded span. The mic rows below
  are therefore 0 over Joel *by construction*, not by measurement. The rows replayed with the log signals
  alone (`--no-mic`) are the measured ones.
- **Measures for each cue:**
  - when it went up, relative to its trigger;
  - whether Joel was speaking at that moment;
  - how long it stayed up;
  - its word count;
  - the gap since the previous cue;
  - whether the board moved within 3 s of it going up.
- **Verdict (a proxy, not Joel's judgement).** A cue counts as a *likely distraction* if any of these
  holds:
  - it went up while Joel was speaking;
  - it went up more than 6 s after its trigger;
  - the board moved on within 3 s;
  - it was outside 3 to 7 words.

  Every other cue counts as *likely useful*.
- Rerun: `cd engine && YAPPED_PROJECTS=<copy> npx tsx scripts/cue-eval.ts --json out.json` (add `--no-mic`
  for the log signals alone). The test
  `engine/test/production-cue-pacing.test.ts` replays a trimmed real session
  (`test/fixtures/2026-11-27T19-46-20-live-speech.jsonl`) and holds the rules below.

## Results (tested with real recordings, offline)

All rows cover the same 37 sessions and 177.5 minutes.

**Measured: the log signals alone** (`--no-mic`, current rules, rerun 5 Dec). This is what the studio's
own log signals achieve without the mic. They do not keep cues off Joel's speech: they arrive after he
has started.

| Preset | Shown | Per min | Over Joel | Lag median / max (s) | Likely useful / distraction | Min gap (s) |
|---|---|---|---|---|---|---|
| Blind challenge | 26 | 0.15 | 5 | 0 / 3.4 | 21 / 5 | (one per game) |
| Produced challenge | 54 | 0.30 | 8 | 0.5 / 3.9 | 45 / 9 | 45 |
| Planned entertainment | 54 | 0.30 | 8 | 0.5 / 3.9 | 45 / 9 | 43 |
| Prepared, directed | 60 | 0.34 | 6 | 0 / 3.9 | 53 / 7 | 45 |

So against the "before" rows below, the log-signal rules alone did **not** reduce cues over Joel (8 → 8
produced; blind went 2 → 5, all of them the single finish cue landing as he spoke). Every one of these went
up 0 to 3.1 s after its trigger, while he was already talking (14% to 91% of the cue's time up overlapped
his speech).

**Conditional: with the mic signal, assuming it matches the log's speech spans.** The "after" rows below.
"Over Joel" there is 0 by construction (see Method); what these rows do measure is the cost of waiting for
a breath: cues dropped because their moment passed, the lag, and how long cues stay up. Whether the live
`micQuietFor` actually behaves like these spans has **not** been checked on a device.

| Preset | Version | Shown | Per min | Over Joel (after: by construction) | Lag median / max (s) | Up median (s) | Words | Likely useful / distraction | Min gap (s) |
|---|---|---|---|---|---|---|---|---|---|
| Blind challenge | before | 37 | 0.21 | 2 | 0 / 0 | 8 | 4–6 | 34 / 3 | 153 |
| Blind challenge | after | 23 | 0.13 | **0** | 0 / 5.9 | 7.9 | 4 | **23 / 0** | (one per game) |
| Produced challenge | before | 55 | 0.31 | 8 | 0 / 1.7 | 12 | 3–5 | 46 / 9 | 45 |
| Produced challenge | after | 50 | 0.28 | **0** | 0.5 / 5.9 | 11.8 | 3–5 | **49 / 1** | 45 |
| Planned entertainment | before | 56 | 0.32 | 8 | 0 / 6.3 | 15 | 3–5 | 46 / 10 | 31 |
| Planned entertainment | after | 50 | 0.28 | **0** | 0.5 / 5.9 | 14.6 | 3–5 | **49 / 1** | 43 |
| Prepared, directed | after | 57 | 0.32 | 0 | 0 / 5.9 | 11.9 | 3–6 | 56 / 1 | 45 |

Cues that were held back and then dropped, after the change:

- **Blind:**
  - 3 because their moment passed before Joel paused;
  - 1 for knowledge: the word "clean" in "Land the ending cleanly" matched the item "A clean shirt". This is
    over-cautious, but the right side to err on.
- **Produced and planned:** 6 because their moment passed, and 1 because the board moved on.
- **Prepared:** 9 because their moment passed, and 1 because the board moved on.

The one likely distraction left in each produced row is the same cue: "Ask what he is thinking", in the
14 Nov 17:08 session. The board moved on 2.5 s after it went up, because Joel was quick.

What Joel would have seen, after the change, per preset over the 37 sessions:

- **Blind:** only "Land the ending cleanly" (23).
- **Produced:**
  - "Compare the final lineups" 17
  - "Ask what he is thinking" 10
  - "Who needed fewer questions?" 6
  - "Sell why you paid that" 6
  - "Compare his earlier claim" 4
  - "Make him defend that purchase" 4
  - one each of three others
- **Prepared directed:** the same, plus its single stake cue "Ask his take before you bid" (9), which is
  only shown on the item it is about.

## What was wrong, and the changes (implemented, tested with fixtures/replays and real recordings offline)

1. **Cues went up over Joel (8 of 55).** The director paced cues only against each other and Gremlin.
   First fix: `direction.ts` holds a cue while Joel is talking, judged from the log signals:
   - a `you-start` still open (for up to 15 s);
   - an `ears-hearing` within 1.2 s;
   - a sound within 0.7 s.

   That alone left 8 over Joel (measured, `--no-mic`), because the log signals arrive after he starts.
   Second fix: the live socket also passes the mic's own quiet time (`creatorQuietFor`, a one-line hook in
   `engine/src/live/socket.ts`). A cue waits for 0.7 s of quiet. In the replay that gives 0 over Joel, but
   only because the mic is simulated from the spans it is graded on: the live result depends on the real
   mic signal, which is **awaiting a check on a device**.
2. **Waiting made some cues late (up to 11.7 s after their trigger, round 2).** A cue that cannot find a
   breath within 6 s (`CUE_FRESH_MS`) is now dropped ("its moment passed"), not shown late. This gives a
   maximum lag of 5.9 s. A cue Joel asks for still goes up at once.
3. **Cues vanished too fast when they went up late.** A shown cue now stays up at least 6 s (or its own
   expiry, if shorter). The median time up is 8 to 15 s.
4. **A nag in blind mode.** "Move on when you are ready" (11 shown) told Joel to hurry, which breaks the
   rule that pacing is the edit's job. It is gone from the plain brief's pacing. Only the finish cue "Land
   the ending cleanly" is left.
5. **A prepared brief crowded the board.** Early prepared briefs carried two stake cues ("Ask where he
   stands first" was 18 of 51 and pushed the finish cue from 18 down to 3). Now there is one stake cue,
   tied to its item ("Ask his take before you bid", "... before you rank"). The cohost text was removed
   from item beats.

Unchanged:

- frequency: a minimum gap of about 45 s, from the existing `minIntervalMs`;
- brevity: every cue is 3 to 6 words, inside the 3–7 rule;
- the knowledge filter: a blind performer is never cued with an item.

## Limits

- **The verdict is a proxy.** "Likely useful" means only that a cue did not collide with speech or a board
  change. Whether a cue actually helped the take is **awaiting Joel's performance review**. Watching one
  recorded produced session with the cue track beside it would settle more than any count here.
- **The speech spans are estimates** from log timings, not the audio. The live mic signal is simulated
  from the same spans that "over Joel" is graded on, so the mic rows cannot show a cue over Joel. The only
  measured over-Joel figures are the `--no-mic` ones (8 produced, 5 blind), and those show the log
  signals alone do not prevent it. Whether the real `micQuietFor` does is untested.
- **The sessions were played without cues.** Joel did not see these cues, so the replay cannot show how
  he would have reacted, or whether a cue changes what he says next.
- **Some sessions had music playing in the room** (test sessions). Speech spans there may run long, which
  makes the over-Joel count more cautious, not less.
