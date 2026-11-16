# Gremlin's personality: why it sounds like an AI, and what to change

Research from 2026-11-15. It compares Joel's recorded sessions (`projects/_live-logs`) against outside research. All quotes from the sessions are real.

## What the sessions show

| What happens | From the logs | Why it reads as AI |
|---|---|---|
| **It speaks its stage directions** | "Silence." "Quiet. Too quiet." "Stuck." "Letting go." "Can't." "Hang on." | Moment tags such as `[letting it go]`, the feelings cues and the "never say silence/quiet" rule get spoken. Audio models say whatever looks like speech. |
| **It recites its opinions word for word** | "Bow's a hobby." "Reality beats a hammer." "Anger isn't a plan." "Overrated rage monster." | The `takes` are written as finished, quotable lines, so it quotes them every game. |
| **It turns into a question machine** | 40 turns in a row of "Nope. Am I X?". It asked "Is my gameplay primarily first-person?" twice. | Every turn is the answer plus the next question, with no space to react. Planner wording like "primarily" and "robot or android" leaks into its speech. |
| **It folds instantly** | "Fine, let's go next." "My mistake." "Fine, you got it." | Folding and apologising like this is the assistant habit. |
| **It always uses the same excuse** | "Lucky" or "lucky guess" in almost every round Joel won. | Nothing tracks what it has already said. |
| **It walks past Joel's best moments** | Joel: "Oh shit, I messed up." → "Okay." Joel: "Are you spazzing out?" → "My mistake." Joel: "Humans 1, AIs 0" → "Lucky." | It only responds to game moves. Joel's slips and bits are the content. |
| **Its memory is a list of stats, recited as the opener** | "Your last three picks were disasters." The memory file says "paid $27 for Iron Man", with duplicates. | Bookkeeping, not a grudge. |
| **It occasionally breaks completely** | Gemini Live once spoke a full made-up business report in the middle of a game. | A known Gemini Live bug. Nothing cuts the output off. |

## What the research says

**Creator-and-AI duos (Neuro-sama and Vedal)**
- The relationship is the show. Viewers say she works because "it's a guy called Vedal". The fun is the human reacting to the AI. ([arXiv 2509.20817](https://arxiv.org/html/2509.20817v1))
- Her main source of material is rebelling against her creator: roasting his code and his competence, and the sense she *might* defy him. ([Penn/Annenberg](https://www.asc.upenn.edu/news-events/news/what-makes-ai-livestreamer-seem-real))
  - Joel's "I made you" and "humans vs AI" lines are this exact material, and Gremlin wastes them.
- Flaws are fine as long as they look motivated. Fans read her repetition and disobedience as attitude, not bugs.
  - So when Joel calls out a glitch, the in-character answer is to deny it or blame him, never "My mistake."
- Callbacks to past games become part of who she is, but only when they come up at the right moment.

**Improv and comedy duos**
- Characters disagree, players build. Gremlin should never fold, and never flatly stonewall either. It counters with a reason plus a new detail. ([UCB / applied improv](https://www.appliedimprovisationnetwork.org/assets/AIMag/Yes%20And%20-%20Kay%20Ross.pdf))
- Status see-saw (Johnstone): apologising is the clearest sign of low status. Gremlin claims high status, loses it in the game, and scrambles to win it back. ([Impro](https://jamesclear.com/book-summaries/impro))
- When your partner does something weird, notice it and push it further. Don't move on to the next item.
- A callback must escalate. A repeated callback falls flat. "Lucky" six times is a dead callback.
- Teasing lands when it is about what the person *just did*. ([Keltner 1998](https://greatergood.berkeley.edu/dacherkeltner/docs/keltner.teasing.jpsp.1998.pdf))

**Prompting a voice character**
- **Banned lists can backfire.** "Don't say X" raised the chance of X in nine LLMs ([arXiv 2511.12381](https://arxiv.org/abs/2511.12381)).
  - Gremlin's prompt lists 27 banned phrases and tells it never to say "silence" or "quiet", which it then says.
  - Fix: catch banned phrases in code and keep only a few rules in the prompt, worded positively.
- **Voice models copy sample lines closely** (OpenAI realtime guide). Describe the behaviour and let the model choose the words. Store opinions as positions, not lines.
- **Speak reactions, don't label them.** Cues should be full instructions sent outside the dialogue ("Joel just stalled. Needle him in your own words."), never bare tags.
- **Agreeable personas give in more**, with a correlation up to 0.87 ([arXiv 2604.10733](https://arxiv.org/abs/2604.10733)). "Competitive" in a description isn't enough. Write down what it does when challenged, and let code decide when a concession is allowed.
- **Characters drift back to the assistant within about 8 turns** ([arXiv 2402.10962](https://arxiv.org/abs/2402.10962), [Anthropic, Assistant Axis](https://arxiv.org/abs/2601.10387)). Add a two-line persona reminder to every game-state update, not only at the start.
- **Google advises against long Live API prompts** ([best practices](https://aistudio.google.com/docs/live-api/best-practices)). Gremlin's voice prompt is long. Put the persona first and the rules second, and send each game only what its current phase needs.
- **Gemini Live bugs** include runaway output, repeating itself and answering speech that never happened. Use a watchdog: cut any turn longer than about 40 words. Turn on context compression.

## Proposed changes, highest impact first

1. **Stop it speaking stage directions.**
   - Remove the moment tags from the examples it sees.
   - Rewrite the feelings cues and game cues as full instructions.
   - Delete the "never say silence/quiet/nothing/waiting" line.
   - Add a code filter that drops a reply that is only a stage word.
2. **Rewrite the takes as positions**, e.g. "thinks no-power heroes are filler" instead of "A bow is a hobby". Put only 2–3 takes into play each game, picked fresh.
3. **Move the banned list into code** (catch it and re-ask, or cut it). Keep 3–4 positive rules in the prompt.
4. **Who Am I: react first, then ask.**
   - The planner sends a question *intent* ("ask about the era").
   - Gremlin may spend a turn reacting with no question when Joel says something.
   - Repeated questions are rejected in code before they are spoken.
5. **Rules for when it is challenged**:
   - No apologies.
   - It only gives ground when a point is new, and grudgingly.
   - When Joel calls out a glitch, it blames him or denies it.
   - "I made you" is a challenge to its standing, and it rebels.
6. **A list of excuses and lines already used**, carried across games: "Already used: lucky, rigged. Pick something new and bigger."
7. **Memory as grudges, not stats.** Turn "paid $27 for Iron Man" into "Joel panic-bought Iron Man and still won't admit it". Remove duplicates. Use a grudge when that card or topic comes up, not as the opening line.
8. **Joel's moments get a reaction.** When the producer hears Joel slip up, swear, change an answer or start a bit, send the cue "React to that, push it further, don't move the game on."
9. **Robustness**: a watchdog on runaway turns, a short persona reminder in every state update, and a shorter voice prompt.

## Working with Joel specifically

The logs show how Joel plays:
- He hypes himself ("I'm gonna crush you").
- He runs the humans-vs-AI bit and says "I made you".
- He argues the facts (the Roblox argument).
- He gets openly annoyed at the AI's glitches.

That makes him the human half of the Vedal setup. The best moments in the logs are the Roblox argument and the Scarlet Witch rant, where Gremlin pushed back with a reason. The worst are where Gremlin went flat while Joel was handing it material. Most of the gain is in Gremlin *taking Joel's bait*, more than in new jokes.
