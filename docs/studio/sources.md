# Sources: who owns each device, and how it reaches the program

This is the source plan for the live program (brief 10.2, milestone M4). It says, for every source,
which process opens the device, how it gets onto the program OBS sends and records, where its original
is kept, and how its time lines up with the rest. It ends with the risks (echo, feedback, sound
captured twice, private cues on the program) and the device test Joel has to run before any of it is
relied on.

Status: the arrangement, the OBS scene collection and profile (`config/obs/`, now "Yapped 2"), OBS
control (`engine/src/show/obs.ts`), the camera window and the watch window are built and tested against
fixtures and a stand-in OBS. **None of it has been run with the real OBS, camera, mic or watch window
yet.** That is the device test below.

## The camera arrangement, and why

The brief offers two ways to get the camera into OBS while Yapped keeps recording it:

1. **Yapped keeps the camera.** Chrome opens it once, records the original as it does today, and shows
   the same picture in a clean window of its own; OBS takes that one window with a strict window
   capture.
2. **OBS owns the camera** and passes it to Chrome through OBS Virtual Camera.

**Chosen: 1, the studio keeps the camera.** From the facts on this PC (the machine audit of
2026-12-04):

- The recorded originals are 3840x2160 (the Razer Kiyo Pro Ultra gives Chrome 4K). The Shorts are
  vertical crops of that landscape picture: a 1080x1920 crop of a 4K frame uses about 1215x2160 real
  pixels, of a 1080p frame only about 608x1080. Option 2 puts OBS's 1920x1080 canvas in front of the
  original, which would halve the detail of every vertical edit. Option 1 leaves the original exactly as
  it is.
- Only one process ever opens the camera, so nothing competes for it. Today OBS's old collection opens
  "Camera (NVIDIA Broadcast)", which itself holds the physical camera; two programs on one camera is the
  failure the audit warned about.
- The familiar workflow does not change at all: Start, play, End records and cuts exactly as before.
  OBS is an extra viewer of a picture Chrome already has.
- OBS Virtual Camera is registered on this PC but has never been started, and whether Chrome takes it
  reliably is unknown. Option 1 needs nothing new from Windows.

The costs of option 1, and what is done about each:

- **A window that is missing or covered.** OBS matches the camera window by its exact title
  ("window title must match"), so if the window is closed OBS shows black there, never the studio with
  its directions on it. Chrome may stop painting a window that is completely covered by another one
  (its native occlusion tracking); keep the camera window uncovered, on a second screen or beside the
  studio. The device test checks this.
- **Latency.** The picture OBS gets is a frame or two behind the camera. The mic in OBS is delayed by
  the same amount with its sync offset, measured in the device test.
- **The program's camera is not the original.** It is a 1280x720 live view. That is all the program
  needs (the largest camera hole is 1280x720); the edits use the original.

If the device test shows the window capture cannot be made reliable, the fallback is option 2 at the
cost above. It is not built, on purpose: the brief asks for one arrangement, the smallest that works.

## Each source

