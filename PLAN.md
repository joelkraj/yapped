# Yapped AI — Design Doc and Build Plan

Status: the direction was agreed on 2026-11-13. Milestones 0 to 3 are partly built; section 12 says where each one stands, and the README says how to run what exists.

## 1. What Yapped is

An AI cohost and producer that makes content with a creator, then edits the session into finished videos.

Priorities, in order:

1. **The cohost's personality.** Banter, jokes, teasing, debate, emotional reactions, pushback, interruption. If this isn't watchable, nothing else matters.
2. **The producer.** Finds ideas, researches, prepares sessions, keeps game state accurate, feeds the cohost facts.
3. **Auto-editing.** A session must end as Shorts ready to review and export, not raw footage.

### Where this is heading: a three-way live set

The first releases are set, short games. They are built as the first step toward an interactive show with three parties:

- **The producer conducts.** It runs the game live: reveals items, takes bids, makes rulings, keeps the pace. Later it also handles setup, research and prep, and produces the whole livestream, podcast or video: pulling up a clip or article to react to, putting graphics on screen, moving the show from segment to segment.
- **The creator and the cohost play.** They react, argue and act inside what the producer puts in front of them.
- **The creator can take the controls at any moment.** Every move the producer makes (advance, close bidding, correct a bid, later "pull that up") is also a control the creator can use by hand or by voice. The producer runs the set; the creator owns it.

So even the first game is built with the producer as a separate party that drives the session, not as rules hidden inside the cohost.

## 2. Roadmap

| Stage | Scope |
|---|---|
| **1. First usable release** | Personal app on Windows and Mac. Configurable cohost, reusable game formats, local recording, auto-edited Shorts (vertical and 1:1). |
| **2. Long-form** | Same cohost for commentary and discussion videos. Producer does channel-aware research. Landscape output. |
| **3. Live** | Livestream output, producer support while live, automatic long-form editing. |
| **4. SaaS** | iOS and Android, cloud processing, accounts, billing, installer. |

Everything in stage 1 is designed so stages 2–4 add to it without a rewrite.

## 3. Architecture

Two parts with one seam between them. The seam is the same one that later separates the user's device from the cloud.

| Part | Runs where (stage 1) | Responsibilities |
|---|---|---|
| **Studio UI** — React + TypeScript web app | Chrome on Windows and Mac | Camera and mic capture, live scene (creator cam, avatar, game board), session controls, Shorts review screen |
| **Engine** — Node + TypeScript process | The creator's machine, on localhost | Holds API keys, runs cohost / producer / game logic, writes recordings to disk, renders with FFmpeg |
| **AI services** | Cloud APIs | Speech-to-text, the cohost's language model, voice, web research |

Rules that keep this portable:

- The UI talks to the engine only over HTTP and WebSocket. No shared memory, no direct file access from the UI.
- The media transport sits behind an interface. Stage 1 uses a direct local connection; LiveKit (or similar) slots in for cloud and guests.
- No desktop shell in stage 1. Tauri is the first candidate for a later installer, Electron the fallback if Tauri's capture fails testing.
- Chrome only on both machines in stage 1. Safari and phones are tested in stage 4.

### Later, in the cloud

The engine moves to a server unchanged. Phones run only the Studio UI. Because a project is a folder of tracks plus one timeline file (section 7), the same project renders locally or in the cloud.

## 4. The cohost

### Persona is configuration

A persona is a file, not code: character bible, voice, avatar art, model, and pipeline choice. Several personas can exist; none is hard-wired.

The character bible contains:

- **Core drive** — for the first persona: wants to win and be right, and holds grudges.
- **Fixed takes with a conviction level (1–10).** The cohost commits to a position before arguing and only concedes when the argument beats that level, and then grudgingly.
- **Comedy moves** — escalation, callbacks, mock outrage, roasting the take, absurd comparisons.
- **Banned phrases** — "great question," "both are valid," "it depends."
- **Limits** — roast the take, never the person; brand-safe.
- **Reply shape** — mostly 1–2 punchy sentences, occasional rant.
- **Emotion tag on every line** (smug, outraged, hyped, betrayed…) that drives the avatar and voice delivery.

