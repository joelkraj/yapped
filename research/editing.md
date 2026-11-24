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

## Two things the top channels' edits do, built (2026-11-20)

**The build that changes.** In a "build a better X" draft the best channel hands the same picture to an image editor again and again: each thing a player wins is added to their copy, and the viewer watches two builds grow apart. Done here after the session, from the game's record of who won what and when (`engine/src/render/builds.ts`, `scripts/make-builds.ts <project>`): one bare starting picture, then each player's chain, every picture made from the one before it with the image model's edit endpoint. The Short carries each player's build on their side of the board in place of the row of small pictures, and it comes up big for a moment when something is added. Tried on the bunker draft of 17 November: nine pictures in about three minutes, the same bunker throughout, each thing where it would go. The image model's checker refused one prompt (a flamethrower in a bunker for the end of the world); asked again as a toy in a cartoon it passed, and a thing refused twice is left out.

**The card on the head.** In Guess Who the card was a label and a thumbnail at the top of the frame, for whoever had the frame. It is now one white card with the picture on it and the name under the picture, over the head of whoever has the frame, and the other player's card, small, over their corner: who is who at every cut, and plainly on their heads, where neither can see their own.

**The three games to make.** By views on every channel measured (`what-works.md`): Guess Who (the card on the head), the mystery draft (the category hidden), and the build-off draft. Blind ranking and Top 10 are near the bottom everywhere.

## The studio (2026-11-20)

One room, one desk, one shot, in place of cutting between the creator's room and the cohost's den.

- **What the room is modelled on.** Five of the top channels' sets, described by a model watching them as a set designer would (`lab/research/chemistry/sets.json`): bright, even white light from the front; a plain white or flat-coloured wall; a walnut shelf or two with a plant, a trophy, a few props; a desk; broadcast microphones on arms; no coloured mood lighting. Ours is that, with a lime ring on the wall for the brand: `personas/gremlin-studio/plate.png`, painted once.
- **The cohost as a puppet.** Its flat art would not become a model (it came out a cardboard cut-out). Repainted as a felt hand puppet and then made into a model it holds from every side (`personas/gremlin-puppet-avatar/source/`). A hinged jaw is cut into it in Blender, run without its window (`engine/scripts/blender/jaw.py`), and it is rendered for its seat with the mouth shut and open (`seat.py`), which is what the existing mouth animation needs.
- **The creator.** Cut out of their own camera on this machine (`engine/scripts/cutout.py`, rembg, about five frames a second), only for the stretches a Short uses, and seated on the left. The desk is drawn over both of them.
- **To render:** `pnpm --filter @yapped/engine exec tsx scripts/studio-edit.ts latest all`, after the Shorts have been cut. The speaker layout is still what the Shorts are cut in by default.
- **Where it stands.** The room, the puppet, the board on the front of the desk and the builds all work in a rendered Short. The creator's cut-out does not, on every recording there is: a dark shirt and dark hair in a dark room come out as a smear. It needs a recording with the lights on, the creator sat back far enough for head and shoulders with room above the head, and ideally not in black.

## The studio, cut the way the channel to beat cuts a build-off (2026-11-20, afternoon)

The creator said the first studio edit felt off and overly complex beside theirs. Two of their build Shorts were downloaded and looked at frame by frame (`lab/research/makeshift/vids/`), and one was described by a model as an editor would copy it (`edit-y73.json`).

What they put on screen, and nothing else: the game's title; each player's money under it, the figure in green; the two builds side by side and large; the thing being bid on in the middle, over the builds, with the price over it in big green figures that change with each bid; and the words as captions. One person in shot at a time, about two and a half seconds a shot, a punch in on a reaction. A pop as a thing comes up, a cash-register ring on each bid, a whoosh and a thud as it lands on a tray, and light music low underneath.

The studio layout now does the same: title, money, two builds at 480 pixels each, the thing on the block with its price; the two of them in one shot, cutting in to whoever has the floor for more than a second and back; the sounds louder. The board with its item count, slot names and footer is gone from this layout. The microphones and their arms are painted out of the room. The puppet's mouth stays shut while the reader reads (the reader is on the cohost's voice track, and its mouth followed that).

Not done: music under it (there is none in the project); the whoosh and thud of a thing landing; a thing sliding into the build.

## The studio, third pass (2026-11-20, evening)

After the creator saw the second: everything the channel to beat does, and their board, large and in the middle, laid over the shot with nothing behind it.

- **The shot fills the frame.** The desk is its wooden top only, running to the bottom of the frame; the dark front that was half the picture is gone. Three shots, each built at its own size from the sources so a close one is sharp: the two of them (with clear wall between them), and a close shot of each, with the wall behind a close shot a little soft. It opens on the two of them and stays there while the reader reads; otherwise whoever holds the floor for about a second has the frame. A punch in when a thing is sold.
- **The board is title, money, two builds, and the thing on the block with its price**, straight on the shot. The builds were tried cut out of their own backgrounds and did not hold (the stage went and a glass was left), so they are whole pictures with a thin white edge.
- **Sounds made once with a sound model** (`engine/assets/sounds/`, `scripts/make-sounds.ts`): a pop, a cash-register ring, a whoosh with a thud, and ninety seconds of light game-show music that loops under everything. A sound whose moment was cut out of the Short is now heard at the next thing kept: every sale's sound was being dropped, because a sale is usually in a gap the cut removes.
- A model that listened to the mix heard the bids' sound and clear voices, and at the first level did not notice the music; it was raised.

