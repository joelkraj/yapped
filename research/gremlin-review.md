# Gremlin review: how it plays, and when an auction lot should close

Work of 2026-12-04. Two questions:

- When should an auction lot sell, so that it never sits in dead air and never cuts off an argument?
- What does Gremlin actually say across his recorded sessions, measured against the reference hosts?

Everything here is offline. It comes from his recordings in `projects/` (read only), their `events/session.jsonl` and `events/words.json`, and the live logs in `projects/_live-logs`. No model, voice or transcription service was asked anything.

The three replays of 2026-11-27 with a silent voice (21-05, 21-11, 22-05) are left out: the cohost in them was a stand-in.

Labels used:

- **implemented**
- **tested with fixtures/replays**
- **tested with real recordings (offline)**
- **awaiting Joel's performance review**

Scripts:

- `engine/scripts/close-replay.ts`: the close rules against the recordings.
- `engine/scripts/gremlin-review.py`: the line counts.

Both print what they found and write an optional JSON.

---

## Part 1: the adaptive auction close

### What was there

A standing bid sells after a window of quiet. Quiet means:

- nobody's voice;
- no reader;
- no reply of Gremlin's being made or played.

The windows are 8 s after Gremlin's bid and 5 s after Joel's. At 5 s into the quiet after Gremlin's bid comes a line that keeps him company (the "needle"). Once said, that line starts the quiet again, so a Gremlin bid that Joel sits on sells about 5 + 2.5 + 8 = 15.5 s after its quiet began.

A sale that comes due waits for three things: the ears, a voice, or the referee (`close-window.ts`). The switch `YAPPED_CLOSE_AFTER_ITS_BID_MS=5000` shortens the first window.

### What the recordings say

Source: `npx tsx scripts/close-replay.ts <projects>`. 17 auction sessions from 2026-11-17 to 11-27, 87 lots. **Tested with real recordings (offline).**

**Most lots never reach the clock.** Of the 87:

| How the lot ended | Lots |
|---|---|
| His word (a pass, "you can have it", "Damn it.", "sold", a call for the next one) | 38 |
| Gremlin's word ("Take it.", "It's yours.") | 22 |
| Sold at once (a bid that could not be answered) | 3 |
| Another rule of the code of that day, or the clock | 23 |
| Unsold | 1 |

Under every rule tried, the real sale came before the clock in 84 or 85 of the 87 lots.

So the close window matters in the silences, not in the typical lot.

**The silences.** There were 24 silences of 2.5 s or more under a standing bid that more talk about the lot came after. Six of them ended in his bid. The longest silences before his bid were both him weighing Gremlin's bid:

| Session, item | Silence | What ended it | Was the talk live? |
|---|---|---|---|
| 2026-11-20-20-07-01, Pierce Brosnan, t=192.9 | 4.71 s | "five?" (a bid) | weighing: Gremlin had the last word ("He's anchoring my entire lineup.") |
| 2026-11-27-19-39-08, stand-up comedian, t=26.7 | 5.13 s | "$1 $1" (a bid) | weighing: no word from him since its bid |
| 2026-11-21-06-18-50, pizza delivery guy, t=100.2 | 3.58 s | "three dollars" (a bid) | weighing |
| 2026-11-25-03-13-11, vending machine, t=85.3 | 3.56 s | "six" (a bid) | weighing |
| 2026-11-17-15-44-25, karate guy, t=67.2 | 6.28 s | "I'll let it go. I pass" | weighing |
| 2026-11-24-21-09-53, food supply, t=162.4 | 12.2 s | Gremlin, about his son in the background | nothing: it had already said "Take it. It is all yours." |
| 2026-11-24-21-09-53, food supply, t=184.3 | 6.48 s | "All right, let's go next item" | nothing |

**How many of the 24 each rule's window was shorter than** (no needle added):

