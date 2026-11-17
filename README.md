# Yapped

An AI cohost and producer that makes content with you, then edits the session into Shorts. See [PLAN.md](PLAN.md) for the design and build plan.

This repo has the foundations and risk tests from milestone 0, the personality lab from milestone 1 (built, persona still being tuned), live spoken conversation from milestone 2, a producer-run game from milestone 3 (Blind Auction Lineup), and the recording half of milestone 4: a live session is saved as camera, mic, cohost voice and timed events on one timeline. A recorded session can be cut into a Short from the command line (see Making a Short): one command reads the session, picks the moments worth posting and renders them. The avatar exists in the edit only, not live.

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
- Google Chrome on a computer, or Safari on an iPhone (see Recording from an iPhone)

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
- **Voice model** in Setup switches the service the cohost runs on. The persona, the producer and the game are the same on all of them; only how it sounds and behaves changes.

  | Model | Key in `.env` | Notes |
  |---|---|---|
  | Grok Voice 3.0 (through fal) | `FAL_KEY` | The default. |
  | Gemini 3.8 Live | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | Cheapest. Tested: a full auction runs on it. Sessions are limited to about 10 to 15 minutes by Google. |
  | OpenAI gpt-realtime-2.1 | `OPENAI_API_KEY` | Written to OpenAI's documentation but not yet run, for want of a key. Several times the price of the others. |

  To hear the same four moods on each (`lab/auditions/`): `pnpm --filter @yapped/engine voice-audition --model=gemini` (or `--model=openai`, `--model=grok`).
- The persona's `liveVoice` picks the voice (for example `rex`, `eve`, `leo`, `sal`, `ara`).
- The box under the cohost picker is the show setup the cohost is told about.

To test the live path without a microphone (needs `pnpm dev` running; makes real, billed calls):

```bash
pnpm --filter @yapped/engine live-test
```

## How the cohost is kept from sounding like a chatbot

The persona file says who the cohost is. Three things in code keep it sounding like a person through a whole session:

- **A temper that builds.** `engine/src/cohost/feelings.ts` holds anger and glee as pressures that build with what happens, blow once when they cross a line, then linger. The cohost is told how it feels in a sentence, never a number, and nothing when it feels nothing much.
- **The producer sets the size of every reaction**, including silence: a sound, a few words, a line, or a rant. It also hands the cohost specific grudges to throw back, tells it which words it is overusing, and repeats a one-line reminder of the voice with every cue.
- **It is shown how to talk, not just told.** Each session the cohost sees a different handful of the persona's example lines, and a few are planted as things it has already said, because a model copies the rhythm of the turns in front of it far more than it follows a description. It also gets a private mission for each game.
- **Nobody comments on an item when it appears.** Whoever speaks first opens the bidding, the bidding itself is a clean chain of numbers, and the talking happens after the sale. The cohost's fixed opinions decide what it bids on; they are not lines for it to recite.
- **The game is modelled on how people play it on camera** (a reader who only names the item, openers of one to five dollars, one-dollar raises, "take it for six", a ten-second item and a ninety-second game), from a study of 81 real auction-draft Shorts.
- **A score.** Every live session is logged, and this counts the signs of a chatbot in what the cohost said (long replies, narrating, comparisons, polite phrasing, repeats, flat intensity), so two versions of a persona can be compared on numbers:

```bash
pnpm --filter @yapped/engine session-score 3
```

- **It listens, waits and cuts in.** What you say that is not a bid is handed to the cohost to answer before anything about the game. It pauses before answering when it is sulking or the price is high, and if you talk for more than seven seconds it talks over you.
- **It remembers you.** After a game it keeps a few specifics (what you took off it, what you overpaid for, what you called it) in `projects/_memory/<persona>.v2.json`, on this machine only. It opens the next game by needling you about one of them as something from last time, and each memory is brought up once. Delete that file to make it forget.

To hear whether a voice really carries emotion, this records the same four moods on several voices into `lab/auditions/` and measures how much the loudness and pace change (makes real, billed calls):

```bash
pnpm --filter @yapped/engine voice-audition rex helix sal
```

In a game the cohost has no spending limit: running out of money is part of the game. It is only told, privately, roughly where an ordinary item stops being worth it.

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

Pick a game under **Game (run by the producer)** before starting a session. The producer then conducts, silently: a reader's voice names each item from a sealed, shuffled deck, the board follows the bids, a cash-register sound marks each sale, and the next item comes a few seconds later. Neither you nor the cohost sees an item before its reveal.

**Blind Auction Lineup:** $20 each, eight items, open bidding out loud, played the way it is on camera.

