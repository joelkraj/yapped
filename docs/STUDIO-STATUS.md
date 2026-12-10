# Personal studio: implementation status

The one status document for the personal-studio build (brief of 4 December 2026). The design is in
`docs/studio/DESIGN.md`. Each milestone below says what changed, the commits, what was actually run,
where to look, and what is still open.

Evidence labels used throughout:

- **implemented**
- **tested with fixtures/replays**
- **tested with actual providers/devices**
- **awaiting Joel's performance review**

## Start here: setup and first use

Everything is on branch `personal-studio`. It is not merged to `main`. **The newest part is "Ready to run (9 Dec 2026)" at the end:** start there for how a day runs now. Nothing has met a real device yet, and the only provider call was the approved model run of the editorial evaluation ($1.08); the M0–M7 sections, "Phase 2" and "Phase 3" at the end say exactly what was tested how. Phase 3 is the last round before recording: "Phase 3: ready to record" below ends with the decisions waiting for Joel and a first-recording checklist.

### Setup, once

1. **Where to run: one place only, the main checkout** (`C:\Users\Yeyian PC\yapped`), where your `.env` and your recordings are. The work lands on `personal-studio`, which a worktree already holds, and git refuses to check one branch out in two places, so do not `git switch` to it. Bring the main checkout up to it with a fast-forward merge instead, in a terminal:

   ```
   cd "C:\Users\Yeyian PC\yapped"
   git status
   git merge --ff-only personal-studio
   pnpm install
   pnpm ready
   ```

   `git status` first: commit or set aside any changes of your own before the merge. If `--ff-only` refuses, the two have drifted apart: stop and ask, rather than merging by hand. Run everything (`pnpm start`, `pnpm day`, `pnpm ready`) from that folder. The engine's first three lines and `pnpm ready`'s first three lines say which folder, which projects folder and whether a `.env` was found, so a wrong folder shows at once. Ordinary recording works exactly as before with no new settings.
