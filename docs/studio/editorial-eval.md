# Editorial evaluation: old cutter against the personal-studio cutter

Made 4–5 Dec 2026. Joel's 19 recorded sessions (14–27 Nov) were edited again offline by the personal-studio pipeline and compared with what the pipeline made at recording time. They were also compared with the reference Shorts in `evidence/editorial/references.md`.

**How it was tested.** Everything below is **tested with real recordings (re-edited offline)**. That means:
- Copies of the real sessions were used, in `scratchpad/eval/projects`. The real `projects/` folder was only read.
- Every model and voice key was unset, with `YAPPED_STT=local` and `HF_HUB_OFFLINE=1`.
- No provider was called and nothing was posted.

Two items are labelled differently:
- One what-if (session `7506d8`, with a format field added to its events) is a **modified recording**, not what the pipeline makes. It is labelled where it is used.
- The M6 behaviour this rests on (stages, revisions, claim check, unheard-word drop) was **tested with fixtures/replays** in M6. It is not re-tested here.

**What the judgements rest on.** Everything here was judged from:
- frames and contact sheets (1 fps);
- full-resolution crops;
- spectrograms;
- ffprobe / EBU R128 / silencedetect / scene-detect numbers;
- the edit JSONs and `.ass` files checked against `events/words.json`.

Nobody has listened to or watched any of these videos at speed. Nothing here says a video is funny or entertaining. Where an editorial opinion is given it is marked **Judgement**, and it waits for Joel's review.

All evidence is under `evidence/editorial/<sessionId>/{old,new}/` in this worktree. `evidence/` is git-ignored: it is a deliverable on disk, not in the repository.

## 1. How the comparison was made

- **New, stock.** `engine/scripts/produce-session.ts` was run with no model. Without a key the moment picker returns nothing (`select:moments`: "Picking moments needs a language-model key"). So the stock run makes, at most:
  - the rule-built whole-game Short (blind-auction, blind-ranking and turn-based Who Am I only);
  - the episode.
- **New on the old picks.** To compare cutters on identical choices, a scratch runner called the unchanged `produce()`. It replaced only `steps.pick`, which returned the moments the model picked at recording time: their cuts became beats, and their titles and stakes were kept. The runners are copied beside the evidence (`produce-old-picks.mts`, `runner-new-oldpicks.mts`, `_eval-same-picks.ts`, etc.). None was committed.
- **Old.** The `edits/*.mp4` and `episode/episode.mp4` made at recording time, copied read-only. Two sessions (`fc1d12`, `7506d8`) had no old edits, so the old cutter `ce433fc` was re-run on a copy to get an old baseline.
- **Wall times are inflated.** Up to about ten evaluation renders shared the machine (rembg ran on the CPU), so render times are not a measure of the code.

## 2. The dataset

| Session | Game | Length | At recording: outputs / model calls / spend | New, no model, stock | New on old picks |
|---|---|---|---|---|---|
| 2026-11-27-19-46-20-6b90ef | mystery $20 draft | 356 s | 2 Shorts + ep / 5 / $0.038 | whole game 202 s (studio) + ep | samurai 82 s (studio) |
| 2026-11-27-19-39-08-f9340e | mystery $20 draft | 341 s | 3 + ep / 6 / $0.057 | whole game 159 s (studio) + ep | pizza 33 s, cheat 50 s |
| 2026-11-25-03-13-11-41a022 | $20 bunker build | 414 s | 4 + ep / 6 / $0.068 | whole game 169 s (studio) + ep | generator, is-ten, flamethrower |
| 2026-11-25-03-20-26-d7678f | $20 bunker build | 318 s | 4 + ep / 7 / $0.065 | whole game 156 s (studio) + ep | dog, karate, water |
| 2026-11-17-16-56-36-b5596f | $20 bunker build | 421 s | 4 + ep / 6 / $0.071 | whole game 173 s (speaker) + ep | 4 picks (speaker), Wi-Fi also in studio |
| 2026-11-17-15-44-25-37c146 | bunker, stopped mid-game | 133 s | 3 + ep / 4 / $0.022 | whole game 78 s (studio) + ep | ai-wins, i-dare, auto-builds |
| 2026-11-18-22-16-51-b6e509 | mystery draft (parents) | 468 s | 4 + ep / 6 / $0.081 | whole game 182 s (speaker, forced) + ep | 4 picks (speaker) |
| 2026-11-19-03-35-00-424877 | blind ranking, basketball | 102 s | 2 + ep / 5 / $0.025 | whole game 86 s (speaker) + ep | Iverson 26.5 s |
| 2026-11-17-15-41-53-cae512 | blind ranking, superpowers | 116 s | 1 + ep / 5 / $0.028 | whole game 81 s (speaker) + ep | mind-reading 26 s |
| 2026-11-17-16-52-12-731f3d | blind ranking, superpowers | 254 s | 3 + ep / 5 / $0.042 | whole game 159 s (speaker) + ep | 3 picks |
| 2026-11-19-02-44-39-13dad1 | blind ranking, YouTubers | 338 s | 5 + ep / 8 / $0.072 | whole game 166 s (speaker) + ep | 4 picks |
| 2026-11-21-01-07-14-0130bf | Who Am I, turns | 360 s | 6 + ep / 5 / $0.049 | 2 card Shorts (studio) + ep | 4 picks (studio) |
| 2026-11-16-04-20-23-e1f767 | Who Am I, cards on heads (early) | 214 s | 3 + ep / 5 / $0.035 | **episode only** | 3 picks (studio) |
| 2026-11-15-20-40-45-fc1d12 | Who Am I, simultaneous (early) | 439 s | ep only / 0 / $0 | **episode only** | none existed |
| 2026-11-15-18-08-40-f77276 | Who Am I, simultaneous (early) | 522 s | 3 picks + 23 hand edits + ep / 5 / $0.069 | **episode only** | 5 picks (speaker), ai-insists also studio |
| 2026-11-18-21-43-16-b7c11c | guess the number | 175 s | 1 + ep / 5 / $0.033 | **episode only** | penthouse 43 s (speaker) |
| 2026-11-19-03-27-17-ecd0db | scale battle | 130 s | 1 + ep / 4 / $0.022 | **episode only** | meat 22 s (speaker) |
| 2026-11-19-03-32-16-5718f1 | guess the top 10 | 151 s | 2 + ep / 5 / $0.032 | **episode only** | Hawaii, Gremlin (speaker) |
| 2026-11-14-04-43-47-7506d8 | $20 auction, oldest engine (no format field) | 192 s | none (old cutter `ce433fc`: ep only) | **episode only**; what-if whole game 127 s | none existed |

At recording, the 17 sessions that were produced with a model cost **$0.81 in all**, for 95 model calls.

**Episodes did not change.** In every session the new episode is byte-identical to the old one (same md5/sha256). The only difference is the packaging text, which falls back to the plain deck title when there is no model.

**Without a model, 7 of 19 sessions get no Short at all.** That covers guess-number, scale-battle, top-ten, the early Who Am I formats, and the oldest engine.

## 3. Criterion by criterion

The numbers are on the output clock unless marked "source". "Old" and "new" are compared on the same picks unless the text says otherwise.

### Hook (first 3 s and time to first stake)

References: Makeshift first stake 3.1 s (median), Last Picks 7.6 s. Both have the item on screen at 0 s.

On the same picks, old and new are almost always within 0.6 s of each other. Most picks put the first stake at 0.15–2.4 s, which is at or faster than the references:
- pizza 1.9 s (`f9340e`);
- dog 1.55 s (`d7678f`);
- outbids 1.04 s (`b5596f`);
- Thanos 0.15 s (`f77276`).

Picks that are worse in the new cut:
- **samurai (`6b90ef`)**. The new beat-widening moved the start from 12.09 s to 10.59 s (source) into a stretch with no words. The result:
  - first word at 3.15 s (old 1.65 s);
  - item at 3.06 s (old 1.56 s);
  - first stake at 7.43 s (old 5.93 s);
  - the board panel is empty until about 2.5 s. I looked at `6b90ef/new/samurai-first3s.jpg`: three frames of an empty wood desk under the header.
- **scale battle (`ecd0db`)**: first guess 3.8 → 5.3 s, first score 7.0 → 9.3 s.

The whole-game Shorts made by rule open on pre-game talk in several sessions:
- `13dad1` opens on the mic check ("my mic wasn't working… can you hear me now?"). The item comes at 8.3 s and the first rank at 14.8 s; the old model-assisted cut had them at 0.77 s and 5.7 s.
- `424877` opens on 6.4 s of hello (`shortSpan()` returns null for rankings).
- `731f3d` opens on 6.1 s of chatter.
- `cae512` puts the first stake at 16.9 s.
- `37c146` reaches its first stake at 12.0 s. This is mostly the recording: 15 s of chat before the first bid.

The whole games that open well are the auction ones that start on the reader's first item: `f9340e` (card at 0 s, stake at 2.2 s), `d7678f` (card at 0.07 s, bid at 2.3 s) and `41a022` (about 1 s).

Studio Who Am I and studio auction Shorts draw no hook title or stake line. The `hook.sub` the picker writes is lost.

### Pacing (shot length, dead air, length)

References: Makeshift about 1 s a shot, 84 s long. Last Picks: one shot, 143.5 s, 11% silence.

- **Shots.** On the same picks, old and new have the same rhythm, 1.5–3.3 s a shot, in every session. Neither is near Makeshift. The studio layout is visually one fixed frame (0 scene cuts in `6b90ef`), so it is closer to the Last Picks style.
- **Repeated footage is gone.** Overlapping beats are now merged:
  - `6b90ef`: old samurai replayed 2.51 s; the old whole game replayed 16.8 s (218.5 → 201.7 s).
  - `f9340e` cheat: 0.57 s.
  - `d7678f`: 0.55 s.
  - This is a clear bug fix. I verified it from the cut lists, not by watching.
- **Dead air.** Tight cuts have no silence over 0.7 s, except the tails. Some new cuts keep more:
  - samurai: 49% of its time between words, against 41% old;
  - b7c11c's joined-beat variant: 18.5%;
  - the `424877` whole game: 12%.
  - Episodes stay uncut, at 20–56% silence.
- **Length.** The rule-built whole games are long: 156–202 s for the auctions, against 84 s (Makeshift) and 143.5 s (Last Picks top).
  - The `b6e509` whole game is **182.4 s, over the 180 s Shorts limit and over its own 172 s plan**.
  - The planner counts speech seconds ("The whole game in 138 seconds" for a 201.7 s video; `66 s` for 81.4 s).

### Comedic timing and reactions (measured holds; whether anything lands needs Joel)

What the new cutter keeps that the old one cut (same picks):
- `6b90ef` samurai: Joel's closing "Yeah, this is pretty bad" (old ended at 351.95 s, before it).
- `b7c11c`: "No. Not even close."
- `f77276` make-the-ai-deal: ends "Deal the cards." / "Oh." with a 1.96 s hold. The old cut stopped inside "Deal", and the reviewer at recording time asked for this exact ending.
- `cae512`: "Four? That's way too low."
- `0130bf` Iron Man: keeps "Are".
- `e1f767`: "I didn't have to ask any questions".
- `5718f1`: 1.5 s of facepalm.

Regressions in the new cutter:
- `13dad1` Jake Paul: the closing hold ran 4 s into the next sentence and **ends inside the word "Ryan"**. The `nextWord` filter in `autoedit.ts:273` skips a span that started just before the old end.
- `b7c11c`: the extension carried the Short into a new, unanswered question ("Do you make under thirty thousand?") with 0.01 s of hold.
- `ecd0db`: a beat ends 0.02 s into "you.".
- `e1f767`: a cut ends 0.29 s into "The whole".

The whole-game rules cut reactions that the references would keep:
- `b6e509` drops "That tiger is going to eat you" and "Essential for victory", and the planner drops the longest non-move lines first.
- `f9340e` drops the 24 s Snoop Dogg exchange but keeps its "Swamp and…" callback.
- `0130bf` who-2 ends before Gremlin's "Seriously? Nobody could have got that from your answers." The card ending is counted from the give-up event, not from the reveal line. The old cut kept it, and the at-recording episode title was built on it.
- `e1f767`: Joel's laugh after the payoff is cut in old and new alike.

### Caption accuracy

- **Studio Shorts burned no speech captions** in this round (`studio.ts:248`, unless `YAPPED_CAPTIONS=on`), as the references do. Since 2026-12-05 they burn them by default (`studioCaptions`); `YAPPED_CAPTIONS=off` takes them away.
- **Speaker Shorts and episodes caption every line.**
  - Against `words.json`, caption words match at 97–100% in every session, with median timing 0.00 s. The misses are digits against words ("ten"/"10") or producer lines.
  - This checks alignment only, since the captions come from the same Whisper words. Whether Whisper heard correctly needs Joel's ears, for example "Venom machine" in `37c146` and "a bit 3" for "I bid 3" in `b5596f`.
- **The worst visible caption defect: two speakers' captions drawn at the same spot** (`speaker.ts`, `CAPTION_Y_WITH_BOARD = 930`).
  - The text becomes unreadable: "Oltwo n.", "He's the u fourputed best" and the tag "G'JOEL'N". I looked at `424877/new/frames/wg_strip.jpg`.
  - Counts per Short: 11 pairs in the `b6e509` whole game (including the category reveal at 178–180 s), 12 in the `424877` whole game, 12 in the `b5596f` whole game, 6 in `ecd0db`.
  - **Regression in `b5596f`**: the new Wi-Fi Short overlaps where the old one showed one clean caption ("You can't Yepive offline").
- **Fixed by the new cutter:**
  - captions now show what was played rather than the logged reply text (`731f3d` 67/82 → 76/80 matching);
  - unheard words are dropped (`731f3d` "Your taste i Allperpowers" → clean);
  - reader lines get their own style in episodes.
- **Still wrong:**
  - `cae512` captions "Let's see what you've got." over audio that does not contain it, and keeps a Chinese reply caption.
  - Episodes: Gremlin lines join sentences with no space ("door.One dollar?", 7 lines in `d7678f`).
  - `7506d8`: captions are one sentence out of step with the audio (73% of Gremlin's tokens heard on time, against 100% of Joel's).
  - Up to 23 episode captions flash for less than 0.3 s (`fc1d12`).

### Board clarity

What I looked at:
- the `f9340e` whole-game contact sheet;
- the `731f3d` final ranking frame;
- the `424877` strip;
- the `d7678f` sheet;
- the `6b90ef` crops.

