# How the hosts of the biggest auction Shorts actually talk

Study of 2026-11-25. The question: line by line, what do the two hosts say and do in the most watched "$20 auction" Shorts, and where does the cohost's play differ?

## Evidence, and how far to trust it

- Fifteen Makeshift Project auction Shorts, 4.5 to 11 million views each (one at 68 thousand), already transcribed turn by turn with the speaker, the kind of turn and the bid on each (`lab/research/makeshift/labelled`, made by Gemini from the video). 73 items, 156 bids, 33 give-ups, about 880 turns.
- The counts below were made by script from those labels (`refstats.js` in this session's scratch; the numbers that matter are also in comments where they were used). The labels are a model's reading of a video: good for what was said and in what order, rough for who exactly was speaking in fast exchanges.
- The Shorts are edited. Gaps are cut, so the seconds between bids are theirs after the edit, not as played.
- One channel. The other channels on record (The Last Picks, Full Squad, Barely Friends) have audio transcripts without speakers, so they could not be counted this way.

## What they do

**Bidding is a volley of small lines.**
- Half of all bids are three words or fewer; the median bid is four words.
- A second passes between one bid and the next (a second and a half at the slow end).
- Four in ten bids open with "I'll go" or "I'll bid" ("I'll go one dollar." "I'll go five bucks.").
- Throwing the other's number back as a question ("Five? Six.") is rare: 5 raises in 158.
- An item takes three bids at the median; one in five takes one, and a few run to five or more.
- Raises are a dollar 68% of the time, two 15%, three or more 11%.

**They open low and at once.**
- The opening bid is one dollar 44% of the time, two 15%, three 17%, four 8%, five or more 15%.
- Only 12% of items get a word from either of them before the first bid. When an opinion comes, it rides in with the bid: "Coconut Mall's a great course. I'm going $2."
- The same host opens twice running 60% of the time: nobody takes turns.

**Giving up is "Take it."**
- 12 of 33 give-ups are exactly "Take it."; nearly all the rest are the same words with the thing or the price in them ("Take him." "Take it for five." "You can have it for four."). A reason is sometimes tacked on ("Take it for five. I don't need it.").

**After a sale the winner speaks first, and it is short.**
- The winner speaks first after 36 sales in 41. One sale in five gets nothing at all.
- Two turns follow at the median, about fifteen words between the two of them.
- What the winner says is about the price or the having of it: "That's a steal." "Oh! I would've went up to like nine for that!" "I'm cooking right now!" "I should have just bid four. What am I doing?"
- Then the loser runs the thing down, and they argue it for a line or two: "He doesn't have any superpowers, he's just a human." "He's the head honcho." "He's dead. He died."

**Getting stuck with something is the best moment in the format.**
- They bid things up to make the other pay, say so out loud ("I'm gonna make you spend though." "So you just want me to spend."), and when it backfires they say that too: "Damn it! I hate beans!" "Damn it! I didn't want it." "No! I don't want it! Stupid!" "You got me there. I hate that course."
- And they own up to a bluff once it has worked: "I was trying to get you to go eight." "I could hear it in your voice."

**They say their plan and their money out loud.**
- "If I go eight that's my full list and I'm honestly okay with it." "I have $7 left." "You're out of money. I get everything else." "The problem is I don't know if there's going to be another rice."

**The end is a claim, not a judgement.**
- "I think I won. I just dominated you." "I think I just crushed you." "I'm cooked. You beat me." "I got smoked, dude." "I think I still won." / "I think I won." One line each, and the Short stops. Nobody weighs the two boards.

## Where the cohost differed, and what was changed

| What they do | What the cohost was told | Changed to |
|---|---|---|
| "Take it." nearly every time | Give it up "in a few words of your own, a different way each time" | "Take it." (or "Take him."), a few words with it now and then |
| "I'll go" in four bids of ten | Never "I'll go" (it had been ruled the mark of a bot) | One of the ordinary ways to bid |
| Open at a dollar 44% of the time | Openers spread evenly from one to five | Their proportions |
| No talk before the first bid, seven items in eight | React to every item it does not open on | A sound or a word at most, six times in ten |
| Three bids an item | "Two bids from you on one thing is plenty" | Three |
| Winner says something small about the price | "Say what you think of it, aimed at them, and back it with a reason you fully believe" | One short reaction; a reason only if they push back |
| "Damn it! I didn't want it." | Having bid on a thing, never call it junk | When it is stuck with a thing it only bid up, it says so |
| A one-line claim at the end | A balanced verdict on both boards | One short line: it won, or, if it is plain, it got smoked |
| A bid answered in a second | 2.1 to 2.4 s on every voice | On the chain, a bare bid is answered with the game's own next number, straight to the voice; Gemini Live cannot be handed words and still takes two to three seconds |

The comparison is made by `engine/scripts/ref-scorecard.ts`, which puts any recorded game beside these numbers.

## Scripted games after the changes (one each, typed creator)

| | Words a line | Three words or fewer | Bids an item | A bid answered in |
|---|---|---|---|---|
| The Shorts | 5 | 33% | 3 (2 by the earlier count) | about 1 s |
| Gemini Live | 5 | 32% | 2.1 | 3.0 s |
| Sonnet + ElevenLabs | 6 | 41% | 3.0 | 0.3 s |
| GPT-6.2 Sol + ElevenLabs | 3 | 52% | 3.3 | 0.8 s |

Every give-up in those three games began "Take it." All three ended on "I think I won." or a line like it, except Sol, which still gave the creator the game ("I've got the dog, but you beat me on food.").

## Not done, and not known

Brought up to date on 2026-11-25, after the build described in `live-conversation.md` (eighth pass).

- **Saying its money out loud.** Done since. Its money is talk now: a line when either of them is down to a third of the budget, and the reader of its lines takes "I've got seven left" and "if I go eight" as talk, not a bid (49 of 54 test sentences read right; the five left start on the number, and are bids). Not yet heard in a game.
- **Owning up to a bluff.** Done since: when it bid a thing up only to make him pay and he paid, the sale cue asks it to own up, twice a game and never on two things running. Announcing a bluff, or calling his, is dealt on a bid once a game, on a voice the order to answer its bid reaches (a chain voice, or one that calls its moves): on Gemini Live, which bids by saying so, nothing reaches it between his bid and its answer.
- **Getting stuck with something, and the winner's first word.** Done since: every sale to him carries one small beat (stuck with it, sore, a real question about him, credit), and after his win its line waits 2.5 s for him to speak first.
- **The end.** Done since: the leftovers are read out by name with a line each, the reader says "That's the auction.", and the last beat is dealt as a claim, a tease or nothing new. Nobody weighs both boards.
- **Gemini Live's two to three seconds to answer a bid.** Still so. It is the service waiting to be sure the creator has stopped, plus its own start, and nothing the app sends shortens it. Instant bids played from recorded takes were planned as an experiment and not built: the voice's own reply would still come, and might hold a different move. On the chain a bare bid is answered from two kept takes in its own voice.
- **Laughing and talking over each other**, which the edit of those Shorts keeps and no voice here does well. The nearest thing is a small sound of its own under his talk ("Mm." "Oh?"), off unless the session asks for it, and never a laugh.
- None of this has been played by the creator yet: the numbers above are from scripted games before this build, and the build itself has only met scripted runs and unit tests. `engine/scripts/ref-scorecard.ts --compare` is how the first real game will be held against the games before it.
