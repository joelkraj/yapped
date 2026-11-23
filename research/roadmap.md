# Roadmap: one person, one app, a whole content brand

Written 2026-11-16. The goal is for the creator to do one thing by hand: record. The app does everything before and after a session, across many channels, and later long-form videos and livestreams.

## Where this is going (stated 2026-11-16)

The Shorts game challenges are the first proof, not the destination. The end goal is a daily livestream of two to five hours with the AI cohost: reacting to videos and things on the internet, hanging out, and talking to chat together. The streams and what is cut from them feed a content brand run by one person from this app, which funnels into Yapped as a product for other creators, and perhaps into LimeFire through streaming-related challenge videos.

What that changes about priorities:

- **Cost per hour of live voice is the main cost.** See `research/costs.md`: about $2 to $4.50 an hour now, $120 to $680 a month at stream length, nearly all of it the live voice.
- **Long sessions.** The engine caps a live session at 30 minutes. A stream needs the conversation's history trimmed or summarised as it goes, for cost and for speed.
- **New inputs:** chat messages, and what is on screen (a video being reacted to).
- **Stream output:** the studio's picture and sound going to YouTube, Twitch or TikTok.
- **Clipping a long recording** is the same pick, review and render loop built for Shorts, on hours of material instead of minutes.

## The live conversation has to feel real (stated 2026-11-17)

Two real sessions on 2026-11-17 felt wrong: stray lines, a skipped bid, replies in other languages, the cohost cut off by small sounds. What caused each, what was changed and how to check it is in `research/live-conversation.md`. Any change to the live path is checked by replaying a real recording of the creator into a new game (`pnpm replay-test <sessionId>` in `engine/`).

## The loop

```
research → plan → [ RECORD ] → edit → pick → post → measure
    ↑                                                  │
    └──────────────── what worked ─────────────────────┘
```

The creator opens the app and sees **Today**: what to record, for which channel, with the decks ready. They record. Everything after that happens on its own, and the results feed back into what Today asks for next.

## Where each step stands

