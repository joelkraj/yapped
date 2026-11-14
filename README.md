# Yapped

An AI cohost and producer that makes content with you, then edits the session into Shorts. See [PLAN.md](PLAN.md) for the design and build plan.

This repo has the foundations and risk tests from milestone 0, the personality lab from milestone 1 (built, persona still being tuned), live spoken conversation from milestone 2, a producer-run game from milestone 3 (Blind Auction Lineup), and the recording half of milestone 4: a live session is saved as camera, mic, cohost voice and timed events on one timeline. There is no avatar and no auto-editing yet.

## Layout

| Folder | What it is |
|---|---|
| `studio/` | The web app (React + TypeScript). Camera and mic capture, and later the live scene and review screen. |
| `engine/` | The local process (Node + TypeScript). Writes recordings to disk, checks them, renders with FFmpeg. Later it also runs the cohost, producer and games. |
| `shared/` | Types both sides use: the timeline, tracks, edits and reports. |
| `personas/` | Cohost personalities, one JSON file each. |
| `games/decks/` | Prepared games: format, budget, slots and the list of items. |
| `projects/` | Recorded sessions, one folder each. Not committed. |

The studio only talks to the engine over `/api` (HTTP) and `/ws` (WebSocket). The engine listens on `127.0.0.1` only.

### Who can use the engine

The engine holds your API keys and starts paid sessions, so it only answers the studio:

- It listens on `127.0.0.1` and refuses any request whose address is not a localhost name.
- A browser request must come from the studio's own page (`localhost:5173` in development, or the engine's own port). Other websites, and other apps on this machine, are refused.
- Everything except the health check needs the engine's token, a random value made fresh each time the engine starts. The studio fetches it for you.
- A live session ends by itself after 30 minutes (`YAPPED_MAX_SESSION_MINUTES` changes that), at most two can be open at once, and lab and voice calls are limited to 30 a minute.

If you serve the studio from another address, list it in `YAPPED_ALLOWED_ORIGINS` (comma-separated, for example `http://localhost:8080`).

## Requirements

- Node 22+ and pnpm 10+
- FFmpeg and ffprobe on your PATH
- Google Chrome

## Setup

```bash
pnpm install
```

## API keys

The cohost needs a language-model key. Copy `.env.example` to `.env` in this folder and fill in one of:

- `OPENROUTER_API_KEY` — used first if set
- `FAL_KEY` — also enables voice (ElevenLabs through fal)

`.env` has the last word on the keys it lists: a filled-in value replaces a system-wide key of the same name, and a blank one switches it off. Delete a line to fall back to the system environment. Restart `pnpm dev` after changing them.

## Live session

```bash
pnpm dev
```

Open http://localhost:5173 in Chrome, allow the microphone, press **Start talking** and just talk. The cohost answers out loud; talk over it to cut it off. You can also type a line. Headphones are best.

- The cohost is Grok Voice (xAI), a realtime speech-to-speech model, reached through fal with `FAL_KEY`. The session is billed per minute while it is open, so press **End session** when you are done.
- The persona's `liveVoice` picks the voice (for example `rex`, `eve`, `leo`, `sal`, `ara`).
- The box under the cohost picker is the show setup the cohost is told about.

To test the live path without a microphone (needs `pnpm dev` running; makes real, billed calls):

```bash
pnpm --filter @yapped/engine live-test
```

## Recording a session

Leave **Record this session** ticked and the live session is recorded as you play. When you press **End session** the studio shows what was saved and where. You need a camera as well as a mic; without one the session still runs, unrecorded.

What lands in the project folder (`projects/<session>/`):

| File | What it is |
|---|---|
| `tracks/creator-cam.mp4` | Your camera. |
| `tracks/creator-mic.wav` | Your mic, raw and uncompressed, separate from the camera. |
| `tracks/cohost-voice.wav` | The cohost's voice exactly as you heard it: each reply placed at the moment it played, and trimmed where you cut it off. |
| `events/session.jsonl` | Everything that happened, one line each, timed on the same clock: producer lines, bids, board changes, what you said, each cohost reply with its words and length. |
| `deck/<id>.json` | The deck that was played. |
| `timeline.json` | Lists the tracks and where each one starts on the session clock. |
| `preview.mp4` | The camera with both voices mixed in, to watch back and check everything lines up. Not an edit. |

