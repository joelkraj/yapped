# The engine's API

For anything that drives Yapped without the studio: an agent (Claude, Codex), a script, or later another app. Everything the phone can do goes through these calls, so anything the phone can do, an agent can do.

The engine listens on `http://127.0.0.1:4747`. Routes live in `engine/src/server.ts`.

## Getting in

Every call needs the engine's token, which changes each time the engine starts:

```bash
TOKEN=$(curl -s localhost:4747/api/token | python -c 'import sys,json;print(json.load(sys.stdin)["token"])')
curl -s -H "x-yapped-token: $TOKEN" localhost:4747/api/today
```

A call from this computer gets the token for the asking. A call from a phone (through Tailscale) must also carry a paired device's secret; see `engine/src/guard.ts`. Calls that spend money are rate-limited per minute and answer 429 when over.

## Rules an agent keeps

- **Posting is the creator's call.** `POST /api/posts` and `/api/posts/episode` publish to public accounts. Call them only when the creator has asked for that post, or use `"test": true` for a private one. Autopilot (a channel setting the creator switches on) is the only thing that posts unasked.
- **Paid calls:** cutting a session, drafting captions, writing a deck and making a cohost all call language or image models. Do not loop on them.
- **Sessions recorded by tests** carry `"test": true` in their `session.json`. They are never auto-cut, auto-posted or offered for review.

## What is going on

| Call | What it gives |
|---|---|
| `GET /api/health` | `{ok: true}` when the engine is up. No token needed. |
| `GET /api/today` | Per channel: what to record next, sessions being cut, how many videos wait for review and the best of them, the schedule count, autopilot's state, the week's views, and how often the creator agreed with the picker. |
| `GET /api/schedule` | Per channel: posts waiting to go out, each posting time with how busy the audience is then, suggested better times, and views per post by time of day. |
| `GET /api/shorts` | Every rendered Short, full episode and session preview, newest first, each with a signed link to the video (good for 6 hours), its rank, whether the reviewer doubted it, and whether it is a near-copy of another. |
| `GET /api/posts` | Every post made or skipped, with status, links and view counts. Asks Upload-Post about any that are due. |
| `GET /api/channels` | The channels and what stops each from working (`problems`). |

## Sessions

| Call | What it does |
|---|---|
| `GET /api/sessions/<id>/produce` | Where a session's cut has got to: `status` (`waiting`, `working`, `done`, `failed`), the step, its ranked Shorts, its episode, and what the language models cost. |
| `POST /api/sessions/<id>/produce` | Cut the session (again): pick moments, render the Shorts, rank them, make the full episode. Runs in the background, one session at a time. Happens by itself when a live session is saved. |
| `GET /api/sessions/<id>/episode` | The full episode's title, description and chapters. |

Recording itself (`POST /api/sessions`, `/api/sessions/<id>/finish`, and the `/ws/track` and `/ws/live` sockets) is the studio's job and needs a camera, a microphone and a person.

## Posting

| Call | Body | What it does |
|---|---|---|
| `POST /api/posts/draft` | `{sessionId, editId}` | Writes a caption and a YouTube title and description for a Short. Returns `{caption, youtubeTitle, youtubeDescription}`. |
| `POST /api/posts` | `{sessionId, editId, captions, platforms?, now?, test?}` | Sends a Short to be posted at the channel's next free time, or straight away with `now`. `test` posts privately to TikTok and YouTube only. |
| `POST /api/posts/episode` | `{sessionId, title, description, now?, test?}` | Sends the full episode to YouTube, with its chapters and thumbnail. |
| `POST /api/posts/skip` | `{sessionId, editId, why?, duplicate?}` | Passes on a Short. A reason teaches the picker; `duplicate` does not. |
| `POST /api/posts/cancel` | `{key}` | Takes a scheduled post back before it goes out. `key` is `<sessionId>/<editId>`. |

## Channels and cohosts

| Call | Body | What it does |
|---|---|---|
| `POST /api/channels` | a channel: `{id?, name, persona, creator, formats, autopost: {on, perDay}, posting: {profile, platforms, times}}` | Makes a channel (no `id`) or changes one. |
| `POST /api/personas/make` | `{description}` | Writes a new cohost and starts painting one picture of it. Returns its `id`. |
| `GET /api/personas/make/<id>` | | How the making is going: `status` is `painting-look`, `look-ready`, `painting`, `done` or `failed`. |
| `POST /api/personas/make/<id>/look` | `{}` | Paints the first picture again. |
| `POST /api/personas/make/<id>/art` | `{}` | Paints every pose and the room. Several minutes; safe to call again to fill gaps. |
| `GET /api/art/<persona>/<pose>-(open\|closed\|blink).png`, `den.png`, `look.png` | | A cohost's art. |

## Games

| Call | What it does |
|---|---|
| `GET /api/games/decks` | The games that exist. Items stay sealed. |
| `POST /api/games/decks` | Writes a new game from a format and a theme. |
| `GET /api/pictures/<deck>/<item>.jpg` | The picture of a game item. |
| `POST /api/plan/restock` | Body `{channel?, count?}`. Picks fresh themes for the channel and writes that many new games (3 by default), steering by which games drew views. Several minutes, in the background. |
| `GET /api/plan/restock` | How that is going, and the games it made with why each was picked. |

## Where things are kept

- `projects/<session id>/`: one session. `timeline.json`, `tracks/`, `events/`, `edits/<id>.json` and `edits/<id>/speaker.mp4` (a Short), `episode/`, `produce.json`, `session.json`.
- `projects/_posting/posts.json`: every post and skip.
- `channels/<id>.json`: a channel. `personas/<id>.json` and `personas/<id>-avatar/`, `personas/<id>-den/`: a cohost.
- `editing/taste.jsonl`: what the creator posted and rejected, which the picker reads.
- `.env`: keys. Never print or send them.
