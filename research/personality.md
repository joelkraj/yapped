# What makes Gremlin feel like a person

Work of 2026-11-19. Three sources: the Drake study (`reactions.md`), a second study of loud streamers winning and losing, and a sweep of research and craft writing on why a voice or a character feels real. What was applied is marked; the rest is a list to build from.

## Applied today

| Trick | Where it lives | Seen on a replay? |
|---|---|---|
| Fixed loves and hates, the same in every game | `always` in `personas/gremlin.json`; the wants writer obeys them | Yes: the golden retriever was a 10 ("A dog. Obviously."), Michael Jordan fourth ("Everyone says him, so he is never mine") |
| A tell: bored and casual about the one thing it wants most, once a game | auction cue, `blind-auction.ts` | No: the item it wanted most did not come up in the stretch replayed |
| Confidently wrong, and one more line of holding on before it gives in | persona; the mystery draft's second theory now keeps the first unless nothing can save it | Not tested: no mystery draft on record since |
| Thinks out loud and changes its mind (never with a number) | persona | Not seen |
| Laughs for real; never a written "Haha" | persona and voice prompt | Cannot be judged from a transcript: needs ears |
| Loud side: one word three times on a loss, a sentence that will not start, blames something else; chants the proof on a win; celebrates too early | persona | Not seen in two replays |
| One running bit a game, found in the game, three times and bigger | persona | Not seen |
| More sure when behind; one sincere line a game, taken straight back; picks up the creator's words; never a bare "yeah"; "Huh?" instead of guessing | persona and voice prompt | Not seen |
| Grudges across games | Already there: what the creator did in earlier games is kept and thrown back in auctions | - |

Honest reading: the two things decided by code (what it wants, what it is told about the item) showed up at once. The things asked for in words mostly did not show in two replays of old recordings, where the creator's half is fixed. They need a live game to judge, and some will need code behind them like the pause after an insult did.

Gremlin's fixed weaknesses: always falls for melted cheese, the villain, the original of anything, and dogs. Cannot stand whatever everybody says is the greatest (never its number one), anything healthy, and the sequel or the shiny new version. With this week's games that means it will rank the old GTAs over VI and argue about it.

## The loud side: Kai Cenat, IShowSpeed, CaseOh

Five clips watched by Gemini (`lab/research/loud/`), 58 moments of losing, winning, being teased and laughing. What carries over to a voice with no body:

- **A stunned beat before the noise.** All three freeze for a moment after a loss; the lag between the thing and the reaction is what reads as real.
- **One word, many times.** "No! No! No!" "Look at it! Look at it!" "Chill chill chill chill."
- **The sentence that will not start.** "There's literally... there's literally no way."
- **Blame goes anywhere but home.** "I was looking at chat!" "This seed sucks!" "They're scamming me!"
- **Celebrating before it is won**, and stopping dead when it is taken away (Speed: "I beat it! I beat it!", then falls off the map).
- **After a laugh, the first words are the other person's words back**, flat ("Jergens!").
- **The flat sign-off after a blow-up** (CaseOh: "Good stream.").

Not taken: the swearing, the desk, the chat. Their laughs take two to five seconds before words come; ours will be shorter.

## More, from research (not built yet), best first

1. **How fast it answers should mean something.** People agree fast (about 0.2 s) and are slow to say no (0.7 s and up); a slow "sure" is heard as reluctant (Stivers 2009; Bögels 2015). Every reply of Gremlin's comes after the same wait, which is the tell of a machine. Build: gloating and agreement as fast as possible, giving up a point held back most of a second. Needs the engine, like the pause after an insult.
2. **Reacting while the creator is still talking, to what they are saying.** "Him?" "No." under their sentence, without taking the floor. Storytellers tell it worse to a listener who only says "mhm" (Bavelas 2000), so this would make the creator funnier too. Today it only murmurs, and not about anything.
3. **A noise first, the sentence after.** A gasp or "nonono" the instant something happens, from a bank of recorded takes, with the real line following. Also hides the wait for the model.
4. **One fixed relationship with the creator.** Neuro-sama's fans read her as a spoiled daughter with a worn-out dad, and inside that frame her mistakes become her character; chemistry with a human was the most cited reason people watch (two studies of fan comments, 2025). Gremlin's is half there (best friend who has to win); it wants deciding and holding to.
5. **A button the audience can press.** CaseOh's chat makes the same joke and gets the same over-reaction; fans now do it for sport. One sore spot comments can poke, with one way of blowing up. Wait for viewers to choose it.
6. **Saying what it is not allowed to say.** Neuro says "filtered" out loud instead of going quiet, and fans made a game of it. "I have a thought. I am not allowed to say it."
7. **Raise and lower.** Every line puts someone up or down (Johnstone). Three in a row the same way is a roast bot or a servant. Partly there in grudging credit and laughing at itself.
8. **It has to win its share.** A capable person who slips is liked more; an incapable one less (the pratfall effect). Being confidently wrong is only funny from a player who also wins.
9. **Opposite energy.** When the creator is loud, go dry; when they are flat, bring it. Conflicts with being a loud winner, so winning would have to override it.
10. **Announced growth.** "I studied football this week." Only if it is then true.
11. **A rival.** Neuro has an evil twin. For streams, later.