The session clock starts when the camera starts recording. The engine places the cohost's voice from the studio's reports of when each reply began to play, because the voice service sends a reply faster than it is spoken.

To run a short recorded game with a fake camera and mic, no clicks (makes real, billed calls):

```bash
pnpm test:record
```

## Games

Pick a game under **Game (run by the producer)** before starting a session. The producer then conducts: it reveals each item from a sealed, shuffled deck, confirms bids, closes bidding, and moves on when the talking stops. Neither you nor the cohost sees an item before its reveal.

**Blind Auction Lineup:** equal budgets, a fixed number of slots, open bidding out loud.

- Bid by saying it ("I'll bid twenty", "thirty dollars", or just "Forty!") or pass ("I pass", "you can have it"). A number only counts when it is phrased as a bid.
- A bid must beat the high bid and fit your budget. A pass is final for that item.
- If nobody speaks for a while the producer calls "Going once…" and sells, or discards an item with no bids.
- You can take the controls at any time with the buttons on the board: bid, pass, **Undo last bid** (for a misheard bid), **Close bidding**, **Next item**.
- The cohost bids by calling a game move, so its bids are exact and are refused if it cannot afford them.

Decks live in `games/decks/<id>.json`. The game rules are plain code in `engine/src/game/`; adding a format means adding one file there that implements the `Game` interface.

To play a whole game without a microphone (needs `pnpm dev` running; makes real, billed calls):

```bash
pnpm --filter @yapped/engine game-test marvel-team
```

## Personality lab

```bash
pnpm dev
```

Open http://localhost:5173. Pick a scenario, choose up to four persona-and-model variants, and press **Run blind test**. Each variant plays the same scripted creator lines; results appear under letters so you score them without knowing which is which. Saving the scores reveals the models and updates the leaderboard.

- Personas live in `personas/<id>.json` and can be edited in the lab or on disk.
- Scenarios live in `lab/scenarios.json`.
- Scored runs are saved in `lab/runs/` (not committed).

To try one scenario from the command line (this makes real, billed model calls):

```bash
pnpm --filter @yapped/engine lab-smoke agree-bait anthropic/claude-sonnet-5.5 openai/gpt-6.1-sol
```

## Run the capture test with your real camera and mic

```bash
pnpm dev
```

Open http://localhost:5173/#capture in Chrome, allow the camera and microphone, press **Start recording**, talk for ten minutes, then press **Stop recording**. The page shows a pass/fail report, and the session is saved under `projects/`.

Wear headphones: mic processing (echo cancellation and so on) is switched off so the mic track is the raw signal.

## Automated tests

```bash
pnpm test:capture
```

Records 20 seconds from Chrome's built-in fake camera and mic, headless, and prints the same report. Add `--seconds 600` for a ten-minute run. This proves the pipeline, not your hardware.

```bash
pnpm test:render
```

Builds a small synthetic project and renders one hand-written edit to vertical (1080×1920) and square (1080×1080), then checks size, length and audio. Output lands in `projects/_render-fixture/edits/test-short/`.

```bash
pnpm test
```

Unit tests for the plain-code parts: reading spoken bids, and who the engine lets in. No keys or devices needed.

```bash
pnpm typecheck
```

## What a session folder contains

```
projects/<session>/
  timeline.json          one clock; each track says where its t=0 sits on it
  capture-report.json    the checks from the capture test
  tracks/
    creator-cam.mp4      camera, with its own audio kept as a sync reference
    creator-mic.wav      mic, uncompressed, recorded separately
    cohost-voice.wav     the cohost, as heard (live sessions only)
  events/session.jsonl   what happened, timed (live sessions only)
  preview.mp4            camera with both voices mixed (live sessions only)
  edits/<edit>/          rendered Shorts and their caption files
```