Findings:
- **The board is correct everywhere it was checked against the game events**, in budgets, slots and final boards, old and new.
- **Legibility faults, the same in old and new:**
  - Studio auction list names are cut at 17 characters (`studio.ts:230`): "A stand-up comedi", "Your childhood te".
  - Speaker ranking slot labels run into each other: "TIME TREADIN(SUPER STRENCFLYII…", "MICHAEL JLEBRON JALARRY BIRD". The pictures are right, the names unreadable.
  - Titles are cut: "THE BUNKER YOU WOULD ACTUALLY SURVI…", "GREATEST TO WOR…".
  - Guess-number and scale-battle guess rows overlap, with raw numbers beside formatted secrets.
- **Empty space.** In the studio auction layout the board text is small and the lower 30–55% of the 9:16 frame is empty wood. In `f9340e` the list sits at about y 1090 and nothing is below it. "Final Reveal" sits on Joel's face (`6b90ef`, `f9340e`).
- **Improvements in the new cutter:**
  - item cards for items with no picture: "A TEN-YEAR FOOD SUPPLY" (`41a022`), karate, hot tub, "TALKING TO FISH";
  - pictures for every item in `f9340e`;
  - no stray bell at 0 s for a sale outside the clip.
- **Who Am I in the studio draws no score, no yes/no stamps and no reveal picture**, although the edit lists them (`0130bf` Iron Man; `e1f767`). With the sound off the payoff cannot be followed, so the reference's muted-viewing bar fails. The old speaker cut met it.
- **`e1f767`: the card over each head is the player's first card of the session**, so rounds 2–3 show the wrong cards (`studio.ts:305-313`).
- **The studio has no board for blind-ranking, guess-number, scale-battle or top-ten.** They fall back to the speaker layout.
- **Episodes never draw the game**: no board, item or budget. The exception is the round-score box in some early Who Am I episodes.

### Avatar presentation

- Gremlin is on screen in every frame of every output.
- The mouth is open on 97–100% of Gremlin's speech frames where this was measured (`37c146`, `7506d8`, `f9340e`: 42 of 43 lines). Lip timing per word was not checked.
- **Faces.**
  - Without a model, `choosePoses` falls back to two faces: smug when talking, suspicious when listening. The old picks used 6–7 faces, for example outraged at "That is a massive reach" in `cae512`.
  - The 3D puppet has only smug art, so the studio shows one face whatever is asked.
  - This is a no-model limit plus an art gap, not a cutter bug.
- **Studio cut-out problems:**
  - grey and white matte blobs at the shoulder (`0130bf`, `f77276`);
  - a floating "Pizza Planet" logo where the black shirt was keyed out (`37c146`);
  - `e1f767`: Joel's face falls below the desk line in nearly every shot. The matte check passed on coverage, not on where the face lands.
  - `7506d8` what-if: the camera-off logo was matted as if it were a person.

### Audio

- **No music bed in any output**, which matches the references. I confirmed this on spectrograms (`f9340e` and `d7678f` whole games).
- **The sale bell.** It is a three-partial bell at about 2.2 / 4.8 / 7.7 kHz, the same as the reference. It shows as small dots on the spectrogram exactly at the sale times. But **it is often missing**: a result event logged 0.5–1 s after the deciding line falls in a removed gap, and `inCut` (`autoedit.ts:512`) allows 0.05 s before a cut and 0 s after it.
  - `37c146` whole game: 1 of 3 bells, against 3 of 3 with old cutter `ce433fc`. This is a regression.
  - `37c146` ai-wins: 0 bells (old: 1 correct, 1 stray).
  - `b6e509`: 1 of 7 sales.
  - `b5596f`: 2 of 6.
  - `731f3d`: 1 lock of 5.
  - `f77276`: no sound at the Thanos solve (old had one).
- **Levels.** Shorts have no limiter or loudness normalisation (`amix normalize=0`). Measured over full scale:
  - `6b90ef` whole game: true peak +1.3 dBTP;
  - `0130bf` who-2: decoded sample peak +1.41 dBFS (true peak +1.4 dBTP), thousands of samples at 0.999;
  - `424877`: true peak +0.8 dBTP;
  - `ecd0db`: true peak +1.0 dBTP.
  - Shorts range from −9.7 to −17.7 LUFS.
  - Part of this is the recordings: the source mics clip in `f9340e`, `0130bf` and `ecd0db`.
- **Gremlin's level.** In `f9340e` Gremlin sits about 18 dB under Joel (median word RMS −30.6 against −12.4 dBFS), because the chain-sonnet voice track is −24.5 LUFS at source. I measured this; I cannot hear whether it is hard to follow.
- **Silent tails.** `d7678f`: every Short ends in 1.8–2.6 s of digital silence, because the mic gate keeps the hold with no room tone.

### Payoff and endings

References: about 8 s after the last item, the final board held at least 2.5 s, ending on a reaction or a one-line claim.

- **Final boards held:**
  - `d7678f` 13.4 s, `41a022` 11.6 s, `6b90ef` 21 s;
  - `b5596f`: 5.5 s, ending on Gremlin's claim;
  - `13dad1`: "Good game, my list is still right!" over a 5/5 board;
  - `424877`: Gremlin's last word is now kept.
- **Endings that are too long:**
  - `f9340e`: 54 s after the reveal, ending on connection trouble ("It's kind of sluggish");
  - `731f3d`: 19.3 s after the finish, ending on Joel's "show the coder the glitch".
  - The whole-game span runs to the last line of the session.
- **Endings that are too short:**
  - `b6e509`: ends 0.9 s after the category reveal, and Gremlin's reply is cut 0.01 s after the end.
  - `0130bf` who-2: the reaction is cut, as above.
- **Payoffs missing from the cut.** Sales are cut out of whole games:
  - `41a022`: 2 of 8 sales kept;
  - `d7678f`: the dog sale is missing, while the last line is "Are you gonna eat the dog?".
  - The flamethrower pick (`41a022`) never shows its own sale.
- **Things that are the recording:** no final result in `37c146`, `cae512`, `b7c11c`, `ecd0db` and `5718f1`, because each game stopped mid-turn.

### Overall (Judgement, awaiting Joel's review)

- **Same picks, the new cutter is a modest net improvement.**
  - Gains: no replayed footage, endings that finish the line more often, captions of what was heard, item cards, no stray bells.
  - Losses:
    - more result bells dropped;
    - the hold bug that can end mid-word or on an unanswered question;
    - a slower opening on the samurai pick;
    - a caption overlap in the `b5596f` Wi-Fi Short.
- **The studio layout for auctions looks more like the references** (a persistent board, no captions, one frame). But the board is small and half the frame is empty.
- **For Who Am I, the studio layout gives the viewer less of the game than the old speaker cut did.**
- **Without a model, the whole-game rule is the only thing that runs.** It is faithful but long, opens on chatter in rankings, and ends late or early depending on the span rule.
- Whether any of it works for a viewer is unjudged until Joel watches it.

## 4. Where both cutters fall short of the references

- Shots about 2–3 s against Makeshift's 1 s (speaker layout). This is mostly the source: long single-speaker lines.
- Whole games run 156–202 s against 84 s / 143.5 s.
- No bell on many sales or locks; the references ring one at every sale.
- The speaker layout captions every line; no reference does.
- Board names truncated or overlapping; the references write the items as full words.
- No final board in unfinished games, and endings that run on or are cut short.
- Episodes: 20–56% silence against 11%, no game graphics, mono audio.

## 5. Pipeline defect or recording?

**Recording (not the pipeline):**
- room music under `6b90ef`;
- source mics clipping (`f9340e`, `0130bf`, `ecd0db`);
- games that never finish (`37c146`, `cae512`, `b7c11c`, `ecd0db`, `5718f1`);
- game logs that disagree with the speech (`d7678f` "One dollar?" logged as $5; `b5596f` opening bid);
- Gremlin's misheard multilingual replies (`cae512`, `f9340e`);
- dark or very close camera framing (`b7c11c`, `e1f767`);
- the camera off for the whole of `7506d8`;
- long stalls between items;
- no `format` or `guesser` field in the oldest events.

**Pipeline:** everything listed in §6. In addition, these need a decision rather than a fix:
- the uncut episode;
- caption policy per layout;
- the whole-game length rule.

## 6. Fixes worth making now (new pipeline)

The four groups touch disjoint files, most valuable first. Each can be checked by re-running the same-picks runners and stock `produce-session.ts` on the eval copies (keys unset).

### Group 1: results, holds and edges in the cutter

**Files:** `engine/src/render/autoedit.ts`

**Problems:**
- Result cues (sale, lock, win, solve) are logged 0.5–1 s after the deciding line, so they fall in removed gaps and lose their bell. That is 1/3, 1/7, 2/6 and 1/5 in the sessions above.
- The closing hold can run into the next sentence and end inside a word (`13dad1` "Ryan") or on a new question (`b7c11c`).
- Beat-widening moves a cut 1.5 s into a span with no words (`6b90ef` opening), and edges land inside words (`ecd0db`, `e1f767`).

**Change:**
- Keep each game result inside the cut: extend the cut by at most about 1.2 s to cover it, or snap its cue to the end of the kept line, the way studio already moves bids to the words. Widen `inCut` to match.
- Fix the `nextWord` filter at `:273` so a span that starts before the old end still caps the hold, and never extend past the start of a new sentence.
- Widen only toward spans that contain words.
- Never end a cut inside a word in `words.json`.

**Re-render:**
- `37c146` (whole game, ai-wins);
- `b6e509` (whole game);
- `13dad1` (Jake);
- `b7c11c`;
- `6b90ef` (samurai);
- `731f3d` (whole game);
- `f77276` (ai-insists).

**Check:** bell count equals kept sales (spectrogram); last caption complete; first word under 2 s on samurai.

### Group 2: what is drawn and how loud

**Files:** `engine/src/render/speaker.ts`, `engine/src/render/studio.ts`, `engine/src/render/render.ts`

**Problems:**
- Overlapping captions are drawn at one spot (11–12 pairs per whole game).
- Slot labels and list names are truncated or overlapping (`studio.ts:230` `.slice(0, 17)`, the speaker ranking row).
- Studio Who Am I shows the first card of the session (`:305-313`) and no stamps, score or reveal.
- No limiter: true peaks up to +1.4 dBTP.

**Change:**
- Give the second speaker's caption a second row, or hold it until the first clears.
- Fit names to their column: wrap to two lines or shrink the font, and ellipsize per column, never across columns.
- Studio Who Am I: take the card for the round that contains each moment; draw yes/no stamps and the reveal picture in the empty lower frame.
- Add `alimiter` (−1 dBTP) after the Short mix. Optionally add `loudnorm` to −14 LUFS so Shorts stop ranging from −9.7 to −17.7.

**Re-render:**
- `424877` and `b5596f` whole games (captions, ranking board);
- `731f3d` whole game;
- `6b90ef` samurai (list names);
- `e1f767` humans and `0130bf` Iron Man (Who Am I studio);
- `0130bf` who-2 (peaks).

### Group 3: the whole-game span and the produce outcome

**Files:** `engine/src/render/whole-game.ts`, `engine/src/produce.ts`

**Problems:**
- Rankings open on pre-game talk (`shortSpan` returns null outside blind-auction): 6.1–8.3 s before the first item, and a mic check in `13dad1`.
- The span runs to the session's last line: 54 s of tech talk in `f9340e`, the glitch talk in `731f3d`.
- The Who Am I card ending counts from `finished`, not the reveal, so it cuts `0130bf`'s reaction.
- `b6e509` is 182 s, over 180 s.
- The id gets `-again` whenever `edits/<id>.json` exists (`:458`, `:486`). Every re-run therefore mints a duplicate whole game and a full re-render (about 90 min in `41a022`). This bypasses the M6 `-r<k>` revision logic.
- `produce.ts` says "Nothing in this session was worth a Short" when the real reason is "no model key" or "format has no rule-built Short". That is 7 sessions.

**Change:**
- Start every whole game at the reader's first item.
- End it at the last result plus the first reaction exchange, capped at about 10 s or the next non-game line.
- For Who Am I, count the card ending from the reveal line.
- Cap the rendered length (not the speech seconds) at 175 s, and say the rendered seconds in `why`.
- Give the whole game a stable id and let the stage and revision logic decide rebuild or fork.
- In `produce.ts`, report the real reason in the status line.

**Re-render:**
- `13dad1`, `424877`, `731f3d`, `f9340e`, `b6e509` whole games;
- `0130bf` who-2;
- `41a022` run twice to confirm no `-again`.

### Group 4: claims and packaging text

**Files:** `engine/src/editing/evidence.ts`, `engine/src/episode.ts`

**Problems:**
- The claim check rejected true or harmless titles:
  - `37c146` "AI wins a karate guy for $1…": the sale is logged 0.9 s after a cut, so the ledger said it was not shown, although the board and the line show it.
  - `e1f767` "AI says Joel's win should not even count": "AI … win" was read as Gremlin winning.
  - `0130bf` "Can Gremlin beat…?": a question.
- Episode fallbacks:
  - the thumbnail is the first three words of the title ("GUESS THE TOP", "BUILD YOUR DOOMSDAY", "GUESSING SCALE BATTLE:");
  - the description equals the title;
  - Gremlin captions join sentences with no space ("door.One");
  - chapters are missing for auctions (`chaptersFor` reads only `round`).

**Change:**
- Count a ledger result as shown when it lands within about 1.2 s after a kept cut end, matching Group 1.
- Treat a question title as making no claim.
- Attribute "X's win" to X, not to the subject before it.
- Episode: build the thumbnail text from whole words up to a natural break (drop a trailing colon, keep the noun or number).
- Add a space after a full stop between joined reply sentences.
- Make chapters from `itemNumber` when there is no `round`.

**Re-check:** these need no render.
- Re-run the edit stage only for `37c146`, `e1f767`, `0130bf` and check `packaging[]`.
- Re-run the episode stage only for `5718f1`, `d7678f`, `ecd0db` and check `episode.json`, `thumb.jpg` and `episode.ass`.

**Not fixed now:**
- rule-built Shorts for guess-number, scale-battle, top-ten and the early simultaneous Who Am I (no `guesser`);
- studio boards for those formats and for blind-ranking;
- an episode that draws the game;
- camera-off detection;
- render time.

## 7. Cost of a model-picked evaluation (estimate, not run)

