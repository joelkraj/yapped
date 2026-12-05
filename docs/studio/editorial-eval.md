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

- **Studio Shorts burn no speech captions** (`studio.ts:248`, unless `YAPPED_CAPTIONS=on`). That matches the references.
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
