# Picking the best clips: what open-source Shorts generators do

Research from 2026-11-16. An agent read the clip-selection code and prompts of 15 GitHub repos, not just their READMEs. The strongest is [hotclip](https://github.com/xixihhhh/hotclip), which is the only one that measures its picks against human picks. Also read: [AI-Youtube-Shorts-Generator](https://github.com/Anil-matcha/AI-Youtube-Shorts-Generator), [autoclip](https://github.com/zhouxiaoka/autoclip), [ClipsAI](https://github.com/clipsai/clipsai), [FunClip](https://github.com/modelscope/FunClip), [ViralCutter](https://github.com/RafaelGodoyEbert/ViralCutter), [podcli](https://github.com/nmbrthirteen/podcli), [clipify](https://github.com/louisedesadeleer/clipify), [twitch-stream-highlights-detection](https://github.com/artkulak/twitch-stream-highlights-detection) and [VideoHighlighter](https://github.com/Aseiel/VideoHighlighter).

## How our picker compares (`engine/src/render/moments.ts`)

| | Most repos | Ours |
|---|---|---|
| An LLM proposes ranges from a timestamped transcript | yes (12 of 14) | yes |
| Game events in the transcript | none have them | yes: round wins are marked |
| A blind second reviewer that publishes, reviews or drops | only hotclip | yes (hook, payoff, clarity, conflict) |
| Learns from past human verdicts | none (hotclip has "reference examples") | yes (`editing/taste.jsonl`) |
| Loudness and laughter on the audio | 5 repos | **no** |
| Several signals must agree before a moment counts | 3 repos | **no** |
| Fixed rules on where a cut may start and end | 4 repos | partly (silence padding, no opener checks) |
| Picks measured against human choices | hotclip only | **no** |
| Score used only to rank within a batch | hotclip, after finding absolute scores meaningless | **no: we have a cut-off of 6 out of 10** |

We're already ahead on structure: our game's own event log and the human verdicts are things nobody else has. The gap is that **we pick from text alone**. The repos that took comedy seriously added audio, because tone is what text can't carry. Even so, every source puts comedy's hit rate below 35%, the lowest of any kind of content.

## What to add, in order

1. **Laughter and loudness, one track at a time, as a sign of what came before.** Find loud bursts and laughs on Joel's mic and on Gremlin's voice separately. hotclip found that the funny moment is the line *before* the laugh, not the laugh itself. Joel laughing at Gremlin's line, on his own mic, is a clean sign that the line just before landed. Mark it in the transcript the picker reads ("--- Joel laughs ---"), the same way round wins are marked now.
2. **Trust a moment only when signals agree.** A round win, a burst of energy on Joel's mic, a laugh and fast back-and-forth turns are each noisy alone. Boost a moment only when two or more happen together.
3. **Fixed rules for where a cut may start and end**, checked against the word timings:
   - No opening on "so", "and", "but" or "then".
   - No ending on a comma or halfway through a question.
   - Pad 0.2–0.4 s at each end and snap the cut to a silence.

   These are cheap and catch the mid-thought cuts the reviewer misses.
4. **Measure the picker against your verdicts.** Every Short you mark POSTED is an answer key: check whether the picker ranks it in its top 3 for that session (recall@3). Without this, there's no way to tell whether a prompt change helped or hurt.
5. **Use the score to rank, not as a cut-off.** Absolute 0–10 scores drift between sessions. hotclip found "a 40 beats an 85". Rank each session's cuts, then post the top ones. This matches the plan to record a lot and post the best.

Also worth noting:
- **Join two moments into one Short.** A claim early in a session and its contradiction later make one Short, and only hotclip does this. It suits Gremlin's boasts.
- **Don't filter out crosstalk.** hotclip drops clips where the speakers switch fast, because AI picks for dialogue are often wrong. But arguing is our content. Instead, make the reviewer check that a stranger can follow who said what; the captions coloured by speaker already help.
- **Don't trust the stars.** autoclip, with 10k stars, has open issues reporting that it makes zero clips or cuts a 5-minute video into three 2-minute ones. Its length rules were written for hour-long podcasts.