2. **`.env` keys.** Every new key is in `.env.example`. All are optional, and blank means the defaults below.
   - **OBS control** (only if you want the studio to switch OBS scenes and start or stop its recording):
     - `YAPPED_OBS=on`;
     - `OBS_WEBSOCKET_PASSWORD`, from OBS under Tools, WebSocket Server Settings, Show Connect Info;
     - `OBS_WEBSOCKET_PORT` if it is not 4455.
     - The engine never starts a stream itself.
   - **Show limits:** `YAPPED_SHOW_MAX_HOURS` (6), `YAPPED_SHOW_IDLE_MINUTES` (20) and `YAPPED_SHOW_MAX_USD` (40, the live voice cost across a show).
   - **Budgets:** `YAPPED_BUDGET_<KIND>_DAY` and `_MONTH` for the live voice, models, paid transcription, images and the reader (defaults $40/$900 for the voice since 9 Dec, so four games and a two to three hour stream fit, then $10/$100, $5/$30, $5/$40, $3/$20; `off` for none), warned at 80%. A spent budget never stops a recording: the cohost sits out, the producer uses plain rules, editing waits with the reason.
   - **Auction close:** left blank, the adaptive close (the default since 5 Dec): a lot sells after about 4 s of quiet when nothing is going on, and 6 s while you two are still on it. Gremlin's own bid always gets the 6 s. A sale waits for a break in your talk and Gremlin's, for a bid of yours still being written down (up to 2 s) and for the referee checking one (up to 18 s). Only the backstops sell over talk, so a noisy room cannot hang a game: a bid nobody can beat after 15 s, a lot open 70 s, a voice heard 20 s straight, and Gremlin's own voice 9 s after the sale was due. `YAPPED_CLOSE_ADAPTIVE=off` brings back the old close: 8 s after Gremlin's bid, 5 s after yours (`YAPPED_CLOSE_AFTER_ITS_BID_MS` and `YAPPED_CLOSE_AFTER_MS` change those, and setting either keeps the old close).
   - **Production:**
     - `YAPPED_BRIEF_MODEL`, the model that writes a brief (default `anthropic/claude-sonnet-5.5`; with no model, plain rules write it);
     - `YAPPED_DIRECTOR_REWORD=on`, if the quick model should reword cues;
     - `YAPPED_SHOWRUNNER_MODEL`: blank is on whenever a language-model key is set (since 9 Dec), so the day's four games get model-written briefs and new decks inside the models budget; `off` keeps it to plain rules, free.
   - **Gremlin's version and language:**
     - `YAPPED_PERSONA_VERSION`: blank runs Gremlin v2 (grudging credit, questions about your picks, an opinion when a game stalls, lines rested across decks, a beat before a reluctant reply); `v1` is Gremlin exactly as before. Each session's log and `session.json` say which ran. See `docs/studio/persona-v2.md`.
     - `YAPPED_LANGUAGE`: blank is the persona's own (stand-in swears, about once a game); `clean` is no swearing at all, for a family profile; `soft` turns real swears into stand-ins. Other channels set `"language"` in `channels/<id>.json`.
   - **Pictures:** `YAPPED_PICTURE_DOWNLOAD=licensed` lets Yapped download deck pictures, only openly licensed ones (CC0, public domain, CC BY, CC BY-SA) from Wikimedia Commons and Openverse, with one Gemini vision call per item. Each picture's source, author, licence and credit line go in `games/decks/pictures/<deck>/provenance.json`, and the Publish tab suggests the credit lines. Blank (the default): nothing is downloaded; items get name cards. `YAPPED_PICTURES_WEB` no longer does anything.
   - **Costs you cannot see in dollars:**
     - `YAPPED_BUDGET_MODELS_UNKNOWN_CALLS_DAY`: model calls with no price (Gemini's, until priced) have their own daily count, 1000 when blank, `off` for none. Past it, model calls wait like a spent budget. It never applies while a live session is open.
     - `YAPPED_PRICE_GEMINI_IN_PER_M` and `YAPPED_PRICE_GEMINI_OUT_PER_M`: dollars per million tokens in and out. Until both are set, Gemini calls show as "+ N calls of unknown cost", never as $0.
   - **Review tab:** `YAPPED_REVIEW_FACES` and `YAPPED_REVIEW_PAINT`, the two paid switches for a trim. Blank: a trim is rebuilt for free.
   - **Editing:**
     - `YAPPED_EDIT_STYLE` (`tight` or `moment`);
     - `YAPPED_LONG*`, the window-at-a-time editing of long recordings. Set `YAPPED_LONG=off` for the old way.
     - `YAPPED_EDIT_FACES`, who picks the cohost's face for each turn of a Short. Blank asks the quick model (Gemini, then Haiku when there is no Gemini key or it fails; about 215 repeatable Haiku calls, about $0.083, over the 19 evaluation sessions). `quick` asks Gemini only. `off` asks nothing: smug while the cohost talks, suspicious while it listens.
     - `YAPPED_CUTOUT_SAMPLE`, the frames cut out before the full studio cut-out to decide early whether a Short goes to the speaker layout. Blank is 24 frames; `0` turns the early check off. Since 7 Dec the speaker layout is used when in doubt: the sample sends a Short there when more than 4 of 24 frames fail, and the full check unless 90% of the frames show Joel seated (the cut-out may stop at most 70 px above the desk, and its bottom must be 80% as wide as its widest row). `YAPPED_LAYOUT=speaker` uses it for every Short.
     - `YAPPED_FAST_CUT=on` also makes the 85 s fast cut of a long game beside the whole game. Blank: it is not made (since 7 Dec).
     - No setting: the audience's busy hours come from Upload-Post only when you press "Ask Upload-Post" on Today. Opening Today or the schedule asks nothing; the last answer is kept and shown with its age.
     - No setting: every Short is labelled a **moment** (15–175 s), a **complete challenge** (30–100 s) or an **extended challenge** (100–175 s), checked against the game's record. The bands are targets: nothing is cut or padded to meet one, and a Short outside its band says so.
     - No setting (since 7 Dec): **the game is the Short.** A session's first Shorts are the game kept whole: the whole game, or its parts in order (whole items each, every part inside three minutes), then any whole round, card or list. A moment picked out of it is offered beside the game only when it is great: hook and payoff 8 or more with a mean of 7.5 (or 7 and 7 when Joel marked it while recording), standing with its context within three minutes, and not mostly the same stretch as a game Short. Everything else is **held**: never built, rendered, listed, offered or autoposted, kept only in `produce.json` with the reason (`held`, `why`). Below-bar edits made before are moved to `production/superseded/`, unless a post names them. Autopilot posts the game first, parts in order.
     - No setting: the public `episode/episode.mp4` is an edit (long silences tightened, housekeeping and left-out stretches taken out). Beside it are `episode.uncut.mp4` (never offered for posting) and `episode.edit.json` (every piece kept and every stretch removed, with its reason). The raw tracks stay in `tracks/`.
   - **Program page:** `YAPPED_PROGRAM_PORT` and `YAPPED_PROGRAM_KEY`. Blank gives port 4748 and a made key.
3. **OBS** (`docs/studio/sources.md`):
   - Run `pnpm --filter @yapped/engine obs-collection`. Add `--record-path E:/Yapped/obs` to record on E:.
   - In OBS, import `config/obs/Yapped-2.json` as a scene collection (it appears as **Yapped 2**, with the Yapped React scene), and import the `Yapped-2-profile` folder as the profile. The older "Yapped" collection is not used any more.
   - Your "Just Chatting" collection and the shorts_factory profile are left alone.
   - Then run the 11-step device test in `sources.md`, with recording only and nothing streaming.
4. **New decks from a folder (optional).** `pnpm --filter @yapped/engine import-decks <full path of the folder>` checks every JSON deck in it and writes nothing; add `--apply` to keep the good ones as drafts. They wait on Today under new decks to accept or discard; nothing joins `games/decks` until you accept it. Free.
5. **Publishing profiles.**
   - Run `cd engine && pnpm publish-discover`. It is read-only: it reaches Upload-Post with your key and lists which accounts each profile can post to. It writes nothing unless you add `--record`.
   - Then check the five profiles' account mappings in the Publish tab.
   - This is the first real call to Upload-Post; nothing has posted.
6. **Devices.** Pick the camera and mic in the studio. Today's step 1, "Check camera and mic", must come back with nothing unknown.
7. **Prove each real piece once**, free steps first: `docs/studio/first-use-checklist.md`. `pnpm --filter @yapped/engine check-setup` says where you stand without spending anything.

### First use (the Today screen walks through it)

1. **Check the set:** preflight shows camera, mic, voice, disk, profile and deck checks, each problem with its fix.
2. **Record one prepared challenge.**
   - Today's "Prepared for today" lists a batch of challenges: why each is worth doing now, the hooks, its assets, the style (authentic, directed or semi-scripted) and the private plan. "Record this" opens the studio with its deck, preset and brief already chosen. (Or open Production above Start and choose a deck and preset by hand.)
   - Read the brief, then Start and play as usual.
   - Use the controls: cue, mute direction or Gremlin, participation, hold, Mark, Bad take, Leave-out.
   - Items with no picture get a plain name card (`games/decks/pictures/<deck>/_fallback/`), and the deck check says so; `YAPPED_FALLBACK_PICTURES=off` refuses such decks instead.
3. **Review the cuts** in the Review tab: segments, suggested Shorts and long videos, each clip's boundaries against its source, and destinations. Trims make a new revision; the old one is kept and can be restored. The edit honours your marks and leave-outs, and titles claim only what the cut keeps.
4. **Approve a post** in the Publish tab. Nothing posts by itself, and autopilot stays as you left it.
5. **Look back in the Learning tab.** It will read "nothing to learn from yet" until real posts have numbers.

When that feels right, try a show: a rundown of segments under one capture, with the program page in OBS.


## M0: Audit and baseline (4 Dec 2026)

**Starting point.**
- Branch `personal-studio` was cut from `main` at `ce433fc`, which is the reference commit in the brief. The local checkout had not moved past it.
- The main checkout (`pictures-den-body`, also at `ce433fc`) has uncommitted work of Joel's, which was left alone:
  - `.claude/launch.json` and `research/themes.md`;
  - three new ranking decks with their pictures;
  - `personas/gremlin-avatar-old/`;
  - `lab/out/`.

**Baseline run (commands actually run).**
- `pnpm typecheck`: clean.
- `pnpm test`: 822 of 822 pass, in 45 s. One known flaky timing test passes when run alone.

**Machine (read-only inspection).**
- i9-12900KF, 24 threads, 31.8 GB RAM, RTX 3080 with 10 GB.
- Free disk: 963 GB on C: and 1.86 TB on E:.
- ffmpeg 8.0.1. faster-whisper runs on CUDA.
- OBS 33.0.1 with obs-websocket 5.7.6:
  - The websocket is enabled on port 4455 with a password. The password was not read; Yapped will need it as `OBS_WEBSOCKET_PASSWORD`.
  - Joel's existing "Just Chatting" collection fails to load: plugins are missing and audio devices are gone. Yapped will use a collection of its own and never edits his.
- Capture devices:
  - Video: Razer Kiyo Pro Ultra, NVIDIA Broadcast camera, OBS Virtual Camera.
  - Audio: Elgato XLR Dock, NVIDIA Broadcast and others.

**Recording rates (measured on 50 to 58 sessions).**
- Camera: about 36 MB/min, up to 58.
- Mic: 5.76 MB/min (48 kHz).
- Cohost voice: 2.88 MB/min (24 kHz).
- A whole session folder: about 100–115 MB per recorded minute.

**Faults confirmed in the code and logs.**
- **Talk-over** is decided by loudness alone in the studio (`studio/src/live-session.ts:356-397`):
  - The threshold is 0.0248 RMS at the default slider.
  - One real cut, in the 27 Nov music-in-the-room game, had no creator speech in it.
  - The studio never logs its decisions, so the cause is the most consistent explanation rather than a proven one.
- **An unanswered bid sells after a fixed 8 s** (`SOLD_AFTER_ITS_BID`):
  - The sale does not wait for words still being written down or for a bid still being checked.
  - "Let's see what's next" does not end bidding.
  - These cases appear in replays only.
- **Judge timeouts count as "no"**:
  - The quick judge (`think`, 4 s) and the referee (4 s) both read a timeout as a no.
  - There were 5 timeouts in 76 calls on 27 Nov, all in back-to-back replays.
  - One of them dropped a real request ("Got the rock, who else"), and the next reader line came 5.8 s later.
- **Stray "you" subtitle**:
  - An unsure "you" is kept whenever the mic was loud in the last 1.2 s.
  - It is sent to the studio before the filter that keeps it from the writer.
  - Logged after the 27 Nov fix: replay `2026-11-27T22-05-56`, line 41.
- **Recording**:
  - The cohost voice and the event log are held in memory until the session ends.
  - A 5-hour show would need an 864 MB buffer.
  - Every interrupted session on disk lost both its cohost track and its event log.
  - `recover-session.ts` cannot recover them, because it reads the sample rate from a zeroed header.
- **Long sessions**:
  - Live sessions end at 30 minutes.
  - The render wait (`studioFree`) gives up after an hour.
  - The longest live session on record is 22 minutes.
- **Publishing**:
  - Request ids are made at request time and are lost if the request throws.
  - A reply with no results is recorded as posted.
  - A partial failure re-uploads to every platform.
  - Unknown channels fall back to main.
  - The one post on record is a private test.

**Latency baselines from the logs** (p50 / p95, n, small samples at 0.1 s resolution):

| Measure | 19-39-08 (chain) | 19-46-20 (Gemini) | 03-26-18 (older ears) |
|---|---|---|---|
| Speech end to ears' final reading | 0.8 / 1.4 s, n=43 | 0.8 / 1.3 s, n=60 | 1.5 / 2.2 s, n=50 |
| Speech end to cohost audible | 3.15 / 5.25 s, n=31 | 1.89 / 6.23 s, n=23 | 2.76 / 7.33 s, n=30 |

Two other measures:
- **Creator talks over until the cohost is silent:** 0.86 / 2.3 s (n=15) across the real chain logs of 25–27 Nov.
- **Referee answer:** 1.7 / 4.4 s (n=44), estimated, because the referee's own timing is not logged.

**Architecture decisions:** see `docs/studio/DESIGN.md`. In short:
- A show is one capture, plus a rundown, plus one live connection per segment.
- The contracts are in `shared/src/production.ts`.
- Six tracks build in parallel on their own branches and are merged in turn.

**Baseline artifact** (tested with fixtures/replays: the real renderer on a copy of a real recording):
- **Source:** a copy of `projects/2026-11-27-19-46-20-6b90ef` (the $20 mystery draft on Gemini), cut by today's code.
- **Command:** `whole-game.ts 2026-11-27-19-46-20-6b90ef --plain --make`, run with `YAPPED_PROJECTS` pointing at a scratch folder.
- **Credentials:** the worktree has no `.env`, so no key was available and nothing left the machine.
- **Output:** 99.3 s, 1080x1920 h264, AAC 48 kHz stereo. Mean -19.7 dB, peak -0.4 dB.
- **Content:** 36 kept lines out of a 356 s session, from the reader's "First up is a samurai sword" to Joel's "Yeah, this is pretty bad".
- **Files** (not committed) in `evidence/m0/`:
  - the video, `baseline-whole-game-plain.mp4`;
  - three frames;
  - a spectrogram, showing speech throughout and the game's tones;
  - the cut log.
- **Before/after use:** this is the "before" for M1. One thing it already shows: the kept lines include the game's own wait ("What is going on with the producer?" at 316 s).

**Commit:** `0619206`, the contracts plus this document and the design. No behaviour changed.
- Typecheck is clean.
- The tests pass 822 of 822. The first run was 821 of 822; the known flaky ears timing test passed on a re-run.

**Implementation checklist.** Each item is tied to the files it changes.

*M1: dependable recording (`ps/speech`, `ps/recording`)*
- Talk-over from speech evidence that the browser and engine share:
  - `shared/src/speech.ts` (new);
  - `studio/src/talk-over.ts` (new), which replaces the rule in `studio/src/live-session.ts:356-397`;
  - `engine/src/live/mic-voice.ts` (Node wrapper only).
  - Decisions are logged through the `talk-over` command.
- Judge outcomes that keep "unknown" apart from "no":
  - `engine/src/game/think.ts`, `engine/src/game/referee.ts`;
  - the Set in `engine/src/live/socket.ts` (`judgeBidOutcome`, `thinkOutcome`).
- A state-aware auction close with a visible closing state:
  - `engine/src/game/blind-auction.ts` (`CloseWindow`, `AuctionState.closing`);
  - the studio's auction board.
- Stray subtitles decided from voiced spans: `socket.ts` heardLocally, through a module of its own.
- Reader acknowledgements (`reader-played`) and `engine/scripts/latency-report.ts`.
- Chunked lanes, a manifest and a streaming compose:
  - `engine/src/live/recording.ts`;
  - the mic header and sidecar, and persisted sessions, in `engine/src/project.ts`;
  - recovery in `engine/scripts/recover-session.ts`.
- Heard spans:
  - per-sentence offsets in `engine/src/live/chain-voice.ts`;
  - captions and mouth from heard text only.

*M2: a directed challenge (`ps/direct`, `ps/show` program, `ps/core`)*
- Presets, the brief, deck checks, order provenance and preflight:
  - `engine/src/production/{policy,brief,preflight,routes}.ts`;
  - `engine/src/game/decks.ts`;
  - `production.json` written into the project.
- Director, proposals, participation, mutes, markers and the ledger:
  - `engine/src/production/{director,ledger}.ts`;
  - small hooks in `socket.ts`.
- Show story, memory bounds and the knowledge filter: `engine/src/cohost/*`.
- Studio panels: `studio/src/production/{PrepPanel,DirectorStrip,LiveControls,PhoneDirector}.tsx`.
- The public program projection and its separate listener:
  - `engine/src/show/program.ts`;
  - `studio/program.html` and `studio/src/program/*`.
- The portable game core: `core/` (`@yapped/game-core`), `engine/src/game/deal.ts`, and the blind-ranking adapter.

*M3: five-profile publishing (`ps/publish`)*
- `shared/src/publishing.ts`.
- `engine/src/publish/*`, covering the store, outbox, dispatcher, reconciler, migration, discovery and metrics.
- `engine/src/posting.ts`, which now takes prewritten ids.
- `engine/src/channels.ts`, with strict identity.
- `engine/src/autopilot.ts`, routed through the outbox and still disabled.
- `studio/src/Publish.tsx`.
- `engine/scripts/publish-rehearsal.ts` and `engine/scripts/publish-discover.ts`.

*M4: the live program (`ps/show`)*
- `engine/src/show/{obs,shows,health,routes}.ts`.
- `engine/scripts/obs-collection.ts`, which wrote `config/obs/Yapped.json` (since 9 Dec it writes `config/obs/Yapped-2.json`, the "Yapped 2" collection).
- `docs/studio/sources.md`.
- `studio/src/production/ShowPanel.tsx`.
- The segment flow in `studio/src/Live.tsx`.

*M5: multi-hour operation (`ps/recording`)*
- The persisted lease in `engine/src/live/open.ts`.
- `engine/src/live/lifespan.ts` and `engine/src/live/disk.ts`.
- Bounded histories in `socket.ts`.
- `engine/scripts/endurance.ts`.

*M6: editing and learning (wave 2)*
- Stage checkpoints in `engine/src/produce.ts`.
- Exclusions and markers honoured by the cutter (`engine/src/render/*`).
- An evidence check on titles from the ledger.
- A hierarchical long-session index.
- Overlap and lineage.
- Metric snapshots on a learning view.

*M7: extraction (`ps/core`)*
- `docs/friends-extraction.md`.
- `core/harness/import-check.ts`.

## M1: Make recording dependable

Nothing in this build ran against a real provider or device. Voice services, OBS, Upload-Post and
Restream were all stand-ins. The merged branch passes typecheck, 1159 engine tests and 51 core tests,
and the studio Vite build succeeds (**tested with fixtures/replays**).

**What changed.**
- Talk-over is decided by evidence of a voice, not loudness alone: speech-band level, that band's share, a room level, voice pitch, and an allowance for the studio's own sound coming back. One detector (`shared/src/speech.ts`) serves the studio and the engine. Every hold, resume and cut goes to the live log as a `talk-over` entry. (**tested with fixtures/replays**)
- The quick judge and the referee answer yes, no or unknown with a reason, and stop the request they gave up on. Unknown is never a no:
  - the referee is asked once more; if still unknown, the item stays open and the screen asks for the bid again;
  - a call for the next item that gets no answer twice shows "Want the next one? Say "next"." (**tested with fixtures/replays**)
- A sale that comes due waits while the ears are writing a line down, his voice is going, or a bid is with the referee. A listening hold lasts at most 2 s, and nothing waits more than 9 s past due. "Sold." or a plain call for the next item ends bidding at once. The board says "Closing: going to Gremlin" or "Holding a moment: ..." with no countdown. (**tested with fixtures/replays**)
- Live auctions keep the game's own windows: 8 s for an unanswered Gremlin bid, 5 s for other bids. A shorter window is an env switch (see flags). (**tested with fixtures/replays**)
- A stock word ("you", "Okay.", "Thank you.") becomes his subtitle only if the ears were sure (-0.5 or better), or the mic carried 100 ms of voice inside the word's own span and the reading was -0.6 or better. Otherwise it is dropped before any subtitle goes out. (**tested with fixtures/replays**)
- Reader lines are numbered. The engine logs each `reader-played` ack with `delayMs` and places the line at that time in the recording, not send time + 80 ms. (**tested with fixtures/replays**)
- The studio sends `reader-played`, output latency included, when a reader line starts playing. (**implemented**)
- Each live connection writes its recording to disk as it goes, in `lanes/<connection>/`: 60 s audio chunks, journals and a manifest, flushed every second and synced every 5 s. A crash loses about the last second of cohost voice and events, not all of it. The mic file has a real WAV header from its first byte and a sidecar with its rate. (**tested with fixtures/replays**)
- A cut-off reply is recorded and remembered by whole sentences heard, for the chain voice. Gemini and Grok keep the old letter-share estimate. Studio captions and the mouth follow what has actually played. (**tested with fixtures/replays**)
- `recover-session` works out a zeroed mic header's rate from the live log, refuses to guess, rebuilds events and lists what was lost (commit `a47968c`, under M5). (**tested with fixtures/replays**)

**Commits.** `ps/speech`, merged in `9ad0a82`:
- `91b6375` Judges say when they had no answer, and stop the request they gave up on
- `cfe202f` An auction lot waits for words still being written down and for the referee before it sells
- `dc3f727` Talking over the cohost is read from a voice's evidence, not loudness alone, and each decision is logged
- `63f4ea8` A short word is judged on the voice in its own stretch before it becomes his subtitle
- `f3def3b` Reader lines are numbered, and when the studio began playing one is logged with its delay
- `9a05968` A latency report from the live logs, and the baseline of 25 to 27 November
- `85e976b` A called sale keeps its hold limit, the 5 s live close is a switch, and a judge with no answer asks on screen

`ps/recording`, merged in `f5445fe`: `edc4210` (lanes and compose) and `f2a7602` (heard by whole sentences, captions as they sound).

**What was run** (all **tested with fixtures/replays**).
- Exit evidence, run after the wave 2 merge: the M0 baseline cut made again, the failure replays, heard-audio timing, and recovery after five random kills mid-chunk. All are in `docs/studio/evidence.md` (M1), with outputs in `evidence/m1/`.
- `ps/speech` final: 868 of 868. The three review findings were each reproduced as a failing test first.
- Auction replays 2026-11-27T21-11-16 and T21-05-06: the lot sells within 0.2 s of Joel's call (the logs sat 9.6 s and 16 s). The next item is read within 4 s of the call (the log had 18.6 s).
- `talk-over-replay.ts` on the raw saved mic: in the music game 19-46-20 the old rule made 4 holds or cuts with none of his words under them (43.81, 62.45, 83.19, 331.43 s) and the new rule made none. In the quiet game 19-39-08 both rules hold or cut the same replies (16, 18, 19, 50).
- Stock words: over 41 readings of 27 Nov, the stray "you" (22-05-56 line 41) is dropped and his small.en "Okay"s (-0.17 to -0.53) are kept.
- Lanes (833 of 833 at that step): the bunker session `2026-11-25-03-13-11-41a022` (60 replies) composes byte-for-byte as the old save; a writer killed with SIGKILL keeps its sealed chunks; a torn tail is reported.
- Heard by sentence: on the bunker replay all 13 cut replies differ from the old letter-share guess; uncut lines and the mix are byte-identical.
- Latency report over the 11 logs of 25–27 Nov. Speech end to final reading p50: 500 ms on chain-sonnet, 900 ms on gemini. Cue to audible reply p50: 2057 ms and 1427 ms.

**Where to look.** `shared/src/speech.ts`, `studio/src/talk-over.ts`, `engine/src/live/{mic-voice,talk-over-log,short-words,reader-acks,latency,lane,compose,heard}.ts`, `engine/src/game/{close-window,think,referee}.ts`, `studio/src/{auction-closing,heard-captions}.ts`. Scripts: `engine/scripts/talk-over-replay.ts`, `engine/scripts/latency-report.ts`. Baseline: `docs/studio/latency-baseline.md`.

**Still open.**
- **tested with actual providers/devices**: not done. No live session, browser, mic, speakers, phone or voice provider was used. Provider request cancelling (Anthropic, OpenAI-compatible, Gemini) was never exercised.
- The replays use the raw saved mic. The live feed had echo cancellation, noise suppression and gain control, so the live cut at 26–28 s in 19-46-20 is not explained. (**implemented**)
- The echo allowance (-15 dB) and slider levels were tuned on synthetic sound and two replays. Music with sung vocals can still count as talk. (**implemented**)
- Holding a sale for the ears assumes whisper-live's partial readings arrive within 2 s. The phone's auction view does not show the closing line. (**implemented**)
- Reader delay has no real numbers yet; the next live log gives the first. The M0 baseline cut was not re-rendered with this code. (**implemented**)

**Flags for Joel.**
- The 5 s live close for an unanswered Gremlin bid shipped on in `cfe202f`, which made the "needle" line (also at 5 s) unable to come before the sale. `85e976b` turned it into a switch: `YAPPED_CLOSE_AFTER_ITS_BID_MS` (and `YAPPED_CLOSE_AFTER_MS` for other bids), in ms, empty by default. Empty means the game's own 8 s, with the needle at 5 s. Set shorter, the needle comes 3 s before the sale but never sooner than 2 s after the bid. Values from 1000 to 60000 are accepted, so at 2000 or less the needle still cannot come first. Whether to turn it on, and the 2 s floor, are his call. (**awaiting Joel's performance review**)
- The wording "Want the next one? Say "next"." and the board's closing lines are the builder's choice; he has not heard or seen them. (**awaiting Joel's performance review**)
- How talk-over feels with music or a TV in the room, and with his real speakers or headphones. (**awaiting Joel's performance review**)
- Whether stray "you" subtitles are gone and his quiet "Okay"s stay, in the next recording. (**awaiting Joel's performance review**)

## M2: A directed challenge end to end

**What changed.**
- A recording can be opened under a preset (blind challenge, produced challenge, planned entertainment) or a saved brief, from a folded Production panel above Start. Set to "none", it plays as before. (**tested with fixtures/replays**)
- A brief holds the promise, rule, opening, ending, fallback, items, opportunities and prep. It is written by the configured model, or by plain rules when there is none. A blind or outline briefing never names an item, the hidden category or an answer. (**tested with fixtures/replays**)
- Deck checks block a produced recording on duplicates, near-duplicates, must-have problems and a dealt item with no picture. A blind creator sees what is wrong without the item names. Start is disabled with the reason while a check blocks. (**tested with fixtures/replays**)
- The order says where it came from. Blind challenge deals from a recorded seed that also drives the dice. A curated order is committed and timestamped before recording. A seeded order is recorded as seeded (`9a4e911`). `production.json` records what each performer was told. (**tested with fixtures/replays**)
- Preflight reports camera, mic, voice, disk, open sessions, profile, mode and deck checks, each problem with a fix. It opens the chosen camera and mic briefly and reports their real names. (**tested with fixtures/replays**, with a stand-in for the browser's devices)
- Under a production, a bounded director offers the brief's opportunities only when their trigger is seen. Each proposal is checked on arrival and again before it acts. Cues reach only the creator's monitor, one at a time, and are never spoken. A director that throws is switched off; the game and recording carry on. (**tested with fixtures/replays**)
- Joel's controls: mute direction, ask for a cue, mute the cohost, participation (active, occasional, listening, offstage), hold, mark, bad take, leave-out. Marks and exclusions go to the log, the recording and `editorial.json`. (**tested with fixtures/replays**)
- In the engine, a reply cut by the emergency mute keeps only what was heard on the board, in the log and in memory, using the studio's played-ms figure when it sends one. A line muted before anyone heard it is not said: no bid, no log line, no memory. (**tested with fixtures/replays**)
- In the studio, the mute first flushes the cohost audio already queued and reports how much played. (**implemented**)
- An editorial ledger records claims, choices and reversals against exact events. One knowledge check filters cues, context and memory for each performer. The cohost's show story carries between segments at a fixed size, filtered for the current deck's secrets. (**tested with fixtures/replays**)
- The public program projection is built from an allowlist: no direction, hidden answers, deck order or paths. It is served on a listener of its own that only sends, needs its own key and replays no speech. (**tested with fixtures/replays**)
- Blind ranking plays on the portable core's rules with unchanged cues, timings and snapshot shapes, and writes `game-event` records beside them. (**tested with fixtures/replays**)

**Commits.** `ps/direct`, merged in `fe3d507`: `94f2cdc`, `ccf97cc`, `d6d3641` (presets, brief, deck checks, preflight, routes), `aada33d` (ledger, revision, knowledge check), `6a2bc4b` (director, cues, participation, mute, hold, markers), `35d1517` (show story, summary filter, bounds), `a7e5961` (studio panels), `2880911` (the mute silences queued audio), `19a0e72` (plan edits, preflight opens the devices).
`ps/show`, merged in `cec5566`: `ebf16e3` (the public program). `ps/core`, merged in `685c15f`: `c25fe76`, `e3357ed` (WIP), `8d87a5c` (blind ranking on the core), `9a4e911` (sealed host rank, seeded order).
At merge (`cec5566`), the show's state and direction's state became one combined show state: the show gives segment and scene, direction gives participation, the mutes and the hold.

**What was run** (all **tested with fixtures/replays**).
- Exit evidence: the doomsday bunker draft, taken from preparation through the real live socket with replayed cohost lines to a rendered full-game cut of 167.53 s with 48 cuts. The public view had no leaks and showed no item early. Fetch calls: 0. It is in `docs/studio/evidence.md` (M2), with outputs in `evidence/m2/`. The draft-bunker deck has three items with no picture: the food supply, the hot tub and the karate guy. The hot tub has a picture file, but the deck does not point to it.
- `ps/direct` final: 914 of 914. 3 of the 5 new mute and hold tests failed against the code from before the fixes.
- Briefings checked for leaks over every repo deck under every preset, and against a fake model that puts secrets in every field.
- Replay of the 27 Nov mystery draft: the ledger finds all eight sales; the memory naming the samurai sword 1.7 s before its reveal is now removed for a blind cohost.
- `ps/show` program step: 26 tests, including a replay of the 27 Nov $20 draft. `ps/core` step 2: 50 core and 832 engine tests.
- Merged branch: typecheck clean, 1159 engine and 51 core tests, studio Vite build succeeds.

**Where to look.** `engine/src/production/*`, `engine/src/cohost/{story,context,memory}.ts`, `engine/src/show/{program,program-server}.ts`, `engine/src/game/{decks,deal,ranking-table,game-record}.ts`, `studio/src/production/{PrepPanel,DirectorStrip,LiveControls,PhoneDirector}.tsx` with `prep.ts`, `devices.ts` and `bus.ts`, `studio/program.html`, `studio/src/program/*`.

**Still open.**
- **tested with actual providers/devices**: not done. No studio panel or program page has been opened in a browser or OBS. No real model has written a brief or reworded a cue. The mute has not been heard in a real room with a real voice.
- Hold freezes game ticks, but a spoken or manual "next" can still move the game on while held. (**implemented**)
- Listening mode counts a question with "you" in it as an invitation, so with guests a question meant for a guest would invite the cohost. (**implemented**)
- The story's same-deck filter leans towards leaving things out (it dropped "pineapple pizza" next to a deck holding a pizza delivery guy). (**implemented**)
- The step 2 report said ordinary sessions kept only the old deck seal for memory reminders; step 3 filters the desk's summary in every session. Whether reminders in ordinary sessions are now filtered is not stated in the reports. (**implemented**)

**Flags for Joel.**
- Two decks have no pictures and are refused: `dream-pizza` and `rank-gta-6-story-missions-cd0a`. The reports say any preset refuses them, not only produced challenge. The three new ranking decks in his main checkout were not inspected. (**tested with fixtures/replays**)
- The brief model defaults to `anthropic/claude-sonnet-5.5` (`YAPPED_BRIEF_MODEL`); cue rewording is off unless `YAPPED_DIRECTOR_REWORD=on`. (**implemented**)
- The studio's program shows viewers a mystery draft's goal; the core keeps it out of public views, so a broadcast takes it from the privileged view on purpose. (**implemented**)
- Whether cues, participation modes and the show story make recordings better, and whether the knowledge limits feel right on camera. (**awaiting Joel's performance review**)

## M3: Five-profile publishing

**What changed.**
- Posting goes through a durable outbox under `projects/_publishing/`, one record per destination. The idempotency key, request id, external id, account binding, file hash and caption revision are on disk before any request. Each request carries one platform. (**tested with fixtures/replays**)
- The four audit faults are fixed: ids survive a throw; an empty or skipped reply is never "posted"; a partial failure resends only the failed platform; an unknown profile or show is held, never sent to main. (**tested with fixtures/replays**)
- A lost answer is looked up first. It is resent under the same key only inside the 24-hour window, and only if file bytes, account, destination and time are still as approved. (**tested with fixtures/replays**)
- A refused key stops all sending after one request. It can be lifted by Try again, by "Key fixed", or by starting with a different key; only a 12-character hash of the key is stored. Rate-limit headers set a global wait. (**tested with fixtures/replays**)
- Every show is a profile with posting times in its own time zone (default `YAPPED_TIMEZONE`, else America/New_York). Views are never added across platforms. Numbers carried over from the old posts file are stale, never measured. (**tested with fixtures/replays**)
- Account checking only reads, and only a recorded run marks an account connected. A mocked connector is never "connected". (**tested with fixtures/replays**)
- The Publishing tab (`#publish`): profiles, review cards, batch approval to ticked destinations, the outbox, "Stop sending from this computer" kept apart from "Cancel what Upload-Post holds", and a diagnostics drawer. (**implemented**)

**Commits.** `ps/publish`, merged in `b2cf266`:
- `912314e` A publishing outbox that writes its ids down before it sends, and never calls an empty reply posted
- `d3b277b` Every show is a profile, views stay per platform, and carried-over numbers are stale
- `fe1b49a` Publishing routes, read-only discovery, and stopping kept apart from cancelling
- `d3efcbb` The Publishing tab: profiles, review cards, batch approval, the outbox and two stop controls
- `9dc624b` A five-profile publishing rehearsal against a stand-in Upload-Post
- `beef908` A refused key can be lifted from the studio, and a lost answer is never resent with changed bytes

**What was run** (all **tested with fixtures/replays**).
- Exit evidence: a five-profile rehearsal against the Upload-Post stand-in, plus unknown-profile, legacy-migration and unconfigured-profile runs. Fetch escapes: 0. It is in `docs/studio/evidence.md` (M3). A read-only discovery script, `cd engine && pnpm publish-discover` (`87b1f36`), lists which accounts and platforms the key reaches for each profile. It writes nothing unless given `--record`, and it never posts or schedules. It was run against the stand-in only. The real call needs Joel's key and has not been made.
- `ps/publish` final: 864 of 864. Four review findings were real and fixed, each with a regression test.
- `publish-rehearsal.ts`: five profiles interleaved with injected faults (answer lost, partial failure, empty results, refused key, rate limit, renamed handle, replaced account, restart mid-send): 38 of 38 checks, no identity crossover and no duplicate submission.
- The old `posts.json` migration ran on a read-only copy of the real file: nothing sent, nothing set ready.
- Merged branch: typecheck clean, 1159 engine and 51 core tests, studio Vite build succeeds.

**Where to look.** `shared/src/publishing.ts`, `engine/src/publish/*`, `engine/src/{posting,channels,autopilot,today,schedule,plan}.ts`, `studio/src/{Publish.tsx,publish-view.ts,Today.tsx}`. Script: `cd engine && npx tsx scripts/publish-rehearsal.ts [--out dir]` (writes to `lab/runs/publish-rehearsal/`, ignored by git). The fake service is `engine/test/fake-upload-post.ts`.

**Still open.**
- **tested with actual providers/devices**: not done. No request went to the real Upload-Post. Idempotency replay, the status, history and schedule lookups, DELETE on a schedule, rate-limit headers and the accounts reply are modelled from its docs. Every destination reads "unverified" until a real recorded discovery run.
- The Publishing tab has not been opened in a browser. (**implemented**)
- `publish-discover` exists now (see above). The Publish tab's own account check (the route with `record:false`) still writes when it opens the records, because it carries over old posts and brings in channels. Use the script for a first look. (**implemented**)
- ~~The same Short cannot go to two profiles' accounts on one platform.~~ It can now (Phase 2 §9). Try again on a held or failed row sends at once. Autopilot stays off. (**tested with fixtures/replays**)
- The first engine start with this code carries Joel's real `projects/_posting/posts.json` into the outbox once; nothing in it is sent. (**implemented**)
- Whether the tab's layout and wording work for Joel. (**awaiting Joel's performance review**)

## M4: The outgoing live program

**What changed.**
- OBS control over obs-websocket 5 (`engine/src/show/obs.ts`): password from `OBS_WEBSOCKET_PASSWORD`, 127.0.0.1 only, explicit operations, never a toggle. After a reconnect it reads the actual scene, recording and stream before acting on the latest wish. StartStream needs an explicit confirm and nothing calls it. Off unless `YAPPED_OBS=on`. (**tested with fixtures/replays**, against a stand-in OBS)
- `obs-collection` writes a Yapped scene collection (then five scenes: Challenge, Conversation, Chat, Break, Ending; since 9 Dec the "Yapped 2" collection with a sixth, Yapped React, and the watch window) and a profile (hybrid MP4, NVENC, 1920x1080, 30 fps, three audio tracks, no stream service). It refuses OBS's own folder and never touches "Just Chatting". (**tested with fixtures/replays**)
- The studio keeps the camera; with `?obs=1` a clean "Yapped camera" window shares its stream for OBS to capture. (**implemented**)
- Shows (`projects/_shows/<id>/`) have a rundown and change segment only at a legal boundary: nobody mid-line, the reader done, no challenge mid-round. Manual changes bump a revision; older automation is dropped. Every new show starts in rehearsal. (**tested with fixtures/replays**)
- The studio opens one live connection per segment while the camera keeps recording. End ends an armed show. A dropped connection reopens up to 3 times in 2 minutes. (**tested with fixtures/replays**, with a fake host)
- At merge (`cec5566`), a show connection writes its lane through the recording track's lanes, tagged with its segment in the lane manifest; `/api/show/compose` uses the recording track's compose. (**tested with fixtures/replays**)
- Health lines for OBS output and control, recording, disk, voice, listening, chat, Restream and each destination: unmeasured is unknown, old is stale, never ok. (**tested with fixtures/replays**)
- Chat lines that give orders, ask for hidden answers or carry links never reach the cohost word for word or the program; a flagged display name becomes "Someone". In a show, chat inspires the cohost at most 4 times in 5 minutes, 15 s apart. (**tested with fixtures/replays**)
- A broadcast start is refused in rehearsal, without OBS control or stream settings, or without the confirm; the stream key is never returned. (**tested with fixtures/replays**)
- No test can reach the real OBS, whatever `.env` says. (**tested with fixtures/replays**)

**Commits.** `ps/show`, merged in `cec5566`: `4050cee` (OBS control), `0fc620f` (collection, profile, camera window, source plan), `dd3c6fe` (shows, health, chat), `5cb9b15` (Show panel, one connection per segment), `d74cdf5` (tests kept away from the real OBS), `b02114f` (End ends a show, lanes per connection, participation reaches the session, narrower chat checks). The program page `ebf16e3` is under M2.

**What was run** (all **tested with fixtures/replays**).
- Exit evidence: a local program recording through a whole show, in `docs/studio/evidence.md` (M4). The stricter scene-order checks found two problems. First, at every segment change a wrong scene showed for 50–160 ms. Second, the ending scene never showed the final board. Both are now fixed (`7a8176c`, `45ae588`), and the program run passes 24 of 24 checks, both scene-order checks included. (**tested with fixtures/replays**) Still open from the observations: an approved chat line stays up across segment changes for its full 20 s, and a conversation segment's title never reaches the program.
- `ps/show` final, before the merge: 907 of 907; six review findings, all real, fixed. Studio Vite build passed.
- Replay against the 27 Nov $20 draft: an advance asked for during item 2 went at 349.6 s, when the cohost finished its line after the result.
- Two offline live sessions recorded into one capture, the second 40 minutes in; both segments' voice and events reach `timeline.json`. This test was adjusted at merge to keep the capture recording while segments run.
- Merged branch: typecheck clean, 1159 engine and 51 core tests, studio Vite build succeeds.

**Where to look.** `engine/src/show/{obs,obs-link,obs-collection,shows,health,show-link,chat-desk,broadcast,lanes,routes}.ts`, `engine/scripts/obs-collection.ts`, `config/obs/`, `studio/src/production/{ShowPanel.tsx,segment-flow.ts,show-view.ts,camera-window.ts}`, `docs/studio/sources.md` (with the 11-step device test). The panel is opt-in with `?show=1` or `?obs=1`.

**Still open.**
- **tested with actual providers/devices**: not done. Nothing ran against the real OBS 33.0.1, the camera, Restream or a stream. Whether OBS imports the generated collection and profile is unknown. The Restream destination endpoint is from memory of its docs and was never called. Start broadcast has never been pressed, by design.
- The 11-step device test in `docs/studio/sources.md` has not been run. (**implemented**)
- A whole multi-segment show has not run in a real browser: End calling `/api/show/compose`, the preview mix and the auto-cut on a show project. (**implemented**)
- If the browser closes before End, lanes stay on disk uncomposed until `/api/show/compose` is called by hand. (**implemented**)
- OBS's `RecordStateChanged` is not yet written into the session's events, so the OBS recording is not mapped onto Yapped's timeline. (**implemented**)
- Joel's calls: the OBS recording path (default `C:/Users/Yeyian PC/Videos/Yapped`, or E: with `--record-path`), and the camera arrangement (studio keeps the camera, not OBS plus Virtual Camera). How the program and show feel on a real stream. (**awaiting Joel's performance review**)

## M5: Multi-hour operation

**What changed.**
- Renders and transcription wait on a lease kept at `projects/_leases/studio.json`, held by every live connection and capture track. The one-hour escape is gone. (**tested with fixtures/replays**)
- A stale lease is reclaimed only when its owner's files and probes say nothing is recording. A live process id gets three ttls (90 s) before that, so a reused Windows pid cannot wedge it. Decisions go to `decisions.jsonl`, one line per wait, repeated every 10 minutes. (**tested with fixtures/replays**)
- `pnpm --filter @yapped/engine release-studio [--force]` clears a stuck lease by hand. A phone whose track handshake fails lets the studio go. (**tested with fixtures/replays**)
- Ordinary sessions keep 30 minutes, and the ceiling now fires whatever the wall clock says. A session opened with `show=<id>` gets 6 h, a 20-minute idle limit and a $40 voice-cost ceiling across its connections, each warned about first. (**tested with fixtures/replays**)
- Disk is counted in minutes at 115 MB a minute: a warning below 120 minutes, optional work paused below 15. Nothing is deleted. (**tested with fixtures/replays**, with fake free-space readings)
- Free space is read with statfs. It read this PC's own disk during the tests, but no disk was filled, so this is not counted as a device test. (**implemented**)
- `recover-session` refuses a session still being recorded or finished (`--force` overrides). Show segments opened after minute 10 now record, and a segment's end no longer holds a live place for 45 s. (**tested with fixtures/replays**)
- Session state that grew with length is bounded: held boards (a WeakMap), desk lines (4,200), chat people (500), ledger (3,000) and direction outcomes (2,000), the last two also written to the log. (**tested with fixtures/replays**)

**Commits.** `ps/recording`, merged in `f5445fe`: `eceb12f` (WIP), `a47968c` (lease, lifespan, disk, recovery), `e57e310` (later segments record), `79f20ff` (endurance harness), `3945295` (track handshake), `157a868` (reused pid, release-studio, log once), `1a6c9b6` (ceiling timer), `f590543` (recovery guard), `611395b` (test fix). From `ps/direct`: `35d1517` (memory bounds).

**What was run** (all **tested with fixtures/replays**).
- `ps/recording` final: 883 of 883, run in a scratch clone of the branch because the session could not write to its worktree; the commits were then merged. Four regression tests failed against the old code.
- Endurance, 10 real minutes (`endurance.ts`, scripted stand-in cohost and stand-in camera), on `ps/recording` before the show merge:
  - heap 25.1 MB after the first minute and 24.8 MB at the end (-0.3 MB after a forced GC); rss high-water 163.8 MB;
  - lane writes waiting peaked at 151,680 bytes; 4 connections (3 segments plus a forced reconnect at 272 s), 4 lanes sealed, 0 gaps;
  - 73 replies placed; reply 19 crosses a chunk file at 149.55 s and matches sample for sample;
  - the render queued at 180 s ran at 646 s, after the lease was released at 600 s;
  - one check failed: the camera file was 601.01 s against a 599.98 s session.
- A 60-minute run at 15x passed every capture check: 6 lanes, 334 replies, 0 gaps, 0 MB heap growth.
- Merged branch: typecheck clean, 1159 engine and 51 core tests, studio Vite build succeeds.
- **The 5-hour run** on the fully merged wave 1 (`cec5566`), in real time: 18,052 s real for 18,000 s of show, with 20-minute segments. The report is in `evidence/m5-endurance-5h/endurance.md`, which git ignores.
  - **Memory:**
    - heap 27.2 MB after the first minute and 32.8 MB at the end, both after a full GC: 5.6 MB of growth over 5 hours;
    - heap high-water 58.3 MB, rss high-water 304.5 MB, array buffers high-water 379.3 MB.
  - **Queues:**
    - lane writes waiting peaked at 380,640 bytes and 16 lines;
    - track and live sockets never buffered.
  - **Capture:** every check passes.
    - camera 18,000.41 s and mic 18,000.00 s, against an 18,000.03 s session;
    - camera-to-mic drift 0.0 ms, steady at -53 ms from start to end;
    - no mic gaps.
    - The 1 s camera overshoot seen in the 10-minute run did not come back.
  - **Live:**
    - 16 connections (15 segment changes plus 1 forced reconnect at 8,102 s), 16 lanes composed, 0 skipped;
    - 0 gaps, 0 clock jumps, 0 damaged chunks, 0 s missing;
    - 2,210 cohost replies placed, 435 of them talked over and recorded as cut;
    - a reply crossing a chunk file matches sample for sample.
  - **Render under the lease:** queued at 5,400 s; the lease was released at 18,004 s; the render ran at 18,050 s with no holders, so it never ran under the lease.
  - **Disk:** 3,156 MB of project, 10.5 MB a minute. The stand-in camera is 60 kb/s, far below a real one.
  - **Sound:** samples at the start, middle, end, chunk boundary and reconnect were read on a spectrogram and checked sample by sample.
    - The cohost track has no clicks or gaps: its largest sample steps are the tone's own.
    - The mic samples have three single-sample clicks. Each falls exactly where the stand-in voice switches between talking and quiet: for example, 131 rms in the 20 ms before and 4,199 rms in the 20 ms after. The generator starts and stops each burst with no fade, so the clicks are not the recorder's.

**Where to look.** `engine/src/live/{open,lifespan,disk,recover}.ts`, `engine/src/track-socket.ts`, `engine/scripts/{endurance,release-studio,recover-session}.ts`. Run: `cd engine && npx tsx --expose-gc scripts/endurance.ts --minutes 300 [--fast 20]`.

**Still open.**
- **tested with actual providers/devices**: not done. No real multi-hour show, real engine crash with OBS still recording, or full disk. The endurance cohost is scripted, with no reader, game, ears or memory.
- The 5-hour run used `cec5566`. It does not include the later done lines, crash-cut or program fixes, which were tested by their own tests and evidence runs. Its cohost is scripted. (**tested with fixtures/replays**)
- No OBS probe is registered with `watchStudioState`, so crash recovery checks capture files and live logs only, not whether OBS is still encoding. (**implemented**)
- The 1.03 s camera overshoot of the 10-minute run was 0.41 s over 5 hours, so it does not grow with length. (**tested with fixtures/replays**)
- `log()` and `ws.send` still ignore backpressure. (**implemented**)
- Joel's call: the $40 show cost ceiling and the 20-minute idle limit are the builder's defaults (Gemini measured about $6.20 an hour); idle does not count chat. (**awaiting Joel's performance review**)

## M6: Long-session editing and learning

**What changed: the edit.**
- The edit runs in durable stages (`engine/src/editing/stages.ts`). Each stage records its inputs, so after a restart the run carries on from the last good stage. One Short that fails stops only itself. Source media is identified by name, size and modified time, not by a full hash. (**tested with fixtures/replays**)
- A video a post names is never made over.
  - A changed edit gets a `-r<k>` fork whose number no post and no file already has.
  - A held episode or segment video stays held on every later run.
  - An unreadable publishing record counts as naming everything, so nothing is overwritten by mistake. (**tested with fixtures/replays**)
- The cutter honours `editorial.json`:
  - a left-out stretch is never cut in, and no caption falls inside it;
  - a bad take drops the 10 s before the press;
  - a mark makes the 20 s before and 5 s after a candidate.
  - Output a leave-out makes impossible is moved to `production/superseded/`. Nothing is deleted. (**tested with fixtures/replays**)
- Titles, stake lines and episode descriptions may claim only what the cut keeps.
  - The check is against the beats with leave-outs and bad takes removed.
  - A planned reversal that never happened cannot be claimed.
  - "X beats Y" needs the cut to show the moment the final score was reached.
  - The check is rule-based (regular expressions). A failed check swaps in the plain title. (**tested with fixtures/replays**)
- Caption words the viewer never heard (cut off by an interruption) are dropped. (**tested with fixtures/replays**)
- **A long show is edited a window at a time** (`engine/src/editing/long*.ts`, `lineage.ts`):
  - an index of the recording;
  - chapters;
  - one video per segment, each track seeked at its own offset;
  - Shorts chosen per window.
  - A candidate's id is a hash of its own sentences, so a leave-out earlier in the show does not rename it.
  - Windows that fail are read again on the next run, and only those. If every window fails, the run ends `failed`, not "nothing worth a Short".
  - Long-show Shorts go to a review queue (`production/long/queue.json`), and autopilot skips them.
  - (**tested with fixtures/replays**, on a synthetic show that loops one game's lines)

**What changed: learning and Today.**
- A learning snapshot joins each publication to how it was made: deck, preset, brief, profile, length and layout. A missing number stays missing and is never zero. It answers the five dashboard questions. Groups are comparable only with 3 measured posts on one platform. Whole-game cuts, episodes and segment videos are not counted as Shorts. (**tested with fixtures/replays**)
- **A Learning tab** (`studio/src/learning/*`) shows the snapshot. Opening it never writes. (**tested with fixtures/replays**)
- **Today has a first-use path** (§16 steps 1–5):
  1. **Check the set.** Done only when nothing is unknown. Its "Check camera and mic" button keeps the result per browser.
  2. **Record a produced challenge.** Only `produced-challenge` counts.
  3. **Review the cuts.** Counts only Joel's own decisions: no autopilot, no test posts.
  4. **Approve a post.**
  5. **Look back at what was learned.**
  - (**tested with fixtures/replays**)
- **Set it up for the next take** (on the phone) arms the next session on the computer. It is tied to the deck and expires after 30 minutes. Clearing it restores the segment's own preset and brief. (**tested with fixtures/replays**, unit test only)

**Commits.**
- Editing: `4e20eb4`, `96ed351`, `6e6d36e`, `60f8915`; review fixes `152e9ed`.
- Learning: `f4ef2d0`, `7d5653a`; review fixes `92c618b`.
- An adversarial review found 14 problems in editing and 13 in learning. All were checked against the code and fixed with regression tests, except one in the publish track's `metrics.ts`, which is listed below.

**What was run** (all **tested with fixtures/replays**).
- Final merged branch (`62da0cd`):
  - `pnpm -s typecheck` clean;
  - 51 core and 1239 engine tests pass;
  - the studio Vite build succeeds.
- `editing-stages`, `editing-cuts`, `editing-evidence` and `editing-long` tests:
  - **a real `buildEdit`** on generated WAV tracks, with no cut or caption inside an excluded 18–25 s;
  - **three produce runs in a row** that leave a posted `episode.mp4` unchanged;
  - **two "cut it again" runs** giving `-r2` then `-r3` with the posted `-r2` untouched;
  - **a long show** with two failed windows that the next run reads again, and only those.
- The M1 baseline cut was made again from a copy of the 27 Nov $20 mystery draft (see `docs/studio/evidence.md`, M1 §1). No model was used, so the plain fallbacks chose the lines.

**Where to look.** `engine/src/editing/*`, `engine/src/produce.ts`, `engine/src/render/{autoedit,moments}.ts`, `engine/src/episode.ts`, `engine/src/learning/*`, `studio/src/learning/*`, `studio/src/Today.tsx`. Run: `cd engine && npx tsx scripts/produce-session.ts <project>`; `npx tsx scripts/long-edit.ts --make-show` (refuses unless `YAPPED_PROJECTS` points away from the real projects).

**Still open.**
- **tested with actual providers/devices**: not done.
  - No moment picker, reviewer, window chooser or model title ran, because no provider calls were allowed. Selection quality and cost per window are unmeasured: about 60 windows, so up to about 180 calls, for 3 hours.
  - No video from the changed cutter has been watched or listened to.
  - No real session has Mark, Bad take or Leave-out pressed yet.
- **The edit version went up to 3.** On its next produce, every existing session rebuilds its edits: the ones no post names are rendered again, and the ones a post names get a new revision beside them. This is heavy work; run it when Joel is not recording. (**implemented**)
- The review queue for long shows has no screen in the studio yet. It is in `production/long/queue.json` and `produce.json`. (**implemented**)
- A held episode cannot yet be rendered under a new path. (**implemented**)
- Long windows choose by words, the game's account, the ledger and marks. They do not use the audio and laugh signals the short picker uses. (**implemented**)
- Segment videos use the plain preview layout, not the episode layout. (**implemented**)
- The overlap and lineage step for re-picked moments is not done. (**implemented**)
- Not exercised end to end:
  - the autopilot `drain()` path;
  - the segment camera-offset fix with ffmpeg;
  - the `--make-show` guard. (**implemented**)
- In `engine/src/publish/metrics.ts`, a reading taken after its window's band has closed is dropped. Learning corrects this on display only. (**implemented**)
- Preparation and correction time cannot be measured yet. (**implemented**)
- Real analytics: the only real post is the private test, so every learning answer reads "nothing to learn from yet". (**implemented**)
- **Joel's calls** (**awaiting Joel's performance review**):
  - the bad-take reach (10 s) and the mark window (20 s before, 5 s after);
  - whether a camera with a preflight warning should still pass step 1;
  - tuning cue frequency, participation and pacing from real footage.

## M7: Extraction documentation and migrations

**What changed.**
- `core/` is a workspace package, `@yapped/game-core`, with no runtime dependencies and no Node or browser types. It has neutral seats, deck checks, commands that refuse with a code and a reason, seeded luck, an injected clock, versioned events (`v:1`) and public, per-seat and privileged views. (**tested with fixtures/replays**)
- Blind ranking (2 to 8 seats, optional sealed mode) and the auction (open or sealed bids, budgets, a clock close with a bounded hold, draft keep-or-give, a secret goal) are in the core. Only blind ranking runs on it in the studio. (**tested with fixtures/replays**)
- A host who also has a seat can no longer take back their own sealed rank once ranks are showing (`9a4e911`). (**tested with fixtures/replays**)
- `docs/friends-extraction.md` sets out the package boundary, what moves to the friends app, what stays personal, record versions (0 for snapshot-only recordings, 1 for game events) and the migration order: auction, top ten, secret duel, Who Am I. (**implemented**)

**Commits.** `ps/core`, merged in `685c15f`: `c25fe76` A portable game core that two people can play without the studio; `e3357ed` WIP: step 2; `8d87a5c` Blind ranking plays on the portable core, and a map of what moves to the friends app; `9a4e911` A host who plays cannot take back their own sealed rank, and a seeded order is recorded as seeded.

**What was run** (all **tested with fixtures/replays**).
- Step 2: 50 core and 832 engine tests. The merged branch has 51 core tests, the extra one being the sealed-host regression test.
- The core replays the 2026-11-19 basketball ranking and the 2026-11-27 $20 mystery draft move for move, to the same boards, budgets and goal reveal.
- Secret views: every public and seat view, at every step of 24 whole games, holds no unrevealed item or secret goal.
- `import-check` plays a ranking and a sealed auction in a fresh process with an empty environment; it loads only the harness and the package's own files.
- Two simulated people play whole rankings and auctions, open and sealed, pressing only what their own view shows.

**Where to look.** `core/src/*`, `core/harness/{two-humans,import-check}.ts`, `core/test/*`, `engine/src/game/{deal,ranking-table,game-record,blind-ranking}.ts`, `docs/friends-extraction.md`. Run: `pnpm --filter @yapped/game-core import-check` and `pnpm --filter @yapped/game-core harness`.

**Still open.**
- **tested with actual providers/devices**: not done. No friends-app client or real devices; all participants are simulated. No ranking on the core has been played on Joel's set.
- The studio's auction uses only the core's dealing; its bids, closes and hand-outs are still its own. The core's auction differs from the studio's (one 5 s close window, no self-outbid). (**implemented**)
- The studio deals with Math.random, not a seed, so its games replay from the recorded order and moves. (**implemented**)
- No network layer exists, so a client claiming to be the table is not yet shown to be prevented. (**implemented**)
- How the friends app feels with real people. (**awaiting Joel's performance review**)

## After review: fixes made to wave 1 and 2 (4 Dec 2026)

The exit-evidence runs and their reviews found product defects. Each fix below has a regression test that fails on the old code, and each had a separate adversarial review whose real findings were fixed too. After all of them, on `d9df3f9`: typecheck clean, 51 core and 1282 engine tests pass, and the studio build succeeds. All of this is **tested with fixtures/replays**.

- **Program scenes** (`7a8176c`, `45ae588`):
  - Each session knows its own segment and takes a scene only from that segment, so a segment change never draws the new scene with the old session's caption or board.
  - A show opening while an ordinary session is still on holds 'break' until its own scene arrives.
  - The ending shows the show's last board.
- **Edit refs** (`4a2d784`): every observed entry in an `*.edit.json` names the events behind it (`<connectionId>#<seq>`). Old logs without refs give empty refs.
- **Mutes** (`17a4dce`, `3ad0725`, `54b1ead`):
  - Direction and cohost mutes and unmutes are written to `session.jsonl` and `editorial.json` on the session clock.
  - The edit record lists any muted stretch its cut reaches, and the claim check never credits direction or a cohost line inside one. Muting is not a leave-out: the stretch stays in the video.
- **Crash-cut replies** (`2863000`, `ef40cce`, `03cad78`, `fcc1725`):
  - Every cohost reply now writes a `done` line to its lane once all its sound has arrived. A reply with that line is never taken as cut by a crash.
  - The last reply without one is taken as cut only if its sound was still arriving within 2 s of the writer's last sign of life, or if its words need clearly more sound than reached the disk. Lanes recorded before this change keep the older guess.
  - A crash-cut reply is placed with `cut: true` and only its heard words.
  - The recovery note now says how far the recorded voice plays on the session clock, not just when it was last written.
- **Discovery script** (`87b1f36`): see M3.
- **Evidence made again** (`d9df3f9`, `docs/studio/evidence.md`):
  - M4: the program run passes 24 of 24.
  - M1 §4: five random kills. In each, the earlier reply is placed whole and the killed reply is placed as cut by the crash.
  - M2: the re-made edit names its events and lists two mutes.
  - M3: discovery was run against the stand-in.
  - Not re-run: the M3 rehearsal and the M1 baseline cut.

**Still open.**
- **Crash-cut words** (**awaiting Joel's performance review**):
  - A crash in the gap between a reply's last sound and its done line can still take a whole reply as cut. Its sound is all placed, but its last sentence's words are kept as "cut part way" and not as heard. The evidence run's kill 5 shows this.
  - The 2 s limit assumes the voice never pauses that long in the middle of a reply.
- If cohost-done is ever skipped for a reason other than a crash, the last reply could be logged as cut by a crash. Not every error path in `socket.ts` was checked. (**implemented**)
- Claims are checked against the mutes in `session.jsonl`. A session whose mutes were only in `editorial.json` would need them passed in. (**implemented**)
- Each look-only discovery run leaves a throwaway copy of the records in the system temp folder (`yapped-discover-*`). (**implemented**)

## Phase 2: production quality, the showrunner and operations (5 Dec 2026)

The brief of 4 Dec moved from building features to production quality, entertainment quality and
readiness. The branch is still `personal-studio`, not merged to `main`. On `8e7427c`: typecheck clean,
62 core and 1462 engine tests pass (1524 of 1524), and the studio build succeeds.

**What "tested" means here.** Three different things were done, and they are not interchangeable:

- **Fixtures/replays:** unit and replay tests on made-up or recorded data.
- **Real recordings, offline:** Joel's own sessions, copied to a scratch folder and re-edited or replayed
  with every model and voice key removed (local Whisper for transcription, $0 spent).
- **Providers and hardware:** nothing in phase 2 called a paid provider, a camera, a mic, OBS, Restream or
  Upload-Post. **None of phase 2 is tested with actual providers/devices.**

Nobody has watched or listened to any of the rendered videos. Every statement about them comes from frames,
spectrograms and measurements. Whether anything is funny or holds a viewer is **awaiting Joel's
performance review**.

### 1. Editorial evaluation: old cutter against new, on 19 real recordings

Full report: `docs/studio/editorial-eval.md` (§1–9 the comparison, §10 after the fixes, §11 the final
set). The videos to watch are in `evidence/editorial/` (git-ignored, on this machine only), listed in
`evidence/editorial/README.md`.

- **Dataset:** 19 sessions covering every recorded format: the $20 mystery and bunker drafts, blind
  rankings, Who Am I in all three versions, guess the number, scale battle, top 10, and the first lineup
  auction. Gemini, chain-sonnet and chain-haiku cohosts; desktop and phone. (**tested with real
  recordings, offline**)
- **Same picks, old against new:** the new cutter was a modest net improvement. Nothing plays twice, more
  endings finish their line, captions match what was heard. It also had regressions: dropped result
  sounds, endings mid-word, an empty opening. These were fixed (below).
- **Fixes made from it** (each with a regression test that fails on the old code, an adversarial review,
  and a repair of the review's real findings):
  - `dde92af`, `69da329`: result sounds play (3/3 where it was 1/3; 6/7 where it was 1/7; 5/5 where it was
    1/5), no cut edge inside a word, the closing hold stops before the next word, and lines the
    transcript missed but the log recorded stay in.
  - `0b90142`, `111ee26`, `54ace1a`: two speakers' captions never share a spot, board names fit their
    column, studio Who Am I shows the right round's cards, stamps, the score after the solve and its
    yes/no sounds, the mystery board fills the desk with Final Reveal off the faces, and every Short and
    episode is brought to −14 LUFS under a −1 dBTP limit.
  - `0af8382`, `49d3113`, `02f4a74`: a whole game starts on the first item, ends on the exchange after its
    result, plays inside 175 s, and keeps one id (no more `-again` duplicates).
  - `5df1664`, `8b3e583`: the title check reads a result just after a cut and questions correctly, so true
    titles are no longer replaced; episode fallbacks read better.
  - `1bf8ab6`, `8e7427c`: Gremlin's captions follow his voice, not the log (his records were one sentence
    behind on 25 Nov), run-together sentences are split, and a reader line naming the item keeps its
    caption.
- **Final set:** all 19 sessions rendered again on `8e7427c`, so every video has every fix (§11). Every
  Short measures −14.0 to −14.5 LUFS with true peaks at or under −1.0 dBTP. (**tested with real
  recordings, offline**)
- **Still wrong in the final set** (§11 has the per-session table):
  - three whole games end on running speech (d7678f, 13dad1, b5596f);
  - result sounds are missing where the plan drops the deciding line (f9340e, 41a022, d7678f, 13dad1,
    b6e509);
  - about 15 Shorts end in 1.5–3 s of near-silence;
  - the studio cut-out loses Joel in e1f767 and ghosts him in b5596f;
  - several boards use 10–20 px text, and studio boards leave the bottom of the frame empty;
  - three episodes sit 1–1.9 LU under −14 (6b90ef's loudness record is unexplained);
  - with no model, 7 of 19 sessions get no Short at all.
- **Model-picked evaluation, not run:** about $1.90–2.90 for the 19 sessions (about 165 calls on
  `anthropic/claude-sonnet-5.5`), budget $3.50. **Needs Joel's approval.**

### 2. The showrunner (creative producer)

`engine/src/production/research.ts`, `prepared.ts`, `showrunner.ts`, `batch-routes.ts`; the
PreparedBatch / PreparedChallenge contract in `shared/src/production.ts`.

- "Make a new batch" prepares a day's challenges from the formats that have worked and this week's topics.
  Each challenge has: why it is worth doing now (format proof kept apart from topic proof, stale trends
  flagged), hooks, its assets and their state (ready, fixable, fallback, missing), the style (authentic,
  directed or semi-scripted), the private plan (conflicts, talking points, callbacks, clip bets), and two
  briefings, one for Joel and one for Gremlin, that tell each only what they should know. The full deck
  stays with the producer; nothing forces an outcome or writes a reaction. With no model it uses plain
  rules for free; `YAPPED_SHOWRUNNER_MODEL=on` lets a model help. (**tested with fixtures/replays**)
- **Private cues**, replayed on 37 of Joel's sessions (177.5 minutes): `docs/studio/cue-eval.md`. With the
  mic signal, cues that land while Joel is talking go from 8 to 0 in produced challenges, and likely
  distractions from 9 to 1. The log signals alone do not achieve this; the 0 depends on the live mic
  signal, which has not been checked on his device. (**tested with real recordings, offline**; the mic
  gating is **implemented** only)
- No new mystery deck exists, so batches offer no mystery draft yet.

### 3. Today as the headquarters

`engine/src/hq/*`, `studio/src/today/*`. Today shows the daily plan, the prepared batch with its hooks and
assets, inventory, editing progress, approvals waiting, the schedule, the five profiles' status, upcoming
show rundowns, and spending against the budgets. "Record this" opens the studio with the deck, preset and
brief chosen. Opening Today reads and never writes.

- Today and Publishing count the same review queue (one definition, broken down by kind). On a copy of the
  real projects both read 127; a later copy, 143. (**tested with real recordings, offline**)
- A repeat `/api/hq` call reads 54 small files instead of 931. Timings on this loaded machine varied:
  0.4–6.4 s warm, against 20–42 s for the old code; the first call after the engine starts can still take
  over 15 s. (**tested with real recordings, offline**)
- Publishing no longer offers a session's raw, uncut preview for approval (`b5724ee`).

### 4. The review queue

`engine/src/review/*`, `studio/src/review/*`. The Review tab shows a recording's segments and chapters, the
suggested Shorts and long videos, each clip's boundaries over the source footage, its destinations, and a
batch approval that sends the same items Publishing does.

- Trims build a new revision behind the render lease; every earlier revision is kept and can be gone back
  to; a failed one can be retried. The trim buttons say which boundary they move. (**tested with
  fixtures/replays**)
- Segment videos can now be approved and sent from the Review tab (§9). Review revisions also show as cards in Publishing.

### 5. Deck pictures

`engine/src/assets/*`. A missing picture is resolved from the deck's own sources first; failing that, a
plain name card with a simple icon is made on this computer and kept in
`games/decks/pictures/<deck>/_fallback/`, never written into the deck. Producer briefs count such items as
"fallback". `YAPPED_FALLBACK_PICTURES=off` refuses those decks instead. (**tested with fixtures/replays**)

- `deck-writer.ts` downloads pictures from the web whenever a Gemini key is set. **Joel's call** whether it
  should.

### 6. Gameplay: the auction close and Gremlin

Report: `research/gremlin-review.md`.

- **Adaptive close** (on by default since 5 Dec, at Joel's request; `YAPPED_CLOSE_ADAPTIVE=off` for the
  fixed 8 s / 5 s): a standing bid sells after about 4 s of quiet (3–5 s), 6 s while the two are still on
  it; Gremlin's own bid never gets the short close. Replayed over 87 lots of Joel's auctions it lost none of
  his late bids, and was quicker where nothing was going on: played with nobody ending a lot, it sold
  245 s sooner than the fixed close over 85 lots (median 4 s a lot; 76 s over the 23 lots the clock
  ended). The shipped 5 s after-its-bid switch would have sold over his "$1" after a 5.1 s pause.
  (**tested with real recordings, offline**; how it feels is **awaiting Joel's performance review**)
  - What the gavel never does, each with a test in `engine/test/close-guarantees.test.ts` (**tested with
    fixtures**): sell over a bid being said or still being written down, over a reply of Gremlin's being
    made, while either of them talks, or while the referee has a ruling to give. Since 5 Dec the
    referee's hold lasts the whole of its check (a line heard late in the hold had its second try cut
    short before), the one-minute backstop waits for Gremlin's voice to end, and a bid of Gremlin's Joel
    cannot beat waits for his breath instead of selling over him at 6 s. The backstops still sell over
    talk that never stops (a lot open 70 s with no breath, a voice heard 20 s straight, a bid he cannot
    beat after 15 s, whoever made it (a bid of Joel's that Gremlin cannot beat sold over talk at 8 s
    until 5 Dec), and Gremlin's voice 9 s after the sale was due), so a noisy room cannot hang a game. Each hold has
    a limit: 2 s for words still being written down, 18 s past the due moment for the referee.
    `YAPPED_CLOSE_ADAPTIVE` set to `off`, `fixed`, `no`, `false` or `0` keeps the fixed close.
- **Gremlin's personality**, from the recordings: catchphrases, repetition, exposition and pace talk, reply
  length, gaps, interruptions, opinions and competitiveness. Behaviour fixes that keep who Gremlin is
  were made (worn lines, pace talk as a slip); persona changes were **not** made. Six persona proposals
  wait for Joel (§"Persona proposals" in the report).

### 7. Operations

- **First-use checklist:** `docs/studio/first-use-checklist.md`. 15 steps in three parts: free and local
  (setup check, ffmpeg, local transcription, disk, camera and mic, OBS, budgets), free but reaching a
  service read-only (the five Upload-Post profiles, Restream), then small counted spending (model keys,
  reader voice, Gemini realtime, the chain voices, the first produced recording).
  `pnpm --filter @yapped/engine check-setup` reports where you stand without spending anything.
- **Budgets** (`engine/src/budget/budget.ts`): a day and month limit per kind (voice, models,
  transcription, images, reader), warnings at 80%, Upload-Post posts warned only. A spent budget never
  stops a recording: Gremlin says a short line and sits out, the producer uses plain rules, edits wait with
  the reason, reader lines not yet made are shown. (**tested with fixtures/replays**)
  - Limits: a voice connection can open for about 100 ms over a spent budget; an edit stopped by a budget
    does not retry by itself; Gemini vision checks are not counted.
- Nothing publishes, broadcasts, changes billing or turns on autopilot without Joel.

### 8. What stays reusable for the friends app

Report: `docs/friends-extraction.md`. `@yapped/game-core` holds the seats, deterministic rules,
private/public separation, game events and deck schemas (now versioned). Tests prove determinism, hidden
information and seat handling, and replay 13 recorded auctions and 5 rankings move for move; the ledger is
built from core events. (**tested with fixtures/replays** and **real recordings, offline**) Not yet: the
studio's own auction does not run on the core, and nothing reads the `inferred` marks. The commercial
application itself was not built.

### 9. Publishing: one video to several accounts, and two separate approvals

`engine/src/publish/{identity,editorial,camera}.ts`, `engine/src/review/segments.ts`, and changes in
`posting.ts`, `publish/{routes,views,projection,profiles}.ts`, `hq/headquarters.ts`, the Publish and Review tabs.
Test: `engine/test/publish-destinations.test.ts` (plus the existing publishing, review and Today tests).

- **One video, several accounts.** Every "is this a second copy?" decision is made per account (profile,
  platform and the account behind it), not per platform. The same cut can go to two YouTube accounts through
  two profiles: two submissions. The same account reached through a second profile (the same account id, or
  the same Upload-Post profile) gets nothing, with a note saying which destination already has it. Each
  profile posts at its own times; taking back or trying again one destination leaves the other alone; each
  destination keeps its own link and numbers. Two profiles bound to one account are shown on both in
  Publishing's profile list. (**tested with fixtures/replays**)
- **Two separate approvals.** "Approve the cut" (editorial approval) records that a cut is good, for that
  exact render, and sends nothing. Choosing destinations and pressing Send (publication authorization) is the
  only thing that sends, and the Publishing and Review tabs only send a cut whose current render is approved.
  A cut rendered again needs approving again. The one-tap Post (the Shorts tab, on the computer or the phone,
  and its episode button) still does both at once; it is recorded as editorial approval only once it has
  authorized at least one destination, so a tap that fails (no key, already on its way, held) approves
  nothing. No rule gives editorial approval. Today and Publishing count the same list the same way:
  "N cuts to approve, M approved and waiting for destinations". (**tested with fixtures/replays**)
- **Sections.** The review shows Shorts (the editor's picks and Joel's trims of them), hand-cut edits (and
  edits left from an earlier cut), full episodes and segment videos apart. On a copy of the real projects
  (videos replaced by stand-ins) the 143 waiting are 80 Shorts, 34 hand-cut or older edits and 29 episodes.
  (**tested with real recordings, offline**)
- **Long videos.** Episodes and reviewed segment videos go only where long videos go (YouTube), at the
  profile's own long-video times. Those times can be set per profile in Publishing; the channel's settings no
  longer overwrite them once set. (**tested with fixtures/replays**)
- **Camera off.** When the episode step found the camera off for the whole session (its warning in
  `episode/episode.json` or `produce.json`), every cut of that session says so in Review and Publishing, and
  autopilot holds it instead of sending it. Each Short's own stretch of the camera is also looked at (one
  look a second; at least half of it in still runs of five or more looks counts as off), so a cut is caught
  when the camera was off for only part of the session, or when the episode step stopped before it looked.
  Autopilot looks before it sends, and holds a cut whose camera cannot be read. The review shows what was
  looked at before and looks at the rest in the background (about 2-7 s a cut), so a new cut's note shows on
  the next load. The looks are kept in the publishing store (`camera/`). On copies of real cameras: a stretch
  of 7506d8's card counts as off; the 7 cuts of 37c146 and 731f3d (camera on, one opening on a blank wall)
  do not. (**tested with fixtures/replays** and **with real recordings, offline**)
- **Holds stay with their profile.** Sending a cut to one profile replaces only that profile's earlier holds
  (and holds that never found a profile); another profile's autopilot or camera-off hold stays.
  Same-account notes name the profile and platform in words (`the "Main" profile`, `YouTube`), not ids.
  (**tested with fixtures/replays**)
- Not done: the Upload-Post account ids are only known after a recorded discovery run; until then two
  profiles are the same account only when they name the same Upload-Post profile. Nothing here has met the
  real Upload-Post. The new buttons have not been opened in a browser. (**awaiting Joel's performance review**)

### Decisions waiting for Joel

1. Approve or decline the model-picked evaluation (about $3.50).
2. Watch the six videos in `evidence/editorial/README.md`, then decide: endings that run into speech,
   closers that are now cut, whole-game length (156–171 s), the caption policy, the uncut episodes.
3. How the adaptive close (now the default) feels in the room; `YAPPED_CLOSE_ADAPTIVE=off` goes back.
4. The six Gremlin persona proposals in `research/gremlin-review.md`.
5. Budget defaults (`.env.example`).
6. Whether `deck-writer.ts` may download pictures from the web.
7. Full episodes and hand-cut edits are now in Publishing's review, each in a section of its own (§9). Whether they should be there at all is still Joel's call.

## Phase 3: ready to record (5 Dec 2026)

Joel's decisions of 5 Dec set this round: the paid editorial evaluation (up to $3.50), Gremlin v2 beside an unchanged v1, the adaptive close on, three kinds of Short, edited public episodes with the raw kept, licensed picture downloads only on opt-in, no unknown cost shown as zero, and one video to several accounts without a second copy to the same account. After this round the plan is to record, not to keep building. The branch is still `personal-studio`, not merged to `main`, not pushed.

**Four kinds of testing, kept apart in every subsection below:**
- **Offline recording evaluations:** Joel's 19 eval sessions (or other real logs), copied to a scratch folder and re-edited or replayed with every key unset, `YAPPED_STT=local`, $0.
- **Model tests:** the one paid run, the editorial evaluation's model picks: $1.08 on Anthropic (Sonnet 5.5 and Haiku 5.5), described under Editorial.
- **Other provider tests:** none. Apart from that one Anthropic run, no voice, Gemini, fal, ElevenLabs, xAI, OpenAI, Upload-Post, Restream or OBS call was made.
- **Hardware tests:** none. No camera, mic, phone or OBS was used.

Fixture tests sit under each subsection too. **None of this establishes that anything is entertaining.** Software tests and measurements show that cuts land on word boundaries, sounds ring and text fits; whether a Short is funny, a pause feels real or Gremlin is good company needs Joel watching and playing.

### Editorial

What changed: Shorts are labelled moment / complete challenge / extended challenge from the game record (`326dd4b`); a finished long game also gets a complete "fast cut"; rounds, top-ten lists and the first format-less auction get Shorts by rule; cuts are built to end on a word and a sentence end (at the p3 renders the audit found one Short in arm C ending inside a word and one split sentence; after the last fixes, one clipped edge in each arm, the `0130bf` sign-off, and two splits in C; see below), never end on a question answered straight after, and drop slivers of a few frames (`1f1bcc3`, `f24d705`, `e3d12c0`); a kept round's result always rings (`1a2545f`); the first frame shows the right board (`7d2ea84`); captions and board text stay in the phone's safe frame at 34 px or more (`6ee4682`, `2eb3f4e`); a cut-out that keeps a head without shoulders sends the Short to the speaker layout (`2eb3f4e`); every cut fades its sound in and out (`14fe991`); the public episode is an edit (`1e6e482`, `59ce2b1`, `ff60331`). Full report: `docs/studio/editorial-eval.md` §12 (episodes) and §13 (this set; §13 is the Phase 3 section, numbered 13 because §12 holds the episode edits).
- **Offline recording evaluations (the p3 renders, before the last fixes; "After the last fixes" below has the current state):** all 19 sessions rendered twice: the November picks through the new editor (74 Shorts, $0) and the full new pipeline (71 Shorts). Against the old output: silent tails of 1.5 s or more 20 → 0; cut edges inside a word 154 → 0 and 1; result sounds 172 of 174 and 162 of 165 rung; every Short −14.5 to −13.9 LUFS. Wrong at the time (most now fixed, see below): one model pick ends on "He's an" (`13dad1`), one fast cut misses a sale sound (`b6e509`), `fc1d12` round 2 splits a run-on sentence, and the studio matte is avoided (18 Shorts moved to the speaker layout) rather than fixed. Some endings §11 flagged are also still there, because the fragment is in the recording and the audit cannot see it: at least four Shorts in the new pipeline end on a cut-off line or the next item's lead-in (`0130bf` iron-man on Gremlin's "You really think a s", `0130bf` who-1 on Joel's "All right, let's see what you have", `b5596f` karate-guy on "before you even clear your" then "Next: A flamethrower.", `41a022` flamethrower on "Next: A vending machine."). Not every Short was checked this way.
- **Model tests:** the paid run picked and reviewed Shorts for all 19 sessions: **$1.0777 in 327 calls, 0 of unknown cost** (ledger re-added; cap $3.50). 29 of the 39 model moments fall below the reviewer's own bar (25 score under 6.5 overall, 4 score 6.5 but fail one criterion) and were rendered anyway; the picker's claimed kind was overruled by the game record 7 times. One pick run (`b5596f`) threw ".for is not iterable" after 18 paid calls ($0.083) and was run again ($0.085); both are in the total.
- **Provider and hardware tests:** none. Nobody has watched or listened to any video.

**After the last fixes (6 Dec, `0fce44c`).** Report: `editorial-eval.md` §13, "After the last fixes".
- **What changed:**
  - **Endings** (`f631869`, `ba8dc17`). A Short ends on its last complete line: never inside a word, on a cut-off or unfinished line, on a dangling word, on a question whose answer is left out, or on the reader's next-item line. An ending never moves back more than 15 s in all or past a result, and a game's last unfinished item stays in.
  - **Captions** (`f631869`, `ba8dc17`, `6e3815c`, `e51f693`). They take Joel's record's full stops, drop symbols nobody said (`5718f1`'s "•"), and correct "a bit 3" to "I bid 3" while an auction takes bids. The full stops bring one fault: Joel's record also keeps an interim line he went on from ("He did have a serious business, but...", `13dad1`), and the captions now read "He Did have / a serious business, but. / I would put him at five." It is in the rendered `13dad1` `p3-final/C/whole-game-tight` and in 6 dry edits of `13dad1`; not fixed.
  - **Fast cuts** (`02851cd`). A fast cut keeps the line where an item's result is said (`b6e509`'s lasagne sale).
  - **Paid answers** (`fc25159`). A malformed proposal in a paid answer is dropped on its own, so the rest of the answer is kept.
  - **Labels** (`bbd77ce`, `ebef0f7`, `0fce44c`). The Shorts list labels whole-game Shorts by strategy, and `7506d8`'s speaker fallback now says the camera was off.
  - **Early cut-out check** (`d02e3db`, `0cde55f`).
  - **Face-call switch** (`9b10fe5`).
  - **Stage versions** (`e51f693`). Edit and episode stage versions moved, so stored edits and episodes are made again; paid picks are not.
- **Offline recording evaluations:** every Short of both arms was cut dry again: 101 from the November picks, 71 from the model picks replayed with no call.
  - Endings flagged by the endings audit: 53 → 0 (November picks) and 44 → 0 (model picks).
  - The stricter audit, which adds heard words lost from captions and game moves left out, went 10 → 0 and 9 → 0, run against the first fix.
  - Cut edges inside a word: 1 in each arm. Both are the same `0130bf` ending, which now keeps Joel's sign-off and with it the first 0.07 s of Gremlin's overlapping "You". `13dad1`'s "He's an" is gone.
  - The four endings listed above as wrong now end on a whole line. Sentence splits: `fc1d12` round 2 in both arms, and in C also `fc1d12` can-the-ai-really-lose-track.
  - 45 changed or watch-list Shorts were rendered again into `evidence/editorial/<id>/p3-final/`, with no key. They measure −14.4 to −14.0 LUFS, at or under −1.2 dBTP, with no trailing silence over 1.48 s.
  - **Not shown:** these dry runs make no colour call, so the model-coloured fast cuts, `b6e509`'s lasagne fix included, were not rendered again. The fast cuts in `p3-final/C/` are the rule-built ones, the same cuts as the November-picks arm.
  - **Not shown either:** Shorts whose captions changed but whose cuts did not were not rendered again: 57 of 74 in `p3-same/` and 42 of 71 in `p3-model/` (in 46 and 32 the text, not just the line breaks, changed). Those videos still show the old captions; only the 45 `p3-final/` videos show the new ones.
  - The renders, summaries and READMEs under `evidence/` are not in git (`.git/info/exclude`); they exist only in the working folder.
  - **Early cut-out check:** it agrees with the full check on 100 of 102 studio mattes and never sends away a Short the full check would seat. The 2 it lets through still go to the speaker layout after the full check.
- **Model tests:** none since the approved run. The ledger still reads $1.0777, 327 calls, 0 unknown.
- **Provider and hardware tests:** none. Nobody has watched or listened to any p3-final video; strips of the last 3 s of four (the arm C iron-man, karate-guy, Jake Paul and who-1 Shorts) were looked at. In three of them (iron-man, Jake Paul, who-1) the edit takes the last 0.6–0.8 s as a hold of quiet from a little later in the recording (the post-roll design), so the picture jumps there.

### Gremlin v2

`76f3339`, `d2875ba`, `e29c1ce`, `7d8ae9b`; `docs/studio/persona-v2.md`. v2 (the default) gives grudging credit now and then, asks about Joel's picks, offers an opinion when a game stalls, rests catchphrases across decks, and holds a reluctant reply up to 1 s on the chain voice. v1 is the old file, byte for byte; `YAPPED_PERSONA_VERSION=v1` brings it back. A studio edit that no longer fits v2 runs v1 instead of failing, and the studio's pickers show which version will run. `YAPPED_LANGUAGE=clean` is checked, not only asked for.
- **Fixtures:** `persona-v2.test.ts`, `persona-v2-live.test.ts`, `persona-version-status.test.ts`: v1 unchanged, version choice, prompts for every game on both voice kinds, the roast and the soreness kept, clean language enforced, the timing hint never held over a move.
- **Offline recording evaluations:** the cross-deck rest replayed over 192 real Gremlin sessions (1,404 lines): lines leaning on a known run 37 (v1) and 39 (v2). Only two lines were caught by the cross-deck part alone.
- **Model, provider and hardware tests:** none. No live conversation has run on v2. Whether the credit is rare and grudging enough, the questions sound like a friend, and a 0.6–1.0 s held reply reads as reluctance rather than lag needs a real game.

### Auction close

`fd3fae6`, `7ae1227`, `2425e35`, `2f307d5`. The adaptive close is the default; `YAPPED_CLOSE_ADAPTIVE=off` gives the fixed 8 s / 5 s. The gavel never comes down over a bid being said or still being written down, Gremlin's reply being made, either of them talking, or a pending referee ruling. A bid of Joel's that Gremlin cannot beat now waits for a break too. Backstops still sell over talk that never stops. Each session's log records which close ran, its timings and its holds.
- **Fixtures:** `close-guarantees.test.ts` (12 tests, one per guarantee and backstop), `adaptive-close.test.ts`, `auction-close.test.ts`.
- **Offline recording evaluations:** the phase 2 replay over 87 lots of Joel's auctions (no late bid of his lost) still stands; `close-replay.ts` was updated for the new holds, and no new figure was recorded this round.
- **Model, provider and hardware tests:** none. How it feels in the room is Joel's call.

### Showrunner and decks

`e64f7ae`, `a69585f`, `ef878c6`, `3733ab7`, `8221b6d`. The showrunner drafts new decks for topics no deck covers, plans each challenge's ifs, surprise and likely Short, and shares running bits across a batch. `import-decks` brings a folder of JSON decks in exactly (a hidden category or answer that does not come through refuses the file). New decks wait on Today to be accepted or discarded; nothing enters `games/decks` before that. An imported mystery deck never says its category.
- **Fixtures:** `production-drafts.test.ts` and the existing showrunner tests.
- **Offline recording evaluations, model, provider and hardware tests:** none this round. The drafting model path has not run (`YAPPED_SHOWRUNNER_MODEL` stays off unless set).

### Publishing and destinations

`3a7449f`, `d4c015b`, `949c68f`, `1d1bab7`, `43ae68a`, `6730d0d`, `917fb23`, `4c4022f`. One video can go to two accounts on one platform through two profiles; the same account through a second profile gets nothing. Approving a cut (editorial) is separate from choosing destinations and sending. The schedule, the posting-time figures and cancelling are now per profile and per account. A Short, episode or segment whose camera shows the off card is never sent by a rule. Descriptions carry the CC BY / BY-SA credit lines of the deck pictures shown.
- **Fixtures:** `publish-destinations.test.ts`, `publish-holds-camera.test.ts`, `picture-credits.test.ts`.
- **Offline walkthrough** (below) with the Upload-Post stand-in and three made-up profiles, two of them on one YouTube account.
- **Provider and hardware tests:** none. Upload-Post has never been called; account ids are only known after `publish-discover --record`.

### Pictures and metering

`4aa7b7c`, `35e8fdd`, `70db956`, `c90fbf0`, `36e8732`, `af3524d`. Pictures download only with `YAPPED_PICTURE_DOWNLOAD=licensed`, only openly licensed ones, with provenance kept. Every paid model call is counted. A call whose cost is not known (Gemini until priced, a live voice call cut off part way, an OpenAI reply missing a count) is shown as "+ N calls of unknown cost", never $0, and unpriced model calls have a daily count.
- **Fixtures:** `licensed-pictures.test.ts`, `budget-unknown.test.ts`, `voice-unknown-cost.test.ts`.
- **Model tests:** the editorial run's ledger shows the metering working on real calls: 327 calls priced, 0 unknown, totals adding up per session.
- **Provider and hardware tests:** no picture was downloaded; Commons and Openverse were not called. Gemini's price is still unset, so its calls will show as unknown cost.

### Walkthrough

`ef3c75e`: `engine/scripts/standin-engine.ts` starts a private engine on scratch folders with every key removed and Upload-Post replaced by the in-process stand-in. Any other call leaving the computer is refused and counted.
- **Offline walkthrough** (`scratchpad/walkthrough-p3/`): a scripted bunker draft through the studio (deck checks, a plain-rules brief with the order committed before recording, cues, 5 sales, 346 program snapshots, 30 private strings checked, 0 outside calls), then produce (a whole game, a fast cut, the edited episode at −14.1 LUFS / −1.5 dBTP beside its uncut render), a hand-cut Short, and publishing to the stand-in's main, clips and alias profiles. It found the three per-profile scheduling bugs fixed in `949c68f`, `1d1bab7`, `43ae68a`.
- The voice check in preflight failed there by design (no key). No real camera, mic, OBS, Gremlin voice or Upload-Post took part.
- **Walkthrough leftovers, now fixed** (fixture tests; the walkthrough itself was not run again):
  - **Start with no voice.** Starting a game with no cohost voice ready is refused before any project, camera or connection opens, so no empty 0-second recording is left behind (`6d41f50`, `live-start-voice.test.ts`).
  - **Typed words kept.** The caption, title and description typed on a Publish or Review card stay through a send, a reload and a tab change, until the card is sent with other words (`c8f169e`, `c1ed050`, `717bb42`, `publish-typed-words.test.ts`).
  - **Busy hours on a press.** Opening Today or the schedule no longer asks Upload-Post for the audience's busy hours. Only "Ask Upload-Post" does (`4a0fd07`, `af4e15f`, `schedule-best-times-ask.test.ts`).
  - **Views per profile.** The planner counts a channel's views from its own published accounts, so a Short sent through two profiles no longer gives one profile's views to the other (`e04b562`, `0fb00f4`, `plan-views-per-destination.test.ts`).
  - **One account, one copy.** A destination behind another profile's account (Alias's YouTube) says it is the same account as Main's and gets no second copy. Two boxes on one card for the same account say to choose one (`43dd298`, `32aec3d`, `publish-alias-wording.test.ts`).

### Boundary

What the studio does without Joel stays as before: nothing posts, publishes, broadcasts, turns on autopilot or changes billing by itself. Editorial approval never sends. A camera-off cut is held from autopilot. A spent budget stops paid work, never a recording. Pictures are not downloaded unless switched on. Private deck facts stay with the producer (checked in the walkthrough).
- **Fixtures and offline walkthrough** as above. **Provider and hardware tests:** none.

### Tests and build

On `0fce44c` (6 Dec), with every key unset, `YAPPED_STT=local`, `HF_HUB_OFFLINE=1`:
- **Typecheck:** `tsc --noEmit` is clean on shared, core, studio and all committed engine code. `pnpm typecheck` itself exits 2, but only because of two uncommitted scratch scripts in `engine/scripts/` (`_early-agree.ts`, `_early-loso.ts`).
- **core:** 62 of 62 pass.
- **engine:** one full run (`npx tsx --test test/*.test.ts`, 59 s) passed 1,740 of 1,740; a re-run on the same commit (60 s) passed 1,739 of 1,740. The failure was `test/ears.test.ts:220`, "a pause that is already over when it is reached is not read" (it read an extra `small.en 0.8s cap20` pause); run on its own, `ears.test.ts` passed 23 of 23 once and failed 1 of 23 the next time. So it is flaky, not fixed. The fix groups' own full runs this round passed everything (1,724, 1,731 and 1,735 tests) except one, where 3 of 1,740 failed (`chain-voice`, `recording-lanes`, `show-lanes`); those files passed when run on their own.
- **Earlier run.** On `ef3c75e`, 8 tests failed, and five of them were assertion failures, not timeouts. Since then:
  - the memory desk's table writes, the studio lease's decision log and the retired cohost's sign-off were fixed (`bc8854c`, `5b3e353`, `f53b7b8`, `a32292e`, `e3d2c74`, `ff7c1f8`);
  - the live recording and chain tests were given waits a loaded machine can meet (`0940d78`, `cc84117`).
- **Flakiness:** the load-related flakes are not gone: `ears`, `chain-voice`, `recording-lanes` and `show-lanes` have each failed in one full run and passed on their own.
- **studio:** `vite build` succeeds.

### Decisions waiting for Joel

1. **Watch the eight videos** at the top of `evidence/editorial/README.md` (also §13 of `editorial-eval.md`, "Watch these first (after the last fixes)"), mostly the `p3-final` renders. Nothing has been heard or seen at speed.
2. **Below-bar picks:** decided 7 Dec (Joel: "Don't offer below-bar picks"). They are held, never rendered or offered, and a solo moment must clear a higher bar (hook and payoff 8). The game kept whole is the Short.
3. **Fast cut or whole game:** decided 7 Dec: the whole game (in parts of whole items when it runs over three minutes); the fast cut only with `YAPPED_FAST_CUT=on`. **Still yours to confirm:** whether autopilot should post games. It takes the game kept whole first, parts in order, but only on a profile whose autopilot kinds include `whole-game`; every profile made from a channel covers moments only, so today it leaves games for you. It only matters on a channel where autopilot is switched on.
4. **Studio or speaker:** decided 7 Dec (Joel: "speaker layout over floating head"): the speaker layout whenever the cut-out is in doubt, so `b5596f`'s half-and-half Shorts go to speaker too. Joel will reframe himself and record new test footage; the limits (90% of frames seated, 70 px, 0.8 shoulders, 5% missed frames) were set from the 5 Dec measures and are to be checked on that footage.
5. **`0130bf` sign-off:** the Short now keeps Joel's sign-off and the first 0.07 s of Gremlin's overlapping "You". The other choice is clipping the end of "retuned". Listen to the last second of `is-iron-man…` in `p3-final/C/`.
6. **Face calls on the next produce:** the edit stage version moved, so the next produce with keys set redoes every edit's face calls. That is about 215 Haiku calls and about $0.083 for the 19 evaluation sessions (the ledger's 227 calls and $0.088 include 12 calls, $0.005, from `b5596f`'s failed first pick run, which would not repeat). `YAPPED_EDIT_FACES=off` makes them free, with faces chosen by rule. Each episode's caption-model step runs again too.
7. **Studio captions** are now on by default (`YAPPED_CAPTIONS=off` removes them).
8. **Gremlin v2** after the first real game: keep, tune, or `YAPPED_PERSONA_VERSION=v1`.
9. **Gemini price:** set `YAPPED_PRICE_GEMINI_IN_PER_M` and `_OUT_PER_M`, or accept "unknown cost" lines.
10. **`fc1d12` round 2** (it now ends on "One more question away.", a full stop in Joel's record, while he goes straight on talking) and **round 3** (195 s, too long for a Short): cut by hand or leave.

### First recording checklist

1. In the main checkout, `git merge --ff-only personal-studio` (see "Where to run" at the top; not `git switch`), `pnpm install`, `pnpm --filter @yapped/studio build`.
2. `.env`: leave `YAPPED_PERSONA_VERSION` and `YAPPED_CLOSE_ADAPTIVE` blank (v2, adaptive close) unless you want the old ones. Keep `YAPPED_PICTURE_DOWNLOAD` blank unless you want licensed downloads. Decide `YAPPED_EDIT_FACES`: blank keeps the model's faces at a small cost (decision 6), `off` is free. Leave `YAPPED_CUTOUT_SAMPLE` blank.
3. `pnpm --filter @yapped/engine check-setup`: nothing it lists as missing should be something you need.
4. OBS: the Yapped 2 collection (never "Just Chatting"), recording only, nothing streaming. Frame the camera so your shoulders show when you lean in and your face shows when you look down at the screen.
5. Today, "Check the set": camera, mic and voice all OK. With no cohost voice ready, Start now refuses before anything is recorded, so fix the voice first.
6. Record one prepared challenge (an auction draft is the best tested). Use Mark and Leave-out as you go.
7. Afterwards, in Review: check the session log says `personaVersion` v2 and the adaptive close, then watch the moments, the fast cut, the whole game and the edited episode. Listen to the last second of each Short: endings are the part this round changed most. Approve nothing you have not watched. Busy hours for the schedule come only when you press "Ask Upload-Post" on Today.
8. Tell Claude what felt wrong in the room (the close, Gremlin's timing, the cues). That is the test this document cannot do.

## Ready to run (9 Dec 2026)

Eighteen packages built on Joel's green light of 9 December ("4 games recorded ... a livestream ... planned ... I want this on and ready now"). They are joined on `personal-studio`. Every part below is **tested with fixtures/replays** only: no real camera, OBS, YouTube player, stream, Restream chat, Upload-Post account or paid model has met any of it. What is still unproven is at the end.

### What now exists

- **Running from the right place** (P01): the engine reads `.env` from its own folder, says in its first three lines which folder, which projects folder and whether a `.env` was found, writes a crash to `projects/_logs/crash.log`, and `pnpm engine:forever` starts it again after a crash. Tests never write into the real projects folder.
- **The day prepares itself** (P18, docs/studio/day.md): at 06:00 while the engine runs (`YAPPED_PREP_AT`, `off` to stop), or `pnpm day`, or Today's Prepare. In order: the pair record rebuilt from the recordings, the day's topics from public feeds, four games, tonight's stream plan; with the producer's model on (a key is set), the briefs, new decks, a stale topic search, sharpening and up to three video reads, each through the models budget and falling back to plain rules when it is spent. The result is kept in `projects/_stream/prep/<day>.json`; Today says "Prepared 06:00" or why not.
- **Four games a day** (P05, P06): one or two on this week's topics (only when one is big and fits a copied format), the rest evergreen, spread over different formats, never a deck already played unless stock ran out (said on the card). Each has the producer's hints for its Short: the hook for the first two seconds, the item to bring the heat on, the payoff, what Gremlin will needle Joel about, one true callback, the likely clips. Stock per kind and "gives no rule-built Short" are counted.
- **Tonight's stream, planned** (P05, P07, P16): an Asmongold and Joe Bartolozzi shape in ten parts (opening chat and catch-up, news and trends, the top story, creator and internet drama, a react block of clips and of posts, a break, a challenge game with Gremlin, chat time, a close on a callback) from free feeds and Joel's own finds, with an off-limits list (deaths, crimes, minors, health; music videos never), "left out, and why", a refresh that keeps Joel's edits, a run sheet, chapters, and the voice forecast against the budget. One show per purpose: a run-through (never streamed) and tonight's.
- **On air** (P02, P03, P08, P09, P11, P12, P15): items on a show's parts; the React scene whenever an item is on; the watch window ("Yapped watch") that OBS captures, showing a clip, a post or a headline card; the "Yapped 2" OBS collection with the Yapped React scene; Gremlin told what is on, quiet while a clip plays, in when Joel pauses, with exactly one leave-out start and end per clip for the edit; chat safety (abuse, personal details, pause, raid mode, the Twitch rule); the stream desk driven from the keyboard (Space, arrows, L, S, C); solo mode when Gremlin's voice drops, with the recording and camera carrying on.
- **The pair** (P04, P09, P10): a true record of Joel against Gremlin from the recordings (`projects/_pair/gremlin.json`), with receipts, a stake, kept callbacks, one true line on the program page (`YAPPED_PAIR_ON_SCREEN`, on) and on a game Short's opening card (`YAPPED_PAIR_STAKE`, on).
- **Shorts out, four a day** (P10, P17): each Short that clears the bar has its words written once when it is made; the publish keeper sends approved and autopilot posts without the Publish tab open, after running the read-only account check with Upload-Post itself once (and refusing to post if it fails); autopilot kinds are the game kept whole and its parts and great moments. The four-a-day switch (09:00, 13:00, 17:00, 21:00) lives in `channels/main.json` (`autopost`, `posting.times`); the copy in the repository still says off, three a day.
- **Today** (P13): the day's one sheet: when it was prepared, the four games with their hints and readiness, tonight's plan to read and change, the score and callbacks, what costs money today, and the one free Prepare press.
- **Joined** (P14): every route is mounted in one exported chain (`engineHandlers` in `engine/src/server.ts`: the pair record, the stream plan's model steps, the stream plan, the day); the keeper and the morning prep start inside the engine's listen callback and stop when it closes (neither starts under the test runner, and both print only to the error output); the stream forecast carries the desk's nudge (`watchNudgeSec`). `pnpm ready` and `pnpm --filter @yapped/engine evidence-day` are new (below). `check-setup` looks for `config/obs/Yapped-2.json`, its React scene with the watch window, and the built watch page. New docs: `docs/studio/day.md` (the day, the Windows tasks, the screen layouts) and `docs/studio/first-contact.md` (the seven-step ladder to real devices). Routes are listed in `docs/engine-api.md`.

### How Joel runs a day

1. Once: bring the main checkout up to `personal-studio` ("Where to run" at the top of this document), `pnpm install`, then the OBS import and the keys `pnpm ready` names. Optionally the Windows task that starts the engine at login (`docs/studio/day.md`).
2. Start the engine: `pnpm start` (or `pnpm engine:forever`). The day prepares itself at 06:00, or press Prepare on Today.
3. `pnpm ready`: it answers "Tonight can be recorded" and "Tonight can be streamed", yes or no with why, and exits 1 when either is no. It lists today's games (ready or not, which give no rule-built Short), stock per kind (a kind with no unplayed deck is a PROBLEM line), tonight's plan with its problems and the voice forecast (a plan that does not fit the voice budget blocks, naming what it needs and what is left), the OBS collection and watch page, the pair record, Restream (not signed in is a named gap: "Chat will not be read"), the keeper, every step that costs money, and the keys that are missing, by name only. It spends nothing.
4. Record the four games from Today. Approve Shorts in Publish, or let autopilot post them; the keeper sends them at their times.
5. Stream: on Today read and adjust the plan, "Make tonight's show", go to Live, arm it, open the camera and watch windows, pick **Yapped 2** in OBS, and press Start Streaming yourself. Work down the desk. End the show; stop the stream in OBS.
6. The first time, climb `docs/studio/first-contact.md` one step at a time instead.

### The proof offline

- `pnpm --filter @yapped/engine evidence-day` walks the whole day in a temporary projects folder with P05's made-up stream day and three hand-made recorded games, with fetch replaced by one that throws: the free prep (pair record 2 to 1 from three games, four games, a ten-part plan), tonight's show made through the stream routes and every part and item walked on a fake clock (React whenever an item is on, the part's own scene otherwise, chapter lines), a scripted live session on the react part (the program names the item, scene React, exactly one leave-out start and one end, the item's on and off in the session's events), a solo stretch with no connection in which item ops still work, and the pair record through its route. It writes `lab/out/evidence-day.json` with every step and exits 1 if any failed. On 9 Dec all six steps passed, with no request made.
- `engine/test/day-walk.test.ts` walks both days through the mounted chain the way the studio does (GET /api/day, the free prepare, the batch, the plan, the forecast, tonight's show, begin, items, the pair record and a kept line), every answer 200, read by Today's own readers so the two sides are known to agree, with no provider asked.
- `engine/test/ready.test.ts` checks each `pnpm ready` line from hand-made states, including a five hour plan against a $25 voice day (blocks, naming $31.00 and $25.00), and runs the real command on an empty projects folder with no key (exit 1, "No games are prepared", "There is no stream plan").
- The real engine was started once on spare ports (47911, 47912) with an empty projects folder, no `.env` and no key: GET /api/day, /api/stream/plan, /api/pair and /api/publishing/keeper all answered 200 (not prepared, then no plan, no games yet, keeper "no-key"). Its time, 06:00, had passed, so the morning prep ran by itself about 20 seconds after start, free: pair record, topics (196 things in 22 topics from 3 public feeds, which it does fetch), four games by plain rules, a 150 minute plan in 10 parts forecast at $14.98 of voice against $40 left, the three paid steps skipped, spent $0.00. The engine printed only its five start lines; its error output stayed empty.
- Tests on the joined branch: `pnpm typecheck` clean in all four workspaces; `pnpm test` 62 of 62 (core) and 2,235 of 2,235 (engine), no reruns needed; `pnpm --filter @yapped/studio build` succeeds.

### Still unproven: everything on real devices and providers

- OBS capturing the camera and watch windows by title, the React scene's layout on a real canvas, and whether Chrome blanks a covered or minimised window.
- YouTube playback and sound in the watch window, adverts in the embedded player, videos that refuse to embed.
- A real stream through Restream to any destination; Restream chat being read; the Twitch rule against a real destination list.
- Gremlin's live voice on a real stream part: how each voice takes an item note, the pause cue, solo mode when the network really drops.
- Upload-Post: the keeper's own account check, a first real upload, autopilot posting four a day at the set times, the outbox following posts to the end.
- The cost of everything not yet in the ledger: the producer's model per batch, sharpening, video reads, a topic search, the chain voice per hour. They are shown as calls of unknown cost, never as $0, until measured.
- The long path on a real long recording with several parts, and how the edit cuts a show recording with more than one game.
- Whether the plans, the hints and Gremlin's part are any good: Joel's judgement, on the first run-through.
