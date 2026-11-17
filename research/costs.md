# What an hour costs

Worked out on 2026-11-16. Two kinds of number are mixed here and marked: **measured** (read from this project's own records) and **estimated** (from prices other sites report for late 2026, which were not confirmed on the providers' own pricing pages). Check the providers' pages before budgeting on the estimates.

## Per hour of recording or streaming

| What | Service | Cost per hour | How sure |
|---|---|---|---|
| The cohost's live voice | Gemini 3.8 Live (what the engine uses now) | $1.40 at the headline rate; $2.30 to $3.70 if the whole conversation so far is billed again on every turn, which one vendor's guide says Google does | estimated |
| | Grok Voice (the engine's other option) | $4.80, flat | estimated |
| | OpenAI realtime (third option) | $3 to $6 or more | estimated |
| Transcription | Whisper on this computer | $0 | measured |
| | The paid service (a computer without Whisper) | not measured | |
| Picking, reviewing and titling the Shorts | Claude Sonnet through fal | about $0.50 per hour of recording, scaled up from $0.035 for a 3.5-minute session and $0.069 for an 8.7-minute one | measured, then scaled |
| The reader's voice, picking pictures for games | ElevenLabs and Gemini through fal and Google | cents | not measured |
| Rendering, cutting, analysis | this computer | $0 | |

**For the creator, on this computer: about $2 to $4.50 per hour**, almost all of it the live voice. Another session of this project reached the same range from a different direction (35 to 60 cents for a 9-minute session, mostly from list prices).

## Fixed costs per month

- Upload-Post: $24 (posting, up to 5 brands).
- vidIQ: the existing membership.
- New cohost art: about $1.30 each, once (22 pictures at about 6 cents). Estimated.
- New games: a few cents each. Not measured.

## What the plan costs

| | Hours | Per day | Per month |
|---|---|---|---|
| Now: one or two short sessions a day | 0.3 | under $1.50 | under $45 |
| The goal: a daily livestream of 2 to 5 hours | 2 to 5 | $4 to $22 | $120 to $680 |

The live voice is the whole question at stream length. Two things decide where in the range it lands:

- **Which voice model.** Gemini Live is the cheapest of the three by a wide margin at the headline rate.
- **How the conversation's history is handled.** If every turn is billed for everything said so far, a five-hour stream costs far more per hour at the end than at the start. The engine caps a session at 30 minutes today. A stream needs the history trimmed or summarised as it goes, which also keeps the cohost fast.

## For a customer of the SaaS

The same costs, with two differences: most customers' computers will not have Whisper, so transcription is paid; and every cost passes through the product's keys, so it has to be priced in.

- A customer who records one hour a week costs roughly $10 to $20 a month to serve.
- A customer who streams three hours a day costs roughly $200 to $400 a month to serve.

So one flat price cannot cover both. The usual answers are hours included in a plan with more sold on top, or letting heavy users bring their own keys. Measure real sessions before setting a price: every figure here for the live voice is an estimate.

## Measured since (2026-11-16, later)

The engine now counts the live voice for every session: seconds of audio each way, and the tokens Gemini reports for each turn. It is kept in `projects/_live-logs/usage.jsonl` and in each recorded session's `live-usage.json`, and Today shows the week's total. `engine/src/live/usage.ts` holds the prices, which are still the reported ones, not confirmed.

What the first counted sessions show (short test sessions against the real service):

- **Each turn is billed for everything again.** One turn read about 5,000 text tokens before anything else: the cohost's instructions and the game's rules, sent again every time it speaks. That is about half a cent a turn at the reported text price, with a session only seconds old.
- **The conversation so far is read again too, audio included.** Text read went 5,044, then 5,210, then 5,305 over three turns, and audio 174, 230, 269.
- So the cost of a turn rises through a session. A real game had about 365 cohost turns an hour. At half a cent each that is under $2 an hour, in line with the estimate above, but only if the conversation carried stays small. Left to grow for an hour it would cost several times that. This has not been measured on a long real session yet.

What was done about it: a live session now carries at most about 16,000 tokens of conversation (`YAPPED_LIVE_CONTEXT_TOKENS`); past that Gemini drops the oldest turns and keeps the instructions. Gemini accepted the setting. Whether it holds the cost down as intended is not yet measured.

What this means for a stream: the estimate of $2 to $4.50 an hour stands for short sessions and is unproven for long ones. The first real long session will give a measured figure, in Today.

## A real 22-minute session, measured (2026-11-17)

`pnpm --filter @yapped/engine long-test` ran a live session for 22 minutes with a synthetic creator saying a line every 22 seconds: open talk, no game, 50 replies (135 an hour).

- **It cost $1.16, which is $3.13 an hour** at the reported prices, from the voice service's own counts.
- **What each turn read kept growing**, as worked out below: 3,300 tokens at the start, 9,200 at ten minutes, 16,400 at twenty. About 650 tokens a minute, most of it audio. Text went from 2,900 to 6,100 and audio from 300 to 11,400.
- So the second half cost more than the first, and an hour would cost more per hour than these 22 minutes did. The cap on conversation carried (16,000 tokens) was only reached as the session ended, so what it does is still not measured. At the cap a turn would cost about 3.5 cents: about $4.70 an hour at this rate of talk.
- The cohost held up: it answered "what was the first thing I said?" correctly eight minutes in, kept its positions, and used a memory it was whispered. The story so far was told to it three times.
- **It dropped once for 100 seconds.** A minute and a half in, the service stopped answering, three reconnections failed, then twenty-five attempts in a row were refused with "already connected to an existing client" before one worked. A second drop at sixteen minutes reconnected in under a second. Reconnection now waits longer between tries instead of hammering. On a stream that first drop is 100 seconds of a silent cohost.

## What the instructions are made of (measured 2026-11-16)

For an auction game, by size:

| Part | About |
|---|---|
| Who the cohost is (personality, the ways it goes wrong, its opinions, limits) | 2,300 tokens |
| The rules of the game being played | 2,200 tokens (1,400 to 2,200 by game) |
| The game's actions (bid, pass and so on) | 300 tokens |

All of it is sent on every turn. None of it is waste that can be cut without care: the personality and the rules are what make the cohost play properly, and they were tuned over many sessions. Shortening them is a job for the personality work, tested in real games, not a quick saving.

## What a long session will probably cost (worked out, not measured)

From the measured turn: about 5,000 tokens of instructions per turn at the text price, plus the conversation carried, which is mostly audio at about 25 tokens a second of speech, at the audio price.

| | Game banter (about 365 cohost turns an hour) | Slower talk (about 120 turns an hour) |
|---|---|---|
| Instructions alone | $1.40 an hour | $0.45 |
| Plus conversation carried, capped at 16,000 tokens (the setting now) | up to about $12 more | up to about $4 more |
| Plus conversation carried, capped at 6,000 tokens (about two and a half minutes of memory) | about $5 more | about $1.60 more |
| Nothing dropped, an hour in | about $24 more, and rising | about $8 more, and rising |

Other write-ups report the same shape for Gemini Live: about 4 cents a minute on a five-minute call and 6 on a ten-minute one.

What follows from it:

- **Short sessions are cheap whatever the setting.** A ten-minute game never reaches the cap. The $2 to $4.50 an hour above is right for them.
- **A long stream on Gemini is a trade between cost and memory.** The less conversation carried, the cheaper each turn and the less the cohost remembers.
- **Grok Voice is billed by the minute the line is open, about $4.80 an hour, whatever is said and however long the session.** For a multi-hour stream with lots of back-and-forth that may be the cheaper one, and its cost is known in advance. The engine already supports it. Worth one real long session on each, now that both are counted.
- **A summary instead of raw history** would give memory without the cost: every few minutes the conversation so far is boiled down to a paragraph of text and the audio is dropped. Not built.

These are projections from one measured turn and reported prices. The meter will replace them with real figures after the first long session.

Sources for the estimates: [Cekura on Gemini Live pricing](https://www.cekura.ai/blogs/gemini-live-api-pricing), [Convo360 on Gemini API pricing](https://convo360.ai/blog/google-gemini-api-pricing-for-chatbots/), [Developers Digest on Gemini speech pricing](https://www.developersdigest.tech/models/speech/google), [Kie on Grok Voice 3.0 pricing](https://kie.ai/blog/grok-voice-3-0-pricing), [Apidog on Grok Voice against GPT-Realtime](https://apidog.com/blog/grok-voice-vs-gpt-realtime-best-voice-model/).