**What one session would call** (`engine/src/render/moments.ts` and the code it uses):
- **Picker.** One call to `PICKER_MODEL` (`anthropic/claude-sonnet-5.5`).
  - The system prompt `PICK` is 5.3k characters plus the channel taste file.
  - The user message is the numbered session plus game notes and the ledger.
  - It proposes up to `count + 1` = 5 Shorts.
- **Reviewer.** One call per proposal: `REVIEW` (3.1k characters), plus the cut, plus the whole session again.
- **Whole-game colour/title.** One call (`chooseColour`, whole-game.ts), for blind-auction and blind-ranking only.
- **Episode title and description.** One call (`episode.ts:228`).
- **Faces.** `choosePoses`, through `think()` (small model), in batches of 10 turns.

**Tokens.** The 19 sessions hold 10,529 transcribed words, 554 a session on average (152–1,142). With line markup, game notes and the ledger, a session script is about 2–3k tokens.

| Call | Input tokens | Output tokens |
|---|---|---|
| picker | about 5k | about 1k |
| reviewers (×5) | about 4k each | about 0.4k each |
| whole-game call | about 3k | about 0.5k |
| episode call | about 3k | about 0.3k |
| **per session** | **about 31k** | **about 4k** |

**Prices.**
- `claude.ts` lists Sonnet 5.x at $2 in / $10 out per million tokens: about $0.10 a session.
- At $3 / $15 (if fal or OpenRouter charge list-plus): about $0.15 a session.
- Pose calls on Haiku 5.5 ($0.1 / $0.5) add well under a cent a session.

**Total for the 19 sessions:**
- **about $1.90–2.90, with a budget of $3.50 to allow for retries** and a second run of any failed JSON;
- about 160–170 calls.
- For comparison, the at-recording runs measured $0.81 for 95 calls, about $0.047 a session. Today's picker reviews more candidates.
- Rendering the picked Shorts needs no model, but takes hours on this machine (studio matte).
- Confirm current prices before running. Nothing was called for this report.

## 8. What still needs Joel

- **Watch and listen** to the samples in §9. Nothing has been heard. Joel's ears are needed to judge:
  - whether reactions land;
  - whether Gremlin is audible at −18 dB under Joel (`f9340e`);
  - whether the bells land;
  - whether Whisper heard right.
- **Decisions:**
  - caption policy (the studio shows none, the speaker layout shows all);
  - whole-game length (the rule keeps all the talk);
  - whether an uncut episode is wanted;
  - whether long Who Am I picks should use the studio layout before Group 2 lands.
- **Picks and titles** need a model run (§7). Every pick compared here is the model's from November.

## 9. Watch these first

1. `evidence/editorial/2026-11-27-19-39-08-f9340e/new/is-paying-14-for-a-pizza-guy-ever-worth.mp4` (33 s, studio).
   - Same cut as the old one minus a stray bell.
   - Bid every 1–2 s from $3 to $14, sale at 21.6 s, ends on Gremlin's line.
   - The closest of all outputs to the reference rhythm, by the numbers.
2. `evidence/editorial/2026-11-25-03-20-26-d7678f/new/whole-game.mp4` (156 s, studio).
   - Item card at 0 s, persistent bunker board, final board held 13.4 s.
   - Also shows the missing dog sale.
3. `evidence/editorial/2026-11-27-19-46-20-6b90ef/new/samurai-studio.mp4` (82 s), against `old/samurai-studio.mp4`.
   - Cleaner middle and Joel's last line kept, but the slower opening (Group 1).
4. `evidence/editorial/2026-11-15-18-08-40-f77276/new/np-make-the-ai-deal-the-cards-it-refuses--speaker.mp4` (30 s), against old.
   - The ending the reviewer asked for, now kept.
5. `evidence/editorial/2026-11-19-03-35-00-424877/new/whole-game-again.speaker.mp4` (86 s), against `old/whole-game.speaker.mp4` (45 s).
   - Payoff kept, but a slow hello opening and overlapping captions (Groups 2–3).
6. `evidence/editorial/2026-11-21-01-07-14-0130bf/new/is-iron-man-a-superhero-with-no-superpow.studio.mp4` against `old/…speaker.mp4`.
   - Studio Who Am I with sound off, to judge what Group 2 should draw.

## 10. After the fixes

Added 5 Dec 2026, after the four groups in §6 landed. Commits on `personal-studio` (none pushed yet):
- Group 1: `dde92af`, repaired by `69da329`;
- Group 2: `0b90142`;
- Group 3: `0af8382` and `49d3113`, plus the test `02f4a74`;
- Group 4: `5df1664`, repaired by `8b3e583`.

