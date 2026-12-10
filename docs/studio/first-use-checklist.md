# First-use checklist: proving the real setup, one piece at a time

Everything in the personal studio has been tested with stand-ins only. This is the order to try the real
camera, microphone, OBS, Restream, voices, model keys, transcription and publishing profiles, so that
each one is proven on its own before a show depends on it.

Every step says what to do, what good looks like, what it costs and what to do if it fails. The steps go
from free to paid:

- **Part A** costs nothing, and nothing leaves this computer.
- **Part B** is free, but it reaches a service to read from it. Nothing is posted, streamed or changed.
- **Part C** spends a little money. The amount is next to each step.

Nothing here streams, posts or turns on autopilot.

Start with step 1. It checks most of Part A for you, without spending anything, and prints where you stand.

## Part A: free, and nothing leaves the machine

### 1. Run the setup check

- **Do:** from the repo, run `pnpm --filter @yapped/engine check-setup`. Add `--json` to keep a copy.
- **Good:** a list with `ok` against each thing that is ready. It shows:
  - which keys are **set** (never their values);
  - ffmpeg;
  - faster-whisper and its models;
  - OBS's WebSocket, when `YAPPED_OBS=on`;
  - the free disk space;
  - today's spending against each budget.

  It ends with a list headed **"Would spend money, not run"**: those are the Part C steps, for you to do by hand.
- **Costs:** nothing. It reads files, runs `ffmpeg -version`, and asks Python whether faster-whisper loads. With OBS control on, it also opens a local connection to `127.0.0.1` and closes it without saying anything. It makes no network calls and writes nothing.
- **If it fails:** each line says what is missing and what to do about it. Steps 2 to 4 below cover the same ground in detail.

### 2. ffmpeg

- **Do:** nothing, if step 1 shows `ffmpeg ok`. Otherwise install ffmpeg 8 and put it on your PATH.
- **Good:** `ffmpeg 8.0.1` or newer, which is what the audit measured on this machine.
- **Costs:** nothing.
- **If it fails:** nothing can be recorded, cut or rendered. Open a new terminal after installing, so the PATH is read again.

### 3. Local transcription (faster-whisper)

- **Do:** step 1 shows `faster-whisper loads` and which models are already on this computer:
  - `medium` is used for captions and the producer's ears;
  - `small.en` is the ears' quick model;
  - `base` is the ears' model when there is no graphics card.
- **Good:** faster-whisper loads, and `medium` and `small.en` are cached. Then record one short test session and open its cut. The captions should be in time with the words.
- **Costs:** nothing. Transcription on this computer is free. With `YAPPED_STT` blank, the paid service through fal is used only when this computer cannot transcribe.
- **If it fails:**
  - Install faster-whisper with `pip install faster-whisper`, plus the NVIDIA libraries for the graphics card.
  - Set `YAPPED_PYTHON` if the right Python is not the one first on the PATH.
  - A model that is not cached is downloaded the first time it is used. Yapped never downloads one by itself while you are live: the ears' quick model must already be there.
  - Until local transcription works, set `YAPPED_STT=local` so nothing goes to the paid service by surprise. Editing then waits, and says why.

### 4. Disk

- **Do:** check the free space line in step 1.
- **Good:** room for several hours. A session folder takes about 115 MB per recorded minute, so 100 GB is about 14 hours.
- **Costs:** nothing.
- **If it fails:** below 120 minutes of room the studio warns you, and below 15 minutes renders and transcription wait. Nothing is ever deleted to make room. Move old previews and renders to E: yourself.

### 5. Camera and microphone

- **Do:**
  1. Open the studio and go to Setup.
  2. Press **Show my devices** and allow access.
  3. Choose the Razer Kiyo Pro Ultra and the Elgato XLR Dock.
  4. Play the test sound.
  5. Then run Today's step 1, **Check camera and mic**.
- **Good:** the preflight shows:
  - the camera by name, at 720p or better and 24 fps or more;
  - the microphone by name, and not the camera's own;
  - **Voice output** tested;
  - **Spending** ok.

  Nothing is `unknown`.
- **Costs:** nothing.
- **If it fails:**
  - A `warn` on the microphone that says "the camera's own microphone" means the wrong input is chosen.
  - A blank device name means the browser has not been given permission. Allow it, and press **Show my devices** again.

### 6. OBS and the device test