| Step | Today | Missing |
|---|---|---|
| Research | Done by hand in chat, with YouTube and vidIQ tools | A daily job that finds what is working in each channel's niche and turns it into ideas for formats and decks |
| Plan (pre-production) | Deck writer, automatic pictures | A list of what to record, per channel, built from research and from which formats did well |
| Record | Phone studio, live Gremlin, games | Nothing (this step is the creator's) |
| Edit | `pnpm shorts` picks and renders the Shorts | **It doesn't run by itself when a session ends** |
| Pick | The picker with signals, taste file, Skip and Post verdicts | Rank each session's cuts and keep a daily queue; measure the picker against what gets posted (recall@3) |
| Post | Post/Skip in the phone feed through Upload-Post, with posting times | Several channels; posting without a tap once the picker earns it |
| Measure | Nothing | Views and retention per post, back into taste and into planning |
| Channels | One persona, one Upload-Post profile | A channel = its own persona, formats, accounts, posting times and goals |
| Long form | Session previews | Full episodes: chapters, intro and outro, thumbnails, YouTube upload |
| Live | Live cohost in the studio | Streaming out to YouTube, Twitch and TikTok with Gremlin, and clipping the stream afterwards |

## Phases

1. **Close the loop for one channel.**
   - When a session ends, it gets edited, rendered and ranked on its own.
   - A **Today** screen shows two things: what to record, and the ranked Shorts waiting for a tap.
   - After posting, views come back from each platform.
   - When it's done: record, tap Post a few times, and nothing else.
2. **Channels.**
   - Each channel has its own persona, formats, accounts, posting times and goals.
   - Today covers all of them.
   - Each channel's videos must be its own. Posting the same videos across channels gets marked as spam or "reused content", and can lose the right to earn money.
3. **Autopilot.**
   - Research runs on a schedule.
   - What to record is planned from research plus results.
   - A channel can post its top-ranked Shorts without a tap, but only once the picker's choices match the creator's (recall@3) well enough. It can be switched off per channel.
4. **Long form.** Each session also becomes a full episode with chapters and a thumbnail, posted to YouTube.
5. **Live.**
   - Stream from the studio with the cohost on screen.
   - The stream is recorded like a session, so the same edit and post loop clips it.

## Two products from one codebase

The same app runs the creator's own channels and is the base of a product for other creators.

- **Ships to customers (the core):** record with an AI cohost, games, automatic Shorts, tap to post.
- **Stays the creator's (the operator layer):** scheduled research, planning what to record, autopilot, running many channels.

Three build rules keep the core ready to package:

1. **Everything belongs to a channel**: persona, accounts, posting times, taste, sessions, posts. (`engine/src/channels.ts`; one channel, "main", comes from `.env` when there are no channel files.)
2. **Every paid call is metered per session.** Language-model spend is counted per edit now (`spend` in each session's `produce.json`). Voice, transcription and live-session costs are not counted yet.
3. **The engine API is the product.** Nothing works only from a terminal: `/api/today`, `/api/channels`, `/api/sessions/<id>/produce`, `/api/posts`.

Before any launch: a persona maker, so each customer has their own cohost, and web pictures of copyrighted characters switched off for customers. No customer-only work (accounts, billing, installers) starts until one of the creator's own channels is growing. Local-first (the engine on the customer's computer) is the default until there is a reason to pay for cloud rendering.

## Phase 1 progress (2026-11-16)

- Done: sessions are cut, rendered and ranked by themselves when a live session is saved (`engine/src/produce.ts`); Today screen on the phone; ranked review queue; Post and Skip through Upload-Post; channels; model spend per edit.
- Done since: views, likes, comments and shares come back for each post (every 3 hours for 3 days, then daily for a month), and Today shows the week's views and how often the creator posted the picker's first picks.
- Left: a first real post once the Upload-Post key is in, which also confirms how Upload-Post reports links and numbers; using views, not just Post and Skip, to teach the picker and to choose what to record.

## Phase 2 progress (2026-11-16)

- Done: channels can be added and edited from the phone (name, cohost, the games it plays, Upload-Post profile, where and when it posts); "main" always exists and owns older sessions; Today shows every channel; picking something to record under a channel switches to that channel and its cohost; each channel has its own review queue, posting times and taste.
- Done since: a cohost maker (`engine/src/cohost/maker.ts`). From a description it writes the personality, picks voices, paints one picture to approve, then paints seven moods (mouth shut, mouth open, blink) and a room with the chalkboard in the usual place. Art is painted by GPT Image 2.5 Sunburst through fal, or Gemini. First real one: Squawkbeard.
- Left: a first real session and post on a second channel; hearing a made cohost's voice before choosing it.

## Phase 4 progress (2026-11-16)

- Done: every session also becomes a full-length 16:9 episode (`engine/src/episode.ts`): the whole game with the dead air trimmed from each end, the cohost in a window in its room, both voices, captions, the score, a written title and description, chapters by round, and a thumbnail. It is made after the Shorts, shows in the review feed, and posts to YouTube only, with a "Private first" option.
- Left: a first real episode post; the game's cards and pictures on screen; cutting long silences inside the game.

## Phase 3 progress (2026-11-16)

- Done: autopilot, per channel and off by default (`engine/src/autopilot.ts`). When a channel has it on, each session's Shorts that cleared the reviewer's bar go to the next free posting times, best first, up to a limit a day. Doubted Shorts and full episodes wait for a tap. Autopilot's posts do not count as the creator's taste.
- Done since: a notification on the creator's phone when a session has been cut (web push, no session data sent); near-copies of a Short hidden from the review queue; the phone's copy of the app rebuilt on every change.
- Done since: a schedule in Today (what is waiting to go out, with Cancel), each posting time rated by how busy the audience is then (from what the platforms report through Upload-Post), a one-tap switch to the busiest times, and views per post by time of day.
- Left: a real notification on a real iPhone; research on a schedule; choosing what to record from results; a real autopilot run (it has never posted anything).

## Found by recording a real test session (2026-11-16)

- A session with a game played for the first time lost its recording: the engine began listening for the studio only after preparing the game (seconds, for a new deck), so the studio's "this is being recorded" message was dropped, and the cohost's voice and the game's events were never saved. Three earlier sessions show it. Fixed in `engine/src/live/socket.ts`: early messages are kept and handled once the session is ready.
- Proved end to end with a 100-second test session through the built studio: recording saved, the edit started by itself, a full episode was made, and autopilot posted nothing because it was a test.
- Sessions recorded by automated tests are marked. They are not cut by themselves, never posted by autopilot, and not offered for review.

## The reviewer (2026-11-16)

- The second reader was failing cuts for "no context" without knowing every Short opens with a title naming the game and the stake, and it marked a cut as it found it rather than as it left it. Both fixed. On the two real sessions: hook and clarity marks rose, endings land on stronger lines, and one more cut clears the bar. Two sessions is too few to call proven.
- What it still says most: the middle sags and lines repeat. That is the picker keeping too much, and partly the sessions themselves.
- `docs/engine-api.md` lists every call an agent can make.

## Planning what to record (2026-11-16)

- Done: restocking (`engine/src/plan.ts`). On request, a model picks themes for new games for a channel, each a different kind of game, steering by which of the channel's games drew views once there are any, and the deck writer makes them playable with pictures. Today offers them first, each with why it was picked. First run made Pixar movies (ranking), 90s cartoon characters (who am I) and gas station snacks (scale battle).
- Done since: `research/themes.md`, read from four reference channels' Shorts pages (titles and views), and the planner now reads it: evidence from this channel first, then the research, then judgement. It can ask for a mystery draft, the format the research shows is strongest.
- Left: refreshing the research on a schedule (it is one snapshot, done by hand); restocking by itself when a channel runs low.
- Done since: a weekly scheduled task ("Yapped: weekly theme research", Mondays about 06:00) refreshes `research/themes.md`; captions and YouTube titles now use the title shape the research found (a provocative question about one thing in the clip), and read the file's Titles section each time, so a refresh carries through.

## Transcription on this computer (2026-11-16)

- Word timings now come from faster-whisper on this computer when it is installed (`engine/scripts/whisper-words.py`), and from the paid service when it is not or when the local one fails. Nothing is uploaded for it.
- Measured on a real 214-second session: 45 seconds for both tracks on the processor; word starts a median of 0.05 s from the paid service's, 90% within 0.2 s; the same 15 cuts and the same length when a Short was rebuilt on it.
- What is lost: laughs as sounds (the "ha ha" word rule still catches them), and the medium model drops a few words the paid service kept ("All right, humans are so much better" came out as "right humans are better").
- The graphics card is used now (NVIDIA's cuBLAS and cuDNN libraries installed with pip; the script finds them). A 214-second session, both tracks: 11 seconds with medium, 8 with large-v3-turbo.
- Checked against the sound itself: on the cohost's track none of the paid service's 143 words start in silence, but 15 did with medium and 39 with large-v3-turbo. Word starts are now snapped to where the sound begins (`snapToSound`), which brings those to 7 and 8.
- The larger model is not the default. It keeps a few more words, but inside running speech its word times are a median of 0.10 s from the paid service's, against 0.04 s for medium, and cuts and captions go by the times. `YAPPED_WHISPER_MODEL=large-v3-turbo` uses it anyway. It writes no punctuation unless given a hint in every window, which the script does.
- Still true: the paid service's timings are the most exact of the three. `YAPPED_STT=fal` goes back to it.

## Measuring the live voice (2026-11-16)

- Done: every live session's voice use is counted (`engine/src/live/usage.ts`) and priced, and Today shows the week. First finding: Gemini bills each turn for the instructions (about 5,000 tokens) and the whole conversation so far, audio included, so a long session costs more per turn the longer it runs. A session now carries at most about 16,000 tokens of conversation.
- The recorded-session test (`pnpm --filter @yapped/engine record-test`) passes again: two of its checks were out of date and one read a file still being written.
- Left, and it matters for streams: measure a long real session; shorten the instructions sent every turn; lift the 30-minute cap once the cost per hour is known.

## The cohost's long memory (2026-11-16)

The creator's idea: keep memory outside the voice session, in tables the producer reads, and have the producer put the right memory in front of the cohost. Built in `engine/src/cohost/memory.ts`.

- **The table.** One row per memory, per cohost, on this machine (`projects/_memory/<cohost>.table.jsonl`): something about the creator, something that happened, a running joke, or a position the cohost took. Written by a model when a live session ends (`pnpm remember <session>` does it for an old session). Gremlin has 12 from the two real sessions.
- **Recall is instant.** Shared words, weighted by how rare each is in the table. No model is asked while people are talking.
- **How memories reach the cohost:** the session opens with the positions it has taken lately, a running joke and anything about the game being played; a card or item appearing brings back what it remembers about it; what the creator says brings back a matching memory; being asked outright ("do you remember...") always does. In a session past eight minutes it is also told the story so far every five.
- **The limit, found by testing:** the voice service only reports what the creator said once they have finished, the same moment the cohost starts to answer. So a memory matched to their words lands one reply late. Asked what grade Joel got in school, Gremlin first dodged, then answered right ("You averaged a B, Joel") when asked again. It is told never to invent a memory, so the late case is a dodge, not a wrong answer.
- **A bug found on the way:** on Gemini, a producer note that does not ask for a reply was held until the next one that did, which in open conversation never comes. Memories now go in at once as silent context.
- **The producer's own ears** (`engine/src/live/ears.ts`, `engine/scripts/whisper-live.py`) close that gap on a computer with Whisper: the creator's microphone is transcribed here as they speak, the sentence so far is reported about twice a second (each read takes 100 to 180 ms on the graphics card), and the memory desk matches it at once. In a real session three memories each reached the cohost two to three seconds before it began to answer, and it used them on the first ask ("You told me you averaged a B. That's mediocre at best, not genius."). Without Whisper there are no ears and the late path above applies, which is what a customer's computer will usually have.
- The ears hear more than memory needs. They are the producer knowing what is being said in time to act on it: the same feed can drive anything that has to happen before the cohost answers.
- Left: memory for chat and for things watched, when streams exist; a way for the creator to see and edit the table; a long real session, to see the story-so-far notes work.

## Product direction, as the creator put it (2026-11-17)

- **Everything from a phone.** Open the app, see what to record, do a few sessions, or go live: tap Go Live, queue sessions into the stream, react to videos, talk with chat and the cohost, maybe share the screen to play mobile games.
- **The SaaS has two tiers.** The main one is Shorts only, from short sessions. A larger paid tier adds long-form and live streaming, paid for with credits that top up automatically.

**Narrowed the same day:** the SaaS is Shorts and challenge games only. Long-form and live streaming for customers wait until API and compute prices fall far enough. The live tier above is a later idea, not a plan. (The creator's own channels are not limited by this.)

What this changes in the plan:

- **Customers cannot be asked to run an engine on a PC.** "Local first" stays right for the creator's own setup, but a phone-only product needs the engine (cutting, rendering, posting, keys) hosted, with every paid call metered per customer. Metering voice and transcription, not only the picker, comes before any pricing.
- **A web app on an iPhone cannot share its screen or send a stream to YouTube or TikTok by itself.** Going live from a phone needs either a relay service the phone sends video to, which passes it on to the platforms, or a native iOS app. Screen sharing a game needs a native app. This decides web app versus native app, and it is the largest open question.
- **Short sessions keep the Shorts tier cheap**: a session's cost follows its length (live voice and transcription by the minute), so a cap on session length is also a cap on cost.
- **Order:** prove Shorts on the creator's own channels first, then host the engine for the Shorts tier. Live and a native app are off the list for now, so the web app is enough.

## Friends first: the first offer (stated 2026-11-23)

This replaces the 2026-11-20 plan for playing against a friend, and changes what the product leads with. For customers the cohost is no longer the way in. It is an extra.

**What comes before it (stated the same day):** the best possible viral videos with the creator's own AI cohost. Blowing up on social has been the main goal all along, and those videos are the marketing for everything below. So the work now is still Gremlin, the games and the edit, judged by views. Nothing in this section starts ahead of that. Most of that work carries over: the edit is the thing customers will pay for, and a better Short with Gremlin is a better Short for two friends.

**The offer**

- **Free:** make a room on your phone, invite a friend with a link, play a challenge. The guest needs no account. Playing costs nothing, for anyone.
- **Paid:** the edited video of the game, well cut, with the players in a virtual 3D studio. This is where the money is.
- **Paid extras:** an AI producer, and AI cohosts (Gremlin or another) as a recording partner.
- **Later, the same rooms as a general cohost app:** invite friends to go live, chatting desktop-style or doing challenges, with the same paid extras.

The user's path: make a room, invite a friend, play, have fun, get an edited video.

**Where it runs.** A web app that installs to the home screen for now. iOS and Android releases as soon as possible.

**What this changes**

- **The earlier order stands.** "Prove Shorts on the creator's own channels first" and "no customer-only work until one of the creator's own channels is growing" still hold. What changes is what gets built once they are met: this, instead of a cohost-first product.
- **A free game must cost almost nothing to run.** So nothing paid may sit in the free path: no live voice model, no transcription, no model judging a move. Moves are taps on the board, the rules are the plain code they already are, and the reader's lines are recorded once per deck and reused. What is left is carrying sound and picture between two phones.
- **The game has to work with no AI in the room.** Today the cohost is a player in every game and the producer leans on speech. Seats (below) and tapped moves come first.
- **Nothing is uploaded or cut until someone wants the video.** Each phone records its own camera and microphone. The edit, which is where the paid calls are, runs on a purchase, or on a short free preview if that is what sells it.
- **Live for customers comes back**, having been put off on 2026-11-17 for cost. Friends talking live needs no AI, so it is cheap; the AI in it is the paid part.

**How it works**

- **A room with a link.** Each player is on their own phone: their microphone, camera and private screen. That settles who did what, keeps secrets secret, and gives the edit a clean track per player.
- **Seats.** A game is played by seats, each filled by a person or a cohost, instead of by "the creator" and "the cohost" (`engine/src/game/game.ts`). The rules do not change.
- **Live sound and picture between players** over WebRTC (`PLAN.md` names LiveKit).
- **A hosted engine**, with every paid call counted per room and per customer.
- **The edit:** both players in the virtual studio with the board. Each player gets their own cut, because the same video on two channels is marked as reused content.
- **The AI producer** (paid) reads, referees, hears moves said out loud and heckles. **An AI cohost** (paid) takes a seat.

**Order** (after the creator's own videos are working)

1. Seats and tapped moves in one game, playable by two people with no AI. Secret Duel is the smallest.
2. A hosted room with a guest link, and sound and picture between two phones.
3. The edit of a two-person game, and the video on both phones.
4. The virtual studio look.
5. Accounts for hosts, and paying for a video.
6. The store releases.
7. The paid producer and cohosts in a room.
8. Going live from a room.

**Not known yet**

- **What one edited video costs to make** (transcription, the picker, the render). The price has to clear it. Model spend per edit is counted now; transcription and rendering are not.
- **The virtual 3D studio.** How two phone cameras become two people sitting in a set: cut out of their backgrounds and placed in a rendered room, or something simpler. The biggest question about the look.
- **How a video is sold:** one at a time, in packs, or by subscription; and whether a free preview or a watermarked copy comes first.
- **The stores' cut.** A video bought inside an iOS or Android app goes through the store's own payment, which takes 15 to 30 percent.
- **How the store apps are built:** the web app in a wrapper, or native. A wrapper is the fast way in; going live or sharing a screen from a phone needs native parts.
- **Two players in one room.** Two phones, the cohost's voice from one only. Untested.
- **Whether a game is still fun with tapped moves and no producer's voice**, and so how much of the reader stays free.

## Long sessions (2026-11-17)

- Measured a real 22-minute session: $3.13 an hour and rising with length, two drops survived, memory and the story so far working. Details in `research/costs.md`.
- A live session can now reconnect for hours (the limit was four reconnections in total), waiting longer between tries.
- The creator can read, remove and add the cohost's memories on the phone (Today, "What Gremlin remembers").
- Left: the 30-minute cap on a session (`YAPPED_MAX_SESSION_MINUTES`) is still the default; an hour-long real session to see the cap on carried conversation work; what the viewer hears when the service drops (a line from the reader, say, instead of silence).

## Rules that stay

- Recording is the creator's.
- Nothing posts without the creator's say-so, unless they have switched autopilot on for that channel themselves.
- Keys stay in `.env`. Posting goes through Upload-Post, whose apps have already passed each platform's review.
- An agent (Claude or Codex) can drive any step through the engine's own API, but follows the same rules as the app.