Still to do: a thing sliding from the middle into the build; the table is a stretched strip of wood and looks soft; the creator's camera frames to the chest, where theirs frames to the waist, so the close shot cannot show as much of the body as theirs does.

## Their sound, measured (2026-11-20, night)

The creator said the effects were not as good as theirs and that they use no music. Asked to listen, models said three different things about the same Short. A spectrogram of its soundtrack settled it: one short bright bell, three steady partials at about 2.2, 4.85 and 7.75 kHz for six tenths of a second, at every sale (6.4, 20.2, 30.4 and 38.0 seconds) and nowhere else. Nothing on a bid. No music, no pop, no whoosh.

The studio edit now has that and only that: a bell made to those tones (`engine/assets/sounds/ding.wav`), at each sale. A spectrogram of our own output shows it in the same place in the same shape.

Also fixed: a bid reaches the game's record about a second after it is said, and the cut drops the silence between, so the price on screen was a line late or skipped. Each bid is now timed to the bidder's own words with that number in them. The price sits under the picture of the thing, not over it.

## The three formats, as their makers cut them (measured 2026-11-20)

Measured, not described: cuts by scene change, sound by steady tones in the spectrum (`lab/research/makeshift/analyze.py`), layout from frame sheets looked at directly. Models asked to describe these edits were wrong about the music and the sounds.

### 1. The build-off (Makeshift: "Who Can Build The Better School Lunch With $20?", the Avengers and Pokémon teams)
- **Shots:** one host at a time, never both. 46 cuts in 78 s, 89 in 85 s, 73 in 71 s: a shot lasts about a second (0.9 to 1.4). The camera does not move.
- **On screen, all the time:** the title in white condensed capitals with a black edge, about 43% down; under it each name and their money, the figure in green; under that the two builds side by side, about three quarters of the width between them (two lunch trays; for a team, two numbered lists of four with a small picture in each filled place).
- **The thing being bid on:** its picture in the middle, over the builds, with the price over it in large green figures that change with each bid. When it is sold the picture goes and it is on the winner's build.
- **Words:** no captions.
- **Sound:** in the lunch one, a short bright bell (2.1, 4.8 and 7.7 kHz) at each of the eight sales and nothing else; in the two team ones, no sound effects at all. No music in any.
- **Length:** 71 to 85 s.

### 2. Who Am I (Makeshift: "Who Am I?! SPIDERMAN!", and the Tracy McGrady one)
- One player guesses and the other gives clues; the viewer sees the answer and the guesser does not. There is no card on anyone's head.
- **Opens** on the title ("Who Am I?" in yellow, "You Got 30 Seconds" in white) with the answer's picture under it.
- **Then, all the time:** the answer as a cut-out picture, large, in the bottom right corner (nearly half the width); a round countdown, a white ring that empties in blue with the seconds in it, at the left at mid height. Nothing else.
- **Shots:** one host at a time, 39 cuts in 40 s. (The one shot outdoors: 18 cuts in 55 s, with a list of numbered clues filling in as text.)
- **Words:** no captions. **Sound:** none measured. **Length:** 40 to 55 s.

### 3. The draft where they do not know the category (The Last Picks: "Muted $20 Draft"; Makeshift does not make this one)
- **One shot, never cut:** the two of them side by side on a sofa, from the knees up, for the whole two and a half to three minutes.
- **At the top:** the title in white with a dark edge, and under it in red, "They don't know the category:" and the category in brackets.
- **The thing being bid on:** a small picture near the top with its name under it, and the price over the picture while it is bid on.
- **Across the middle, over their chests:** each name and money (green; red at $0), and under each a numbered list, 1 to 4, that fills with the names of what they have won, as words.
- **At the end:** "Final Reveal" in the middle of the wall.
- **Words:** no captions. **Sound:** the same short bell at a sale. No music. **Length:** 154 and 177 s.

So: nobody captions; nobody uses music; the only sound is one bell; the board is words and small pictures laid straight on the shot. The build-off and Who Am I cut fast between single shots; the mystery draft does not cut at all.

## Who Am I in the studio (2026-11-20, night)

Played a turn at a time, one card each: the creator guesses until they have it or give up, then the cohost. Each round is its own Short, whole.

The first cut of it had the pair in a wide shot over half a frame of empty table. The creator asked for what its makers do: one close shot or the other, never both. So it is two close shots that each fill three quarters of the frame, cutting to the cohost whenever it talks and back; the desk's edge sits lower than in the other games so more of each of them shows; the title is on the table. Each of them wears their own character for the whole of both Shorts, over their head, where its makers put the answer in a corner: the creator asked for the card on the head to stay.