| Source | Device opened by | Reaches the program | Original kept | Time |
| --- | --- | --- | --- | --- |
| Creator camera | Chrome (the studio, `getUserMedia`, one stream) | Chrome shows the same stream in the "Yapped camera" window; OBS window-captures it (`Yapped camera window`), under the program page's hole | `tracks/creator-cam.mp4` in the session folder, 4K as today | Yapped's capture clock (`timeline.json`, start lag about 40–50 ms); in OBS, the camera arrives a frame or two late, matched by the mic's sync offset |
| Creator mic | Chrome (raw, for the original; echo-cancelled, for the cohost) **and** OBS (`Creator mic`, WASAPI shared mode, so both can read it) | OBS's own read of the mic: program mix (track 1) and its own track (track 2) | `tracks/creator-mic.wav` (48 kHz), as today | Yapped's original is on Yapped's timeline (offset -0.040 to -0.050 s); OBS's copy is on OBS's clock with a sync offset set in the device test |
| Cohost voice | Chrome plays it (the studio's audio, on Joel's headphones) | OBS's application capture of Chrome (`Studio sound`): program mix (track 1) and track 3 | `cohost-voice.wav` in the session folder, written by the engine from the same audio it sends | On Yapped's timeline from the engine's own record of when each line played; in OBS, as heard |
| Item reader | Chrome plays it | Same as the cohost (`Studio sound`, tracks 1 and 3) | The reader's cached takes (`projects/_reader`) and the events of when each played | Events on Yapped's timeline |
| Effects and media | Chrome plays them | Same as the cohost (`Studio sound`, tracks 1 and 3) | `projects/_sounds`, plus the events of when each played | Events on Yapped's timeline |
| What is being reacted to (a clip, a headline card, a post or a screenshot) | Chrome: the studio's watch window ("Yapped watch"), a page of the studio opened from the stream desk; a clip plays in the official YouTube player there | OBS window-captures it (`Yapped watch window`) under the large hole of the react scene; its sound comes out of Chrome, so it reaches the program through `Studio sound` (tracks 1 and 3) | Not recorded by Yapped (third-party footage is never kept); the item going on and off is in the session's events | As it plays; Gremlin is told the item in words, it does not hear the clip |
| Program page (board, scores, cohost pose and mouth, captions, approved chat, the item's lower third, the pair's line, scene) | Nothing: a web page | OBS's Browser Source (`Yapped program`), from the program's own read-only server on port 4748 with its own key; one page for all six scenes, so a scene change never reloads it | Not recorded as video by Yapped; the events it is drawn from are in `events/session.jsonl` | The page shows the program as it is now; a reload shows the current state and never replays speech |
| Chat | Restream's chat feed (where configured) | Only a line Joel approves, as the program's chat highlight | The live log | Events on Yapped's timeline |
| The OBS program recording | OBS | It is the program | Wherever the Yapped profile records (default `Videos/Yapped`; E: has 1.86 TB free if Joel prefers it), hybrid MP4, NVENC, three audio tracks | OBS's own clock. Mapping it onto Yapped's timeline uses the moment OBS reports its recording started (`RecordStateChanged`), which OBS control receives; writing that moment into the session's events is the next step and is not done yet |

The cohost, reader and effects all come out of the same Chrome, so OBS can only take them together
(track 3). They are not mixed together anywhere it matters: Yapped's own cohost track and its events
keep them apart for the edit. If they ever need separate OBS tracks, the studio would have to play them
to different output devices; that is not built.

## The watch window

The watch window is where viewers see what is being reacted to. It is a page of the studio, titled
exactly "Yapped watch", so Chrome names its window "Yapped watch - Google Chrome" and OBS can find it by
that title and nothing else.

- **Open it from the stream desk**, then **click it once** ("Click once to arm sound"): a browser plays
  a clip's sound only after a click in that window.
- **Keep it and the camera window uncovered and not minimised** while OBS captures them. Chrome may stop
  painting a window that is covered or minimised, and OBS then shows a frozen or black picture. Put both
  on a second screen, or beside the studio.
- **Wear headphones during clips**, so the clip's sound is not picked up by your mic and heard twice.
- If the watch window is closed, OBS shows a dark hole where it goes (it never shows another window),
  and the lower third on the program page still names the item.

## Importing the collection in OBS

`pnpm --filter @yapped/engine obs-collection` writes `config/obs/Yapped-2.json` (the scene collection;
git ignores it because the program key is in it) and `config/obs/Yapped-2-profile/` (the profile), and
prints the two window titles OBS will look for. The committed `config/obs/Yapped-2.example.json` is the
same collection with `PROGRAM_KEY` in place of the key. The collection is called "Yapped 2" so it cannot
be mistaken for the first "Yapped" collection, which had no watch window; that one, the "Just Chatting"
collection and the "shorts_factory" profile are not touched, and nothing is written into OBS's own
settings folder.