First persona direction: chaotic, funny, argumentative, firm in its stance. Name, voice and look are still open (section 11).

### Swappable pipeline

The cohost sits behind one interface with two possible routes:

- **Realtime speech-to-speech (the main route).** One model hears the mic and speaks back. Built with Grok Voice (xAI) reached through fal, on the creator's existing fal key. Measured on 2026-11-13: the cohost starts answering about 0.5 s after the creator stops, hears lines correctly, and can call tools (used for exact bids). The price is unconfirmed: a third party reports about $0.05 per minute through fal; xAI lists $0.08 per minute.
- **Chained (the alternative).** Speech-to-text → language model → voice. Slower (roughly 1–1.5 s) but any language model and any ElevenLabs voice, including a custom designed one. Only the text half exists so far (the personality lab).

The trade-off of the main route: the personality comes from Grok's model rather than whichever model wins the lab, and the voice is one of xAI's presets. If either becomes the limit, the chained route is the way out, and the persona file drives both.

Sessions show the measured response delay; cost logging is still to do.

### Turn-taking (the Director)

A small decision layer that chooses when the cohost speaks, stays quiet, backchannels ("oh no", "mm"), or interrupts. It also handles the creator interrupting the cohost mid-line. Headphones are recommended in stage 1 so the mic track stays clean.

Built so far: the realtime model decides when the creator's turn has ended. Talking over the cohost cuts it off within about a tenth of a second, because the studio watches the mic level itself rather than waiting for the voice service. The cohost is then told which part of its reply was actually heard, since the service cannot trim its own memory. Still to do: the cohost choosing to interrupt, and backchannels.

### Memory

The cohost keeps a per-persona memory of past sessions (your picks, its grudges, running jokes). Stage 1 stores a short summary per session; later stages make it searchable.

### Personality lab

A screen for tuning: fixed test scenarios, side-by-side persona or pipeline variants, and a simple score (did it make you laugh, did it push back). Blind comparison between models, so the choice of model is not taken on anyone's word.

## 5. The producer

Second only to the cohost. Stage 1 is focused; the interface is built to expand.

The producer is a third party on the set, not a helper inside the cohost. During a game it **conducts**: it holds the sealed deck, reveals each item, confirms bids, closes bidding, calls dead air, and moves on. It is deterministic code where rules and arithmetic are involved, so the game state is always right. The creator and the cohost both hear from it the same way and neither sees ahead. In the first cut the producer speaks through on-screen cards; its own voice comes later.

| When | Stage 1 | Later |
|---|---|---|
| **Before a session** | Researches the topic with source links and dates; builds the game's deck (items, facts, images) | Channel-aware long-form research; trend scouting from YouTube data |
| **During a session** | Conducts the game: reveals, rulings, pacing, game state. The creator can override any of it by hand. Answers the cohost's lookups ("producer, check that") | Runs the whole show: pulls up a video or article to react to, puts graphics on screen, moves between segments, with its own voice |
| **Between sessions** | Keeps an ideas list of formats and topics | Scores ideas against what performed on the channel |

"Viral potential" is always presented as an informed guess with its evidence, never a promise.

## 6. Game framework

A format is a definition, not custom code per game:

- phases and turn order
- hidden information (who can see what, and when)
- legal moves and validation
- scoring or outcome
- the on-screen board component
- which events are clip-worthy
- optional **twists** — bolt-on rules such as "jail," "muted," "silent," "mystery"

The engine is plain deterministic code. The language model never does arithmetic or enforces rules.

**Fairness by design:** the producer holds the sealed deck. The cohost's model receives only what has been revealed, plus its own private state. It cannot know what comes next.

### Stage 1 formats

