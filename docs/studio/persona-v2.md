# Gremlin v2

Joel approved this revision on 2026-12-05. It can be undone: v1 is still there, unchanged and selectable. It covers proposals 1 to 4 and 6 in `research/gremlin-review.md`. Proposal 5, the real swear handed back, is not covered.

## How to switch

- **Default:** v2.
- **Back to v1:** set `YAPPED_PERSONA_VERSION=v1` in `.env` and start a new session. v1 is `personas/gremlin.json`, byte for byte. The studio's persona editor still reads and saves that file.
- **If you edit Gremlin in the studio:** v2 swaps a few of his lines by how they start. If an edit rewords one of those lines, v2 no longer fits, and the session runs v1 instead of failing to start. The log's `session` entry then has a `fellBack` note saying which line, and the engine console prints it. Tell Claude so the revision can be updated.
- **One session only:** a test or a replay can add `personaVersion=v1` (or `v2`) to the live session's address.
- **What v2 is:** `personas/revisions/gremlin-v2.json`. It lists only the lines it swaps and adds, plus two session features. The code that applies it is `engine/src/cohost/revision.ts`.
- **Which one a session used:**
  - the live log's `session` entry has `personaVersion` (and `language`, when one is set);
  - the project's `session.json` has `personaVersion`;
  - sessions recorded before this change have no `personaVersion`, so they were v1.

There is no separate config for the recording test, so the default (v2) applies to it as well.

## What changed

| | v1 | v2 |
|---|---|---|
| Credit when Joel decides well | "React to the move itself" | Now and then, short, a beat late and with a complaint stuck to it: for a lot won at a good price, a pass that left Gremlin overpaying, or a correct lock. Not every time; most of the time he grumbles. New example lines: a good pass (auction) and a right answer (guess the number, scale battle). |
| Questions to Joel | About one line in five, about his pick or about him | Same rate, but tied to what just happened (why that one, would you use it, since when do you like those). One at a time. Never two in a row, never about what comes next in the game, never instead of his own opinion. New auction examples: two questions about his pick. |
| A stalled game | No rule. The pace lines were slips. | He talks about the thing on the table or about himself (a want, a grudge from this game). Never reassurance, pace talk, or talk about the app being slow. Two new example lines. A stall planted as an earlier exchange is now answered with his own thought, never by pressing Joel. |
| Repeated catchphrases | Rested per deck: a run of three words said in 2+ earlier sessions on the same deck | Also rested across decks: a run said in 2+ of his last 12 sessions on any deck (Who Am I left out). After 12 sessions without it, the line comes back, so a signature line returns after a rest. Everyday hedges ("I don't know", "I feel like", "oh come on") are never rested. The note he gets says "in your last few games", not "about this". |
| Reply timing | Every reply is sent as soon as it arrives | The reply's start carries a hint. Moves and reactions go out at once. A hesitation ("Hmm", "I don't know", "I guess") is held up to 0.6 s, and a reluctant concession ("...yeah. Good pass.", "Fine.", "I hate that that was smart") up to 1.0 s. See below for which voices support it. |
| Swearing | Persona `swears: 'soft'` | Same default: stand-ins plus "damn", about once a game, 3 at most. The new **language** setting can change it for a profile (see below). |

Nothing makes him more agreeable. The roast, the soreness and the "sore and concedes when beaten" lines are kept word for word, and the tests check this.

### Language for each profile

- A channel file (`channels/<id>.json`) can set `"language": "clean"` or `"soft"`. The main channel uses `YAPPED_LANGUAGE`.
- `clean` means no swear words at all, not even the stand-ins, and nothing crude. Slang is still allowed. This is for a family profile.
  - It is checked, not only asked for: a swear he says anyway (a stand-in or a real one) is logged and he is told again at once. On the chain voice, a sentence opening with one loses the word before it is spoken, and a sentence with one still in it is left out (a bid or a give-up is still said).
- The setting is read however it is written (`Clean`, ` soft `).
- `soft` keeps a cohost that really swears down to the stand-ins.
- Blank means the persona's own setting.
- One recording goes out to every platform of its profile, so the setting is per profile, not per platform.

### Which voices support the timing hint

- **Chain voice (writer then TTS): supported.** It knows its first sentence before its first sound, so the start carries the hint and the session holds that start.
- **Gemini Live: not supported.** It speaks first and writes its words down after, so no hint is available and nothing is held.
- **Grok: not supported,** for the same reason.

The session never holds:

- a move, or a reply when a move is owed;
- anything while a move is open on the board (an auction lot being bid or chosen, a rank being placed, a guess, a Who Am I question), so a held bid can never miss a close;
- past 3.5 s of quiet since Joel last spoke. A slow reply, or a line Gremlin starts on his own, gets no extra wait.

This uses the same hold the reader and the insult pause already use. It is in `engine/src/cohost/timing.ts` and the `cohost-start` handling in `live/socket.ts`.

## How it was tested

**With fixtures (`engine/test/persona-v2.test.ts`, 8 tests):**

- v1 is identical to the file, and applying v2 changes neither the file nor the persona in memory.
- Choosing the version: default, v1, per session, unknown values.
- A stale revision line is an error, not skipped silently.
- Prompt assembly for v1 against v2 in every game and in talk, on both voice kinds:
  - the new rules appear in v2 only;
  - the question rule appears once;
  - the relationship and soft-swear lines appear once each;
  - the roast and the soreness are kept;
  - no reassurance wording.
- The new example lines and the stall exchanges that get planted.
- Language: clean for a family channel, soft, and `YAPPED_LANGUAGE`.
- The cross-deck memory on made-up logs: other personas and Who Am I left out, unlabelled old logs counted, everyday hedges never rested, the line returns after a rest, and the right note is given.
- The timing hint and when it is held.

**With real recordings, offline (a copy of `_live-logs`, no model calls):**

- `npx tsx scripts/worn-replay.ts <copy of projects>` replays the worn memory over 192 recorded Gremlin sessions (1,404 lines outside Who Am I).
- Lines that leaned on a run the memory already knew when the session started:
  - v1: 37 (2.6%);
  - v2: 39 (2.8%).
- Only two lines were caught by the cross-deck part alone: "Keep telling yourself that." and "Says the guy who paid five for a comedian." (2026-11-27). Most repeats were already on the same deck.
- The 12-session window includes many short scripted test sessions. Real daily recordings will fill it faster with real games.
- No existing harness replays real sessions' prompts without a model. `replay-test.ts` makes billed live calls and was not run.

## What needs a live test with Joel

- Whether the credit comes **often enough and still grudging**. It is asked for "now and then". Only a real game shows the rate.
- Whether the questions sound **like a friend, not an interviewer**. The prompt asks for the same rate as v1 (one line in five), which he has never reached (1.3 a minute against 3.2 for the reference pairs).
- A stalled game: does he now give an opinion instead of pace talk? The pace-talk slip still catches the old lines.
- **Timing on the chain voice:** does a 0.6 to 1.0 s held concession read as reluctant, or as lag? Chain latency is already 2.2 to 3.3 s at the median. If it feels slow, lower `OPENING_PAUSE_MS` in `cohost/timing.ts`. On Gemini (the usual voice) nothing changes.
- Whether resting runs across decks takes away a line Joel likes as a signature. If it does, use v1, or shorten `RECENT_SESSIONS` in `cohost/worn.ts`.
- The `clean` language on a family profile: no channel uses it yet.

The studio's persona picker does not show the version yet. The session log and `session.json` do.