In OBS:

1. Scene Collection > Import > pick `config/obs/Yapped-2.json`, then Scene Collection > **Yapped 2**.
2. Profile > Import > pick the `config/obs/Yapped-2-profile` folder, then Profile > **Yapped 2**.

If Chrome names a window differently on this PC (it can add a profile name), remake the files with
`--camera-title "<the title OBS lists>"` or `--watch-title "<the title OBS lists>"` and import again.

## The six scenes

| Scene | What viewers see |
| --- | --- |
| Yapped Challenge | The camera large (top left), Gremlin beside it, the thing on the block, and the board along the bottom |
| Yapped Conversation | The camera largest, Gremlin tall on the right, the caption under the camera |
| Yapped Chat | The camera, Gremlin, and the chat line Joel picked large along the bottom |
| Yapped React | The watch window large (48,48, 1344x756), the camera small top right (1416,48, 456x256), Gremlin under it with the caption over its foot, the lower third naming the item and where it is from (48,828, 1344x204), the chat line bottom right |
| Yapped Break | No camera: a card with Gremlin and "Be right back" |
| Yapped Ending | The camera smaller, Gremlin, "Thanks for watching" and the final board |

The show puts the React scene on by itself whenever an item is on, and goes back to the part's own scene
when none is. In every scene, the program page may also show one small true line about Joel and Gremlin
in the bottom right corner ("Gremlin leads 4-2"), made only from the pair record and only once a game
has a winner; `YAPPED_PAIR_ON_SCREEN=off` takes it off.

## The OBS side: what the collection sets

- Scenes: the six above. Each is the camera window (except Break) fitted into the hole the program page
  leaves for it, in React also the watch window in its own hole, the program page on top, and the two
  sound sources. The holes are read from `studio/src/program/program.css` by a test, so the windows and
  the page cannot drift apart.
- With `YAPPED_OBS=on`, choosing a program scene in the studio also moves OBS to the matching scene.
- Sound: `Creator mic` on tracks 1 and 2, `Studio sound` on tracks 1 and 3. Nothing is monitored
  (OBS plays nothing back). No desktop capture. The program page makes no sound and OBS takes none from
  it.
- Recording: hybrid MP4 (OBS 33 writes it so that a recording cut off by a crash or power cut still
  opens), NVENC H.264 CQP 20 on the RTX 3080, 1920x1080 at 30 fps, tracks 1–3. A stream, if Joel starts
  one, carries track 1. No stream service is set; where a stream goes stays Joel's setting in OBS.
- OBS control: obs-websocket on 127.0.0.1 only, with the password from `OBS_WEBSOCKET_PASSWORD`. It sets
  scenes and starts or stops the recording by explicit request; it never starts a stream by itself.
  After a lost connection it reads what OBS is doing before it does anything, and a change made by hand
  in OBS meanwhile wins.

## Risks, and what stops each

- **Echo (the mic hearing the cohost).** The cohost plays in Chrome. If it comes out of speakers, the
  mic picks it up and the program has the cohost twice, once late. Use headphones. The studio's cohost
  mic is echo-cancelled, but the recording mic and OBS's mic are raw, as they must be for a clean
  original.
- **Feedback.** OBS monitors nothing, so OBS never plays the mic or the studio sound back into the room
  or the headphones. Keep it that way: Advanced Audio Properties, Audio Monitoring, "Monitor Off" for
  both.