- **Do:** follow `docs/studio/sources.md`:
  1. Run `pnpm --filter @yapped/engine obs-collection`.
  2. Import `config/obs/Yapped-2.json` (the **Yapped 2** collection, with the Yapped React scene) and the `Yapped-2-profile` folder into OBS.
  3. Set `YAPPED_OBS=on` and `OBS_WEBSOCKET_PASSWORD` in `.env`.
  4. Run step 1 again until it shows `OBS WebSocket reachable`.
  5. Then run **the 11-step device test** in [sources.md, "The device test Joel must run"](sources.md#the-device-test-joel-must-run), with recording only.
- **Good:** all eleven steps pass as `sources.md` describes. That covers:
  - the camera window;
  - two audio meters;
  - clap sync;
  - a recording that survives OBS being killed;
  - the control connection coming back.
- **Costs:** nothing. Nothing is streamed: the engine has no route that starts a stream except the deliberate **Start broadcast** button.
- **If it fails:**
  - A WebSocket that cannot be reached means one of these: OBS is closed, its WebSocket server is off (Tools, WebSocket Server Settings), or the port is not 4455. Set `OBS_WEBSOCKET_PORT` if so.
  - For a failing device step, see the risk table in `sources.md`.
  - Your "Just Chatting" collection is never touched.

### 7. Budgets

- **Do:** decide your limits and put them in `.env` (the "Budgets" block in `.env.example`). A figure is dollars; `off` means no limit; `0` means nothing may be spent (`YAPPED_BUDGET_VOICE_DAY=0` is a day with no live voice: the cohost sits out from the start). Blank means the defaults:

  | Kind | Per day | Per month | When it is spent |
  |---|---|---|---|
  | Live voice (`YAPPED_BUDGET_VOICE_*`) | $25 | $300 | The cohost says a short line and sits out. The recording and the game carry on. |
  | Language models (`YAPPED_BUDGET_MODELS_*`) | $10 | $100 | The producer writes with plain rules, and editing stops with the reason (cut again once the budget allows). The live referee keeps a $2 reserve while a session is open. |
  | Paid transcription (`YAPPED_BUDGET_TRANSCRIPTION_*`) | $5 | $30 | The paid transcriber waits. Local Whisper carries on. |
  | Image generation (`YAPPED_BUDGET_IMAGES_*`) | $5 | $40 | New pictures wait. |
  | Reader voice (`YAPPED_BUDGET_READER_*`) | $3 | $20 | Reader lines not made before are shown instead of spoken. |
  | Upload-Post uploads (`YAPPED_BUDGET_POSTS_*`) | none | none | Only warns. Upload-Post enforces your plan itself. |

  A show also keeps its own live-voice ceiling, `YAPPED_SHOW_MAX_USD` ($40).
- **Good:** the **Spending** line in the show health and in the preflight reads "Within budgets". You are warned at 80% (`YAPPED_BUDGET_WARN_AT`).
- **Costs:** nothing. Budgets never change anything at a provider. Set spending caps in each provider's own dashboard too, if you want a second guard: Yapped's figures are estimates until they are checked against a bill.
- **If it fails:** a figure that looks wrong usually means a price in `engine/src/live/usage.ts`, or a `YAPPED_PRICE_*` value, does not match your bill. Correct it in `.env`.

## Part B: free, but it reaches a service (read only)

### 8. The five Upload-Post profiles

- **Do:** `cd engine && pnpm publish-discover`. Then check the account mapping of each of the five profiles in the Publish tab.
- **Good:**
  - the script lists the Upload-Post profiles your key reaches, and which accounts each can post to;
  - each of your five profiles shows the accounts you expect;
  - nothing is stored unless you add `--record`.
- **Costs:**
  - The look is free: exactly one GET of the profile list, and nothing posted, scheduled or changed.
  - The Upload-Post plan is a flat $24 a month.
- **If it fails:**
  - "refused the API key": check `UPLOAD_POST_API_KEY`.
  - A profile with no accounts: connect them at upload-post.com.
  - Do not approve a post until each profile's mapping is right.

### 9. Restream

- **Do:**
  1. Set `RESTREAM_CLIENT_ID` and `RESTREAM_CLIENT_SECRET`.
  2. In the studio's chat source, press **Sign in to Restream**.
  3. Open a show's health.
- **Good:**
  - **Restream** reads "Signed in".
  - **Destinations** lists Twitch, YouTube, Kick, TikTok and Facebook, each as switched on or off in Restream.
  - Every destination stays `unknown` for "live". That is correct: Yapped cannot see whether a destination is live.
- **Costs:** free to read. Your Restream plan is billed by Restream, not by anything here.
- **If it fails:** sign in again. TikTok chat is unreliable through Restream, so keep it open yourself. Do not press **Start broadcast** as part of this checklist.

## Part C: spends money (small, and counted)

Each of these steps shows up in the **Spending** line afterwards. Do them one at a time, and look at the figure after each.

### 10. The model keys

- **Do:** with `ANTHROPIC_API_KEY` (or `OPENROUTER_API_KEY` / `FAL_KEY`) set, make one brief: open Production above Start, choose a deck and **produced challenge**.
- **Good:** the brief says `written by model anthropic/claude-sonnet-5.5`, not plain rules. Spending shows a few cents under language models.
- **Costs:** about $0.01 to $0.05 per brief (estimated).
- **If it fails:** a brief "written by plain rules" means no model answered. Check the key. The engine's log names the service that refused it.

### 11. The reader voice

- **Do:** start an ordinary session on a deck that has never been played, then end it after the first item is read.
- **Good:** the items are spoken in the reader's voice, Brian unless `YAPPED_READER_VOICE` says otherwise. The lines are kept in `projects/_reader/`, so the same deck never costs again.
- **Costs:** about $0.10 per 1,000 characters (estimated, `YAPPED_PRICE_READER_PER_1K_CHARS`). A whole mystery-draft deck is about $0.25, once.
- **If it fails:** lines shown on screen instead of spoken mean `FAL_KEY` is missing or refused, or the reader budget is spent.

### 12. Gemini realtime

- **Do:** choose **Gemini 3.8 Live** in Setup and talk with the cohost for two minutes. Then end the session.
- **Good:**
  - It answers you within about two seconds. The median measured was 1.9 s.
  - It hears you over the game.
  - The session's `live-usage.json` shows tokens counted by Google, not just minutes.
- **Costs:** about $0.20 for two minutes. It measured $6.20 an hour over 3.6 hours of real sessions.
- **If it fails:**
  - "needs a GEMINI_API_KEY": add it.
  - Repeated reconnects: the service is having a bad patch. The recording carries on regardless.

### 13. The chain voices (Claude Sonnet and ElevenLabs)

- **Do:** with `ELEVENLABS_API_KEY` and `ANTHROPIC_API_KEY` set, choose **Claude Sonnet 5.5 + ElevenLabs v4 Turbo** and talk for two minutes. Do this once with each of your two voices:
  - Andrew is the default;
  - Sheldon is set with `ELEVENLABS_VOICE` (both ids are in your notes).
- **Good:**
  - The cohost speaks in the chosen voice and answers in about three seconds. The median measured was 3.2 s.
  - The setup check shows the ElevenLabs key as set.
- **Costs:** about $0.20 to $0.50 for two minutes (estimated): Claude's tokens plus ElevenLabs characters. The characters also come out of your ElevenLabs plan's monthly allowance.
- **If it fails:**
  - Silence with "401" in the log means a key is wrong.
  - A voice that sounds wrong means `ELEVENLABS_VOICE` is not one of the two ids.

### 14. Optional: Grok Voice and OpenAI realtime

- **Do:** only if you want to compare. Two minutes each.
- **Costs:**
  - Grok is about $4.80 an hour, for as long as the line is open, so about $0.16 for two minutes.
  - OpenAI is about $3 to $6 an hour.
- **If it fails:** the key named in the error is missing.

### 15. The first produced recording

- **Do:** the "First use" path at the top of `docs/STUDIO-STATUS.md`: one produced challenge, then review its cuts. Do not approve a post until step 8 is done.
- **Good:**
  - The game plays as always, and the edit honours your marks.
  - The cuts are made with local transcription.
  - Spending shows the session's voice and the edit's model cost.
- **Costs:** about $0.50 to $1 for a 5 to 10 minute session: the live voice, and the edit's picks and titles (about $0.50 per hour of recording).
- **If it fails:**
  - An edit that stops with a budget reason means the model budget is spent. It does not start again by itself: once the budget allows (after midnight, on the 1st, or with a higher `YAPPED_BUDGET_MODELS_*`), cut the session again.
  - Anything else: the cut's own log in the session folder.