**Blind Auction Lineup**
- Built to match the format as played on camera: $20 each, 8 items read out one at a time by a third voice that says nothing else.
- Open bidding by voice, no turns. Minimum raise $1. "Take it" gives the item up; a bid unanswered for about 3 s wins. No spending limit and no slot limit.
- When a player is out of money, or the items run out, the rest are handed out. Target: a 10-second item, a 90-second game.
- Each recognised bid shows on screen immediately, with a key or tap to correct a mis-heard number.
- The cohost knows the theme, its remaining money and how many items remain — the same as the creator.
- Viewers pick the winner in the comments. The AI does not judge its own lineup.

**Blind Ranking**
- Items revealed one at a time; each goes straight into a slot and cannot move.
- Creator and cohost each fill their own board from the same reveals, then compare.
- First topics: Marvel power scale; streaming apps (Stremio, Nuvio, LimeFire, DebridStream, IPTVX).
- LimeFire is the creator's own product: disclose on screen and let the cohost rank it honestly. Keep talk on features and experience.

**Defend Your Take**
- One side states a claim, the other attacks it. No board. Included to prove the framework isn't shaped around one game.

Terminology: always "lineup," never "roster."

## 7. Recording and the project format

Each source is recorded separately at full quality; the finished video is composed afterwards.

```
project/
  timeline.json        one clock; every event references it
  tracks/
    creator-cam.mp4
    creator-mic.wav
    cohost-voice.wav   saved by the engine, never re-recorded from speakers
  events/
    transcript.json    words with timestamps, both speakers
    game.json          reveals, bids, picks, results
    cohost.json        emotion tags, poses, mouth shapes
  deck/                items, facts, images used in the session
  edits/               edit decisions and rendered Shorts
```

The timeline is the core data model. Live preview, recording, auto-editing and later live output all read from it.

## 8. Auto-editing

1. **Find moments.** Game events mark candidates directly (a bidding war, a blown budget, a painful ranking slot). The transcript adds laughs, interruptions and arguments.
2. **Score and choose.** A scorer ranks candidates; a cheap language model writes a hook and title for each.
3. **Edit decisions.** Each Short is a list of cuts, captions, graphics and sound effects against the timeline — data, not a baked video.
4. **Render locally.** The scene is re-composed from the tracks: creator cam, avatar re-rendered from `cohost.json`, game board, captions. Output: vertical (9:16) and 1:1 from the same edit, with layout defined per shape. Landscape is added in stage 2.
5. **Review.** The creator previews, requests changes (trim, swap moment, fix caption) and exports.

Renderer choice (Remotion vs. a custom FFmpeg pipeline) is decided in milestone 0. Remotion needs a paid licence for companies above a small team size, which matters at stage 4.

## 9. Avatar

One set of designed art serves both live and post:

- A designed character with a few poses keyed to emotion tags, plus a mouth-shape set.
- **Live:** pose swaps and mouth movement driven by the voice audio, in the browser.
- **Post:** re-rendered from the saved timeline, cleaner than the live preview.
- **Later experiment:** AI lip-sync video in post (about $0.70 per minute of speech on fal) for a fully animated character.

## 10. Providers and cost

Every provider sits behind an adapter. Prices below were checked on 2026-11-13 from mostly third-party sources and must be re-checked on the official pages before committing.

| Job | Candidates | Rough price |
|---|---|---|
| Speech-to-text (live) | Deepgram Flux | ~$0.0077/min |
| Cohost model | Claude Sonnet 5.5 / Opus 5.5; others via blind test | $2/$10 and $4/$20 per million tokens in/out |
| Voice | ElevenLabs via fal (fast model ~$0.05, v3 ~$0.10 per 1,000 characters); cheaper voices from $0.004 | ~$0.15–0.50 per 10 min session |
| Cohost, realtime (in use) | Grok Voice (xAI) through fal | Unconfirmed: ~$0.50–0.80 per 10 min |
| Other realtime models | Gemini 3.8 Live; OpenAI gpt-realtime-2.1 | ~$0.20–0.50 and ~$1–2 per 10 min |
| Clip finding | Claude Haiku 5.5 | ~$0.05 per session |
| Character art | fal image models | per image |

