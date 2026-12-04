# Personal studio: implementation status

The one status document for the personal-studio build (brief of 4 December 2026). The design is in
`docs/studio/DESIGN.md`. Each milestone below says what changed, the commits, what was actually run,
where to look, and what is still open.

Evidence labels used throughout:

- **implemented**
- **tested with fixtures/replays**
- **tested with actual providers/devices**
- **awaiting Joel's performance review**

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

## M1: Make recording dependable

Not started.

## M2: A directed challenge end to end

Not started.

## M3: Five-profile publishing

Not started.

## M4: The outgoing live program

Not started.

## M5: Multi-hour operation

Not started.

## M6: Long-session editing and learning

Not started.

## M7: Extraction documentation and migrations

Not started.