- There are no turns: whoever says a number first opens, at whatever they like. Bid by saying it ("Three.", "I'll go six").
- A bid must beat the high bid and fit your money. Give an item up with "take it", "take it for six" or "pass"; the other player gets it at their bid.
- The producer waits. Live, the game runs at the speed you actually talk; the edit is what makes the video fast. The next item is not read out until you have both stopped talking for about 2.5 seconds, so an argument runs as long as you keep it going.
- A bid nobody answers wins after the cohost has asked if you are in or out (about 3 seconds in) and a further 5 seconds of silence. An item nobody bids on is set aside. The pace slider scales all of these waits.
- When either of you runs out of money, or the items run out, the reader hands out whatever is left: each item to whoever has fewer.
- **Who reads the items** is a setting. By default it is a reader's voice off camera, as in most of the videos this copies. Set it to the cohost and it reads each item off its "laptop" and then bids like anyone else, opens the video with what the game is, and hands out the leftovers itself; it still only learns each item at the moment it reads it.
- The reader's lines are recorded in a third voice before the game starts and kept in `projects/_reader`, so the first game on a deck takes a few seconds longer to start. Set `YAPPED_READER_VOICE` to change the voice.
- You can take the controls at any time with the buttons on the board: bid, pass, **Undo last bid** (for a misheard bid), **Close bidding**, **Next item**.
- The cohost bids by calling a game move, so its bids are exact and are refused if it cannot afford them.

**Who Am I ("Guess your ..."):** each of you has a card on your head that only the other can see. First to name their own card wins the round; three rounds a game.

- A turn is an answer and then a question: you answer the cohost's yes-or-no question, then ask one about your own card ("No. Am I a guy?"). You go first on odd rounds.
- The board shows you the card on the cohost's head and a blank for your own. The cohost's model is told your card and never its own. The session log and the recording keep both cards, so the edit can show the viewer what neither of you knows.
- Guess by saying the name ("Am I Thor?"). The producer listens for it and the cohost reports it too. If a guess is missed, use **I got mine** or **Gremlin got it** on the board; **Skip this round** shows both cards and nobody scores.
- When the cohost guesses its own card ("Am I Thor?"), you are the one who tells it yes or no. The win sound and the reveal wait for your answer; if you say nothing for six seconds the producer settles it. The cohost is refused if it tries to guess the name on your card.
- The producer waits according to whose move it is. While you are thinking about the cohost's question it leaves you alone for 16 seconds, then the cohost needles you once, and once more 20 seconds later. If you have spoken and the cohost has not answered within 4 seconds it is prompted. If nobody is asking anything for 8 seconds, the cohost asks. The next round's cards wait for 5 seconds of real silence, or 9 if you have said anything since the round ended, so an argument about it is not cut off. Saying "deal the cards" or "next round" (either of you) deals them at once. Mid-round, a line that argues rather than asks ("how is that true?", "you said...") is not a turn: the cohost argues back and no question is used up. The pace slider scales all of these.
- "Silence" is measured from the microphone level in the engine, so the producer does not move while you are making any sound, even before your words have been transcribed.
- The cohost does not make up its own questions. Its model is looking at your card, and whatever it is looking at leaks into the questions it invents (with Wii Sports in front of it, it asked whether it used motion controls). So a second, small model that never sees either card plays the guesser. While you are thinking about the cohost's question, it works out the next question, or a guess, for each answer you might give (`engine/src/game/think.ts`, about 0.8 s on `gemini-3.1-flash-lite` with `GOOGLE_API_KEY`; slower through fal without it). On its turn the cohost collects it with the `my_next_question` move and says it in its own voice. This adds a little under a second before the cohost speaks.
- Each deck has a list of wide `openers`, used for the cohost's first question of a round and whenever the picker has nothing ready.
- The cohost plays this game through a "player layer" (`engine/src/game/player.ts`): react to what was just said before making a move, short turns, visibly wanting to win, never explaining the game. Its example lines for this game are in the persona file under `gameExamples`.