Estimated chained-pipeline cost: about $0.40–1.00 per 10-minute session; roughly $15–30/month at 20 sessions of 15 minutes.

fal is the creator's existing account. It covers the realtime cohost (Grok Voice), text-to-speech, language models through its router, and art, so stage 1 currently runs on the one fal key.

## 11. Open decisions

1. **Second account:** not needed so far; everything runs on fal. It comes back only if the chained route or another realtime model is wanted.
2. **Persona details:** name, voice, and the character's look.
3. **Renderer:** Remotion or custom FFmpeg (settled by milestone 0).
4. **Format research:** the blind-ranking data was inconclusive; rerun when vidIQ credits are available.
5. **Repository:** `yapped/` currently sits inside a git repo rooted at the home folder. It should get its own repo before any code is written.

## 12. Build plan (stage 1)

Each milestone ends with something the creator can try.

| # | Milestone | Done when |
|---|---|---|
| **0** | **Foundations and risk tests.** Own git repo, monorepo (`studio/`, `engine/`, `shared/`). Capture test: 10 min of camera + mic in Chrome on Windows and Mac, written to disk by the engine, in sync. Render test: one hand-made timeline rendered to 9:16 and 1:1. | Both tests pass on both machines; renderer chosen. |
| **1** | **Personality lab.** Persona config, chained pipeline (text first, then voice), scenario runner, scoring, blind model comparison. | A persona the creator finds funny and argumentative in at least half the test scenarios. |
| **2** | **Live voice session.** Real-time conversation with interruption both ways, Director turn-taking, delay and cost logging, speech-to-speech pipeline as a second option. **Status:** built on realtime speech-to-speech; the creator confirmed it on a real mic, including cutting the cohost off. The cohost interrupting, and cost logging, are not built. | A five-minute free conversation that feels like a back-and-forth, with measured delay. |
| **3** | **Game framework + Blind Auction Lineup.** Format definitions, sealed deck, spoken-bid capture with correction, on-screen board, producer deck building with sources. **Status:** the framework and Blind Auction Lineup are built with the producer conducting (sealed deck, exact cohost bids through game moves, spoken creator bids, pacing, hand controls). Two full games passed automated tests with correct budgets throughout. Not yet played by voice; decks are hand-written, not producer-built; the board is in the studio but not yet a recorded scene. | A full auction played by voice with correct budgets throughout. |
| **4** | **Recording and avatar.** Separate tracks and event logs to the project folder; designed character with poses and live mouth movement. **Status:** the recording half is built: a live session saves camera, mic, the cohost's voice as heard, and timed events on one timeline, plus a mixed preview to watch back. It passes an automated test with a fake camera and mic; it has not been checked on real devices. No avatar yet. | A recorded session that replays in sync from the project folder. |
| **5** | **Auto-edited Shorts.** Moment finding, edit decisions, local render in 9:16 and 1:1 with captions and game graphics, review and export screen. | A session turns into at least one Short the creator would post. **This is the first usable release.** |
| **6** | **More formats and memory.** Blind Ranking, Defend Your Take, one twist, cross-session memory, producer ideas list. | Three formats playable; the cohost references a past session unprompted. |

Order of risk: milestones 0–2 answer the questions engineering can't fix later (is the capture reliable, is the cohost good). Milestones 3–5 are the path to a postable Short.

## 13. Research notes (2026-11-13)

From roughly 70 YouTube search results; no videos were watched and no channel-relative outlier analysis was possible.

- Auction-draft Shorts have real hits: "$20 Custom Pizza Auction Draft" 3.3M, "Drink Auction" 1.4M, "Makeup brands silent auction" 402K, "Fix The Pool Auction Draft" 364K.
- Topic drives the result: similarly titled drafts on kitchens, movies and burgers sat at 22K–41K; most NBA/NFL blind auction drafts at 1K–32K.
- Twists ("jail," "muted," "silent," "mystery") appear repeatedly in titles.
- Blind ranking: no usable signal from this sample.
- Implication: streaming-app topics are a niche play for LimeFire's audience; Marvel and everyday subjects are the reach plays.