Every re-render is in `evidence/editorial/<sessionId>/fixed/` (Group 1's review re-renders in `<sessionId>/g1-review/`). They were made the same way as the evaluation: eval copies, keys unset, `YAPPED_STT=local`, `HF_HUB_OFFLINE=1`, $0, nothing posted. `evidence/editorial/README.md` lists them in watching order.

The same limits apply as before: frames, spectrograms and numbers, no listening. I looked again at these myself for this section: `13dad1` Jake last 3 s and whole-game first 4 s, `6b90ef` samurai first 3 s, the `424877` board before/after, the `731f3d`, `f9340e`, `b6e509` and `41a022` whole-game last 12 s, the `0130bf` Iron Man and `e1f767` humans before/after frames, the `5718f1` episode thumbnail, and the loudness files of every render. The rest is from each group's report and its reviewer, which checked the claims against the code and the files.

**Read this first: no single video shows all four fixes.** Each group re-rendered its own cases, while other agents were changing the render files.
- Group 2's renders (`samurai.studio`, `whole-game-again.speaker`, `wi-fi`, `iron-man`, `who-2`, `humans`) re-render the **old new-cutter edit JSONs**, so their cuts have none of Group 1's or Group 3's changes.
- Group 3's `g3-*` renders for `424877`, `13dad1` and `731f3d` were made before Group 2's commit (file times 03:36–03:44 against 04:11), so they may still draw overlapping captions, and `13dad1`'s has a true peak of +0.6 dBTP with no limiter.
- Group 1's renders picked up some of Group 2's and other agents' uncommitted render changes, and none of Group 1's repair (`69da329`) except the two `g1-review` videos.
- A fresh `produce-session.ts` run of the 19 eval copies on the current branch would give one consistent set. It costs nothing but render time (hours, mostly the studio matte).

### What changed in the videos

**Group 1 (results, holds, edges).**
- **Result sounds.** Measured on spectrograms and by cross-correlating the cue against the Short's audio:
  - `37c146` whole game: 3 of 3 bells (was 1 of 3). `37c146` ai-wins: one bell at 7.54 s (was none).
  - `b6e509` whole game: 6 of 7 sales ring (was 1 of 7). The seventh sale's line was dropped by the whole-game plan.
  - `731f3d` whole game: 5 of 5 lock sounds (was 1 of 5).
  - `f77276` ai-insists: the win sound now plays on Gremlin's "Yes." at 4.41 s (was none).
- **Endings.** I looked at the frames:
  - `13dad1` Jake now ends "…real talent." then Joel's "All right." (`jake-last3s.jpg`), not inside "Ryan". 71.3 s, was 74.9 s.
  - `b7c11c` penthouse ends on Gremlin's "Pathetic.", without the unanswered "Do you make under thirty thousand?".
- **Opening.** `6b90ef` samurai starts back at 12.09 s (source). First word 1.65 s in (was 3.15 s). In `samurai-first3s.jpg` only the very first frame has an empty board; the budgets and the empty list are up by 0.5 s and the sword card by 1.5 s.
- **Cut edges.** Without rendering, across all 47–48 picks and whole games: from 1–27 cut edges inside a word per Short to 0.
- **Bids Whisper missed** (repair `69da329`, `6b90ef/g1-review/whole-game.speaker.mp4`, 135.8 s): Joel's "Four." (15.7 s) and "$2" (41.1 s) and the start of Gremlin's "Six." (43.9 s) are back on the audio track, peaks about −3 dBFS. The first version of the fix had cut them; the session log confirms them.
- **Loudness.** −11.0 to −17.0 LUFS, sample peaks −1.0 to −3.2 dBFS.

**Group 2 (what is drawn, how loud).**
- **Captions.** Overlapping speakers now stack on two rows. In `424877` "JOEL four" sits over "GREMLIN He's the undisputed best"; in `b5596f` Wi-Fi "Yep" sits over "You can't survive offline." (was "Yepive").
- **Board names.** `424877`'s ranking row was "MICHAEL JLEBRON JALARRY BIRD"; now each name is on two lines in its own column ("MICHAEL / JORDAN", "LEBRON / JAMES", `board-before-after.png`). `731f3d` reads "TIME / TRAVEL", "READING / MINDS", "TALKING / TO FISH". The `6b90ef` samurai list shows "Your childhood / teddy bear" in full.
- **Studio Who Am I.** `e1f767` round 3 now shows Deadpool and Ant-Man over the heads instead of Loki and Iron Man, with red crosses, a green tick, "JOEL 1 GREMLIN 1" and the Ant-Man reveal card (`humans.studio.moments.jpg`). `0130bf` Iron Man shows the ticks and cross, "JOEL 1 GREMLIN 0" and the "IRON MAN" reveal, and Joel no longer wears Rocket during Gremlin's turn (`iron-man.studio.moments.jpg`). With the sound off the round can now be followed: who was asked, yes or no, and the answer.
- **Levels.** Every Group 2 render has a true peak between −1.1 and −2.9 dBTP. `0130bf` who-2 was +1.4, `424877` was +0.8.

**Group 3 (whole-game span).**
- **Openings.** `13dad1` opens at 0.2 s on the producer's "First up: Ryan's World." over a "BLIND RANKING: YOUTUBERS" title (I checked `g3-whole-game.speaker.first4s.jpg`; was the mic check, item at 8.3 s). `424877` has "First up: Michael Jordan." at 0.4 s (was 6.4 s of hello). The `731f3d` Time travel card is up from 0.5 s.
- **Endings.**
  - `731f3d` ends on Joel's "Okay." under "FINAL RANKINGS | WHICH LIST WINS?" (I checked the last 12 s), without the glitch talk.
  - `f9340e` ends on the Rock line with the "Final Reveal" board held, not 54 s later on "It's kind of sluggish".
  - `b6e509` keeps the reaction to the category ("Your tiger is going to eat the parents." / "Oh my God.") over the final lists.
  - `0130bf` who-2-cohost keeps "Seriously? Nobody could have got that from your answers." with the Iron Man card.
- **Length.** All whole games are under 180 s: 80.2 s (`424877`), 157.9 (`13dad1`), 162.8 (`41a022`), 164.2 (`b6e509`, was 182.4), 165.5 (`f9340e`), 171.4 (`731f3d`). The plan's estimate of the played length ran 0–10 s above the file's length (174 against 164.2 s for `b6e509`), which is the safe side.
- **Re-runs.** `41a022` re-run twice reused `whole-game` in place, with no `-again` copy and no re-render.

**Group 4 (claims, packaging).** Mostly text, not pixels.
- The three titles the claim check had replaced now stand: `37c146` "AI wins a karate guy for $1…", `e1f767` "AI says Joel's win…", `0130bf` "Can Gremlin beat…?". Only `e1f767`'s shows in the video, on the studio board (`title-frame-1.5s.png`). The other two studio boards draw the game's name, so for them only the metadata changed.
- **Episodes.** `d7678f` has 0 glued sentences in its captions (was 26 caption lines; `caption-door-17.8s.png` reads "before the door. One dollar?") and 9 chapters, one per lot. The thumbnails read "GUESS THE TOP 10" (I checked it), "GUESSING SCALE BATTLE" and "BUILD YOUR DOOMSDAY BUNKER". The fallback description is now a sentence, not the title again.

### What did not improve, or got worse

- **Lines that are no longer kept.** Joel should judge these.
  - The samurai pick's closing "Yeah, this is pretty bad" and the `6b90ef` whole game's "The Fog Machine is just awful." are gone. §3 counted the first as a gain, but it came from the same hold bug as the Jake "Ryan" ending. Keeping such closers on purpose is the planner's job, and it does not do that yet.
  - `13dad1`'s whole game no longer ends on "Good game, my list is still right!" (48 s after the last rank). The 10 s ending cap cuts it.
  - Lines Whisper missed that are not in the session log are still cut when they fall outside a short gap between beats. Examples: `6b90ef` 193.9–194.8 s (mic −6 dBFS), and loud stretches in `13dad1`, `41a022`, `f9340e` and `5718f1`. Better local transcription would be the fix. It was not tried.
  - Bridged gaps also bring back logged off-game lines in `6b90ef` ("The producer is stuck…", "Yeah, let's just wait").
- **`41a022`'s whole game loses its intended last line.** Gremlin's reply was queued behind his previous line, so it played 3.4 s after its log time, and its logged text has a sentence the voice never said. Gremlin's captions in the edit run about 3.2 s ahead of his voice there. The span, worked out from those times, closes before "So I'm not sweating it." is heard: by the audio the video ends after "…dies when the fuel runs out.". The studio burns no speech captions, so the wrong captions don't show in this video, but the same fault would show in a speaker render. The fix belongs in `cohostLines` (`autoedit.ts`). It is not made.
- **`731f3d` opens on Gremlin's "Waiting on you to name something."**, not on the reader's "First up: Time travel.". The two play over each other on the voice track, and Whisper heard only Gremlin. Whether the reader can be heard under him needs Joel's ears.
- **`d7678f` whole game** ends on "you have no food." with the word still loud at the cut, because Joel's next word starts with no pause. It now ends at the quietest 10 ms (−15 dBFS) instead of on running speech. Whether the syllable sounds clipped needs listening.
- **`e1f767`'s "Joel's win" Short**: the score row reads 0–0 whenever it is on screen and is gone before the tick appears, so the 1–0 the title refers to is never drawn.
- **Studio boards are still small, with empty space below.** I looked at the `f9340e` and `b6e509` endings: the lists are small text in the top of the lower panel, and the lower ~55% of the frame is empty wood. "Final Reveal" still sits on Joel's face. `41a022`'s bunker board (from another agent's change) fills more of the panel, but the bottom ~25% is still empty.
- **New legibility costs of Group 2** (judgement): two-line titles are small (about 30 px); a wrapped mystery row pushes its column out of line with the other; a shrunk name looks smaller than its neighbours; the second caption row sits close above the first row's name tag.
- **Studio Who Am I plays no yes/no sounds.** Only the sale and win sounds are wired in the studio.
- **Loudness still ranges** from −11.0 (`13dad1` Jake) to −17.1 LUFS (`b5596f` whole game). Only peaks are limited; no normalisation was added. Episodes have no limiter: the `5718f1` episode's true peak is +0.5 dBTP (the source mics clip).
- **Sale bells still often ring over near-silence** at the end of the kept line, and Shorts still end in digital silence where the mic gate cut the room tone (the `d7678f` finding). Nobody owned this.
- **Not touched:** `f9340e`'s glitch talk inside the read-back ("I lost you there", "look into a bug"); glued "door.One" text in Shorts captions (fixed only in episodes; the cause is the live reply record); no chapters for `5718f1` and `ecd0db` (their formats log neither rounds nor lots); the `e1f767` cut-out with Joel missing from the frame (visible at 19.02 s in `humans.studio.moments.jpg`); the one-face studio puppet; no Short without a model for 7 of 19 sessions; orphaned `whole-game-again*.json` files left on disk.
- **Claim check, narrower than asked:** a question still counts as claiming a reversal or a price, and a plain "Gremlin beats Joel?" counts as a question that makes no claim.

### Remaining gaps against the references

| Reference | Now | Gap |
|---|---|---|
| First stake 3.1 s (Makeshift), 7.6 s (Last Picks); item on screen at 0 s | Whole games open on the first item at 0.2–0.5 s; samurai first word 1.65 s | Met for openings checked. `731f3d` opens on Gremlin, not the item. |
| About 1 s a shot (Makeshift) or one shot (Last Picks) | Speaker layout 1.5–3.3 s a shot; studio one frame | Unchanged. Mostly long single-speaker lines in the source. |
| 84 s (Makeshift) / 143.5 s (Last Picks top) | Whole games 80–171 s, all under 180 s | Auction whole games still 160–170 s. The rule keeps all game talk; a length target is Joel's decision. |
| A sound on every sale | 6/7, 3/3, 5/5 in the checked whole games | Close. Missing only where the plan drops the deciding line. Studio Who Am I has no yes/no sounds. |
| No captions; items written in full | Studio: no captions, full names. Speaker: every line captioned, now stacked and readable | Caption policy for the speaker layout is still Joel's decision. |
| Final board held ≥ 2.5 s, ending on a reaction or claim | Held in all checked whole games; endings on a reaction exchange | `41a022` loses its last line; `13dad1` loses its "Good game" closer to the 10 s cap. |
| Muted viewing works | Studio Who Am I now draws stamps, score and reveal | Studio auction board is small, lower frame empty. |
| Last Picks silence 11% | Episodes 20–56% silence | Unchanged: episodes are uncut by design. |
| Loudness | Shorts −11 to −17 LUFS, peaks under −1 dBTP | No normalisation; episodes not limited. |

**Judgement (awaiting Joel's review).** On what can be measured, the four fixes remove every pipeline fault §6 listed as a defect, except the `41a022` closing line and the cases Whisper missed. The biggest visible change is Studio Who Am I, which went from unreadable with the sound off to showing the round. The biggest open question is still whether a 160–170 s whole game holds a viewer at all, and that needs Joel to watch one. Nothing above says any of it is funny or works for a viewer.

## 11. Final set

Added 5 Dec 2026. §10 said no single video had all four fixes. This section is the one consistent set that answers that: every video was rendered again on one commit.

**Rendered on** `8e7427ce59de7751c11333cbbe78599dfddf96d8` (`personal-studio`, not pushed). On that HEAD `pnpm -s typecheck` exits 0, the core and engine suites pass (62/62 and 1462/1462) and the studio builds.

**How (tested with real recordings, re-edited offline).**
- A fresh copy of each real session (`scratchpad/eval/final/projects`); the real `projects/` folder was only read. The copy's old `edits/`, `episode/` and `produce.json` were moved aside to `*.at-recording`.
- Every model and voice key unset, `YAPPED_STT=local`, `HF_HUB_OFFLINE=1`. $0, no provider called, nothing posted.
- Two runs per session: stock `produce-session.ts` (whole game where a rule exists, plus the episode), then the same-picks runner `_eval-same-picks.ts` to re-cut the model's November picks. The picks run reused the stock run's whole game and episode. Where the stock run had marked `select:moments` done with no moments, only that stage record was dropped from the copy.
- Outputs: `evidence/editorial/<sessionId>/final/`. Each video has a contact sheet, first/last 3 s strips, a spectrogram, `ebur128`, `silencedetect`, `ffprobe`, the edit JSON and an analysis file. The run scripts are in `evidence/editorial/_final-tools-batch1/`.

**What the labels mean.** **Measured**: numbers from ffmpeg, the edit JSONs and `events/words.json`. **Seen**: frames I or the render agents looked at (I looked myself at contact sheets or frames of `6b90ef`, `f9340e`, `d7678f`, `0130bf`, `13dad1`, `731f3d`, `b5596f`, `e1f767`, `5718f1`, `b7c11c` and `7506d8`, which covers every format). **Judgement**: an opinion, waiting for Joel. **Needs Joel**: only listening or watching at speed can settle it. Nobody has listened to any of these videos.

### What changed since §10

Three commits landed after §10 and are in every video here:
- **`111ee26` loudness, Who Am I score and sounds, mystery board.**
  - Every Short and episode gets one fixed gain to −14 LUFS under the limiter, with true peak at or under −1 dBTP. Measured: every Short is −14.0 to −14.5 LUFS, true peak −1.0 to −5.1 dBTP (was −11.0 to −17.1 LUFS). The `5718f1` episode, +0.5 dBTP in §10, is now −1.9 dBTP.
  - Studio Who Am I draws the score after the solve and plays a ding or buzzer on each yes or no. Seen: `0130bf` who-2 shows ticks, crosses, the score and the IRON MAN reveal, and `e1f767` "Joel's win" now draws JOEL 1 beside the Iron Man card (§10: the 1–0 was never drawn).
  - The mystery board's lists are larger and "Final Reveal" is no longer on Joel's face. Seen in `6b90ef` and `f9340e`.
- **`54ace1a`** the score no longer blinks off for ~50 ms between a solve and its reveal.
- **`1bf8ab6`, repaired by `8e7427c`** Gremlin's captions follow his voice. In the 25 Nov sessions each reply's record was one sentence behind its sound and sentences were glued ("wins?Doctor's"). The edit now lines the record up with the words heard; glued sentences are split; a closing cut ends in the quiet before the next word. Only the speaker layout burns these captions, and every 25 Nov video here is studio, so the change shows in what is kept, not in on-screen text. (Speaker checks are in `<id>/final-fix/` and `<id>/review-fix/`, outside this set.)

### Per session

Lengths in seconds, loudness integrated LUFS / true peak dBTP, all measured. "WG" is the rule-built whole game, "ep" the episode. Problems are measured or seen unless marked.

| Session | Format, layout | Outputs (s, LUFS / dBTP) | Remaining problems |
|---|---|---|---|
| `6b90ef` | mystery $20 draft, studio | WG 136.0 (−14.0 / −1.4); samurai 67.4 (−14.3 / −1.5); ep 342.7 (**−15.9** / −2.1) | Episode 1.9 LU under target: its loudness record shows +6.7 dB gain, 1.6 dB more limiting and the same −15.9 before and after, which is not explained. Samurai: board empty for 0.5 s; teddy bear, flowers and Lamborghini land on the board in one jump at 43–45 s. Lower ~20% of the WG frame is empty wood. WG ends on "Yeah, this is pretty bad" with a 2.2 s hold; samurai ends on "The Fog Machine is just awful." (both lost in §10, back now). |
| `f9340e` | mystery $20 draft, studio | WG 156.0 (−14.0 / −3.2); pizza 33.1 (−14.0 / −5.1); cheat 50.6 (−14.0 / −4.2); ep 322.1 (−14.0 / −2.0) | WG: the Snoop Dogg sale ($2) is cut and has no sale sound; glitch talk ("you there, oh no") is still in the read-back, which sits on a static final board for ~54 s. Episode ends on Joel's off-game "It's kind of sluggish" with speech in the last 0.1 s. |
| `41a022` | bunker build, studio | WG 162.5 (−14.1 / −2.0); generator 35.6 (−14.5 / −1.0); ten years 60.9 (−14.0 / −5.0); flamethrower 40.3 (−14.1 / −2.3); ep 413.4 (−15.0 / −1.3) | WG still ends after "…dies when the fuel runs out."; "So I'm not sweating it." is not heard (whole-game.ts 10 s reaction cap; not fixed). Flamethrower ($6) and vending machine ($6) sales cut, no sale sound; Joel's "I pass" loses "pass". Flamethrower Short: no sale sound, item not drawn in Gremlin's room, ends in 2.57 s of digital silence. Ten years: 0.73 s dead air at 1.68 s. Generator true peak exactly −1.0. Episode −15.0. |
| `d7678f` | bunker build, studio | WG 162.1 (−14.0 / −1.6); dog 35.8 (−14.1 / −2.1); karate 38.7 (−14.4 / −1.7); water 34.3 (−14.0 / −1.8); ep 314.1 (−15.0 / −1.1) | **WG ends on running speech**: the last cut ends at source 303.62 s inside "food." and "Are you gonna eat the dog?" follows at 303.64 s; last 0.3 s at −11.3 dBFS. Worse than §10. The golden retriever sale ($1) has no sound in WG or dog. Dog starts on its first word at 0.00 s. Dog, water and karate end in 1.9–2.6 s of silence; water ends on "Next, a home cinema." Episode −15.0; no glued "door.One" text. |
| `b5596f` | bunker build, **studio** (was speaker) | WG 165.5 (−14.2 / −1.1); Wi-Fi 43.4; 20x food 72.7; outbids 33.4; water 21.0 (all −14.0 to −14.1); ep 418.4 (−14.4 / −1.1) | WG ends on running speech with no final-board hold (cut at the end of "tub.", next word 0.1 s later). Seen: at 2.5 s Joel's matte is a translucent ghost with a rectangular artefact; Joel's solo shots show the top of his head with his face behind the board title; a sliver of his cut-out shows in Gremlin's shots; the bunker items are small unlabelled icons. 20x food ends mid-sentence on the next lot's card; water ends in 2.23 s of digital silence. rembg matte: ~20 min for the WG. |
| `37c146` | bunker, stopped mid-game, studio | WG 78.8 (−14.0 / −1.3); ai-wins 16.9; i-dare 13.3; ep 130.4 (−14.4 / −1.3) | WG: 12 pauses of 0.9–1.6 s; ends with 1.18 s of silence over an open $2 bid (game never finished); the 36.3 s bell rings over digital silence. i-dare ends in 2.56 s of silence. Lower ~40% of the frame empty. Episode opens on ~4 s of black then an empty wall. All 3 sale bells present (correlation 0.65–1.0). |
| `b6e509` | mystery draft (parents), studio | WG 166.8 (−14.1 / −1.4); samurai 58.6; hug-a-sword 41.1; lasagna 22.3; flowers 20.1 (−14.0 to −14.2); ep 465.0 (−14.5 / −1.3) | 6 of 7 sales ring in WG (as §10). Samurai shows only the Final Reveal board, never an item card, and ends in 1.36 s of silence. Lasagna's board looks stale (the $5 tag while the talk says Joel has it); flowers' budget drops $12→$6 against a last tag of $5. Matte crops Joel's head; episode very dark (as recorded). |
| `424877` | blind ranking, basketball, speaker | WG 80.3 (−14.1 / −1.9); Iverson 26.8; ep 99.3 (−14.4 / −1.1) | Iverson ends in 2.56 s of digital silence. WG has 6 pauses over 0.7 s. Joel's full-frame shots are mostly hair, the board covers his lower face; board labels ~10 px. All 5 lock sounds placed. |
| `cae512` | blind ranking, superpowers (stopped), speaker | WG 72.4 (−14.1 / −1.1); mind-reading 25.6 (−14.0 / −1.5); ep 105.4 (−14.5 / −1.1) | WG burns Gremlin's live Chinese reply "不客气。" at 60.3 s; ends on a fragment then 3.0 s without speech over an unfinished board (pick 4/5). 6 pauses. Labels small. |
| `731f3d` | blind ranking, superpowers, speaker | WG 171.4 (−14.1 / −1.6); mind-reading 58.4; only-got-it-right 16.8; cry-for-help 29.1 (all −14.1); ep 250.7 (−14.4 / −1.4) | WG opens with Gremlin's "Waiting on you to name something." over the reader's "First up: Time travel." (seen: the caption and card are the reader's; **needs Joel** to hear whether the reader is audible). 7 pauses up to 1.24 s. Mind-reading and cry-for-help end on 1.9–2.7 s without speech. |
| `13dad1` | blind ranking, YouTubers, speaker | WG 164.5 (−14.0 / −2.0); i-created 24.4; Ryan's World 50.5; Jake 71.2; ai-insists 42.6 (all −14.0 to −14.1); ep 337.0 (−14.0 / −1.1) | **WG ends on running speech**: cut at 295.58 s after "…than you.", Joel's "Mark" starts at 295.59 s. "Good game, my list is still right!" still lost to the cap. Only 3 of 5 locks: Ryan's World and Cocomelon locks fall in dropped gaps; the Ryan's World Short has none. Seen: header still reads "MARK ROBER LOCK IT IN" at 5/5 locked. Ryan's World ends in 2.2 s of digital silence. |
| `0130bf` | Who Am I, turns, studio | who-1 53.2 (−14.1 / −2.0); who-2 108.6 (−14.1 / −1.8); iron-man 84.8; rocket 21.7; is-healing 85.8; can-gremlin 42.6 (−14.0 to −14.1); ep 348.0 (−14.4 / −1.9) | is-healing ends on Gremlin's cut-off live reply "You really think a s" with a lone "s" caption. iron-man, is-healing and can-gremlin end in 1.75–2.65 s of digital silence. 1.2–1.75 s quiet stretches inside both turns. who-1 ends on Joel's lead-in to the next round. Seen: board strip small, lower frame empty wood; matte fringe at Joel's shoulder. |
| `e1f767` | Who Am I, cards on heads, studio | humans 38.3 (−14.1 / −1.4); thanos 16.1; ai-says 9.9; ep 211.4 (−14.4 / −1.0). No WG (no rule for this format). | **Seen: the studio matte loses Joel** in most of his shots in humans (empty desk or a black blob, `humans.f07-f14s.png`), and in the Thanos and ai-says Shorts. Source frames show Joel in shot, so it is the matte. humans opens on an empty desk. Thanos and humans end in 2.5–2.6 s of near-silence. |
| `fc1d12` | Who Am I, simultaneous, episode only | ep 438.9 (−14.2 / −1.3) | No Short of any kind without a model. |
| `f77276` | Who Am I, simultaneous, studio | ai-insists 56.3; human-2 38.8; deal-the-cards 30.0 (all −14.2); ep 521.5 (−14.4 / −1.0) | human-2 ends on "Round three…" with the board resetting to Venom. deal-the-cards ends in 1.9 s of near-silence. ai-insists ends 0.1 s before Joel's next line. Grey matte smudges. Episode captions carry uncensored swearing. |
| `b7c11c` | guess the number, speaker | penthouse 41.3 (−14.0 / −1.9); ep 168.6 (−14.4 / −1.3) | Seen: Gremlin's guess shows as "20" against "$2 MILLION" and Joel's as unformatted "120000"; the guess row is ~20 px. Caption row starts "-paid" (split "well-paid"). Episode captions "200 ,000?". Episode opens on 1 s of black. |
| `ecd0db` | scale battle, speaker | meat 19.0 (−14.0 / −2.0); ep 127.2 (−14.2 / −1.1) | Title card wraps to 3 lines into the logo; board text 13–20 px; Gremlin's "Fine, pizza." not on the board; a caption repeats over cuts. Episode ends on running speech (the recording's end) and keeps off-game talk; 0 chapters. |
| `5718f1` | guess the top 10, speaker | Hawaii 47.1 (−14.0 / −2.0); Gremlin 25.9 (−14.0 / −1.7); ep 146.5 (−14.5 / −1.9) | Both Shorts end in 1.5–1.9 s of digital silence on the held board. Seen: slot names ~12 px at 1080 wide, "NOT ON IT: WASHINGTON, FL…" ellipsized. Captions carry a stray "•" from the reply text. 0 chapters. |
| `7506d8` | $20 auction, oldest engine, episode only | ep 192.4 (−14.5 / −1.5) | Seen: the camera track is the "camera off" placeholder for all 192 s, and the thumbnail uses it too; the pipeline packages it without noticing. Last chapter titled "Item 11". |

### What still falls short of the references

| Reference | Final set | Gap |
|---|---|---|
| Item on screen at 0 s; first stake 3.1 s / 7.6 s | WGs open on the first item at 0.1–0.5 s | Met. `731f3d` opens on Gremlin's line over the reader. |
| A sound on every sale or lock | Most kept results ring | Missing where a sale falls in a dropped gap: `f9340e` Snoop Dogg, `41a022` flamethrower and vending machine, `d7678f` golden retriever, `13dad1` two locks, `b6e509` one sale. |
| Ends on a reaction, final board held ≥ 2.5 s | Most WGs hold the board 0.5–2.5 s | Three WGs end on running speech (`d7678f`, `13dad1`, `b5596f`); `41a022` loses its closer; ~15 Shorts end in 1.5–3 s of digital silence (dead air the references never have). |
| 84 s / 143.5 s | WGs 72–167 s | Auction WGs still 156–167 s. A length target is Joel's call. |
| Items written in full, readable on a phone | Mystery lists readable at full size | Blind-ranking, top-10, guess-number and scale-battle boards use 10–20 px text (Judgement: likely unreadable on a phone). Studio boards leave the bottom 20–40% of the frame empty. |
| The host in frame | Speaker and most studio shots show Joel | `e1f767` matte loses Joel; `b5596f` shows the top of his head; matte fringes in `0130bf`, `f77276`, `b6e509`. |
| −14 LUFS | Shorts −14.0 to −14.5 | Met. Episodes −14.0 to −15.9 (`6b90ef` −15.9, `41a022` and `d7678f` −15.0). |
| Last Picks silence 11% | Episodes uncut | Unchanged by design. |
| A Short from every session | 12 of 19 sessions get a rule-built WG | 7 sessions (guess-number, scale-battle, top-10, early Who Am I, oldest engine) get no Short without a model. |

### Decisions waiting for Joel

- **Watch and listen** (nothing here has been heard): the six videos at the top of `evidence/editorial/README.md`. In particular: whether the three running-speech endings sound cut off; whether the reader is audible under Gremlin in `731f3d`; whether the episode limiting on clipped mics is audible; whether the ding and buzzer levels sit right under speech; whether the bunker and mystery whole games hold a viewer at 156–167 s.
- **Is the studio layout right for `b5596f`?** It moved from speaker to studio here, and its matte ghosts and crops Joel. Same question for `e1f767`, where the matte loses him.
- **Whole-game ending rule:** the 10 s reaction cap costs `41a022` "So I'm not sweating it." and `13dad1` "Good game, my list is still right!". Longer cap for the closing reply, or keep it?
- **Whole-game length** (auctions 156–167 s against 84–143.5 s references) and **caption policy** (speaker shows all, studio none): unchanged from §8.
- **Uncut episodes:** still 20–56% silence, and some end on off-game production talk (`f9340e`, `ecd0db`).
- **Swearing in captions** (`f77276` episode): censor or keep?
- **Model run** (§7, about $2–3): needed for picks, titles, and any Short for the 7 sessions without a rule.

**Judgement (awaiting Joel's review).** On the numbers, loudness is now uniform and Studio Who Am I can be followed with the sound off. The faults left are mostly at the edges of a cut: endings that run into the next word or fall into digital silence, and results whose line the plan dropped. The studio matte is the largest visible fault. Nothing above says any video is funny or holds a viewer.

## 12. Long-form episodes as edits

Added 5 Dec 2026. Joel: "Retain raw recordings, but make public long-form episodes properly edited rather than automatically preserving technical dead time and housekeeping." §11's episodes were uncut (20–56% silence) and three missed −14 LUFS.

**Code** (`1e6e482`, `59ce2b1`; rules in `engine/src/episode-edit.ts`).
- The public `episode.mp4` is an edit. Every silence of 1.2 s or more is tightened to 0.45 s after the last word and 0.35 s before the next. Silences are cut down, never removed whole.
- Housekeeping is taken out as whole lines. It counts only when a creator line of 12 words or fewer is all housekeeping (mic checks, waiting on the app or the producer, glitch or bug talk, the pace and the edit, the game called broken). The cohost's housekeeping answer goes with it.
- What the creator left out or flagged as a bad take is now cut out of the middle, widened to whole lines. Before, it stopped the episode being made.
- A restarted game (an `intro` after play had moved on) is taken out. Nothing in the dataset restarts.
- Some things are never cut:
  - a word (every word heard is protected, including fragments);
  - a sound that is not a word (mic or cohost track ≥12 dB over the room between words);
  - a result (sale, lock, solve, reader line, game sound, from 0.2 s before to 1 s after).
- A housekeeping run is kept when:
  - the cohost answers it in words that are not housekeeping ("I know, just…"), or
  - a result falls inside it, or
  - someone talks over it.
- The edit starts and ends on speech.
- The episode and an uncut render come from one composite in one ffmpeg run:
  - The uncut render is `episode.uncut.mp4`: from just before the first word to just after the last, nothing removed, never offered for posting.
  - The raw tracks stay in `tracks/`.
  - The picture is cut by `select` on the 1/30 s grid. The sound is cut by `atrim` per piece, with a 20 ms fade at every join.
  - Captions and the score for the edit are rebuilt from the words it keeps, on its own clock.
  - `aselect` passes every frame in the local ffmpeg 8.0.1 (even with `e=0`), so it is not used.
- `episode/episode.edit.json` holds:
  - every piece kept;
  - every stretch removed, with its reason and what it was;
  - seconds per reason, which add up to the recording;
  - camera-off spans on both clocks;
  - both loudness results.

  `episode.json` gains `edit` (these sums) and `cameraOff`.
- **Camera off.** The camera is looked at once a second over the uncut stretch. A run of 5 or more looks that are black (spread < 10), or unchanged by < 0.3 YDIF at one brightness, is a span. The 0.3 threshold is measured: 7506d8's card is under 0.3 in 190 of 190 looks, real rooms in 2–3 of 132–467. The `< 1` threshold `publish/camera.ts` uses for Shorts would have flagged 5 spans of 6b90ef's dark, still room.
  - A partial span puts a warning in `episode.json` worded so it does not hold the session's Shorts, plus `cameraOff` spans.
  - Segment videos write `segment.edit.json` with the same spans.
  - `posting.ts` now holds an episode or segment with any such span from autopilot (`publish/camera.ts longCameraOff`).

**Rendered** on `1e6e482` (13dad1 again on `59ce2b1`), from fresh copies of the real sessions (`scratchpad/p3ep/projects`). All keys unset, `YAPPED_STT=local`, $0, nothing posted. Outputs are in `evidence/editorial/<id>/p3-episode/`:
- edit, uncut and thumbnail;
- `ebur128` and `silencedetect` (−45 dB, ≥0.5 s) for both;
- contact sheets, first/last 3 s strips;
- the edit JSON;
- `episode.analysis.txt`, with a click check at every join.

**Measured** (s; loudness integrated LUFS / true peak dBTP of the edited file; "silence" is total/longest silencedetect seconds in edit vs uncut):

| Session | Recording | Uncut | Edited | Cut % of uncut | Taken out (s) | Loudness | Silence edit vs uncut |
|---|---|---|---|---|---|---|---|
| 7506d8 | 192.4 | 192.4 | 175.2 | 9% | dead air 17.2 | −14.2 / −1.3 | 42.4/1.7 vs 60.4/3.5 |
| f77276 | 521.9 | 521.5 | 436.3 | 16% | dead air 83.0, start 2.6 | −14.4 / −1.4 | 67.7/1.4 vs 151.9/3.3 |
| fc1d12 | 439.1 | 438.9 | 355.3 | 19% | dead air 82.9 | −14.2 / −1.9 | 66.7/1.4 vs 154.4/6.0 |
| e1f767 | 214.4 | 211.3 | 148.0 | 30% | dead air 63.4 | −14.4 / −1.8 | 39.1/1.6 vs 101.4/5.1 |
| cae512 | 115.8 | 105.3 | 84.7 | 20% | dead air 20.6 | −14.0 / −1.9 | 10.2/1.8 vs 29.5/3.6 |
| 37c146 | 133.2 | 130.4 | 85.4 | 35% | dead air 41.2, empty opening | −14.3 / −1.8 | 31.0/2.6 vs 73.8/6.4 |
| 731f3d | 254.2 | 250.7 | 194.7 | 22% | dead air 33.4, set talk at end 25.6 | −14.5 / −1.3 | 35.1/2.2 vs 77.8/3.4 |
| b5596f | 421.0 | 418.4 | 366.1 | 13% | dead air 52.1 | −14.4 / −1.9 | 68.1/2.1 vs 121.1/3.6 |
| b7c11c | 174.8 | 168.6 | 142.5 | 15% | dead air 25.3 | −14.2 / −1.9 | 28.4/1.5 vs 54.4/2.6 |
| b6e509 | 468.4 | 465.0 | 393.5 | 15% | dead air 71.6 | −14.3 / −1.9 | 68.3/1.9 vs 142.2/6.5 |
| 13dad1 | 338.5 | 337.0 | 298.8 | 11% | dead air 32.4, mic check 5.3 | −14.0 / −1.8 | — |
| ecd0db | 130.3 | 127.2 | 86.4 | 32% | housekeeping 21.0 (the pace lecture), dead air 12.1, set talk at end 7.7 | −14.4 / −2.1 | 12.7/1.3 vs 29.1/2.6 |
| 5718f1 | 150.7 | 146.5 | 120.0 | 18% | dead air 26.5 | −14.2 / −1.7 | 20.9/1.5 vs 43.6/3.1 |
| 424877 | 102.2 | 99.3 | 87.8 | 12% | dead air 11.4 | −14.3 / −2.1 | 9.2/1.6 vs 19.2/3.0 |
| 0130bf | 359.7 | 348.0 | 256.7 | 26% | dead air 69.0, set talk at end 32.7 | −14.3 / −1.3 | 33.7/2.3 vs 105.3/6.6 |
| 41a022 | 414.0 | 413.4 | 368.6 | 11% | dead air 44.1 | −14.0 / −2.2 | 29.2/2.9 vs 71.3/3.0 |
| d7678f | 317.5 | 314.1 | 257.1 | 18% | dead air 57.0 | −13.8 / −1.4 | 26.4/2.3 vs 78.2/4.4 |
| f9340e | 341.5 | 322.1 | 247.4 | 23% | dead air 59.1, mic check 8.0, set talk at end 7.6 | −14.0 / −1.2 | 38.4/1.6 vs 97.4/5.4 |
| 6b90ef | 356.2 | 342.6 | 169.5 | 51% | dead air 117.9, waiting on the producer 55.2 (three runs) | −13.9 / −1.5 | (the clipped mic never falls under −45 dB) |

- **Loudness.** Every edited episode is −13.8 to −14.5 LUFS with true peak −1.2 to −2.2 dBTP, and every uncut render is −13.6 to −14.5. §11's 6b90ef −15.9, 41a022 −15.0 and d7678f −15.0 are now −13.9, −14.0 and −13.8: `72ed467`'s oversampled limiter and slope-corrected gain step, re-measured here with ebur128. No deviation over 0.5 LU remains.
- **Joins.** 0 clicks at 570 of 571 joins by the check in `episode.analysis.txt`. The exception is 41a022 at 34.13 s in the edit: a single step of 0.0105 (about −40 dBFS) in a −67 dBFS room, 0.08 ms after the join. The fade there should leave it near zero, so it is most likely AAC ringing at the fade's start. Inaudible? Needs Joel's ears.
- **Words.** On the plans for all 19, no dead-air removal overlaps a word heard (after zero-length words were given a duration). Picture and sound lengths match (e.g. 424877: 2635 frames = 87.833 s, sound 87.82 s).
- **Camera off.** 7506d8 is flagged for the whole episode, as before. No other session has a span at 1 look/s with the 0.3 threshold.
- **Seen** (contact sheets 424877, 6b90ef; first 3 s of 13dad1): captions follow the kept words.
  - 13dad1's first render opened on 0.5 s of Joel looking down, then a jump past the mic check. Fixed in `59ce2b1` and re-rendered; it now opens on Gremlin's line.
  - Still left in 6b90ef: "Hello. Are you there?", "Why is the game so slow?" and "gonna get it, just hang on." are housekeeping the rule does not catch (not all-housekeeping by its words, or not the creator's).

**Needs Joel.** Nobody has watched or listened to these.
- Whether the tightened pauses (0.8 s left where there were 2–4 s waits for Gremlin) feel real or rushed. Edit length is now 49–91% of the uncut. 6b90ef halves, mostly the producer stalling.
- Whether any silent face reaction he wanted was in a removed silence: only sound is protected, not picture.
- The 41a022 join at 34.1 s.
- Whether the housekeeping rule should be stricter or looser.

### 12.1 After the review of the episode edits

Two reviewers checked §12 against the code and the files. What they found, and what changed (`engine/src/episode-edit.ts`, `engine/src/episode.ts`, `engine/src/produce.ts`, `engine/src/publish/routes.ts`):
- **A cut split a word.** In 6b90ef a housekeeping cut fell at 251.77 s, inside "do" of "What do we wait? What are we waiting on?": the episode played "What d-". The run's line ran on from the line before it with no pause, but the cut was placed in the gap between the lines' own times. A housekeeping run is now measured by the stretch of speech it is in; a line of someone else's in that stretch keeps the run. 6b90ef keeps the whole line and the cohost's "Let's just wait a second.", and the 38 s stall after it is tightened as dead air. Checked: every piece boundary of all 19 new plans against every word in `words.json` (10,529 words): none inside a word (the old plans had this one).
- **Game talk caught as housekeeping.** "hold on", "bug", "stuck", "testing", "connection", "loading", "mic", "I hear you", "wait a second", "waiting for", "the pace", "not working" matched on their own. Each phrase now names the app, the set or the recording ("The producer is stuck", "my mic", "hold on for a second"). "Hold on, let me think.", "Is it a bug?", "I'm stuck, give me another clue." are kept (tests). The dataset's runs are unchanged except the two below.
- **ecd0db's answer left hanging.** The 21 s about how the edit will pace it was cut, but Gremlin's "Editing doesn't fix a bad score." 6 s later was kept. A run now stays when a line within 20 s comes back to what it was about (edit, pace, mic, producer...). ecd0db's edit is 107.4 s instead of 86.4 s and keeps the lecture. The other choice, cutting Gremlin's line too, would take his bid with it.
- **Sign-off cut as "talk about the set".** 0130bf ended on "Five seconds?" without Joel's "we'll see you in the next one". The episode no longer ends on a sign-off line (the Shorts' rule still does). 0130bf now ends on "a salad leaf" (269.1 s, was 256.7 s). The after-end reason now quotes the line it ends before (731f3d: "All right, say something again I want to show the coder the glitch...").
- **Low rumble kept as a sound.** 6b90ef kept 1.3 s of room rumble in the middle of the stall as a protected sound. Track levels for the sound check are now taken above 150 Hz: the rumble falls under the threshold, a voice-band sound does not. 6b90ef is 165.7 s (was 169.5 s).
- **Restarts.** A second opening now counts as a restart only when it is the same game (format and title) and nothing was decided in the first try. Results inside are protected.
- **Camera-off slivers.** A span cut into slivers under 0.5 s each by the tightening disappeared from the record. The parts are now joined before the 0.5 s rule.
- **Picture and sound drift.** The uncut render now starts on the 1/30 s grid, so `select` and `atrim` cut at the same frames whatever the start, and the edit never ends past the uncut. Measured: the re-rendered edits have exactly editedSec × 30 frames (ecd0db 3222, 0130bf 8073, 13dad1 8963, 41a022 11034, d7678f 7694). 6b90ef is one frame short at the very end, as is its uncut: the camera track ends there.
- **Old episodes.** `STAGE_VERSIONS.episode` is now 4 and `segment` 2, so produced sessions are made again as edits with their camera-off record. The episode stage records `episode.uncut.mp4` and `episode.edit.json` as outputs. An episode a post already names is still held, not remade.
- **Review card.** The Publish card of an episode or segment with a partial camera-off span now says so (it was only autopilot that held it).

Re-rendered (same scratch copies, keys unset, $0), the old renders moved to `p3-episode.aside-pre-review/`:

| Session | Edited before → now (s) | Loudness edit / uncut (LUFS, dBTP) | Click joins |
|---|---|---|---|
| 6b90ef | 169.5 → 165.7 | −14.3 / −1.8, −14.2 / −2.2 | 0 of 42 |
| ecd0db | 86.4 → 107.4 | −14.1 / −1.6, −14.2 / −1.8 | 0 of 12 |
| 0130bf | 256.7 → 269.1 | −14.4 / −1.2, −14.1 / −1.2 | 0 of 48 |
| 13dad1 | 298.8 → 298.8 | −14.0 / −1.4, −14.1 / −1.4 | 0 of 29 |
| 41a022 | 368.6 → 367.8 | −14.1 / −2.3, −14.1 / −2.0 | 1 of 30 (34.10 s, as before) |
| d7678f | 257.1 → 256.5 | −13.8 / −1.4, −14.0 / −1.5 | 0 of 30 |

The other 13 were not re-rendered. Their new plans differ from the renders by 0.2 s or less (frame grid and the sound filter), except for the after-end reason text. Not seen or heard by anyone: the 6b90ef spectrogram at the old cut (edit 136–146 s) shows the line ending in its own decay. That is a measurement, not a listen.

## 13. Phase 3: final pre-recording set (5 Dec 2026)

Added 6 Dec 2026, after the last round before Joel records. Numbered 13 because §12 (the episode edits) was added in the same round.

**Three arms, the same 19 sessions.**
- **A, old picker and old renderer:** `evidence/editorial/<id>/old/`, what the pipeline made at recording time. Not re-rendered.
- **B, the same picks through the new editor:** `evidence/editorial/<id>/p3-same/`. The November model picks re-cut and rendered on `ff60331` with every key unset ($0). `fc1d12` and `7506d8` have no November picks and ran stock `produce-session.ts`. Summary: `evidence/editorial/p3-summary-same.json`.
- **C, the full new AI pipeline:** `evidence/editorial/<id>/p3-model/`. The model picker and reviewer, the whole-game colour and title call, the episode title and the edit's face calls, over fresh copies, then rendered with no key. Summary: `evidence/editorial/p3-summary-model.json`. The summary's `commit` field says `ef3c75e`, but it was set by hand (`P3_COMMIT`): every pick, which is what builds the edits, and the renders of `f9340e`, `13dad1`, `b6e509` and `b5596f` started before `ef3c75e` was committed (18:25 local, 5 Dec), on a checkout shared with other agents. The `ff60331..ef3c75e` diff touches only scheduling, posting and the stand-in script, not editing or rendering, so the output is most likely the same as a render on `ef3c75e`, but that was not re-run to check. The render logs of `6b90ef`, `424877` and `b7c11c` are from a 0-second reuse run at 03:16 on 6 Dec; their original render logs were overwritten.

**How the numbers were made.**
- Arms B and C come from the summary files, the cut audit (`engine/scripts/_cut-audit.ts --no-produce`; for C I ran it on the arm's own scratch copy, keys unset) and ffmpeg on the rendered files.
- For all three arms I re-measured every video the same way: `ebur128` over the whole file, and `silencedetect` at −35 dB / 0.3 s over the last 10 s for the silent tail.
- Arm A's clipped words are its `old/*.json` cuts checked against today's `events/words.json` with the audit's rule (an edge more than 0.02 s inside a word). The transcript may have changed since recording, so treat A's figure as approximate. Arm A's sounds were not audited the same way.
- Arm A leaves out the four test renders in `old/` (`builds-test*`, `puppet-test*`).
- Scratch: `scratchpad/p3report/` (`arms.cjs`, `rows.json`, `tails.json`) and `scratchpad/p3c-audit/`.

Nobody has watched or listened to any of these videos. Contact sheets of `d7678f`, `f77276`, `b6e509`, `5718f1` and `0130bf` (arm C) were looked at.

### The arms side by side

"Short" means a rendered vertical video of any kind: moments, rounds, lists and whole games, not episodes.

**A: old picker, old renderer**

| Measure | Result |
|---|---|
| Shorts | 67 in 17 sessions (`fc1d12` and `7506d8` had none) |
| Strategies | not recorded |
| Clipped words | 154 cut edges inside a word, in 29 of the 36 Shorts with an edit file |
| Silent tails | 20 Shorts end in 1.5 s or more of silence (longest 2.63 s) |
| Missing sounds | not audited this way (§3 and §6 found Shorts where only 1 of 3, 1 of 5 or 1 of 7 results rang) |
| Loudness | −17.6 to −9.7 LUFS; 35 Shorts peak above −1 dBTP (highest +2.0) |
| Layout | 61 speaker, 5 studio, 1 other |

**B: the same picks, new editor ($0)**

| Measure | Result |
|---|---|
| Shorts | 74 in 19 sessions |
| Strategies | 44 moments, 20 complete challenges, 10 extended challenges |
| Clipped words | 0 cut edges inside a word; 1 split sentence (`fc1d12` round 2, known) |
| Endings the audit cannot see | some Shorts end on a fragment that is in the recording itself, so the word and sentence audit passes them: `0130bf` "is-healing-a-superpower…" still ends on Gremlin's cut-off "You really think a s" with a lone "s" caption, as in §11. B was not checked Short by Short for this |
| Silent tails | none of 1.5 s or more; longest 1.48 s (final-board holds in `d7678f`, `731f3d`) |
| Missing sounds | 172 of 174 rung. The 2 are one duplicate lock event in `5718f1`'s log |
| Loudness | −14.5 to −14.0 LUFS, true peak at or under −1.2 dBTP |
| Layout | 34 studio, 40 speaker: 22 because the studio has no board for the format (rankings, guess the number, scale battle, top ten, `7506d8`), 18 because the cut-out keeps a head without shoulders or body (`37c146`, `b6e509`, `e1f767`, `fc1d12`, one of `b5596f`) |

**C: the full new AI pipeline**

| Measure | Result |
|---|---|
| Shorts | 71 in 19 sessions (39 model moments, 32 rule-built rounds, lists and whole games) |
| Strategies | 39 moments, 22 complete challenges, 10 extended challenges. The picker's own claim was overruled by the game record 7 times (e.g. `b7c11c`'s 71 s pick claimed extended, counted as a moment) |
| Clipped words | 1: `13dad1` "is-jake-paul-actually-a-good-youtuber" ends on "He's an" inside "entertainer."; 1 split sentence (`fc1d12` round 2) |
| Endings the audit cannot see | at least 4 Shorts end on a fragment or on the next item's lead-in, all in the recording itself (see "What is still wrong"): `0130bf` "is-iron-man-a-superpower-guy-or-not" (Gremlin's cut-off "You really think a s"), `0130bf` who-1-creator (Joel's lead-in "All right, let's see what you have"), `b5596f` "is-a-karate-guy-better-than-knowing-kara" ("before you even clear your", then "Next: A flamethrower.") and `41a022` "is-a-flamethrower-the-best-bunker-door-g" ("Next: A vending machine."). Found by reading the last captions of a few Shorts, not by a full pass |
| Silent tails | none of 1.5 s or more; longest 1.47 s (final-board holds) |
| Missing sounds | 162 of 165 rung: the `5718f1` duplicate lock twice, and `b6e509` whole-game-tight's item-2 sale (142.05 s) never rings. In arm B the same session's tight cut rings 7 of 7; C's tight cut is a different cut (83 s against 79.5 s) |
| Loudness | −14.5 to −13.9 LUFS, true peak at or under −1.2 dBTP |
| Layout | 30 studio, 41 speaker: 23 no studio board, 18 cut-out (the same five sessions as B) |
| Reviewer | 29 of the 39 model moments fall below the reviewer's bar and were rendered anyway, marked `belowBar`: 25 score under 6.5 overall, and 4 score exactly 6.5 but fail on one criterion scored 5 of 10 (`fc1d12` is-roblox, `5718f1` can-joel-name, `424877` is-allen-iverson, `d7678f` can-you-survive) |

Episodes (both new arms): 19 edited episodes, −14.5 to −13.8 LUFS, true peak at or under −1.1 dBTP, no cut inside a word. Arm B's episodes keep 4,302 s of 5,446 s recorded (§12 has the detail).

### What the model run cost (ledger, not estimate)

- Ledger: `scratchpad/p3eval/projects/_budget/spend.jsonl`, a fresh folder used only for this run, 21:48 5 Dec to 08:13 6 Dec UTC. I re-added it: **$1.0777 in 327 calls, 0 calls of unknown cost.** Cap approved by Joel: $3.50; it never came near the run's own guard ($2.90).
- `anthropic/claude-sonnet-5.5`: 100 calls, $0.989 (picker, one reviewer call per proposal, whole-game colour and title, episode title).
- `anthropic/claude-haiku-5.5`: 227 calls, $0.088 (the face choice inside every edit; with no Gemini key the quick judge falls back to Haiku, and `produce()` has no switch for it).
- Per session $0.018 (`ecd0db`) to $0.179 (`b5596f`). `b5596f` was picked twice: the first pick run threw ".for is not iterable" inside the moment picker after 18 calls costing $0.083 (6 Sonnet, $0.078; 12 Haiku, $0.005). The second run, the one rendered, made 26 calls for $0.085. Together $0.168, the session's pick total.
- §7 estimated $1.90–2.90 and about 165 calls. It cost less and made more calls, because the face calls are many and cheap.
- Only `ANTHROPIC_API_KEY` was passed. Rendering ran with no key. Nothing was posted.

### What improved since §11

Measured on arms B and C unless marked.
- **Endings that ran into speech:** `d7678f`'s whole game now ends on "No! I'm not eating the dog!" with a 1.5 s final-board hold; `13dad1` on "Good game, my list is still right"; `b5596f` on "…to outbid me for no reason.". `41a022` keeps its closer, "…and I'm sticking with it.".
- **Silent tails:** about 15 Shorts in §11 ended in 1.5–3 s of digital silence; now none does.
- **Clipped words:** from 154 edges in arm A to 0 (B) and 1 (C).
- **Result sounds:** `f9340e` 6 of 6, `41a022` 7 of 7, `d7678f` 7 of 7, `13dad1` 5 of 5, `b6e509` whole game 7 of 7 (§11: Snoop Dogg, flamethrower, vending machine, golden retriever, two locks and one sale were silent).
- **Floating heads:** `e1f767`, `37c146`, `b6e509` and `fc1d12` go to the speaker layout, with the reason in the render log.
- **Every session gets a Short in arm C** (§11: 7 of 19 had none without a model). The cuts group's no-model dry run (not rendered) gives rule-built Shorts to 17 of 19; `b7c11c` and `ecd0db` never reached a result.
- **Each Short says what it is:** moment, complete or extended challenge, checked against the game record.
- **Text:** captions and board names are meant to be at least 34 px and inside the phone's safe frame. The drawing group checked this with a fixture test and an audit of nine rendered scripts in `<id>/p3-check/`; I did not re-check it, and nobody has looked on a phone.

### What is still wrong

As of the p3 renders, before the last fixes. "After the last fixes" below says which of these are now fixed.

- **`13dad1` "is-jake-paul-actually-a-good-youtuber" (C)** ends mid-sentence on "He's an".
- **Endings §11 flagged that are still there (C, and B where the same pick exists).** The cut audit passes these because the fragment or lead-in is in the recording, not made by the cut:
  - `0130bf` "is-iron-man-a-superpower-guy-or-not" (C) ends on Joel's sign-off and then Gremlin's cut-off live reply "You really think a s", with a lone "s" caption (1:51.82–1:51.94). This is §11's `0130bf` fault; B's "is-healing-a-superpower…" still ends the same way.
  - `0130bf` who-1-creator (C), a complete challenge, ends on Joel's lead-in to the next round, "All right, let's see what you have" (§11 flagged the same).
  - `b5596f` "is-a-karate-guy-better-than-knowing-kara" (C) ends on Gremlin's unfinished "before you even clear your" and then the next lot's card, "Next: A flamethrower." Same class as §11's "20x food ends mid-sentence".
  - `41a022` "is-a-flamethrower-the-best-bunker-door-g" (C) ends on "Next: A vending machine."
  - These come from reading the last captions of a handful of Shorts; nobody has checked all 145 new Shorts this way, so there may be more.
- **`b6e509` whole-game-tight (C)**: the item-2 sale does not ring.
- **`fc1d12` round 2**: Joel's 18 s run-on is split. It has no full stop to end on; Joel's call.
- **`5718f1`**: a duplicate lock event leaves one lock unrung in each list Short, and a Gremlin caption starts with a stray "•" ("• Missed Montana at number 4").
- **Below-bar picks are rendered:** 29 of 39 model moments fall below the reviewer's bar (25 score under 6.5 overall, 4 fail a single criterion). Whether they should reach the review queue is Joel's call.
- **The studio matte is avoided, not fixed:** 18 Shorts in five sessions now use the speaker layout. In `b6e509` (seen) that means a dark camera above the board.
- **Empty lower frame in the studio (seen):** in `f77276` round 1, `d7678f`'s whole game and `0130bf` who-2, the lower 35–40% of the frame is desk under a thin title-and-score strip.
- **Framing at recording (seen):** in `5718f1` and many `f77276` shots Joel looks down and the close camera shows mostly hair. That is the camera position, not the edit.
- **Labels:** `7506d8`'s Shorts fall back with "no game was played", although its auction is cut as a whole game (the camera was off, so autopilot holds them anyway). The Review tab still calls every whole Short "The whole game in one Short" (`studio/src/Shorts.tsx:204`), including rounds, lists and tight cuts. `editing/long-select.ts` drops the picker's strategy.
- **Picker crash:** the ".for is not iterable" throw in `b5596f`'s first pick run cost $0.083 of paid calls; it was not traced.
- **Not established by any of this:** whether a single video is funny, holds a viewer, or reads on a phone.

### Watch these first

All in arm C, the pipeline Joel will actually run. Paths are from the repo root.

1. `evidence/editorial/2026-11-25-03-20-26-d7678f/p3-model/whole-game.studio.mp4` (169 s, bunker, extended challenge). §11's worst ending, now "No! I'm not eating the dog!" and a 1.5 s board hold, 7 of 7 sales. Then `whole-game-tight.studio.mp4` (94.5 s), same ending: which length holds?
2. `evidence/editorial/2026-11-19-02-44-39-13dad1/p3-model/whole-game-tight.speaker.mp4` (62 s, blind ranking, complete challenge). Ends on "Good game, my list is still right", 5 of 5 locks. Can you read the board on a phone?
3. `evidence/editorial/2026-11-15-18-08-40-f77276/p3-model/round-1.studio.mp4` (66 s, a Who Am I round cut by rule). Ends on "Gauntlet. He doesn't need wings." Does one round stand on its own? Look at the empty desk in the lower frame.
4. `evidence/editorial/2026-11-18-22-16-51-b6e509/p3-model/whole-game.speaker.mp4` (175 s, mystery draft). Sent to the speaker layout by the new shoulder check. Is a dark speaker shot better than §11's floating head?
5. `evidence/editorial/2026-11-21-01-07-14-0130bf/p3-model/who-2-cohost.studio.mp4` (111 s, Who Am I). Sound off first: ticks, crosses, score, the IRON MAN reveal. Then sound on: do the ding and buzzer sit right under speech?
6. `evidence/editorial/2026-11-19-03-32-16-5718f1/p3-model/list-1.speaker.mp4` (77 s, top ten, by rule). One-column board at 34 px; a stray "•" in the last caption; Joel's shots are mostly hair.
7. `evidence/editorial/2026-11-19-02-44-39-13dad1/p3-model/is-jake-paul-actually-a-good-youtuber.speaker.mp4` (50 s, model pick). The one clipped ending the audit finds ("He's an"). Does it sound as cut as the numbers say?
8. `evidence/editorial/2026-11-18-21-43-16-b7c11c/p3-model/can-the-ai-guess-his-salary-from-a-used.speaker.mp4` (71 s, model pick the reviewer scored 5.75, under its 6.5 bar). Should picks like this be offered at all?

Also worth a listen to the last two seconds: `evidence/editorial/2026-11-21-01-07-14-0130bf/p3-model/is-iron-man-a-superpower-guy-or-not.studio.mp4` (ends on "You really think a s") and `evidence/editorial/2026-11-17-16-56-36-b5596f/p3-model/is-a-karate-guy-better-than-knowing-kara.studio.mp4` (ends on "before you even clear your" and the next lot's card).

**Judgement (awaiting Joel's review).** By the audit's numbers the cuts themselves are much cleaner: no silent tails, one clipped word, nearly every result rings, loudness is even. The endings are not all clean: at least four Shorts in C still end on a fragment or on the next item's lead-in that sits in the recording, which the audit cannot see (above). Beyond that, what is left is mostly what a measurement cannot judge: whether the picks are worth watching (the reviewer itself scores most of them under its bar), whether the speaker fallback looks better than the matte it avoids, and how the studio uses the lower frame.

### After the last fixes

Added 6 Dec 2026, after the endings, render and flow fixes that followed this section. The code below is on `personal-studio` at `0fce44c`. The renders, summaries and READMEs under `evidence/` are not: that folder is left out of git (`.git/info/exclude`), so they exist only in the working folder. No model was called after the approved run: the ledger still reads $1.0777 in 327 calls, 0 of unknown cost, its last line at 08:13 UTC on 6 Dec.

**What changed in the editor** (with fixture tests; `engine/test/short-endings.test.ts` alone has 16):
- **Endings** (`f631869`, repaired in `ba8dc17`). A Short ends on its last complete line. It never ends inside a word, on a line cut off or left unfinished, on a dangling word, on a question whose answer is left out, or on the reader putting up the next item. Each move is limited:
  - An unfinished line is finished if it ends within 2.5 s.
  - An answer to a final question is taken in if it ends within 6 s.
  - An ending never moves back more than 15 s in all, or past a result.
  - The game's last item, played but stopped before its result, stays as the ending (`cae512` and `37c146` whole games).
  - The reason for each move is stored on the edit.
- **Captions** (`f631869`, `ba8dc17`, `6e3815c`, `e51f693`).
  - They carry the full stops from Joel's own record, and the next word starts with a capital.
  - **This makes one false full stop.** Joel's record also keeps an interim line, logged while he was still talking and replaced by the full line 2 s later. In `13dad1` the interim "He did have a serious business, but..." (`session.jsonl` t=20.977) is followed by "He did have a serious business, but I would put him at five." (t=22.999). The captions take a stop from the interim line and break as "He Did have / a serious business, but. / I would put him at": a full stop after "but" and a capital on "Did" mid-sentence. It is in the rendered `p3-final/C/whole-game-tight.speaker.ass` (the card "a serious business, but." at 0:00:03.25), and in the dry edits of `13dad1` whole-game, whole-game-tight and the Ryan's World moment in both arms (6 edits). A scan of all 19 session logs finds one other interim line replaced this way (`b6e509` t=335.9, "…so you're probably..."); no edit of `b6e509` puts a stop there. Not fixed.
  - A word is captioned only when its middle is in the cut.
  - A zero-length word is dropped only when Joel's record put it at the end of an earlier line (`37c146`'s "buddy"). "Yes, sir.", "Holy crap, bruh." and "Am I Wolverine?" keep every word.
  - Bullets and other symbols nobody said are dropped.
  - "a bit 3" or "a bed 5" said while an auction takes bids becomes "I bid 3". "I bet 5" stays as said.
  - `events/words.json` stays as heard.
- **Long silent tails** (`f631869`): the post-roll is capped at the last word plus the wanted hold. The review found that `37c146`'s ending at 40.74 s already held before this cap, so the cap has a test but no case in these sessions that shows it.
- **Result lines** (`02851cd`): a whole game keeps the first line said after an item goes when none of its chosen lines is near that moment. This puts back `b6e509`'s lasagne sale in arm C's model-coloured fast cut. It was checked against the stored arm C colour picks, rebuilt by a scratch script, and was not rendered (see below).
- **Model answers** (`fc25159`): the picker's and reviewer's answers are checked one proposal at a time. A malformed range, drop, setup or mark is left out with its reason logged, and the rest of the paid answer is kept. This is the class of answer that threw ".for is not iterable" in `b5596f`'s first pick run. Long shows' windows keep the strategy the picker gave.
- **Labels** (`bbd77ce`, `ebef0f7`, `0fce44c`).
  - The Shorts list names a whole-game Short by its strategy: "A moment from the game", "A complete challenge in one Short" or "An extended challenge in one Short".
  - The renderer gives the true reason for the speaker layout: `7506d8` now says "the camera was off for the whole session". This also reaches the review re-render and the render log.
  - The layout decision itself is unchanged.
- **Early cut-out check** (`d02e3db`, `0cde55f`). Before the full matte, 24 frames spread over the Short are cut out. If more than two thirds of them (17 of 24) fail the float or shoulders check, the Short goes straight to the speaker layout. `YAPPED_CUTOUT_SAMPLE` sets the frame count (blank 24, 0 off).
  - On all 102 studio mattes in the two arms' scratch copies it agrees with the full check 100 times. It never sends away a Short the full check would seat.
  - The 2 it lets through are `b5596f` mattes whose own full mattes fail about half their frames. The full check still sends both to the speaker layout.
  - `b6e509` can-you-hug decided in 116 s with the early check (while another render ran), and in 252 s without it.
- **Face calls** (`9b10fe5`, `36b515f`): `YAPPED_EDIT_FACES=off` picks the cohost's faces by rule with no call. `quick` asks Gemini only. Blank asks as before (Gemini, then Haiku).
- **Stage versions** (`e51f693`): edit 3 → 4 and episode 4 → 5. Every stored edit and episode is made again on the next produce. Select is not, so paid picks are not redone.

**How the numbers were made.**
- The endings audit (`engine/scripts/_endings-audit.ts`, then the stricter `_endings-audit2.ts`; both are scratch scripts, not committed) cut every Short of both arms dry on the scratch copies (`produce({render:false, fresh:true})`, keys unset). Arm C replays its stored model picks. Reports: `scratchpad/endings/` (`base-*`, `r10-*`, `a0-*`, `a2-*`).
- Every Short whose cuts changed since its p3 render was rendered again on `0fce44c` with no key into `evidence/editorial/<id>/p3-final/B/` or `p3-final/C/`, together with the unchanged Shorts from the earlier watch list. The renderer chose each layout, and the measurements match p3-same. Summary: `evidence/editorial/p3-final-summary.json`.
- **Shorts whose captions changed but whose cuts did not were not rendered again.** Comparing the dry edits with the p3 edit files: cuts changed in 16 B and 24 C Shorts (the ones rendered). The captions changed with the cuts unchanged in a further 57 of 74 rendered B Shorts and 42 of 71 C Shorts. In 11 B and 10 C of those only the line breaks moved; in 46 B and 32 C the text changed (stops, capitals or words), and in 33 B and 17 C a word itself changed. For example `b6e509` whole-game-tight "Too" becomes "One, $1.", `fc1d12` round-1 "No, uh Kind of" becomes "No.", and `7506d8` "I bet, I bet, uh, 20," becomes "I bet. I bet, uh, 20.". So most videos in `p3-same/` and `p3-model/` still carry the old captions; only the 45 `p3-final/` videos show the new ones. Scratch: `scratchpad/_capdiff.cjs`, `_capdiff2.cjs`.
- **The dry run makes no colour call, so arm C's fast cuts in `p3-final/C/` are the rule-built fast cuts.** Their cuts are identical to arm B's for all nine sessions that have one (`b6e509`, `d7678f`, `13dad1`, `6b90ef`, `f9340e`, `41a022`, `731f3d`, `b5596f`, `7506d8`). They are shorter than arm C's p3 fast cuts (for example `d7678f` 81.5 s against 94.5 s, `13dad1` 52.3 s against 62.1 s) because of that, not because of the fixes. The model-coloured fast cuts, `b6e509`'s lasagne fix among them, have not been rendered again.

**Audit counts over all Shorts of both arms** (B is the 101 Shorts the November picks give in the dry run, 74 of them rendered in p3; C is 71):

| Check | B before | B now | C before | C now |
|---|---|---|---|---|
| Endings flagged (first audit) | 53 | 0 | 44 | 0 |
| Kind: a final caption under 3 words that is not a complete reaction | 47 | 0 | 36 | 0 |
| Kind: next item's lead-in / cut off / unfinished / dangling / setup | 5 / 5 / 1 / 2 / 1 | 0 | 8 / 4 / 1 / 1 / 2 | 0 |
| Flagged by the stricter audit (captions losing a heard word, a whole game leaving out logged moves), on the edits before the review repair | 10 | 0 | 9 | 0 |
| Cut edges inside a word | 0 | 1 | 1 | 1 |
| Sentence splits (transcript only) | 1 | 1 | 1 | 2 |
| Results kept / cues rung | 197 / 195 | 197 / 195 | 165 / 163 | 164 / 162 |
| A kept result with no cue within 3 s of its logged moment | 7 | 7 | 8 | 8 |
| Ends more than 1.5 s after the last word | 4 | 3 | 4 | 4 |

The stricter audit was not run on the edits from before this round, so its "before" column is the edits after the first endings fix.

The kind rows overlap: a flagged Short can carry several kinds (7 in each arm do), so the kinds add up to 61 in B and 52 in C, more than the 53 and 44 Shorts flagged.

The "before" columns are a dry run of the edits as they stood before this round, not the rendered arms. For C that dry run makes no colour call, so it holds the rule-built fast cuts, not the model-coloured ones that were rendered in `p3-model/`. That is why its results row reads 165 kept and 163 rung, against the 162 of 165 given for arm C earlier in this section: the dry baseline has the rule-built `b6e509` tight cut (79.5 s, 7 of 7 rung), not the model-coloured one that misses the item-2 sale.

Reading the table:
- **The one cut edge inside a word** in each arm is the same ending, `0130bf` is-healing (B) and is-iron-man (C). The Short now ends on Joel's sign-off "…where you will be retuned" at 338.20 s. The transcript starts Gremlin's overlapping "You" at 338.13 s, so the cut holds its first 0.07 s. The other choice was clipping "retuned". `13dad1`'s "He's an" is gone.
- **The sentence splits** are `fc1d12` round 2 ("One more question away.") and, in C, `fc1d12` can-the-ai-really-lose-track ("Why are you doing that?"). Both end on a full stop in Joel's record where he goes straight on talking. The transcript-only check still lists them.
- **"No cue within 3 s"** counts results whose logged moment falls in a gap the cut takes out. In the four checked (`13dad1`, `d7678f` and `6b90ef` fast cuts, `41a022` flamethrower), the sound rings on the first kept line after the gap: for example, `41a022`'s flamethrower sale is logged at 41.04 s and rings at 54.85 s. Only one Short changed here: `b5596f` karate-guy (C) now ends before the next lot, so the flamethrower sale at its old edge is no longer in it.
- **Ending more than 1.5 s after the last word** means final-board holds and a laugh. The longest is 2.63 s (`731f3d` whole game). In the rendered files the longest trailing silence is 1.48 s.

**The p3-final renders:**
- 45 videos, all 1080×1920, at `0fce44c`, with no key and no call.
  - Arm C: 24 changed Shorts and 5 unchanged ones from the earlier watch list.
  - Arm B: 16 changed Shorts. 3 of them have edits identical to arm C's (`fc1d12` round-2, `731f3d` whole-game, `0130bf` who-1-creator), so those were rendered once and copied.
  - 27 arm B Shorts that exist only in the dry run (23 of them `f77276` November picks) were not rendered.
- Loudness −14.4 to −14.0 LUFS, true peak at or under −1.2 dBTP, longest trailing silence 1.48 s.
- Layouts:
  - 26 studio and 19 speaker.
  - 11 of the speaker ones have no studio board for the format.
  - 7 lose the shoulders in the cut-out. Every one of those 7 was decided by the 24-frame sample.
  - 1 is `7506d8`, "the camera was off for the whole session".
- Endings changed by this round, from the files' last captions; the last-3-second strips of four Shorts, all arm C (iron-man, karate-guy, Jake Paul and who-1), were looked at:
  - `0130bf` iron-man / healing: "…you will be retuned" (was "You really think a s").
  - `0130bf` who-1-creator: "Yeah, it was pretty easy." (was Joel's lead-in "All right, let's see what you have").
  - `b5596f` karate-guy: "I'm gonna shoot your karate guy in the face." (was "before you even clear your", then "Next: A flamethrower.").
  - `41a022` flamethrower: "Smoke me out? Let's see it." (was "Next: A vending machine.").
  - `13dad1` Jake Paul: "He's an entertainer." (was "He's an").
  - `5718f1` list-1: "Missed Montana at number four.", with no "•".

**Still wrong, or not shown:**
- The model-coloured fast cuts (and `b6e509`'s lasagne fix in one) were not rendered again. A real arm C produce with the colour step would show them.
- Shorts whose captions changed but whose cuts did not (57 in B, 42 in C) were not rendered again, so most of `p3-same/` and `p3-model/` shows the old captions.
- The full stops from Joel's record make one false stop: `13dad1`'s "He Did have / a serious business, but." (rendered in `p3-final/C/whole-game-tight`, and in 6 dry edits), from an interim line his record later replaced.
- The last ~0.6–0.8 s of a Short whose last word ends close to the edge is a hold of quiet taken from a nearby point in the recording (the post-roll design in `autoedit.ts`), so the picture jumps at the hold. In `13dad1` Jake Paul it comes from 154.48–155.26 s, 4.5 s later, after Joel's "possibly higher"; its last 0.4 s measures a mean of −51 dB (room sound). In `0130bf` iron-man it comes from 339.22–340.00 s, after Gremlin's cut-off "s", and its last 0.4 s is digital silence (−91 dB). `0130bf` who-1 takes 85.06–85.64 s, 5.7 s after its last line.
- `0130bf` iron-man / healing keeps 0.07 s of Gremlin's "You" after Joel's sign-off. Whether that is heard needs a spectrogram of 338.1–338.2 s, or Joel's ears.
- `5718f1`'s duplicate lock event still leaves one lock unrung (4 of 5).
- `b5596f` "i-have-20x-the-food" captions "for 1 .5 times the price" as the transcript heard it.
- 29 of 39 model moments are still below the reviewer's bar and are rendered anyway.
- The studio matte is still avoided, not fixed. The early check only decides sooner.
- `7506d8`'s layout decision still reads only `event.format`, so an auction logged by budgets alone never tries the studio. Only the reason given is now true.
- Re-running produce with keys set now redoes each edit's face calls (about 215 Haiku calls, about $0.083 for these 19 sessions, unless `YAPPED_EDIT_FACES=off`; the ledger's 227 calls and $0.088 include 12 calls, $0.005, from `b5596f`'s failed first pick run, which a re-produce would not repeat) and each episode's caption-model step, because the stage versions moved.
- Nobody has watched or listened to any p3-final video. The audit and the frame strips show where cuts land, not whether a Short is worth watching.

### Watch these first (after the last fixes)

This list replaces the one above. All are arm C, the pipeline Joel will run, and all paths are from the repo root. Items 1–4 are this round's ending fixes. Items 5–8 are the open questions that remain.

1. `evidence/editorial/2026-11-21-01-07-14-0130bf/p3-final/C/is-iron-man-a-superpower-guy-or-not.studio.mp4` (111.7 s, model pick). It now ends on Joel's sign-off "…where you will be retuned", not on Gremlin's cut-off "You really think a s". Listen to the last second: is the 0.07 s of Gremlin's "You" heard as a blip? The last 0.78 s is a separate hold of silence from 339.22 s, after Gremlin's cut-off "s": does the picture jump there?
2. `evidence/editorial/2026-11-17-16-56-36-b5596f/p3-final/C/is-a-karate-guy-better-than-knowing-kara.studio.mp4` (38.4 s, model moment). It now ends on "I'm gonna shoot your karate guy in the face." instead of a half line and the next lot's card. Does that land as an ending?
3. `evidence/editorial/2026-11-19-02-44-39-13dad1/p3-final/C/is-jake-paul-actually-a-good-youtuber.speaker.mp4` (51.1 s, model pick below the reviewer's bar). This was the one clipped ending. It now ends after "entertainer." and before Joel's "So". Does the last word sound whole? The last 0.78 s is a hold of room sound taken from 4.5 s later in the recording, after Joel's "possibly higher": does the picture jump there?
4. `evidence/editorial/2026-11-21-01-07-14-0130bf/p3-final/C/who-1-creator.studio.mp4` (55.1 s, one Who Am I round). It now ends on "Yeah, it was pretty easy." instead of Joel's lead-in to the next round. Does one round stand on its own? Its last 0.58 s is a hold taken from 5.7 s later.
5. `evidence/editorial/2026-11-25-03-20-26-d7678f/p3-final/C/whole-game.studio.mp4` (168.7 s, extended challenge). It ends on "No! I'm not eating the dog!", with 7 of 7 sales. Then watch `evidence/editorial/2026-11-25-03-20-26-d7678f/p3-final/C/whole-game-tight.studio.mp4` (81.5 s, the rule-built fast cut). Which length holds?
6. `evidence/editorial/2026-11-18-22-16-51-b6e509/p3-final/C/whole-game.speaker.mp4` (174.6 s, mystery draft). The 24-frame check sent it to the speaker layout. Is the dark speaker shot better than a floating head?
7. `evidence/editorial/2026-11-19-03-32-16-5718f1/p3-final/C/list-1.speaker.mp4` (77.1 s, top ten by rule). The stray "•" is gone and one lock is still unrung. Can the one-column board be read on a phone? Joel's shots are mostly hair.
8. `evidence/editorial/2026-11-18-21-43-16-b7c11c/p3-final/C/can-the-ai-guess-his-salary-from-a-used.speaker.mp4` (71 s; the reviewer scored it 5.75, under its 6.5 bar). Should picks like this be offered at all?

Also worth a listen with the sound on: `evidence/editorial/2026-11-21-01-07-14-0130bf/p3-final/C/who-2-cohost.studio.mp4` (111.3 s). Do the ding and buzzer sit right under speech? Its captions now keep "Am I Wolverine?".

Also look at `evidence/editorial/2026-11-19-02-44-39-13dad1/p3-final/C/whole-game-tight.speaker.mp4` at 0:02–0:06: the false full stop, "He Did have / a serious business, but. / I would put him at five."

**Judgement (awaiting Joel's review).** By the audit, every Short in both arms now ends on a complete line, and the four endings this section listed as wrong now end on a whole sentence. One trade-off is left: 0.07 s of Gremlin's word after a sign-off. The new caption stops bring one false stop (`13dad1`). The largest unshown changes are the model-coloured fast cut and the new captions of Shorts whose cuts did not change, which have not been rendered again. Whether any of these videos is worth watching, holds a viewer or reads on a phone is still not established by anything here.

## 14. The game is the Short; nothing below the bar is offered (7 Dec 2026)

Joel's verdict after the Phase 3 samples: "Don't offer below-bar picks; speaker layout over floating head", "the banter or specific part of the game can make sol[o] edits if it is absolutely a great clip". Measured by a dry produce of fresh copies of both arms with their stored picks (no model asked, nothing rendered; `YAPPED_EDIT_FACES=off`), and by judging again every cut-out matte already in the scratch copies. The numbers count what is offered, held and laid out. They say nothing about whether a video entertains.

**What is offered.**

| | arm C (model picks, with marks) | arm B (November picks, no marks) |
|---|---|---|
| Picked moments | 39 | 69 |
| Offered before (built, rendered, listed) | 39 (10 above the release gate, 29 below it, marked below the bar) | 69 |
| Offered now | 0 | 0 |
| Held now, with the reason in `produce.json` | 39: 29 under the release gate, 10 over it but with hook 6 (none reaches the 8 and 8 a solo Short needs) | 69: no reviewer marks |
| Game Shorts (whole game, parts, rounds, cards, lists) | 31 in 17 sessions | 31 in 17 sessions |
| Sessions with a game whose rank 1 is the game or its part 1 | 17 of 17 | 17 of 17 |
| Fast cuts made | 0 | 0 |
| Held candidates built, rendered or listed | 0 | 0 |
| Below-bar edits left in `edits/` | 0 (moved to `production/superseded/`) | 0 |

The ten moments over the old gate are all marked hook 6 (payoff 6 to 8): the reviewer's own marks say none would hold alone. So these 19 sessions offer only their games. Autopilot's dry run of `autoPicks` takes the game first in every session with one, and parts in order (part 1 before part 2 in all seven split games and fc1d12's round 3). That dry run did not go through `approve`, and the review found that it would not post end to end: a profile's autopilot covers moments only unless whole games are added to its `kinds`, and every profile made from a channel covers moments only. Since the fix below, autopilot takes only the kinds the show's profile covers, so on such a profile it leaves the game for Joel and posts nothing of it (it no longer sends each part to be held as "does not cover whole-game cuts"). Posting games automatically needs `whole-game` in the profile's autopilot kinds, which is Joel's call.

**Layout, judged again on 127 existing mattes** (the same Shorts recur across copies). 88 were seated under the old check and 62 are now. The 26 that now go to the speaker layout are all `f77276` (shoulders 49 to 75% as wide as the head, 10 to 45% of frames unseated) and `b5596f` (14 to 49% unseated). None of the 62 still seated has more than 5% of its frames unseated, and none of the old speaker ones turns studio. On the 29 early samples in `final3`, 13 now send the Short to the speaker layout before the full cut-out (6 before), all `b5596f` and `f77276` round 1. Seated footage (`0130bf`, `41a022`, `d7678f`, `f9340e`, `6b90ef`) keeps the studio everywhere. Joel will reframe and record new footage. The new limits (90% of frames seated, 70 px, 0.8 shoulders, 5% missed frames) should be checked on that footage.

**Not changed:** long recordings (their picks, review queue and `postAfter`), the long-form `PICK` and `REVIEW` prompts (their hashes are pinned in a test), the select stage version (no model is asked again), endings, holds, loudness and captions.

**Fixed after the review of this change (7 Dec).**
- Autopilot takes only the kinds the show's profile covers (above), and a Short counts as posted when any revision of it is, so a part 1 forked to `whole-game-p1-r2` by a re-produce is not posted a second time.
- A long recording's below-bar Shorts stay in the listing, with the reviewer's reason, so its review queue (long-form, unchanged) can still send them to Publish. Only a Short session's picks are held to the solo bar.
- When the whole-game step fails (rather than finding no game), nothing of the game made before is put aside, so the game Short does not drop out of the feed.
- A great moment held as a copy of a game Short is made after all when that game Short is itself held for a technical fault or cannot be made.
- The Shorts list calls the fast cut "The fast cut of the game" and a long recording's Shorts "A moment of the show" (with the reviewer's doubt where it has one), not "The whole game" and "A great moment".
- Not a fault: `731f3d`'s whole game (175.5 s) and `b5596f`'s part 2 (175.9 s) are planned at 174.3 and 173.5 s, inside the 175 s limit. The built edit adds the finished sentences and the final hold, and the target for a built Short is 178 s.