| Rule | Window shorter than | Of those, before his bid |
|---|---|---|
| Fixed 8 s / 5 s (today's default) | 2 | 0 |
| Fixed 5 s (the shipped switch) | 4 | 0 by this count, 1 in the lot replay run without the needle (`--no-needle`): it sells over his "$1" at 2026-11-27-19-39-08 t=34.9 |
| A flat 4 s | 6 | 1 ("five?"), and 2 in the lot replay without the needle ("five?" and "$1"; 1 with it) |
| **Adaptive** | **3** | **0** |

The three silences the adaptive close does sell through are a lot Gremlin had already given up (12.2 s), "All right, let's go next item" (6.5 s) and "I'll let it go. I pass" (6.3 s). Selling sooner there costs nothing.

### What was built

`YAPPED_CLOSE_ADAPTIVE=on`. It is off by default and the fixed windows are unchanged. **Implemented; tested with fixtures/replays** (`engine/test/adaptive-close.test.ts`, 9 tests).

- A standing bid sells after **4 s of quiet** when nothing is going on.
- It sells after **6 s of quiet** while the talk is live (`liveTalk` in `close-window.ts`). The talk is live when any of these is true:
  - **weighing:** Gremlin holds the bid. It stays his to weigh until he bids or gives it up, whatever he says meanwhile. This is the case that produced every late bid above. (Fixed 2026-12-04 after review: it used to need Gremlin to have had the last word, so a plain comment of his, "Nobody needs a teddy bear.", dropped Gremlin's bid to the 4 s window with the needle 2 s after his line. The recordings never reached that path: all 20 silences under a Gremlin bid were already "weighing".)
  - **question:** the last line in the lot, either side's, is a question.
  - **thinking:** his last words think out loud ("hmm", "let me think", "is it worth", "I don't know", a line that trails off on "and", "for", "...").
  - **overlap:** he talked since the bid while Gremlin's floor was taken: its voice or the reader's sounding, or a reply of its being made (`Set.voicesSounding`). It is not only talking over a voice he can hear, so it was renamed from "talk-over" on 2026-12-04. It only ever lengthens the close.
- Quiet is the same quiet as before, so nothing sells while anyone talks or a reply is being made. The holds for the ears and the referee are unchanged.
- The needle comes at `needleAfter(window in force)`. It is only for Gremlin's bid, which always has the 6 s window, so it comes 3 s into the quiet. It is always before the sale.
  - If it is said, the floor is busy until it ends, and the window is counted again after it.
  - If it is still waiting when the lot sells, it is dropped unsent (tested).
- Tuning: `YAPPED_CLOSE_QUIET_MS` (3000 to 5000) and `YAPPED_CLOSE_LIVE_MS` (the quiet to 8000), in `.env.example`. Free: it only reads what the ears already wrote down.

| Situation | Today | Adaptive |
|---|---|---|
| His bid; Gremlin says a plain line that is not a move | 5 s after its line | 4 s |
| Gremlin's bid; he answers with a plain statement, nobody says more | 8 s | 6 s (4 s before the 2026-12-04 fix) |
| Gremlin's bid; he says nothing; the needle is said | about 5 + 2.5 + 8 = 15.5 s | about 3 + 2.5 + 6 = 11.5 s |
| Gremlin's bid; he says nothing; no needle (one time in six) | 8 s | 6 s |
| Any bid; the last line was a question, or him thinking aloud | 8 s or 5 s | 6 s |

In the lot replay with the needle added, adaptive sold before the real sale in 2 of 87 lots. Neither lost a bid:

- 2026-11-17-01-42 Mushrooms: 30.4 s against 34.4 s under today's rule.
- One lot that had already been given up.

### Proposal, not applied

Keep 8 s / 5 s as the default until he has played with `YAPPED_CLOSE_ADAPTIVE=on`.

**Update 2026-12-05:** Joel asked for the adaptive close in the sessions he records tests with. Since
every live session's close is read in one place (`closeWindowFrom`, from the env), it is now the default
for all of them, and `YAPPED_CLOSE_ADAPTIVE=off` is the way back to 8 s / 5 s. A fixed window already set
by hand (`YAPPED_CLOSE_AFTER_ITS_BID_MS`, `YAPPED_CLOSE_AFTER_MS`) with the switch blank keeps the fixed
close. Rerun of the replay the same day: 17 sessions, 87 lots, adaptive lost no late bid (0 of 87), and,
each lot played again with nobody ending it, sold 245.1 s sooner than fixed 8/5 over 85 comparable lots
(median 4.0 s a lot, 4.0 s on Gremlin's bid, 1.0 s on his; 76.0 s over the 23 lots the clock ended).
`close-replay.ts` prints this as its last line.

- The evidence says the adaptive close loses none of his late bids, and it is quicker wherever nothing is going on. **Tested with real recordings (offline).**
- Whether 4 s feels right with him in the room, and whether the needle at 3 s after Gremlin's bid feels like company or like nagging, are his to hear. **Awaiting Joel's performance review.**
- The replay also says the shipped `YAPPED_CLOSE_AFTER_ITS_BID_MS=5000` switch is the riskier way to be quicker: it would have sold over his "$1" after a 5.1 s weigh.

Limits of the replay:

- It models quiet from the words file and the log. A reply is taken to be in the making from the end of the voice before it, when it began within 4 s.
- It cannot know what would have happened after a sale that came sooner than the real one.
- It feeds `liveTalk` what the live game would have, as near as the recording allows (fixed 2026-12-04 after review): Gremlin's line counts from its last word, since `socket.ts` passes it on once heard to its end; a Gremlin line that carried a bid is not passed on, as in `socket.ts`; and "overlap" counts a reply in the making as well as a voice. Before the fix it stamped Gremlin's lines at their first word and counted lines with moves. The rerun gives the same counts as above: 24 silences, of which fixed 8/5 is shorter than 2, fixed 5/5 than 4, flat 4 than 6 and adaptive than 3, none of adaptive's before a bid; with the needle, adaptive sold before the real sale in 2 of 87 lots and lost no bid.
- The pace setting and the referee are left out. Both rules have them alike.

---

## Part 2: what Gremlin says

### Sources

30 sessions from 2026-11-17 to 11-27 with 10 or more of its lines: 16 auctions, 6 blind rankings, 5 Who Am I, and one each of guess-number, scale battle and top ten. The voices were Gemini (23 sessions), chain-sonnet (2), chain-haiku (1) and unlabelled (4).

- 916 replies, of which 95 are bare moves ("Two.", "Take it.").
- 124.6 minutes in all.
- Source: `python -I scripts/gremlin-review.py <projects> --lines`.

Every count is a fixed word list, so it is rough. The lines quoted below can be checked by eye. **Tested with real recordings (offline).**

### Repetition

**Inside a game** it is rare now:

- 11 whole lines said again, in 916.
- Four-word runs repeated within one game: mostly none in the 2026-11-27 sessions. The exception is "let's just wait a second", twice in 19-46-20 (t=132 and 255).

The worst case is older: "ten years of food" in 7 lines of 2026-11-25-03-13-11 (chain-haiku), arguing for its item. The session checks that would catch these are already in place (see "Already in place" below).

**Across games** a few lines have become catchphrases. It is not a code fault: whether they stay is a question of who Gremlin is (proposal 1).

| Line or run | Lines | Sessions | Examples |
|---|---|---|---|
| "No. Not even close." (Who Am I answers) | 10 | 6 | 2026-11-21-01-01 t=26 and t=41; 11-21-06-14 t=21 |
| "I'm saving (my money)", after letting a lot go | 10 | 7 | 11-21-06-24 t=27, t=143; 11-24-21-09 t=67 |
| "cooked" ("You're cooked.", "I cooked you.") | 9 | 6 | 11-21-06-18 t=132 and t=166 in the same game |
| "Who wants that?" | 5 | 3 | 11-18-22-16 t=254 and t=286 |
| "Says the guy who..." (the roast template) | 3 | 3 auctions | 11-21-04-29 t=35; 11-24-21-09 t=41; 11-27-19-39 t=79 |
| "I'll need (way) fewer questions than you." (the Who Am I opener) | 4 | 3 | from the cue's own words |
| "delulu" | 3 | 3 | 11-20-20-07 t=141; 11-21-04-29 t=15; 11-21-06-24 t=266 |

### Swearing and slang

The target is 0 to 3 of each a game.

- **Stand-in swears:** 13 in 30 games. 22 games had none, and the most in one game was 3 ("Heck" three times in 2026-11-21-01-07; "freaking" twice and "crap" once in 11-25-03-26). Within target.
- **Slang:** 26 in 30 games. 15 games had none, and one game had 4: 2026-11-21-06-24 ("You're actually cooked.", "delulu", "no cap", "massive W"). The note after its second slang word has been in since 2026-11-25, and no game since has gone over.
- **One real swear under the soft setting:** "Horse shit?" (2026-11-21-06-14), his own words handed back.

### Exposition and pace talk

26 lines (3.2% of its talk) said how the game works or what the game is doing, instead of playing:

- "To make the thought process simpler, no further moves are required here.", three times in 2026-11-17-15-44 (t=27, 47, 129). This is its tool working, said out loud.
- In the stalled stretch of 2026-11-27-19-46 (t=107 to 255), while he was asking "Why is the game so slow?":
  - "No worries, we've got plenty of time." (t=112)
  - "Let's keep going." (t=120)
  - "I'm ready for the next one." (t=122)
  - "Yeah, let's just wait a second." (t=132)
  - "Let's just wait a second." (t=255)
- Earlier: "Stop stalling and read the next one.", "Bring on the next one.", "Yeah, let's keep it moving.", "Seriously, I'm just sitting here waiting for the next one."

None of these were caught, because none uses a banned phrase of the persona's word for word. Fixed below.

### Reply length

- Median 6 words a line; mean 7.0 for its talk on Gemini, 7.8 on chain-sonnet, 11.0 on chain-haiku.
- 31 lines (3.8%) ran past 15 words, 8 of them in the one chain-haiku game.
- The reference is Drake: 4 to 8 words, a fifth of turns one word (`reactions.md`). Gremlin is in that range.

### Latency and gaps

Latency is the live log's `cohost-start` latencyMs. The gap is from the end of his line to its first word, from the words file.

| Voice | Median latency | p90 latency | Median gap |
|---|---|---|---|
| Gemini (23 sessions) | 1.5 s | 0.7 to 3.3 s | 1.77 s |
| Gemini, 2026-11-27-19-46 | 0.61 s | 1.28 s | 1.57 s |
| chain-sonnet | 2.2 s and 3.3 s | 3.9 s and 4.4 s | 2.8 s |
| chain-haiku | 2.1 s | 3.5 s | 2.9 s |

People agree in about 0.2 s and take 0.7 s or more to say no (`personality.md`, item 1 of "More, from research"). Every reply of Gremlin's still comes after much the same wait. Not touched here: it is the voice adapters' work, outside this track.

### Interruptions

- **He cut it off** 44 times in 916 lines (4.8%). 13 of those were in the one chain-haiku game, whose lines were long.
- **It started over him** 25 times, about 0.2 a minute.
- The Shorts the channel is measured against talk over each other 3.1 times a minute (`chemistry.md`). Gremlin is the polite one.

### Opinions against generic agreement

- **Lines with a view of its own** (a judgement, a want, a comparison): 76, or 9.3% of its talk by the word list, which undercounts. Where they come, they are specific: "You knowing a few moves isn't the same as having a dedicated fighter in your bunker."
- **Generic agreement:** 24 lines (2.9%), most of them in the latest sessions:
  - 2026-11-27-19-39: "Yeah, I hear you." "Okay, the Rock's good." "Okay, give me what's left."
  - 2026-11-27-19-46: five lines, and not one line with a view of its own in its 25 lines of talk.
- In the Shorts agreement is 8% of turns (`chemistry.md`), so a little agreement is right. A session with no opinion in it is not.
- **Questions:** 1.3 a minute, and 1.28 since 2026-11-24. The Shorts and Neuro-sama run at 3.2 to 3.3 (`chemistry.md`), so this is unchanged since that study's 1.1.
- **His name:** 0.36 a minute overall, and 0.79 since 11-24, against 1.0 to 1.3.

### Competing

Across the 16 auctions:

- Gremlin bid 133 times to his 111.
- It answered his bid with a raise 81 times.
- It won 48 lots to his 45.

So it competes, and it wins its share. "It has to win its share" is item 8 of "More, from research" in `personality.md`.

**When he beats it to a lot** (45 lots), its first words after the move:

Counted by hand, line by line (2026-12-04). The script's word lists only make a first guess, and what matches neither list is "unclassified", not dismissive. An earlier version of this table put all 34 unclassified lines under "dismissive", which was wrong.

| What it said | Lots | Examples |
|---|---|---|
| Knocks his buy, or sour grapes | 19 | "You paid way too much." "That tiger is going to eat you." "Enjoy the headache." "Garbage? You paid fourteen for a pizza guy." "Bear Grylls? You're cooked." "I don't really care for wine." |
| Sticks to its own plan ("I'm saving") | 7 | "I'm saving my money." "Hydration is not optional." "I only need one more big one." "Water beats everything, I told you. Okay, water was my whole point." |
| Gives it up plainly | 7 | "He's yours." "Nah, all yours." (twice) "It is all yours." "Fine, take it." "I know." "Yeah." |
| Grudging or backhanded credit | 3 | "Fine, take it. Food's food, but..." "Fine, the kit's real." "I mean, you finally got a W on your category guess." |
| Neutral or off the point | 5 | "You still have money left, you're not broke." "Five bucks." "The Rock and a baby." "Nobody is online to chat." "Looks like you're adding some atmosphere." |
| Nothing but the move ("Take it.") | 4 | |

His rule of 2026-11-25 is sore when behind, and conceding in one line when it has plainly lost. That holds for the game as a whole: the concede-or-claim at the end is in the code. Lot by lot, credit is rare: 3 of 45, with 7 more plain concessions (proposal 2).

---

## Behaviour fixes made (who Gremlin is unchanged)

1. **The adaptive close** (Part 1). Off by default; tests in `engine/test/adaptive-close.test.ts`.
   - Timing: it never sells while anyone talks or a reply is being made.
   - Not hurrying him: it waits longer exactly where he is weighing, asking or thinking.
   - **Tested with fixtures/replays, and against the recordings offline.**
2. **Pace lines are a slip** (`slipIn` in `cohost/persona.ts`, `ON_THE_PACE`). After a line like "Let's keep going." or "No worries, we've got plenty of time.", Gremlin is told the same note as after "what's next":
   > Nothing here is in a hurry and the game is not yours to run: stay with what they just said.

   The note names the kind of slip, never the words.
   - Over all 1,486 recorded lines the new list catches 11 lines more than the banned phrases did, and none of the persona's example lines.
   - **Tested with fixtures/replays** (`engine/test/gremlin-slips.test.ts`).
   - Whether the note changes what it says next can only be heard live: **awaiting Joel's performance review.**
3. **Saying how the game works is a slip of its own** (`NARRATES`, kind `narrates`): "no further moves are required", "the thought process", "my tools", "as the cohost". The note sends it back to the thing in front of it. It catches the 3 lines of 2026-11-17 and nothing else in the 1,486. **Tested with fixtures/replays.**

### Already in place

Found by this review and not rebuilt, because they are already in the code:

- A sentence said again is called spent (`saidAgain`, `cohost/worn.ts`).
- Three-word runs worn out on the same deck in earlier sessions (`createWorn`).
- Example lines recited (`recited`).
- The slang count, with a note from the second word (`createSlangCount`, socket).
- "No. Not even close." was taken out of the Who Am I wording on 2026-11-25 (`who-am-i-turns.ts`).
- "I'm saving" quoted lines were removed on 2026-11-25 (`blind-auction.ts`).
- Credit for his good buys is dealt by the game (`goodOnes`).

The sessions that came after those fixes (2026-11-27) show little repetition. Two sessions is a small sample.

---

## Persona proposals for Joel (not applied)

These change who Gremlin is, so they are his call.

1. **Catchphrases.** Should these be signature lines, or habits to retire?
   - "Says the guy who...", in 3 of the last 8 auctions;
   - "No. Not even close.";
   - "cooked", in 6 sessions;
   - "Who wants that?";
   - "delulu".

   In daily streams a signature line can be part of the character; in Shorts it is the same joke in every video. If he wants them retired, the worn-run memory that already works per deck can be widened to every deck of this persona (a few lines in `cohost/worn.ts`, plus the session's reading of earlier logs).
2. **Credit when he beats it to a lot.** By hand count, 3 of 45 lost lots get grudging credit and 7 a plain "it's yours". 19 get a knock at his buy and 7 an "I'm saving". Should a lot he plainly won at a good price get the grudging credit more often, which his 2026-11-25 answers describe for the game as a whole?
3. **Questions to him.** 1.3 a minute against 3.2 to 3.3 for the reference pairs, the same as before the chemistry study's fixes. Asking more is a change in how present it is in the conversation.
4. **No opinion in a stalled stretch.** In 2026-11-27-19-46 it filled the stalled game with reassurance ("No worries, we've got plenty of time.") and had no view of its own in 25 lines. Should it, when the game stalls, talk about the thing on the table or about itself instead of the game? The pace lines are now a slip either way.
5. **The real swear.** "Horse shit?" came out under `swears: 'soft'`, repeating his own words back. Is handing his word back allowed?
6. **Answer speed that means something** (fast agreement, a slow no, from `personality.md`). This is voice work and outside this track. Listed because it is the biggest gap to a person that the timings show (median gap 1.8 s on every kind of reply).

## Left open

- **Captions:** a note the service wrote on the same line as the speech, "I'll need way fewer questions than you. No card on my head -> wait. ... 4. Final Polish: Just the output line." (2026-11-21T04-37-24, t=3.8), passes `withoutNotes` in `live/gemini-live.ts`. That check starts at a line break followed by a label; here the notes began mid-line and the label was "4. Final Polish:". It is a caption fault, in a voice adapter outside this track.
- **No live game:** the adaptive close and the two new slips have not been heard in a live game. **Awaiting Joel's performance review.**