**The draft and the mystery draft** (after The Last Picks' "Muted $20 Draft"): the auction with two deck settings, in `engine/src/game/blind-auction.ts`.

- `"style": "draft"` makes the slots a hard limit ($20, four slots, eight items). A full board is done and the other player gets what is left for nothing. A player who is out of money with slots still open takes what the other one decides: each remaining item, the one with money says "I'm keeping that" or "you can have it" (or uses **Keep it** / **Give it**), and the cohost does the same with its `keep_it` and `give_it` moves.
- `"secret": true` keeps the goal from both players. The studio lists the deck as "Mystery draft" and the board shows no goal; the cohost's rules tell it to guess the category out loud and bid on its guess. The goal is in the session log from the first frame (`category`), because the viewer is meant to see it the whole time. At the end the reader says "The category was: ..." and the cohost reacts to what that makes of its lineup.
- On camera the players also wear headphones and lip-read the items. That part is not copied: the cohost has nothing to mishear.

**Blind ranking:** five things are read out one at a time, and each of you locks every one into a rank on your own board before the next is known (`engine/src/game/blind-ranking.ts`). Say the rank ("number three", "dead last") or press it; **Undo my rank** takes back a misheard one. You take turns committing first. Nobody wins on points: the two boards are the ending.

**Guessing Scale Battle and Guess the Number:** each of you has a secret and is after the other's (`engine/src/game/secret-duel.ts`). The board shows you your own secret, because you have to answer for it, and never the cohost's; the cohost's model is told its own and never yours.

- Scale battle: name a thing, and the other rates it 0 to 100 for how close it is to their secret. The cohost's ratings and your ratings of its guesses are listed on the board. Saying the cohost's secret wins the round.
- Guess the Number: the secret is a number (an age, a salary). Ask what life is like at that number, then close in. Only an exact guess wins ("Are you forty-two?"); a range question ("Are you over fifty?") does not.
- When the cohost lands on your secret, the win waits for you to answer it, as in Who Am I. **I got theirs** and **Gremlin got mine** settle a guess the producer missed.

**Making a new game.** Under the game picker, choose a format, type a theme ("basketball", "doomsday bunker") and press **Make the game**. A language model writes the deck (`engine/src/game/deck-writer.ts`, through `OPENROUTER_API_KEY` or `FAL_KEY`), it is checked and saved to `games/decks/`, and the picker selects it. Only the deck's settings come back to the studio, so you play it without knowing the items. For a mystery draft the theme is optional and the writer picks the exact category itself.

Decks live in `games/decks/<id>.json`. The game rules are plain code in `engine/src/game/`; adding a format means adding one file there that implements the `Game` interface.

To play a whole game without a microphone (needs `pnpm dev` running; makes real, billed calls):

```bash
pnpm --filter @yapped/engine format-test rank-fast-food
```

`format-test` takes any draft, mystery draft, blind ranking, scale battle or Guess the Number deck and prints what was said and what the board did. Its scripted creator plays at random, so it shows how the cohost plays, not whether the game is fun.

```bash
pnpm --filter @yapped/engine game-test marvel-team
```

```bash
pnpm --filter @yapped/engine who-test who-marvel
```

## Making a Short

```bash
pnpm shorts latest --creator Joel
```

That reads the most recent session (or give it a session folder instead of `latest`), picks up to three moments (`--count`), prints each one as the viewer will hear it, and renders it to `projects/<session>/edits/<id>/speaker.mp4`. Add `--no-render` to only see what it would cut.

How the moments are picked (`engine/src/render/moments.ts`):

1. **A first reader** is given the whole session as numbered sentences, with the game's events between them, and proposes cuts, best first. It is told what travels (an argument with a side to take, a payoff that was set up, the cohost being a character, a line people would quote) and how to cut one: open on the line that sets it up, reach back for the earlier answer an argument is about, skip freely, end on the strongest line.
2. **Rules repair each cut.** A question keeps its answer and an answer its question; a reply keeps the line it replies to, so neither side of an argument is thinned out; "um" on its own goes; it cannot open on the tail of an earlier exchange or end on someone asking for the next round.
3. **A second reader** sees only the cut, the way a stranger meets it, and marks it for hook, payoff, clarity and conflict. It may end the cut earlier, add a setup from earlier in the session, or drop a whole dull exchange, and nothing else. Its marks are printed but not ranked on: marking the same cut twice gives different numbers.

Teach it your taste. After watching a cut:

```bash
pnpm shorts rate projects/<session> <edit id> good "the argument is the whole thing"
pnpm shorts rate projects/<session> <edit id> bad "opens too slow, nothing happens until the guess"
```

Each verdict is kept in `editing/taste.jsonl` with the cut's script, and the last ten are shown to the first reader as outranking its rules.

To choose the stretches yourself:

```bash
pnpm --filter @yapped/engine make-edit projects/<session> <edit id> --beats 14.4-19.2,66-70.8,84.55-148.68 --hook "GUESS YOUR MARVEL CHARACTER|Human vs AI" --creator Joel
```

`--beats` are the stretches of the session to use, in seconds. Either way, from those the builder (`engine/src/render/autoedit.ts`) makes the edit, and the renderer (`engine/src/render/speaker.ts`) composes it at 1080x1920:

- **Cuts.** Every silence longer than 0.35 seconds comes out, with a little air left around each line.
- **Shots.** Whoever is talking has the whole frame: the creator's camera, or the cohost's avatar. The other one sits in the bottom-left corner. The off-camera reader is a third, `PRODUCER` speaker: its cue holds on or anticipates a player's reaction instead of cutting to the cohost avatar. A long line from the cohost gets a short look at the creator's face, and a long line from the creator punches in part of the way through.
- **Captions.** Two to four words at a time, with the active word highlighted from its measured timing and the speaker's name in their colour. The words and their timings come from transcribing each voice track once through fal (about three cents a minute; kept in `events/words.json`). The cohost's own lines use the session's record of what it said, which is exact; timed reader events relabel the shared voice track as `PRODUCER` where appropriate.
- **Cards.** What is on each player's card is shown over whoever has the frame, read from the game's events.
- **Persistent boards.** Auction cash, live bid, ownership and receipts; both blind-ranking rails; and duel secrets, tries and score survive every camera cut. A sale updates the item and cash together. The final frame keeps both sides visible with a specific viewer decision prompt.
- **Ticks, crosses and sounds.** When a turn opens with a yes or a no to a question the viewer heard, a tick or cross pops up with a ding or a buzzer. Bids, ranking locks, auction sales, no-winner reveals and round wins each have their own semantic event and sound. The sounds are synthesised, so there are no audio files in the repo.
- **The avatar.** Pose art lives in `personas/<persona>-avatar/` as `<pose>-closed.png` and `<pose>-open.png`. A small model reads the selected persona's real drive, style and emotions before choosing a pose for every turn; the mouth opens and closes with the cohost's voice.

The edit is written to `projects/<session>/edits/<id>.json`. Change it by hand (cuts, shots, poses, captions) and render it again with `render-edit <session> <edit.json>`.

These choices follow a study of seventeen game Shorts with 5 to 52 million views (Makeshift Project, Full Squad, Barely Friends, Banter TV): no thinking time left in, a new shot every one and a half to two seconds, the game on screen from the first frame and the first question inside two and a half seconds, a hard cut on the last word, and length set by the game rather than by sixty seconds.

## Recording from an iPhone

The phone runs the studio as a web app; this machine keeps the engine, the recordings and the editing. The phone reaches the engine over Tailscale, which gives this machine a real `https://` address that only your own devices can open. (An iPhone will not give a web page the camera or the mic over plain `http://`.)

One-time setup:

1. Install Tailscale on this machine and on the iPhone, signed in to the same account.
2. In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS certificates.
3. On this machine, forward the engine's port and note the address it prints:
   ```bash
   tailscale serve --bg http://127.0.0.1:4747
   ```
   ```bash
   tailscale serve status
   ```
4. Put that name in `.env`, without the `https://`:
   ```
   YAPPED_PHONE_HOST=my-pc.tail1234.ts.net
   ```

Each time:

```bash
pnpm phone
```

That builds the studio and starts the engine (stop `pnpm dev` first: they use the same port). The engine prints a line starting `phone:` with the address and a pairing code. On the iPhone, open the address in Safari, type the code once, then Share, Add to Home Screen. After that it opens like an app and stays paired.

How the engine stays locked (`engine/src/guard.ts`): it still listens on 127.0.0.1 only. A request that came through Tailscale is recognised by the headers Tailscale adds, and gets nothing, not even the engine's token, until that device has been paired. Pairing codes work once; paired devices are remembered in `projects/_devices.json` as hashes. Delete that file to unpair everything.

On a phone the live session is a camera screen (`studio/src/Phone.tsx`): the viewfinder fills the screen, the game sits over the top (the cohost's card, a blank for yours, the score), the cohost and its last line sit over the bottom with the game's buttons, and one round button starts and stops. The game, the cohost, the voice model, the pace and whether to record are in a sheet behind the gear. The sheet also has a way back to the full studio.

What is different on the phone:

- Safari cannot read the mic the way Chrome does, so the studio taps it through an audio worklet there (`studio/src/mic.ts`). That path cannot see audio the phone dropped, so the sync check has less to go on.
- The camera is recorded as H.264 MP4, front camera by default, and the screen is kept awake for the session.
- One camera-and-mic stream is opened for the viewfinder and used for everything: the recording and what the cohost hears. So the recorded mic has echo cancellation on, where the desktop records it raw.
- Use headphones: with the mic open, an iPhone plays sound quietly through the earpiece, and the cohost's voice would otherwise be picked up again.
- Tailscale must be connected on the phone. Away from home the session travels over the internet, so a weak connection will show.

## Moving to another machine

The repo runs the same on Windows and macOS. On a Mac:

```bash
brew install node pnpm ffmpeg
git clone <where you put the repo> yapped && cd yapped
pnpm install
cp .env.example .env   # then fill in the same keys as on the other machine
pnpm dev
```

- The keys in `.env` are never in git: copy them across by hand.
- Recorded sessions live in `projects/`, which is not in git either. Copy a session folder across if you want to cut Shorts from it on the other machine.
- Chrome will ask for the camera and the microphone the first time; macOS asks once more in System Settings, under Privacy and Security.
- Rendering needs an FFmpeg built with libass (Homebrew's is) and the Arial Black font, which macOS ships with.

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
