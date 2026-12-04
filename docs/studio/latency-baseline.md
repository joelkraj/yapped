# Latency baseline, 25 to 27 November 2026

Measured from the eleven live logs of 25 and 27 November (projects/_live-logs, read only), before any of the personal-studio changes were live. Regenerate with:

```
cd engine
npx tsx scripts/latency-report.ts --from 2026-11-25 --to 2026-11-27
```

The logic is in engine/src/live/latency.ts. Each stage below says how it was measured and how fine the numbers are. Where the old logs cannot measure a stage, it says so. Nothing is estimated.

"Route" is the recording mode: the voice route the session ran on, taken from the log's `model` entry.
- chain-haiku and chain-sonnet: the producer's own ears, a writer model, then ElevenLabs.
- gemini: a voice that hears the room for itself.

Percentiles are by nearest rank. With fewer than 20 samples, p95 is close to the largest sample and says little.

## Results

| Stage | Route | n | p50 | p95 |
|---|---|---:|---:|---:|
| Speech end to final reading | chain-haiku | 67 | 1300 ms | 3000 ms |
| | chain-sonnet | 189 | 500 ms | 1600 ms |
| | gemini | 115 | 900 ms | 2000 ms |
| Speech end to recognised intent (bids) | chain-haiku | 11 | 800 ms | 2899 ms |
| | chain-sonnet | 19 | 500 ms | 2200 ms |
| | gemini | 17 | 600 ms | 5000 ms |
| Intent to game change (referee path) | chain-haiku | 1 | 0 ms | 0 ms |
| | chain-sonnet | 2 | 0 ms | 0 ms |
| Cue to audible response | chain-haiku | 16 | 1384 ms | 6990 ms |
| | chain-sonnet | 30 | 2057 ms | 3790 ms |
| | gemini | 39 | 1427 ms | 2740 ms |
| Their line to audible reply | chain-haiku | 51 | 1350 ms | 3808 ms |
| | chain-sonnet | 53 | 2218 ms | 4172 ms |
| | gemini | 1 | 789 ms | 789 ms |
| Interruption to silence | chain-haiku | 7 | 700 ms | 2200 ms |
| | chain-sonnet | 4 | 700 ms | 1100 ms |
| Reader delay | (all) | 0 | not measurable | not measurable |

## How each number was measured

**Speech end to final reading.**
- Source: the ears' own timing on each `ears-heard` entry. `quiet` + `behind` is how long after the creator's last sound the reading was made (scripts/whisper-live.py).
- Resolution: 100 ms, because `quiet` is counted in tenths of a second.
- Caveat: the chain-haiku sessions are the 25 November ones. Their `behind` is larger: the ears had more sound queued then. The number reflects the ears that day as much as the route.

**Speech end to recognised intent.**
- Measured for bids only.
- Start: the speech end of a final reading that names an amount ("7", "$7" or "seven").
- End: the first board in the log where the creator holds a new high bid of that amount. It must come within 8 s after the reading and not before the reading before it.
- Resolution: 100 ms (the board's log time).
- Moves taken at the creator's first pause count too, and can be below zero. Example: 19-46-20 t=89.3, "Five. Eight. Okay, good.", where the bid was on the board 6.9 s before the whole sentence ended.
- Not measurable: passes, ranks and guesses. The log does not tie those board changes to one line of the creator's.

**Intent to game change.**
- Measured only on the referee path: from the referee's ruling (`referee` entry) to the board that shows the bid.
- Every case so far was the same tick. A move the game reads from the words itself is recognised and applied in the same instant, so it has no separate intent time to measure.
- The referee's thinking time is not here. It falls inside "speech end to recognised intent".

**Cue to audible response.**
- Start: a producer cue asking the cohost to speak (`sent`, kind `asked`, text starting `PRODUCER:`).
- End: the studio's `played` message for the reply, whose `atEpochMs` includes the output latency.
- Pairing: a reply answers the last thing asked of it before it began, within 15 s. A cue overtaken by another ask before any reply is not counted.
- Holds count: a cue the session deliberately held until the creator went quiet includes that hold. That is why the chain-haiku p95 is 7 s.
- Resolution: 100 ms at the cue end (the log's `t`, matched to the epoch through the log's file name), 1 ms at the audible end.

**Their line to audible reply.**
- Measured the same way, from the creator's sentence being handed to a chain voice to answer, to that reply being heard.
- A voice that hears the room (gemini) is not handed their lines, hence one sample there.

**Interruption to silence.**
- New logs: the studio's own talk-over decision (`talk-over` hold or cut, logged since 2026-12-04) carries `spokeMs`. That is how long they had been talking over the reply when it was held or cut, which is when it went quiet. Resolution: 1 ms.
- Older logs, which are all of these: from the studio's `you-start` inside a sounding reply to its `interrupted` or `held` message, both at the log's tenth of a second.
- That older `you-start` came from the old loudness rule, so these numbers are an upper bound on reaction time, not a measure of the new rule.
- Interruptions where they were already talking when the reply began have no `you-start` inside it and are left out.

**Reader delay.**
- Not in any log before 2026-12-04. The recording placed reader lines 80 ms after sending, a guess that nothing measured.
- From now on the engine numbers reader lines, and the studio answers `reader-played` when one starts to play. The engine logs it with `delayMs`, the time from send to sound (engine/src/live/reader-acks.ts). The next recording gives the first real numbers.

## Logs that lack what a stage needs

The report prints sample counts by log. On these eleven:
- No studio `played` messages, so no cue or line samples: 2026-11-25T02-54-51, 2026-11-27T21-05-06, 2026-11-27T21-11-16, 2026-11-27T22-05-56. Because three of the four are chain-sonnet sessions of 27 November, the chain-sonnet cue and line numbers come from 25 November and 27 November 19-39-08 only.
- No creator bids on the board in 2026-11-27T21-11-16 (a mystery draft in which the creator's moves did not show as a high bid of theirs), so no intent samples there.

## Evidence label

Tested with fixtures/replays: the report runs on real logs, and its pairing is checked in engine/test/latency.test.ts against the first minute of 2026-11-25T03-13-11, copied into a fixture.

These are measurements of past sessions, not of the new studio. No live session was run for this.