- **Sound captured twice.** The only way the studio's sound reaches OBS is `Studio sound`. Desktop
  Audio and Mic/Aux in OBS's Settings, Audio must stay Disabled for this collection, the camera window
  captures no audio, nor does the watch window (a clip's sound already comes through `Studio sound`), and
  the program page makes none. If the OBS mixer shows more than the two meters
  (`Creator mic`, `Studio sound`), something is captured twice.
- **Other Chrome sound on the program.** `Studio sound` takes all of Chrome. A video playing in another
  Chrome tab or window goes on the program. Close other tabs that make sound, or run the studio in its
  own Chrome profile.
- **Private cues on the program.** The program page is built from an allowlist at the server
  (`engine/src/show/program.ts`): no directions, hidden answers, deck order, memories, prompts or keys
  ever reach it, whatever the CSS. The camera window shows only the camera. OBS never captures the
  studio window or the screen: the camera and watch captures must match their titles exactly, so they
  fail blank rather than falling back to another Chrome window. The watch window shows only the item.
  Never add a display capture or a studio window capture to these scenes.
- **The program key.** It sits in the Browser Source's address, and only opens the read-only program.
  It is not in git (`config/obs/Yapped-2.json` and the old `Yapped.json` are ignored) and is not printed
  by the script.

## The device test Joel must run

Nothing above has met the real devices. Before a show depends on it, run this once, with nothing
streaming (recording only):

1. Make the files: `pnpm --filter @yapped/engine obs-collection` (add `--record-path E:/Yapped/obs` to
   record on E:). Import the collection and the profile in OBS as above, and pick "Yapped 2". Check the
   "Just Chatting" collection is still there and unchanged.
2. Set `OBS_WEBSOCKET_PASSWORD` (and `YAPPED_OBS=on`) in `.env`. Start the engine and studio, open the
   studio with `?obs=1`, and check `/api/show/obs` reports `ready`, OBS 33.0.1, nothing missing.
3. Start a session and press "Camera window for OBS". In OBS, open `Yapped camera window`'s properties
   and check the window list shows it under exactly the title in the collection (by default
   "Yapped camera - Google Chrome"; Chrome may add a profile name). If not, remake the collection with
   `--camera-title "<the title OBS lists>"` and import again.
4. Camera: the studio's own preview still shows the camera, the session's `capture-report.json` still
   says 3840x2160 (or whatever it said before), and OBS shows the camera in each scene's hole. Note the
   frame rate in OBS (View, Stats) and whether the studio's recording drops frames.
5. Cover the camera window completely with another window for 30 s. If OBS's picture freezes, keep it
   uncovered during shows (or start Chrome with `--disable-features=CalculateNativeWinOcclusion`) and
   note which.
6. Close the camera window: OBS must show black in the hole, not any other window. Open it again.
7. Sound: the OBS mixer shows exactly two meters. Speak, and let the cohost answer: `Creator mic` and
   `Studio sound` both move, nothing is heard twice in the headphones, and there is no echo of the
   cohost on the mic meter while Joel is silent (headphones on).
8. Sync: clap once on camera. In the OBS recording, line the clap's picture up with its sound and set
   `Creator mic`'s sync offset to the difference; record again and check it is within about 40 ms.
9. Record a minute of each scene (switching from the studio), stop, and check the file: it opens, it
   has three audio tracks (program, mic, studio), and the scenes look right with nothing private on them.
   For Yapped React, open the watch window from the stream desk, click it once, put a clip on: OBS shows
   it in the large hole, the camera small top right, the lower third names it, and the clip is heard once
   (on `Studio sound`). Check `Yapped watch window`'s properties list it under exactly the title printed
   by the script. Close the watch window: the hole goes dark and the lower third stays.
10. Interruption: start an OBS recording and end the OBS process from Task Manager. The hybrid MP4 must
    still open and play up to the cut.
11. Control reconnect: with a recording running, close OBS's WebSocket server (Tools, WebSocket Server
    Settings, untick and apply), wait, tick it again. The recording carries on throughout, and the
    studio shows OBS control lost and then back, with the actual scene and recording state.

Write down what each step showed. Until then, the evidence for this plan is: implemented, and tested
with fixtures and a stand-in OBS.
