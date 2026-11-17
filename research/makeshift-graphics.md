# Makeshift Project: how they use graphics

> Historical note: the “How Yapped compares” section below described the renderer before item pictures, the den, body motion, audio signals, and persistent format boards were implemented. The current full audit and build plan is in [makeshift-game-system.md](makeshift-game-system.md).

A breakdown of four of their biggest Shorts, one per game type. Gemini watched each one at 5 frames per second on 2026-11-16 and logged every change to the graphics. Timestamps are approximate. Gemini's Avengers timeline runs past the end of the video, so treat its exact times as rough.

Raw output: the `mk/` folder in this session's scratchpad. Earlier breakdowns of six auction Shorts are in `lab/research/makeshift/visual/`.

| Short | Views | Game | Item pictures |
|---|---|---|---|
| [Avengers team with $20](https://www.youtube.com/shorts/0ClF_HpVUUY) | 11M | auction | 8, official art, square cards |
| [Rank Italian foods blind](https://www.youtube.com/shorts/oS5GomR5OBA) | 36M | blind ranking | 5, web photos, square |
| [Cartoon fight draft](https://www.youtube.com/shorts/MsoX3rPWizc) | 6.2M | draft | 10, official art and cutouts |
| [Top 5 most played games](https://www.youtube.com/shorts/hdUP2VxV3G4) | 17M | guess the list | none: text only |

## The pattern, frame by frame

1. **The picture lands with the word.** The item's picture pops in about 0.2–0.3 s after its name is said, every time, in every format with items. The viewer sees Iron Man before they've finished hearing "Iron Man".
2. **One treatment for every picture.** Square crop, the same size, thin border or none. It's always the same.
3. **The board is on screen the whole time.** An empty board appears in the first 2–3 seconds:
   - auction: names, budgets and slots 1–4 each;
   - draft: slots 1–5 each;
   - ranking: slots 1–5.

   It never leaves, so the open slots are the open question.
4. **The picture moves onto the board.** The big preview shrinks and snaps into its slot when the decision is made. In the auction, the budget ticks down at the same moment. That's the payoff for each item.
5. **Bids are numbers popping over the card.** "$1", "$4", "$6" each pop on the item's card as they're said.
6. **No captions for speech.** None of the four has captions for what's said. The only text is the title hook and the board. The pictures and the board tell the story.
7. **Title hook for 2 seconds**, yellow and white with a heavy black outline. Then it gives way to the empty board.
8. **The ending is the full board**: both teams or the whole ranking side by side, as the last frame.
9. **The cuts are plain.** A cut on each change of speaker, shots of 1.3–3 s, no punch-ins. All the motion is in the graphics.

## How Yapped compares

- **No pictures at all.** Both the decks and the edits are text only. A card is a text label ("JOEL'S CARD THANOS") for the whole video.
- **No board.** Nothing on screen grows as the game goes on.
- **Speech captions everywhere.** We caption every line. Makeshift captions none and lets the graphics carry it.

## Getting pictures

The items are known before the game starts, because every format plays from a deck the engine writes. So the pictures can be found when the deck is written, saved with it, and checked before playing.

Sources tested:
- **Wikipedia's lead image** (free, no key) works for foods, places and real people. It returns nothing for Iron Man or Thanos, because copyrighted art is hidden from that API.
- **Fan wikis** (Marvel, Pokémon, Disney and so on) have official art for characters through the same kind of free API, but each one needs its own lookup.
- **An image search API** (Brave, Serper and others, about $0–5 a month at our volume) covers everything, but picks need checking.
- **Generating the picture** with the FAL key we already have keeps one consistent style and avoids copyright questions. But viewers recognise the real Iron Man faster than a drawn one.

Makeshift uses official art and web photos. It's the norm in this genre, but it's still someone else's image, so it's worth keeping a review step.