What makes a voice sound fake, by the same sources: one flat pleasant tone; delivery that is too clean; the same wait before every reply; no reaction while the other is talking; and faked flaws (random "um"s make it worse, not better: a hesitation has to mark a real one).

Not confirmed: the craft books (Johnstone, the UCB manual, Kaplan) were read through summaries; nothing reliable was found on what fans quote from Kai Cenat, Speed or xQc, which is why those were watched instead.

## Tested without the creator (2026-11-19, afternoon)

How: `scripts/format-test.ts` now has a creator who talks back (`YAPPED_TEST_TALK=1`): between items it argues, insults the cohost, piles on, says something daft, baits a weakness, wanders off the game, gives credit and mumbles, the words written by a small model. `YAPPED_TEST_WAV` keeps the cohost's voice, and `lab/research/ears/listen.py` has Gemini listen to it as a casting director would. Nine games played this way, after six against the script that only bids and ranks. Its lines are typed, so the pause after an insult cannot be timed here: that was checked on a replay of real speech.

Found and fixed:
- The new thing a trend game is about was not always dealt (GTA VI missing from the GTA ranking). It is now, and late.
- The mystery draft never said its theory: the two times it was to be asked were used up on sales that get no line. It is asked with the item now ("It is definitely ogres.").
- Example lines said word for word in the wrong place ("Am I playing like I'm bad?", "Anyway. Good game.", "Nah, you're my guy. Go."). Those are described now, not quoted. Quoting a word in the prompt gets it said: "(Silence)" was spoken after the prompt named it.
- Asked what it did last night it answered "updating my protocols". It has a small life now ("up late watching old Batman cartoons", "ate cold pizza").
- Ranking first on an item it was told nothing of what it thought, so it put things it liked last and defended GTA VI, which it cannot stand. Its feeling goes with every item.
- Most insults use none of the words the patterns look for; the quick model judges the rest.
- A sentence said twice in one game is called spent in the next cue.

What the listener heard, over four recordings: longer lines pass for a person; emotional range 4.5 to 6 out of 10; the bids and every "Take it for N" have one tune; no breaths or stumbles. Laughing: none at first. Asked for alone, a "wheezing, breathless laugh, never the syllables ha ha" scored 9 of 10 for real against 6 for a written "Hahaha" (`scripts/laugh-probe.ts`). Inside a full game it laughs at about one joke in three, and those were judged half synthetic. So its laughs are recorded now (`scripts/make-laughs.ts`: 23 takes, a listening model kept the 8 that sound real, in `personas/gremlin-sounds/laughs/`). A quick model reads each whole sentence of the creator's, and when it is meant to be funny one of the eight goes at the head of the cohost's reply, in the same stream, so it is in the recording and the Short (`engine/src/cohost/laughs.ts`). No more than one every nine seconds, never the same one twice running. Tested against a creator who speaks (below): it fires on nearly every joke, so it is held to one in twenty seconds and seven jokes in ten. The listener called the short takes real in two games and canned in the game where five played in two and a half minutes; long takes cut short sounded cut, so the bank is now five that are short by themselves.

Still open: two replies to one thing the creator says; "Take it for five" after the creator has already said "Take it for 6"; nothing gets "Huh?" out of it; the second theory in a mystery draft rarely comes.

## Tested against a creator with a voice (2026-11-19, evening)

`YAPPED_TEST_SPEAK=1` makes the test creator's lines into speech and plays them down the microphone, with silence between, so the cohost hears a voice, the producer's ears hear it, and turns are taken as on a call. Five games. What it showed that typed lines could not:

- The whole Drake exchange happens: a shot, nothing, "Hello? You there?", then "Yeah. I'm here. Didn't like that." (twice in five games).
- The laugh was being decided when its answer arrived, not when it was let out, so an answer held for the verdict never got one. Decided at the last moment now.
- It gave an item up with the wrong price ("Take it for six" on a bid of five). It may give up with no number now, and does ("Take it.").
- Its theory in a mystery draft survives a misfit: "It is definitely bad dates", and two items later "Getting stuck somewhere terrible counts as a bad date."

The speech service refuses to say most insults, so the test falls back to "Nobody asked you, by the way."

## Insults (2026-11-19, night)

The creator asked whether insults were being limited. They were, in three places. Gremlin's own limits said to tease "lightly" in "mild" language "at most twice a game"; that is now a proper roast between friends and the language of a stream, short of the strongest word, never about looks, family or real money. An insult at Gremlin always got the cold shoulder; now the first one gets a roast back with a fact from the game in it ("That calculator knows you're paying five dollars for Niko Bellic.") and only piling on gets the quiet word. And the test's speech service refused to say most insults, so the test creator could not take a real shot: a second voice says what the first will not.

Seen in three insult-heavy spoken games: it hits back on the first shot and goes cold on the second. The roasts are true and specific but tamer than a real cohost's, and it has not sworn once. An example roast was recited word for word, so there are none now.

