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
