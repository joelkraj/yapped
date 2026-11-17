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

## What would make these numbers real

The engine records what language models cost for each edit (`spend` in a session's `produce.json`). It does not record what the live voice costs, and that is the largest cost. Recording the audio seconds in and out for each live session would turn the biggest estimate here into a measurement.

Sources for the estimates: [Cekura on Gemini Live pricing](https://www.cekura.ai/blogs/gemini-live-api-pricing), [Convo360 on Gemini API pricing](https://convo360.ai/blog/google-gemini-api-pricing-for-chatbots/), [Developers Digest on Gemini speech pricing](https://www.developersdigest.tech/models/speech/google), [Kie on Grok Voice 3.0 pricing](https://kie.ai/blog/grok-voice-3-0-pricing), [Apidog on Grok Voice against GPT-Realtime](https://apidog.com/blog/grok-voice-vs-gpt-realtime-best-voice-model/).
