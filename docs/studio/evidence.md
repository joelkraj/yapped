# Personal studio: milestone exit evidence

What was run to show each milestone's exit evidence (brief section 15), what it showed, where the files
are, and what is still left for real devices and providers. The evidence labels are the ones in
`docs/studio/DESIGN.md`:

- **implemented**
- **tested with fixtures/replays**
- **tested with actual providers/devices**
- **awaiting Joel's performance review**

The output files are under `evidence/` in the worktree. That folder is excluded from git
(`.git/info/exclude`), so the files are on this computer only. Each command below writes them again.

## M3: Five-profile publishing

Run on `personal-studio` after the wave 1 merges (`cec5566`), on 4 December 2026. Nothing left the
machine:

- every Upload-Post request went to the stand-in in `engine/test/fake-upload-post.ts`;
- the global `fetch` was replaced with a trap that counts any escape (0 in both runs);
- the API key was a made-up one;
- the worktree has no `.env`.

### 1. The five-profile rehearsal

```
cd engine
npx tsx scripts/publish-rehearsal.ts --out ../evidence/m3/rehearsal
```

**Result: 38 of 38 checks passed.** Files: `evidence/m3/rehearsal/report.md` and `report.json`, plus
`evidence/m3/rehearsal-console.txt`.

The setup:

- Five profiles (alpha, bravo, charlie, delta, echo), each with its own Upload-Post profile, nine
  destinations between them, and three rendered Shorts each.
- Work was interleaved through the same code the studio uses: approve, the dispatcher, the
  reconciler, discovery, and stop and cancel.
- 59 requests reached the stand-in: 23 uploads and 19 jobs.
- At the end, 20 outbox items: 17 published, 1 remotely scheduled, 1 cancelled, and 1 blocked (the
  replaced account).

What it showed:

- **Before discovery**, nothing reads as connected. The five profiles are "unverified". The `main`
  show, which has no Upload-Post profile, is "unconfigured".
- **Discovery** is one GET to the stand-in. It is the only thing that makes a destination "connected".
- **An answer lost after the provider accepted** (a local timeout): the item became "outcome unknown",
  never "posted" and never "failed". It was then found at the provider by its prewritten request id,
  with exactly one job and nothing sent again.
- **An empty reply** (200, no results) is not a post: it became "outcome unknown". With no trace at
  the provider inside the 24-hour window, it was sent again under the same Idempotency-Key, and still
  made one job.
- **A partial failure** (Delta: Facebook refused, TikTok taken): approving again sent only Facebook,
  under a new submission.
- **A rate limit (429)** paused all sending for as long as asked. The second Echo destination was not
  sent into it. After the wait, the same ids were used.
- **A refused key (401)** stopped everything after one request. The other profile's work waited,
  unsent. "Try again" lifted the block, and then each item went once, to its own account.
- **A renamed handle on the same account id** is a rename: nothing was held, and Alpha kept posting to
  its own account.
