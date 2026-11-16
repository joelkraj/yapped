# Better edits, and giving Gremlin a room

Research from 2026-11-16, based on:
- a contact sheet of `thanos-v2`;
- the render code (`engine/src/render`);
- two web research passes, one on competitor editing tools and one on how AI and virtual characters are shown.

Most numbers about retention come from vendor or creator blogs that don't say how they were measured. Treat them as things to test.

## Where the edits are now

The editor already does most of what the AI clipping tools sell:
- silence removal;
- 2–4 word captions coloured by speaker;
- active-speaker framing with a corner inset;
- punch-in zooms and reaction cutaways;
- yes/no stamps and sound cues;
- an LLM that picks moments and reviews each cut for hook, payoff, clarity and conflict;
- both players' cards on screen the whole time.

Opus Clip, Submagic, Vizard and the rest mostly exist to find the best 30 seconds in an hour of footage. Our sessions are already short and structured, so their headline features (virality scores, B-roll) add little.

What the contact sheet shows:

| Problem | What you see |
|---|---|
| **Two worlds** | Joel is in a real, dim room. Gremlin is a sticker on a flat purple gradient. They never look like they share a space, so the cut feels like switching between two apps instead of two people at one table. |
| **Gremlin is flat** | Seven mood PNGs with a flapping mouth. It doesn't breathe, blink or move. When Gremlin talks, the frame is a still image for 1.5–2 s at a time. |
| **No game state** | The cards are shown, but nothing shows the score, the question count or what's at stake. Nothing on screen keeps a question open for the viewer. |
| **The opening is a title card** | The hook is a title over the first line. Pros open on the payoff or the most heated line, and 50–60% of viewers who leave do so in the first 3 seconds. |
| **Captions** | They're small and sit in the middle of the frame, and the GREMLIN name tag overlaps the words. They appear in chunks rather than lighting up word by word. |
| **Capture** | Joel's camera cuts off the top of his head and he's often looking down at the phone. This is a recording problem, not an editing one. |

## What competitors and good editors do that we don't

1. **Cold open.** Start on the funniest or most heated 1–2 seconds, then rewind. The opening has to prove the title's promise (MrBeast's production guide).
2. **A visible open question.** A scoreboard, a "question 3 of 5" counter or a budget that stays on screen, inside the safe area (the top and bottom ~15% are covered by YouTube's interface).
3. **Word-by-word highlighted captions.** This is the tools' best-supported retention feature. Highlight each word 50–100 ms before it's spoken.
4. **A built-up payoff.** At the reveal: a short freeze or slow-mo, a punch-in, a bass hit, then the loser's reaction. Tools don't do this; human editors do.
5. **A loop ending.** End on a line that flows back into the opening, with no closing card. Replays push average view duration above 100%.
6. **Something new every 5–8 seconds**: a new visual, sound or caption treatment, so nothing goes still.

## How AI characters are shown

- **Neuro-sama** started on a free stock Live2D model, then got custom models in 2023 and 2024. Her lore is carried by recurring objects and bits as much as by the avatar.
- **CodeMiko** went viral on the "character inside a machine" framing, not on her worlds.
- **PNGtubers** use a mood image with a flapping mouth, which is exactly what Gremlin is now. It's an accepted style, but the bottom tier.
- **Brand research** (Ehrenberg-Bass, Romaniuk) finds characters are more than twice as likely as colours to be linked to their brand, but only when used consistently. A fixed set is a second recognisable asset of the same kind. Nothing directly measures this for Shorts.

## Options for Gremlin's body

| Option | Runs offline | Runs live on the phone | Effort and cost | Verdict |
|---|---|---|---|---|
| Existing PNGs plus motion (bob, blinks, shake, zoom punch) and a painted 3-layer den | yes (ffmpeg) | yes (CSS/canvas) | days, free | **Do now** |
| **Rive** rig (mood, talk amount, mouth shape, blink as inputs to one state machine) | yes (through Remotion or a headless browser) | yes (React runtime) | weeks; about $9/mo to export | **Medium term.** The only option that's first-class in both places, so the live app and the Shorts look identical. |
| Live2D | no documented headless path | heavy on mobile | $500–2,000+ to rig | fallback |
| Spine, VRM/3D, MetaHuman, Inochi2D | varies | poor | high | no: wrong style, or beta |
| AI video (Hedra, Kling, Runway, Veo) | API only | no | 2.5–40¢ per second of every take | no: the character drifts between clips, it can't run live, and every take costs money |

Rhubarb Lip Sync (free) gives proper mouth shapes from audio. It's worth using once Gremlin is in Rive. On the current PNGs it would mean drawing 42 mouths that the Rive version would make obsolete.

## Recommendation

**1. Give Gremlin a den (first).** Paint one 1080×1920 room in three layers in the same flat cartoon style: back wall, desk with monitors, foreground props. Gremlin sits at the desk in the headset, like he's on a call with Joel.
- **The wall scoreboard** shows Joel vs Gremlin, all-time and this game, drawn live by the renderer. This is the running bit.
- **A trophy shelf** fills up when Gremlin wins. On a loss, something in the room breaks or catches fire.
- **The layout never changes.** Only the props do. That consistency is where recognition comes from.
- **On the phone**, show the same den behind Gremlin's face, so what you see live matches the Shorts.

**2. Make him move.** Use the same PNGs with:
- an idle bob;
- a hop on loud words;
- a zoom punch when his mood changes;
- a shake when he's outraged;
- blinks (one eyelid overlay per mood).

Put the motion maths in one shared module so the phone and the renderer use the same curves.

**3. Edit changes, in order of value:**
1. Cold open on the payoff line.
2. A score or progress readout on screen the whole time.
3. Word-by-word highlighted captions, bigger, lower in the frame, with the name tag kept clear of the words.
4. A payoff beat at the reveal.
5. A loop ending.

**4. Later: rebuild Gremlin in Rive** once the den and the motion have proved themselves. Skip AI video and 3D.