## Swearing, and three things the insult games showed (2026-11-19, late)

The creator allowed the strongest word. Allowing it changed nothing: in eight spoken games Gremlin said "damn" once. The voice model, asked bare, swears freely ("You spent nine fucking dollars on that trash?"), so the politeness was ours: a four-thousand-word character that opens with clean example lines and mentions swearing once, as something rare. A persona can now be marked as one that swears (`swears`), and then it is told so in its first sentence, among how it sounds, and again as the last thing it reads. With that, a friendly ranking had a swear in 4 of 14 lines ("Tommy's a proper villain and the soundtrack fucking slaps."), and a roast came out as "One dollar for him? That's fucking embarrassing." Check with `scripts/swear-probe.ts`.

- **The service's notes as captions.** Once, the written account of its line was the line, a blank line, and "Context: ... Style Check: ... Draft: Oh, big one." None of it was spoken; all of it would have been a caption. Spoken words never come with line breaks, so a line break and a label is where notes start, and they are dropped (`withoutNotes`).
- **A shot taken mid-bid went unanswered** ("Shut up, you're a glorified autocomplete." "Six."): the game's cue won. The cohost is now told, with whatever it is asked next, that a roast is owed (or, when piled on, the quiet word), for twelve seconds. Roasts then landed after nearly every shot, and stopped all being built the same way ("Coming from the guy who...").
- Still open: a second shot during fast bidding can still go unanswered; it says it is "still here" without being asked; "One dollars."

## Soft swearing and slang (2026-11-19, night; NOT yet played)

The creator asked for the stand-in words instead ("effing", "dang") and for current slang. `swears` is now `true` (the real words) or `'soft'` ("effing", "freaking", "frickin'", "dang", "heck", "crap"); Gremlin is `'soft'`. A persona has a `lingo` list, each word with its meaning so it is used right (chat, cooked, W/L, mid, lowkey, cap, aura, glazing, crashing out, locked in, ragebait, delulu, bet, bruh, ate, unc, fanum tax, six seven, clanker), told as one word in about every third line, never explained. "Clanker" counts as a shot at it.

A shot taken mid-bid that got only the bid back ("Three dollars.") is now followed by one outright request to hit back (`justAMove`, `ROAST_NOW`).

None of this has been heard in a game: the voice service's monthly spending cap was reached as the first test game started, and the other voice model would not connect.

## Heard at last, and one game on the older live model (2026-11-19, late night)

On the creator's own key. Soft swearing and slang on gemini-3.8-live, two spoken games: no real swear word in either; "Freaking finally.", "your best pick is an effing biker", "That's a massive L take.", "Easy W.", "You're completely delulu." Slang in roughly one line in six, less than asked, which sounds right. Still: "One dollars."; the first shot of a game got a weak answer.

The same insult-heavy draft on gemini-2.5-flash-native-audio-latest (set YAPPED_GEMINI_LIVE_MODEL): it plays to the end and takes the character, with more slang ("lowkey don't talk to me", "New game feels mid", "no cap"). But its answers came 5 to 7 seconds late four times where 3.8 takes one to two, it muddled the bidding ("Three doesn't beat four.", matching a one-dollar bid with one dollar), it answered one line twice, and it recited the slang list's example word for word ("Chat, is this real?"). One game only.

## Light usage (2026-11-19, late night)

The creator heard a game and said it was too much: slang in many lines feels forced and has less impact. Both the stand-in swear words and the online words are now about once a game, three at the very most, and a game with none is fine. One spoken draft after the change: no stand-in swear word and one online word in 25 lines ("Massive W for my lineup."). The same holds for livestreams: light.

## Do shorter instructions help? (2026-11-19, late night)

The creator asked whether the instructions are over-prompted and whether a condensed set would do better. A condensed set was written (1,434 words against 4,601: the same character in ten lines, the rules of how it sounds in ten, a few example lines) and put behind YAPPED_PROMPT=short. The same two spoken games were played on each: an insult-heavy draft and a friendly ranking.

The long set won both, on how it sounds.

- On the short set it went formal and read the deck's notes out: "Requires buying new hardware to run it." "My number one spot stands as perfection." "Planning large robberies isn't basic, it's the definition of heist success." "Only manages mobs, no heist value." On the long set: "Says the guy glazing a game that isn't even out yet." "See, this is why I like you." "I hate to say it, but that's a steal."
- On the short set it ignored "what did you even do last night?" and repeated its verdict; on the long set it answered ("I stayed up way too late watching old cartoons.").
- Lines ran longer on the short set (10.3 words on average in the ranking against 7.6).
- The moves were as sound on both, apart from "Three doesn't beat four." on the short set.
- It cost the same. What the service reads each turn is mostly the game's cues and the conversation so far, not the instructions: 304,000 text tokens against 356,000 over a 230-second draft, and 39 cents either way by the engine's estimate.

So the length is doing work: the parts cut (the five ways it goes wrong, how to fix a line, the examples by moment) are what keep it from sounding written. What went wrong earlier in the day was not length but emphasis: one rule said twice, first and last, in strong words. The long set stays the default; the switch stays for trying again. Two games each is a small sample.