- **A replaced account** (a different account id behind Bravo's TikTok):
  - discovery called it "replaced";
  - Bravo's waiting work and provider-held work was blocked for a person;
  - after resuming, nothing went to the new account;
  - cancelling at the provider was a separate, explicit step and touched only what was asked.
- **Stopping**: a local pause never claims "everything stopped" while the provider holds jobs. Its
  label says the pause does not stop them.
- **A restart mid-dispatch**:
  - The record was left as a crash leaves it: claimed, ids written, request made, no answer.
  - A fresh store and dispatcher on the same folder found the job at the provider instead of sending
    it again.
  - This is *emulated in one process* (the claim is marked as an earlier boot's). A real second
    process was not used.
- **No identity crossover**: every request was checked against the profile whose Short it was. Each
  went to that profile's account and platform, with that Short's own file and plan. No destination
  ever had two live jobs, no Short was posted twice to one account, and every Idempotency-Key made at
  most one job.

Label: **tested with fixtures/replays** (a stand-in Upload-Post).

### 2. Unknown profile, legacy migration, and unconfigured profiles

The rehearsal does not cover these, so a second script does. It runs the Publishing routes
(`engine/src/publish/routes.ts`) on a local HTTP server on port 0, against the same stand-in, in a
scratch folder.

```
cd engine
npx tsx scripts/evidence-publish.ts --out ../evidence/m3/supplement --work <scratch folder>
```

**Result: 22 of 22 checks passed.** This is the re-run of 4 December 2026, after review tightened
three checks that could pass for the wrong reason:

- the unknown-show case now passes only on that exact refusal with nothing kept, and is named
  "refused", not "held";
- the no-profile case now passes only if the Short is really kept as blocked items (an error no
  longer counts);
- the dry discovery now looks only at what the dry run itself sent. It sent exactly one request:
  `GET /api/uploadposts/users`.

The first run's files are kept beside it as `supplement-before-review/`. Files:

- `evidence/m3/supplement/report.md` and `report.json`;
- the API answers it read: `api-profiles-before-discovery.json`, `api-profiles-after-discovery.json`
  and `api-outbox-after-migration.json`;
- `evidence/m3/supplement-console.txt`.

Unconfigured profiles are visible. `GET /api/publishing/profiles` (what the Publishing tab shows) says:

- A show with no Upload-Post profile has `standing: "unconfigured"`, and its destination's
  `healthLabel` is "Not connected: no Upload-Post profile is set up for it."
- The five named profiles are "unverified" with "Unknown…" labels until discovery is recorded.
- Reading the tab made no request to the provider.
- After a dry discovery (`record: false`), nothing reads as connected.
- After recorded discovery, the five are connected, each to its own account, and the show with no
  profile is still "unconfigured".

Legacy migration, from a posts file with five old records (posted, scheduled, still posting, failed
with lost ids, skipped):

- Each platform of each record became its own item, in the state its own evidence supports:
  - published (the TikTok with a result);
  - failed (the YouTube with a failed result);
  - remotely scheduled (the scheduled post with a job id);
  - outcome unknown (the "posting" record and the failed one with no ids).
- The skipped record was not carried over.
- The old job ids, request ids, the rebuilt Idempotency-Key (`yapped-<key>-now`) and the post link
  survived.
- No account binding was invented: each stays `legacy-unknown`.
- Nothing carried over is eligible to send. A dispatcher pass after migration made 0 uploads.
- The old file was left byte for byte as it was, and opening again did not migrate a second time.
- A *read-only copy* of the real `projects/_posting/posts.json` (one old post, "posted") carried over
  the same way: two published items, nothing eligible to send. The real file was only read.

Unknown profile:

- **A profile id that does not exist** (`nosuch`): the approval is kept as two blocked items, each
  reading "There is no publishing profile called "nosuch"". Nothing was sent.
- **A session of a show nobody set up** (`zulu`): refused with "The show "zulu" has no publishing
  profile, so it is not posted anywhere."
- **A show with no Upload-Post profile**: held as `blocked`, with the reason `no-destination`.
- **The studio's batch approve with an unknown destination**: "No such destination: nosuch.tiktok.
  Nothing was sent for this Short."
- In this run `main` *did* have an Upload-Post profile of its own (`up-main`), so falling back to main
  would have shown up as a request. None went there.

Label: **tested with fixtures/replays**.

### 3. What remains for the real provider

**Discovery of Joel's real profiles was not run.** It needs a network call with Joel's key.

`engine/scripts/publish-discover.ts` does not exist. `docs/STUDIO-STATUS.md` names it in the M3
checklist, but the publish track did not add it. Discovery is reached through the engine instead, in
one of two ways.

- **From the studio.** Publish tab, "Check accounts with Upload-Post". This *records* what it finds:
  it sends `POST /api/publishing/discover` with `{"record": true}`.
- **A dry run first**, which reads and records nothing. With the engine running (`pnpm dev`) and the
  key in `.env`, from Git Bash in the repository:

  ```
  TOKEN=$(curl -s http://127.0.0.1:4747/api/token | node -pe "JSON.parse(require('fs').readFileSync(0)).token")
  curl -s -X POST -H "x-yapped-token: $TOKEN" -H "content-type: application/json" \
       -d '{"record":false}' http://127.0.0.1:4747/api/publishing/discover
  ```

What discovery reads:

- **It sends one request:** `GET https://api.upload-post.com/api/uploadposts/users` with
  `Authorization: Apikey <UPLOAD_POST_API_KEY>` (`engine/src/publish/discovery.ts`). Nothing is
  written to Upload-Post.
- **It compares the answer with the destinations here.** Those come from `channels/*.json`, each with
  `posting.profile` and `posting.platforms`, and from `projects/_publishing/destinations/`.
- **It reports, per destination:** connected, not found, renamed, replaced, needs sign-in again, or
  disconnected. It also lists any Upload-Post profiles no show claims.
- **The reply's shape was not checked against the real service.** The code reads it loosely: an
  account is an object under `social_accounts`, keyed by platform. The dry run is the place to see
  whether the real reply matches before recording it.

Also not done, by the rules of this build: any real upload, any private test post, any schedule or
cancel at the real Upload-Post, and anything to do with billing. Autopilot stays disabled.

### Observations (no product code was changed)

- **Unknown profile and unknown show are handled differently.**
  - `approve()` with an unknown `profileId` keeps the approval as visible blocked items.
  - A session whose show has no channel file at all is refused with an error and leaves no record.
    `holdAll` in `engine/src/posting.ts` (around line 566) throws when it knows no platforms.
  - Both are safe, since nothing goes to main. Whether the second should also leave a visible held
    record is Joel's call.
- **The stop label counts more than provider-held schedules.** It said "15 already with Upload-Post"
  at the stop in phase 6 of the rehearsal. That number includes items still processing, not only
  schedules waiting at the provider. Worth checking it reads the way Joel expects.

## M4: The outgoing live program

Run on the same code on 4 December 2026. **OBS was never connected to.** The script's OBS control was
pinned (`pinObsForTests`) to the stand-in obs-websocket from the tests (`engine/test/fake-obs.ts`),
on a free port. The real OBS, port 4455 and Joel's scene collections were not touched.

These were not used: the real camera, the microphone, any voice or model service, Restream, and any
stream destination.

### 1. A local program recording through a whole show

```
cd studio && npx vite build --outDir <scratch>/studio-dist --emptyOutDir
ffmpeg -ss 40 -t 120 -i "<projects>/2026-11-27-19-46-20-6b90ef/tracks/creator-cam.mp4" -an -c copy <scratch>/fixture-cam.mp4
cd engine
npx tsx scripts/evidence-program.ts --out ../evidence/m4/run --work <scratch>/m4 --dist <scratch>/studio-dist \
  --browser "C:/Users/Yeyian PC/AppData/Local/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-win64/chrome-headless-shell.exe" \
  --camera <scratch>/fixture-cam.mp4
```

A few notes on the inputs:

- The studio was built into a scratch folder, so `studio/dist` was not touched.
- The camera clip is a copy of two minutes of camera from the 27 Nov recording; the original was only
  read.
- The browser is the Playwright headless shell that was already on this computer. Nothing was
  downloaded. It ran with its own profile and with background networking, sync, extensions and
  component updates switched off.

**Result: 22 of 24 checks passed. The two that failed show a product defect: at every segment change
the program flashes the wrong scene** (see "Scene changes" below, and the first observation).

This is the re-run of 4 December 2026, after review. The first run reported 22 of 22. Review found
that it could not see the defect, and that three of its checks could pass for the wrong reason. The
script now also checks, from the frames the page actually received:

- that the scenes come in the show's order with nothing in between;
- that no scene is drawn with the previous segment's caption or board.

It also reloads the page mid-line, checks the new watcher's own first frame after the restart, and
searches for the projects folder both as plain text and as JSON writes it. The first run's files are
kept beside it as `run-before-review/`.

Files, in `evidence/m4/run/`:

- `program-over-camera.mp4`: 33.4 s at 1280x720. The program page is laid over the fixture camera
  the way OBS would lay the Browser Source over the camera. It is silent.
- `program.mp4`: the same without the camera; the camera's hole is grey.
- `moments/01…12-*.png`: a screenshot at each step.
- `frames/`: all 128 frames.
- `program-socket.jsonl`: every snapshot a socket watcher received.
- `browser-received.jsonl`: every websocket frame the page received.
- `report.md`, `report.json` (the timeline, the OBS requests, the browser's requests and the list of
  private strings) and `evidence/m4/run-console.txt`.

What ran:

- **A show of five segments through the engine's show store**: a challenge with a board, a
  conversation, chat, a break, and an ending (a conversation with `scene: "ending"`).
- **Each segment was a live session through the real `handleLiveSocket`**, opened with
  `show=&segment=`. The challenge also had `deck=draft-bunker&preset=produced-challenge`.
- **At each change the session was closed and the next opened**, as the studio does.
- **The cohost and the game state were stand-ins.** The engine's real producer made a real cue
  ("Compare the final lineups").
- **The program came from the engine's own program and its own program server**, on a free port with
  a key, serving the built `program.html` to the headless browser. The browser was screenshotted about
  four times a second.

What it showed:

- **Scene changes: not clean (2 checks failed).** Each segment's scene did reach the program, and the
  OBS stand-in was told the matching scene each time: Yapped Challenge, Conversation, Chat, Break,
  Ending. But the page did not go straight from one to the next. In the order it received them
  (`browser-received.jsonl`, milliseconds from the start), it went:

  break → **conversation** (1723–1847) → challenge → conversation → **chat** (17857) →
  **conversation** (17857–18017) → chat → **break** (28477) → **conversation** (28477–28538) → break →
  **ending** (29232) → **conversation** (29233–29286) → ending.

  So the conversation layout, with the cohost on it, flashed for about 50 to 160 ms each time a session
  opened: going into the challenge, the chat, the break and the ending. The break's "be right back"
  screen was one of them. Also, at each change the new segment's scene was first drawn with the old
  segment's content:
  - at 9744 ms, the conversation scene with the challenge's board and its caption "A doctor? Six
    dollars…";
  - at 28477 ms, the break scene with the chat segment's caption "Anyway, back to the bunker".

  The OBS Browser Source would show these glitches at every change. A real session opens more slowly
  than the stand-in, so in a real show the flash would likely last longer. The cause is the first
  observation below. **This is a product defect, not fixed here** (this track changes no product code).
- **The board.** In the challenge, only revealed items were shown (A generator, then A doctor, with
  their pictures served under unguessable links), plus the prices and money left.
- **The cohost's state.** The cohost was speaking with its mouth moving. Its pose went from smug, to
  gleeful when it won the generator, to outraged when Joel took the doctor.
- **Captions** came up while a line was being said and came down after it.
- **An approved chat line** ("Gremlin is robbing you blind") reached the program. Two lines nobody
  approved did not: an order, and a link.
- **Private things never reached the program.** These were planted, and each was checked to have
  reached the creator's side first:
  - a producer ruling (`announce`);
  - an item's blurb, alias and fact;
  - an extra field on the game state naming an unrevealed item;
  - a marker note;
  - the two unapproved chat lines;
  - the producer's real cue;
  - what the cohost was told privately.

  That is 11 of 11. The program key and the projects folder were searched for too, but they are never
  sent to the creator, so they were not checked for having reached them. The folder was searched in
  two forms: as plain text (for the page) and as JSON writes it, with doubled backslashes (for the
  payloads).

  Fourteen strings were searched for across four sources: 89 in-process snapshots, 89 socket-watcher
  frames, 90 frames the browser received, and the page's text at 12 moments. **None appeared, and no
  payload carried a field outside the public snapshot's nine.** The browser talked to the program
  server and nothing else.
- **Program reload.** The page was reloaded during the chat segment. By then the cohost's earlier
  line ("Robbing is a strong word…") had come up and come down, and a second line ("Anyway, back to
  the bunker") was half said. After the reload the page received exactly one frame: the program as it
  stood. It had the chat scene, the approved line and the half-said line as its caption. No history
  was sent and the earlier line was not replayed.
- **Program reconnect.** The program server was stopped during the conversation, as an engine restart
  looks to the page:
  - the page kept its picture and showed "Reconnecting" (`moments/06-conversation-reconnecting.png`);
  - when the server came back on the same port, the page reconnected by itself (`moments/07`);
  - a new watcher's own first frame from the restarted server was the current program (the
    conversation, live), identical, apart from its time, to the program's state at that moment.
- **OBS control reconnect** (against the stand-in):
  - The stand-in was recording, and was then dropped mid-show (during the break), with new
    connections refused. Control noticed and went "down".
  - The show moved to the ending while OBS was away.
  - When the stand-in accepted connections again, control reconnected. On the new connection it read
    the state first (GetVersion, GetCurrentProgramScene, GetRecordStatus, GetStreamStatus), and only
    then set the scene wished for meanwhile (Yapped Ending).
  - OBS's recording was never started, stopped or toggled. No stream request was ever sent.

The OBS and program tests were also run on their own, and passed 45 of 45:

```
npx tsx --test engine/test/obs.test.ts engine/test/program-server.test.ts engine/test/program-view.test.ts \
  engine/test/program.test.ts engine/test/program-tap.test.ts engine/test/show-session.test.ts
```

The output is in `evidence/m4/obs-program-tests.txt`.

Labels:

- The program projection, page, reload and reconnect, and OBS control against a stand-in: **tested
  with fixtures/replays**.
- The show's scene flow on the program: **tested with fixtures/replays, and it fails**. The scenes
  arrive, but with a wrong scene flashed at each change (above).
- The look of the scenes in the recording: **awaiting Joel's performance review**.
- **OBS output, the real OBS control connection, camera and audio ownership, the program audio mix,
  Restream and every outgoing destination were not tested with real devices.** The recording above
  has no sound: the program page makes none by design, and the mix is OBS's job. The camera in
  `program-over-camera.mp4` is laid full-frame under the page. In OBS it is placed in each scene's
  hole by the scene collection.

### Observations (no product code was changed)

- **Defect: at every segment change the program flashes the conversation scene, and draws the new
  scene over the old segment's content.** Two causes, both in `engine/src/show/program.ts`:
  - `open()`, line 395, sets `scene = null` whenever a session opens. Until that session's own
    `show` event arrives (line 424), `build()` falls back to its default at line 345: `'conversation'`
    for a session with no board. So every segment that is not a conversation starts with a flash of
    the conversation layout.
  - At a segment change the show moves first. The old session, still the one on the program, is sent
    the new state, and line 424 takes the new segment's scene from it. Only then does the studio
    close the old session and open the next. Until the close, the new scene is drawn with the old
    session's board and caption.
  - Reproduce: `evidence-program.ts` as above, or any rundown of two segments with different scenes.
    Advance, close the first session, open the next, and watch the program's snapshots.
  - A possible fix, Joel's or the show track's to choose:
    - keep the current scene on `open()` (or take the segment's scene from the show), instead of
      resetting it;
    - take a scene from a `show` event only when its `segmentId` is the session's own segment.

    The two new checks in `evidence-program.ts` would then pass.
- **The ending scene of a show never shows the final board.**
  - The layout gives the ending a "final board" (the comment in `studio/src/program/program.css`,
    line 7; `Program.tsx`, line 107, draws it when the snapshot has a board).
  - In a show, though, the ending is a later segment with a session of its own and no game.
    `engine/src/show/program.ts`, line 338, builds the board only from the session on the program,
    and uses the left-over board (kept at line 406) only when no session is open.
  - So `moments/11-ending.png` shows "Thanks for watching" with no board, though the challenge ended
    two segments earlier.
  - Reproduce: a rundown of a challenge then a segment with `scene: "ending"`. Play the challenge to
    "finished", advance, and open the next segment's session.
- **An approved chat line stays up across segment changes until its 20 s are over**
  (`CHAT_SHOWN_MS`). In this run, the line approved in the chat segment was still on the ending
  scene, and on the program after the last session closed. That may be what Joel wants. It is noted
  so he can decide.
- **In a conversation, the segment's title is not on the program.** The program's title comes from the
  board only, so a conversation segment's own title ("Hot takes") is not shown. The page has a place
  for one (`p-title`).

### What remains: the device test Joel should run

This is the device test in `docs/studio/sources.md` ("The device test Joel must run"), recording
only, with nothing streaming. In short:

1. Make the collection with `pnpm --filter @yapped/engine obs-collection`, import it, and check the
   "Just Chatting" collection is unchanged.
2. Set `OBS_WEBSOCKET_PASSWORD` and `YAPPED_OBS=on` in `.env`. Check `/api/show/obs` reports ready,
   OBS 33.0.1, with nothing missing.
3. Check the camera window is matched by exact title. Closing it must show black, never another
   window.
4. Check camera resolution and frame rate in the studio and in OBS, and whether covering the window
   freezes it.
5. Check the sound: exactly two meters, nothing heard twice, no echo. Clap to set the mic's sync
   offset to within about 40 ms.
6. Record a minute of each scene, switching from the studio. Check the file has three audio tracks
   and nothing private in the picture.
7. End the OBS process mid-recording. The hybrid MP4 must still play up to the cut.
8. Toggle OBS's WebSocket server off and on mid-recording. The recording carries on, and the studio
   shows control lost, then back with the actual scene.

After that, still not done:

- a Restream ingest test;
- any public or private outgoing stream;
- any real destination.

Starting a stream needs the explicit confirmation in `CONFIRM_STREAM`, and should be Joel's own
deliberate action.

## M1: Dependable recording

Run on `personal-studio` at `152e9ed` (after the wave 2 editing work), on 4 December 2026, by the
evidence-recording track; the crash part (section 4) was run again later the same day, after review.
No product code was changed. No provider was called:

- no voice, model, OBS, Restream or Upload-Post service was called;
- the baseline cut (section 1) used the copy's own `events/words.json`, so no transcription ran. No
  network monitor was used, so "nothing left the machine" is not claimed beyond that;
- the worktree has no `.env`, and the runs were started with the shell's API variables removed;
- every recording used below is a **copy** in a scratch folder (`YAPPED_PROJECTS` pointed there); the
  real `projects/` folder was only read.

The scratch folder is `%TEMP%/claude/.../scratchpad/wave2/evidence-recording/` on this computer. The
outputs are in `evidence/m1/`, which git ignores.

### 1. Before and after: the M0 baseline cut, made again

```
# a fresh copy of projects/2026-11-27-19-46-20-6b90ef and projects/_sounds in <scratch>/m1-whole/projects
cd engine
YAPPED_PROJECTS=<scratch>/m1-whole/projects npx tsx scripts/whole-game.ts 2026-11-27-19-46-20-6b90ef --plain --make
```

This is the same command, on the same recording, as the M0 baseline. Before is
`evidence/m0/baseline-whole-game-plain.mp4` with `whole-game-plain.log`. After is
`evidence/m1/after-whole-game-plain.mp4`, with `after-whole-game-plain.log`, the edit decisions
`after-whole-game-plain.edit.json`, `after-frame-{5,25,45}.png`, `after-frames-strip.png` and
`after-spectrogram.png`.

The media was checked with ffprobe, ffmpeg `volumedetect`, `ebur128`, `silencedetect` (-45 dB, 1 s)
and `showspectrumpic`:

| | Before (M0) | After (M1) |
|---|---|---|
| Duration | 99.33 s | 92.83 s |
| Streams | h264 1080x1920 30 fps, AAC 48 kHz stereo | the same |
| Lines kept | 36, from "First up is a samurai sword." (13.7 s) to "Yeah, this is pretty bad" (353.9 s) | the same 36 lines, word for word |
| The game's own wait, "What is going on with the producer?" (316 s) | kept | **still kept** |
| Cuts | 30, adding up to 99.32 s, of which 6.50 s overlap | 24, adding up to 92.82 s, no overlap |
| Sale sounds | 7, two of them (209.7 s, 224.4 s) at times the footage does not show | 5, each inside the footage it belongs to |
| Loudness | mean -19.7 dB, peak -0.4 dB, -15.5 LUFS, LRA 9.1 LU | mean -19.6 dB, peak -0.4 dB, -15.5 LUFS, LRA 8.9 LU |
| Silence over 1 s below -45 dB | none | none |

What changed (**tested with fixtures/replays**, on a copy of a real recording through the real
renderer):

- The old edit played 6.5 s of footage twice, where one line's cut overlapped the next. The new one
  joins overlapping cuts, which is the whole 6.5 s difference.
- Two sale sounds that used to play over footage they did not belong to are gone.
- The edit now carries an `evidence` block: the ledger choices it shows, and the two caption words
  ("it.", at 86.6 s and 163.0 s) dropped because no source audio was under them.

The spectrogram shows speech from start to end, the game's tones as short horizontal marks, and a
steady low band. That band is the music that was playing in the room in this game. The three frames
show the board moving on (budgets $20/$20, then $13/$18, then $5/$18) with Joel and Gremlin on screen.

What did not change: the game's own wait line is still kept. The whole-game rule keeps it because it is
the creator's line during the game. Whether it belongs in a whole-game cut is **awaiting Joel's
performance review**.

### 2. The failure replays, run again

```
npx tsx --test engine/test/auction-close.test.ts engine/test/judges.test.ts engine/test/short-words.test.ts engine/test/speech.test.ts
```

**38 of 38 pass** (`evidence/m1/replay-tests.txt`). All **tested with fixtures/replays**. The before
and after numbers are asserted inside the tests:

- **Auction close, `2026-11-27T21-11-16`** ("Alright, let's see what's next." with the cohost's $2
  standing):
  - before: the log has the sale 9.6 s after the call, and the next item read 40.3 s in;
  - after: sold within 0.2 s of the call, and the next item read within 4 s, with both the old timings
    and the live 5 s window.
- **Auction close, `2026-11-27T21-05-06`** ("...What are we waiting on?" with the cohost's $6 standing):
  - before: the sale came 16 s after the call;
  - after: sold within 0.2 s, to the cohost at $6, and nothing of Joel's taken.
- **Judges, "Got the rock who else" (`2026-11-27T21-11-16`)**:
  - before: the 4,004 ms timeout was read as a no;
  - after: it is "unknown" (reason timeout), the request is aborted, and the slower model is not asked
    after the time is up.
- **Short words, the stray "you" (`2026-11-27T22-05-56`, line 41, read at -0.94 with voice under it)**:
  - before: the old rule kept it;
  - after: dropped as "unsure-voiced".
  - Over every stock reading of 27 Nov (at least 35): his small.en "Okay"s (at least 5, among them the
    soft -0.53) are all kept. Of the room's at least 30 readings, none is kept with no voice in its
    stretch, and at most 5 with the old loudness taken for a voice.
- **Talk-over**: `speech.test.ts` uses synthetic music and TV sound (more than 80% of the music is over
  the old loudness bar, and none of it cuts the cohost off now).

The real-mic replay was also run (`evidence/m1/talk-over-replay.txt`):

```
YAPPED_PROJECTS=<scratch>/m1-whole/projects npx tsx scripts/talk-over-replay.ts <id>
```

- **`19-46-20`** (music in the room): the old rule made 4 holds or cuts (43.81, 62.45, 83.19,
  331.43 s); the new rule made 0. The new rule heard 75% of his word frames against the old rule's 30%.
  The replay has no ground truth for whether any of the 4 was wrong. Two of them sit where Joel was
  speaking around the reply (the hold at 43.81 s by "Seven okay", and the hold at 83.19 s on "Six."
  with his "Eight." at about 84 s), so the new rule may now never hold Gremlin when Joel talks over him
  in a room with music. Which is right is **awaiting Joel's performance review**.
- **`19-39-08`** (a quiet room): **4 of the 5 decisions are the same**, to within 0.26 s. The fifth
  changed: at 286.6 s the old rule **cut** reply 50 ("Go ahead, I'm"), and the new rule **holds** it.
  That is a behaviour change in a quiet room, the conditions of his real recordings.

### 3. Heard-audio timing

```
npx tsx --test engine/test/heard.test.ts engine/test/heard-captions.test.ts engine/test/recording-lanes.test.ts engine/test/recover-session.test.ts engine/test/recording-socket.test.ts
cd engine && npx tsx scripts/evidence-recording.ts --out ../evidence/m1/recording
```

- **The tests: 33 of 33 pass** (`evidence/m1/heard-lanes-recover-tests.txt`).
- **The script** (new, `engine/scripts/evidence-recording.ts`) replays the bunker draft
  (`test/fixtures/lane-replay-bunker.json`):
  - The fixture holds the events, reply lengths and the studio's played/held/cut acknowledgements of
    `2026-11-25-03-13-11-41a022`. Each reply's sound is a stand-in tone.
  - The replay goes into a real `LiveRecording`, with each sentence's words handed over at their first
    sound, as the chain voice does.
  - The lane is then composed.
  - Results: 60 placed, 13 cut cohost replies (`evidence/m1/recording/report.txt`,
    `heard-placed-cut-replies.jsonl`, `heard-placed.jsonl`).

One composed cut-off reply, as `lanes/placed.jsonl` holds it:

```
{"lane":"bunker-replay","reply":21,"kind":"cohost","rate":24000,"startSample":3486360,"samples":70056,
 "deliveredSamples":106056,"fromSec":145.265,"toSec":148.184,"cut":true,"sentences":[
  {"text":"Ten years of food is the whole Eight, and I'm keeping it.","startSample":3486360,"samples":52800,"heard":"all"},
  {"text":"Ten years of food is the whole plan.","startSample":3539160,"samples":53256,"heard":"part"}]}
```

Reply 21 was placed at 145.27 s and cut at 148.18 s (2.92 s of 4.42 s played):

- its first sentence ended at 147.47 s and is "all";
- the second began before the cut and ends after it, and is "part";
- the event log records as heard only the whole first sentence.

Reply 28, cut 1.34 s in during its first sentence, is recorded as heard "" (nothing whole). Its three
later sentences are "none".

Some of the fixture's sentences read oddly ("...the whole Eight, and I'm keeping it."). That is the
logged text of that night, with the creator's words run into a held reply. The sentence offsets are
spread over each reply as in the recording tests, so they are stand-in timings, not the chain voice's
real ones. (**tested with fixtures/replays**)

Captions and the mouth following the heard portion are covered by `heard-captions.test.ts` (6 tests).
A studio browser was not used. (**implemented** for the real browser path)

### 4. Recovery after an interruption

**The interrupted session `2026-11-25-03-00-54-02fc58`** (zeroed mic header, no cohost track, no
timeline), on a copy:

```
YAPPED_PROJECTS=<scratch>/m1-recover/projects npx tsx scripts/recover-session.ts 2026-11-25-03-00-54-02fc58
```

The first try **refused**: "tracks/creator-cam.raw.mp4 changed 7 s ago: it is still being written"
(`evidence/m1/recover-02fc58-refused-fresh-copy.txt`). The copy had new file times. The guard did what
it is for. The copy's file times were set back to the original's (`touch -r`), with no `--force`, and
it ran (`evidence/m1/recover-02fc58.txt`):

- **The mic rate**: "48000 Hz: the mic file's header was never written and it has no sidecar; at that
  rate it runs 134.8 s, and the session ran 134.8 s by the live log". The rebuilt file now starts with a
  real `RIFF/WAVE`, 48 kHz mono 16-bit header.
- **The checks**: camera and mic written; mic length 134.80 s matches; camera and mic in sync (drift
  -0.1 ms); no mic gaps.
- **FAIL**: the camera length (131.26 s against 134.80 s). It is reported, not hidden.
- **The events**: 91 rebuilt from the live log.
- **The preview**: `evidence/m1/recover-02fc58-preview.mp4`, 131.26 s, h264 3840x2160 and AAC 48 kHz
  mono, mean -15.0 dB and peak 0.0 dB. Its spectrogram (`recover-02fc58-spectrogram.png`) shows Joel's
  speech through the whole 131 s.
- **What it reports as not recovered**:
  - the camera's last 3.5 s;
  - the cohost's voice (17 replies, between 1.4 and 123.3 s, 6 talked over), which was held only in
    memory then;
  - anything after 134.8 s.

**A crash in the middle of recording** (`evidence-recording.ts`, part 2, output in
`evidence/m1/recording-console.txt` and `evidence/m1/recording/report.txt`):

- `test/fixtures/lane-writer-child.ts` is a separate process recording into a lane with the real
  writer: two-second replies in half-second chunks, so four chunks to a reply, written about 25 ms
  apart. It was killed with SIGKILL (on Windows, ended at once) **5 times**, each a random 0 to 120 ms
  after its 6th chunk was seen sealed, so each kill landed inside reply 2 and, in four of the five, with
  part of a chunk in flight. The lane as each kill left it is in `recording/killed-<n>-lanes-as-left/`.
- What the kills left, and what compose made of it:

| Kill | Delay | Past the last checkpoint | Kept after the checkpoint | Reply 2 kept |
|---|---|---|---|---|
| 1 | 9 ms | chunk 6, 4800 bytes, listed open in the manifest | 0 bytes | 1.10 of 2.00 s |
| 2 | 58 ms | chunk 6, 14400 bytes, not in the manifest | 14400 bytes (0.30 s) | 1.30 of 2.00 s |
| 3 | 30 ms | nothing | 0 bytes | 1.00 of 2.00 s |
| 4 | 105 ms | chunk 7, 19200 bytes, not in the manifest | 19200 bytes (0.40 s) | 1.90 of 2.00 s |
| 5 | 85 ms | chunk 7, 14400 bytes, not in the manifest | 14400 bytes (0.30 s) | 1.80 of 2.00 s |

- In every kill: the lane is `endedBy: "recovered"`; no chunk damaged; 0 s of written-down audio
  missing; both placed replies equal, sample for sample, to the start of what was sent; composing again
  gives the same recovery and the same track. The half-written chunk's whole samples were kept.
- **Not shown**: a half-written journal line. No kill tore an `events.jsonl` or `segments.jsonl` line
  (`tornBytes` 0 every time); those lines are short and written at once. The torn-line handling is
  covered only by `recover-session.test.ts` and `recording-lanes.test.ts`.
- **What the report says about the lost tail, and what it gets wrong** (two product defects, listed
  under the M1 observations below):
  - the note says the lane "holds what happened up to 0.6 s on the session clock; anything after that
    ... was not recorded", but the placed voice runs to 3.0 to 3.9 s. The time is when the writer last
    wrote, not how far the recorded audio reaches;
  - the reply the kill cut short is placed and logged as `cut: false`, its text recorded as heard whole
    ("Line 2."), with `durationSec` 1.3 of 2. Nothing in the recovery or the event log says that reply
    was cut short by the crash.

The first run of this part (in `evidence/m1/superseded-run1/`) killed after 40 sealed chunks, exactly
10 whole replies, with nothing in flight; it proved only a kill at a clean boundary. Its `report.txt`
also came from an earlier version of the script (it prints an empty lane id). Both are superseded by
the run above, made with the committed script.

(**tested with fixtures/replays**: a real process kill and the real lane writer and compose, on a
stand-in voice. No engine crash with a real camera and OBS running.)

### M1 observations (no product code was changed)

- **The recovery note's horizon is write time, not play position** (`engine/src/live/lane.ts`, the
  note built around line 767 from `lastDataSec`). `lastAt` is the latest `at` of the segment and event
  journals, which is wall time since the lane began. Audio arrives faster than it plays (the chain voice
  about four times, the child twenty), so after a crash the note says everything after X s is lost
  while the cohost track holds audio well past X. Either base it on the later of that and the end of the
  last placed audio, or word it as "last written at X s".
- **A reply cut short by a crash is recorded as complete** (`engine/src/live/compose.ts` placement and
  the `cohost-reply` line it writes). In each kill above, reply 2 is placed with `cut: false` and its
  whole text as heard, though only 1.0 to 1.9 s of its 2 s reached the disk. The recovery should mark
  the last reply of an unsealed lane as cut by the crash, so captions and the edit do not treat words
  that were never recorded as said.

### What M1 still needs from Joel

- **tested with actual providers/devices**: not done. No live session, mic, speakers, phone or voice
  service was used for this evidence.
- **Awaiting Joel's performance review**:
  - how the new auction close, judges, stock-word filter and talk-over feel in a real recording;
  - the after cut, `evidence/m1/after-whole-game-plain.mp4`: its pace and whether the producer wait
    line belongs in it.

## M2: A directed challenge end to end

Run on `personal-studio` at `cf6add7` with the review's fix to `evidence-m2.ts`, on 4 December 2026
(a second run; the first is in `evidence/m2/superseded-run1/`, see "The first run" below). One existing
challenge, the doomsday bunker draft (`games/decks/draft-bunker.json`), went from preparation to a
rendered full-game candidate. No model key and no real voice were used:

- in `evidence-m2.ts`, all keys were removed from the process environment and the global `fetch` was
  replaced with a trap: **0 calls**. That covers that process only;
- `produce-session.ts` ran in its own process with no keys in its environment, `YAPPED_STT=local`
  (so it could not fall back to the paid transcriber) and `HF_HUB_OFFLINE=1` (so faster-whisper used
  its cached model without asking huggingface.co). It transcribed locally (`events/words-by.json`:
  `"by":"local"`). No network monitor was used, so this is what the settings allow, not a measured
  absence of traffic.

Outputs are in `evidence/m2/` (ignored by git).

```
cd engine
npx tsx scripts/evidence-m2.ts --out ../evidence/m2 --work <scratch>/m2
npx tsx scripts/evidence-m2-check.ts --out ../evidence/m2
HF_HUB_OFFLINE=1 YAPPED_STT=local YAPPED_PROJECTS=<scratch>/m2/projects npx tsx scripts/produce-session.ts 2026-12-04-21-47-31-b3305a
pnpm --filter @yapped/game-core harness
pnpm --filter @yapped/game-core import-check
```

`evidence-m2.ts` and `evidence-m2-check.ts` are new evidence scripts. They change no product code.

### 1. Preparation (**tested with fixtures/replays**)

- **The deck checks** (`prep-deck-checks.json`): 0 blocking. There is one warning: "A ten-year food
  supply", "A hot tub" and "A guy who knows karate" have no picture.
- **The brief**:
  - `2026-12-04-draft-bunker-7e0a`, written by the **plain** producer (no model key), preset
    `produced-challenge`;
  - the creator knows the outline, the cohost is blind;
  - 5 opportunities: creator spends 8+, cohost spends 8+, a claim contradicted, 20 s quiet, finished;
  - files: `prep-brief-full.json` and the creator's view `prep-brief-creator-view.json`.
- **The order**:
  - It is a **curated** order, committed with `commitOrder`.
  - It is the order Joel's 25 November recording of this deck dealt, so his real lines fit, with one
    change. A ten-year food supply was third that night, has no picture, and **the checks block it**
    ("has no picture but will be dealt"). The pictured water purifier takes its place.
  - With the change, the brief's checks have 0 blocking.
- **The preflight** (`prep-preflight.json`), with stand-in device readings:
  - camera, mic, disk, studio, production, deck, layout and profile are ok;
  - **voice fails**: Claude Haiku 5.5 + ElevenLabs is not set up, and the reader has no voice. That is
    right on a machine with no keys.

### 2. Recording through the real live socket (**tested with fixtures/replays**)

`evidence-m2.ts` opens the real `handleLiveSocket` with `deck=draft-bunker&brief=<id>`. The game, the
director, the ledger, the recording lanes and the program tap are the engine's own.

What came from outside the engine on 25 November is played back at its logged times, from
`projects/_live-logs/2026-11-25T03-13-11-614Z.jsonl` (only read):

- Joel's words, as the ears and the voice service read them;
- the studio's played, held and interrupted acknowledgements;
- the cohost's 50 replies: their sentences, and their sound cut from that session's
  `cohost-voice.wav`, through a stand-in voice.

The reader is a stand-in with no voice, so no reader line was spoken. The game put each item on the
board, and the producer's on-screen lines ("The next thing is a water purifier.") carried the reveals.

On top of the replay, Joel's controls were pressed through the socket (`run-steps.txt`):

| Time | Control | What happened |
|---|---|---|
| 42 s | a mark, with a planted private note | marker `k1` at 42.2 s |
| 60 s | ask for direction | cue p1 "Make him defend that purchase" shown |
| 118 s | **direction muted, in the middle of item 3's bidding** | |
| 140 s | ask for direction | "Direction is muted. Unmute it to get a suggestion." on screen; no proposal |
| 143 s | the cohost spends $8 on the water purifier, a cue trigger | no proposal while muted |
| 205 s | direction let back | (no restart) |
| 208 s | ask for direction | cue p2 shown, citing the $8 purchase (`#114`) |
| 262 s to 294 s | an interval left out (Wi-Fi), with a planted note | exclusion 262.2 to 294.19 s |
| 387 s | (the game finished) | cue p3 "Compare the final lineups", and an editor marker |
| 414 s | finalize | |

The game played through to "finished" with 6 sales and the rest handed out. Joel ended with $11 left
(vending machine, doctor, generator, Wi-Fi); Gremlin had $1 left.

The project (`2026-12-04-21-47-31-b3305a`, in the scratch folder) holds:

- `production.json`, `editorial.json` (14 ledger entries, 4 markers, 1 exclusion, 4 direction outcomes)
  and `events/session.jsonl` (281 lines: 50 cohost replies, 38 game, 14 producer, 14 ledger, 4 markers,
  4 proposals, 1 production);
- the lane, composed: 50 replies placed, 409.6 s of cohost voice, 0 missing;
- copies in `evidence/m2/`: `production.json`, `editorial.json`, `project-session.jsonl` and
  `project-timeline.json`.

How the media got into the project:

- That session's real camera (3840x2160) and mic files were placed in `tracks/`, as the capture would
  have finished them. The capture path itself is M1's.
- The camera start was placed 190 ms before the connection opened, as it was on 25 November.
- **The curated order's provenance**: the order was committed at 21:47:31.384 and the camera start is
  21:47:31.638, so `production.json` says **`committedBeforeRecording: true`**, computed by the
  product's own check (`production/session.ts`). The script waits until the placed camera start falls
  after the commit before opening the connection. In the first run it did not wait: the order was
  committed 20 ms before the connection but after the camera start placed 190 ms earlier, and the flag
  was `false`. That run's provenance did not show the property, and is superseded.

### 3. The edit (**tested with fixtures/replays**)

`produce-session.ts` on the project (`produce-console.txt`):

- **Moments**: none. "Picking moments needs a language-model key". This part **cannot run without a
  model key**, so no shorter cuts were made, and none can be called justified here.
- **The whole game**: one candidate, "Build your doomsday bunker: the whole game", rendered in the
  studio layout. Transcription ran locally on faster-whisper.
- **The full episode**: refused, with the reason "The creator left out 4:22-4:54, in the middle of the
  game; a full episode in one piece would show it, so none is made." The exclusion was honoured.

The rendered media, `evidence/m2/whole-game.mp4` (with `whole-game.edit.json`, `frame-{10,40,80,150}.png`,
`frames-strip.png` and `spectrogram.png`):

- 167.53 s, h264 1080x1920 30 fps, AAC 48 kHz stereo;
- mean -18.8 dB, peak -1.3 dB, -14.0 LUFS, LRA 16.4 LU;
- no silence over 1 s below -45 dB;
- the spectrogram shows speech throughout, and the game's tones.

**This candidate is not reviewable as a performance at item 3.** The water purifier was dealt in place
of the ten-year food supply (see Preparation), but the replayed lines are that night's: from about
115 s to 200 s of the cut, Gremlin says "Ten years of food..." and Joel argues about food in the can,
over a board showing A water purifier. That mismatch is the evidence harness, not a product bug or a
bad edit.

The frames show the board moving on ($20/$20, $14/$14, $14/$6, $11/$1) and the item picture under the bid. The
layout cuts between Joel (65 s) and Gremlin (103 s) by who is talking. The three frames happen to fall
on Gremlin; frame 40 shows Joel.

**The source spans support the edit:**

- **The leave-out**: none of the 48 cuts (167.5 s in all) touches 262.2–294.19 s. The cuts jump from
  260.4 s to 299.0 s.
- **The ledger**: the edit's `evidence` block lists the ledger entries inside the cut with their
  session times: L2 vending machine to Joel $6 (92.6 s), L3 Gremlin's claim (93.7 s), L5 water purifier
  to Gremlin $8 (143.3 s), L9 doctor to Joel $2 (257.9 s), L11 generator to Joel $1 (347.6 s). Its
  `source` is `editorial.json`, and it names the preset and knowledge levels. **The edit does not carry
  the event refs**: the `<connection>#<seq>` each entry came from (L5 is `#114`) is only in
  `editorial.json`'s ledger, so tracing the cut to its events means matching the ids there. This is a
  product gap, listed below.
- **The title**: the deck's own title plus "the whole game". It claims nothing the ledger does not show.
- **Dropped words**: 3 caption words with no source audio under them were taken out.

### 4. The public view (**tested with fixtures/replays**)

Every program snapshot the program tap made in the run was kept: 352, in
`run-program-snapshots.jsonl`. Their only fields are `at, v, scene, title, board, cohost, caption,
chat, status`.

`evidence-m2-check.ts` searched them for 29 private strings (`public-check.txt` and
`public-check.json`):

- the mark note and the leave-out note, both planted;
- the brief id and the creator's briefing;
- the 5 opportunity cues and the 3 cues shown;
- every item blurb and alias.

**Result:**

- **No leaks.** The only string found was "The cinema", Gremlin's own words in a caption after the home
  cinema was on the board.
- One alias, "Basketball court", is part of its item's name, so it cannot be told apart and was left
  out of the check.
- **No item's name was on the program before it was on the board.**

**The first run** (all its files, cut included, moved to `evidence/m2/superseded-run1/`):

- its `run-console.txt` and `summary.json` list "leaks" (Basketball court, The cinema) and items
  "before it was revealed". They come from a first version of the check, which took reveals from reader
  lines (a voiceless stand-in reader never logs any) and did not allow for an alias inside its own
  item's name. It was replaced by `evidence-m2-check.ts`;
- its order provenance was `false` (see above);
- `superseded-run1/rerun/` is an uncut rerun made between the two, with the same results and the same
  `false` flag.

The second run, above, gave the same game as the first: 281 kept lines, 6 sales, the same 3 cues,
352 snapshots, no leaks and no early item, 0 fetch calls, and the same 167.53 s cut with the same 48
cuts and loudness.

### 5. The portable core, with no AI (**tested with fixtures/replays**)

- **`harness`** (`core-harness.txt`, exit 0): two simulated people play a blind ranking (snacks) and a
  mystery $20 draft. Each presses only what their own seat's view offers. Both games play to the end.
- **`import-check`** (`core-import-check.txt`, exit 0): a ranking (14 events, 8 refusals, replayed from
  14 lines) and a sealed auction, in a fresh process with an empty environment.
- **The suite** at the time of this run: 51 of 51 core tests and 1239 of 1239 engine tests passed;
  typecheck clean.

### Observations (no product code was changed)

- **Three draft-bunker items have no picture**, so a produced order cannot deal them: the ten-year food
  supply, the hot tub and the karate guy. `games/decks/pictures/draft-bunker/a-hot-tub.jpg` exists, but
  the deck's `picture` for the hot tub is empty. Deck content is Joel's call.
- **Muting direction is in the live log only.** The `direction-mute` commands are in
  `_live-logs/<connection>.jsonl`, but not in the project's `events/session.jsonl` or
  `editorial.json`, so the edit cannot tell when direction was muted. The on-screen "Direction is muted"
  notice is kept there as a `producer` event. It is not captioned, because captions come from the
  transcript, not from producer events.
- **The edit's ledger evidence has no event refs** (`engine/src/editing/evidence.ts`: `ObservedEntry`
  around line 38 has no `refs`, and `observedOf` around line 122 copies id, kind, by, atSec, observed,
  interpretation, item, amount, stance and resolves, but not `refs`). So `whole-game.edit.json` cannot
  be traced to the events it shows without `editorial.json`. Carrying `refs` through would close it.
- **A creator's mark makes no Short without a model key.** The mark at 42.2 s fell in a gap between the
  whole-game cuts (39.2–46.4 s), and the moment picker needs a model, so nothing built on it.

### What M2 still needs from Joel

- **tested with actual providers/devices**: not done:
  - no real cohost voice, reader voice, model-written brief, studio panel in a browser, phone, OBS or
    real-time mute;
  - the replayed cohost lines are the 25 November ones, so the direction could not change what Gremlin
    said.
- **Awaiting Joel's performance review**:
  - whether `evidence/m2/whole-game.mp4` is a cut he would post, bearing in mind that its item 3
    dialogue is about the food supply while the board shows the water purifier (above), so that stretch
    says nothing about the performance;
  - whether the cues ("Make him defend that purchase", twice; "Compare the final lineups") would have
    helped;
  - how the produced-challenge preset feels on camera.

The next step is the first-use path in brief section 16: record one directed challenge for real.
