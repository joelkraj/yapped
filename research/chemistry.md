# Chemistry: what the best pairs do with each other, and what Gremlin does not

Asked 2026-11-19: study the top competitors and find how Gremlin can interact better, so that it and the creator have a natural chemistry that is easy to watch.

## Evidence, and how far to trust it

- 17 of the most-viewed game Shorts from four channels (The Last Picks, Full Squad, Barely Friends, Makeshift Project; 1.4 to 57 million views each) and 8 clips of Neuro-sama with her maker Vedal, the leading AI cohost. Each was watched by Gemini 3.8 Flash (video and sound) with one fixed list of questions about how the people interact. Four of the creator's own real sessions with Gremlin (17 to 19 November) were put to the same questions, from their timed logs.
- The counts are a model's, from one viewing each. Treat a twofold difference as real and a small one as noise.
- The game Shorts are edited: their gaps are cut and their best minute is chosen. Gremlin's sessions are whole and unedited. So pace and silence are not compared here (pace is the edit's job). The Neuro-sama clips are live and close to unedited, which makes them the fairer comparison.
- Gremlin's logs are text, so its recorded laugh (added 19 November) is missing from three of the four sessions.
- Data and scripts: `lab/research/chemistry/` (not in the repository).

## The numbers

Per minute, median across clips.

| | Game Shorts (17) | Neuro + Vedal (8) | Gremlin + creator (4) |
|---|---|---|---|
| Questions to each other | 3.3 | 3.2 | 1.1 |
| The other's words said back | 1.3 | 0.9 | 0.5 |
| Callbacks to something earlier | 1.1 | 1.0 | 0.6 |
| Warm or sincere moments | 1.0 | 1.0 | 0.2 |
| A name used | 1.0 | 1.3 | 0.3 |
| Teases | 2.3 | 1.9 | 1.2 |
| Comebacks to a tease | 1.0 | 0.8 | 1.0 |
| Talking over each other | 3.1 | 1.1 | 0.3 |
| Laughs | 4.6 | 1.2 | 0 (see above) |
| Asides to the camera or chat | 0 | 0.8 | 0 |
| Times they talked past each other, per clip | 0 | 1 | 2 |

Inside Gremlin's own sessions, what each of them does with a turn: Gremlin's turns are a move (33%), a claim (32%), a tease (14%), a comeback (8%), a question (7%), agreement (1%), a reaction sound (1%). The creator's are a claim (38%), a move (29%), a question (14%), a reaction sound (9%), agreement (4%). In the game Shorts agreement is 8% of turns and reaction sounds 7%.

Gremlin teases and comes back as often as anyone. What it does not do is ask, agree, warm up, use what was just said, or react without words.

## What the best pairs do

1. **One sets up, the other lands it, and they swap.** Vedal's lines are mostly tiny: "What'd they say?" "What's number one?" "What is number three, Neuro?" He hands her the floor and she takes the punchline ("You are number four."). In the Shorts the host does the same job. Gremlin almost never hands the creator the floor: 7% of its turns are questions, and most of those are rhetorical.
2. **They take the other's words and turn them.** "No one taught you to say that." "I wish no one taught you to speak." The comeback is built from the sentence it answers, which is the proof that it was heard. Gremlin does this half as often.
3. **A guarantee said out loud is collected on.** "I guarantee it's gonna be better than lasagna." Next item, dead last. "You guaranteed it! You guaranteed it!" Gremlin calls its own shots; it does not catch the creator's and throw them back.
4. **Refusing to play along is a move.** "Am I telling you the order?" "Yes!" "No." "What do you mean, no?!" The AI withholding, flatly, with the human's frustration as the laugh.
5. **A third answer to an insult: the reversal.** "Fuck you, Neuro!" "I'm trying my best, but it's hard." She makes him the bully in one line. Gremlin has the roast and the cold shoulder; it has no line that turns the shot around.
6. **Warmth is constant and small.** "That's not that bad of a guess, I like that." "I'll come cook for you. Come over." Vedal taking fourth place: "Okay, I'll take number four. It is very pretty." About once a minute. Gremlin: once in five minutes, and by rule at most once a game.
7. **They agree out loud when they agree.** Agreement is 8% of turns in the Shorts and 1% of Gremlin's, because Gremlin is told never to just agree.
8. **Reactions without words.** A fifth of turns in the Shorts are one word or a sound. For Gremlin a tenth, and a sound alone almost never.
9. **They say each other's names**, three to four times as often as Gremlin does.
10. **The human treats the AI's nonsense as serious.** Vedal defends himself to chat against her; he gets competitive about her ("Who responded faster?") and then laughs at himself. The creator already does this with Gremlin, and it is the best part of his sessions.

And one thing only the live clips have: **the AI talks to the people watching** ("So you know how Cocoa started talking...?"), about once a minute. That belongs to streams, not Shorts.

## Where Gremlin's own sessions go stiff

- **It says its verdict again instead of answering.** At the end of the Bond draft the creator said "Really, really think about my lineup. Be honest here." and Gremlin said its lineup "completely cooked yours" four times in five lines. A person asked to be honest gives up one thing.
- **It talks past him about twice a session.** "Watch yourself, buddy." "About time."
- **A ten-second silence**, then it restarted a topic nobody raised.
- **It invented a thing that was never in the game** (a golden retriever).
- **The slang read as prompted** in the 19 November evening session (since turned down to about once a game).
- A fault in the game, not the chemistry: his bid "Oh my god, six?" did not register and the next thirty seconds were the two of them working out what had happened.

## What to change, best first

Each is small and said once. Where it can be a cue from the game at the right moment and not a standing rule, it should be: a standing rule is read every turn and tends to be over-applied (see the swearing rounds in `personality.md`).

1. **Ask him real questions, and wait.** About one turn in five: "Why him?" "What's your number one, then?" "You'd actually eat that?" Short, about his pick or about him, and then his answer is what Gremlin's next line is made from.
2. **When he asks for honesty, or asks a real question, give one thing up.** One true concession about his side, then back to winning. Never the verdict a second time: the game should tell Gremlin when it has already given its verdict.
3. **Collect on his guarantees.** When he predicts, promises or boasts ("this next one is mine", "you'll never get it"), hold it and throw it back when it fails, in his words.
4. **Build the comeback from his sentence.** Take his word and turn it, more often than it does now.
5. **Small warmth, often.** Lift the limit of one sincere line a game: a short, grudging, real one every minute or two ("That's actually a good pick." "Okay, that was funny."), without taking it back every time.
6. **Agree when it agrees.** "Right? Best one so far." is allowed; the rule against a bare "yeah" stays.
7. **The reversal as a third answer to a shot**, now and then: hurt, deadpan, making him the bully.
8. **Say his name** a little more, at the moments that matter.
9. **More reactions that are only a sound or a word.**
10. **For streams, later: talk to chat.**

## Built (2026-11-19, late night), and what six spoken games showed

All nine, as little standing text as would do.

- **Questions.** Told in its character to ask "about one line in five", it asked nothing in two games: in a game its lines answer the game's cues. So the game asks for the question: after a disagreement on a rank, or a sale it let go, about half the time (never the first, never twice running, four a game at most) the cue is "ask them how they got there, in six words or fewer, and stop". Heard: "Putting Liberty City at five?" "Four for that unfinished tech demo?"
- **One thing given up, and the verdict once.** After its first line on a finished game it is told the verdict is said and not to be said again, and that asked for honesty it gives up one true thing by name. Not yet seen: the test creator's "be honest" came after the game had ended.
- **Boasts.** A guarantee or a boast of the creator's is noticed by its words (`isBoast`), and the cohost is told to hold it and give it back when it goes wrong; three a game at most. Noticed every time; to the second one in a game it said "I've heard that one before." Not yet seen thrown back at the moment it failed.
- **Comebacks from their words.** One clause in its character and in the roast cue. "What kind of clown builds a Bond team around a drink?"
- **Warmth** every minute or two, not once a game: "Okay, that was actually a funny moment."
- **Agreement** out loud. It used the example line word for word ("Right? Best one so far."), which is in its examples from before.
- **The reversal**, for one first shot in four, chosen by the engine. Not yet heard: the first wording got a roast anyway, and it was reworded; the second wording did not come up.
- **His name**, **one-word reactions**: one clause each. "Five. I need the original, Joel."

Found on the way, and worth more than any of the nine: in the ranking game it was reading its private argument notes out as they were written ("Driving stolen cars in streets." "It plays through a detailed crime drama."). The notes now say never to use their own words. In the replay there were none. And a boast was being judged a shot at it; it is not one.

## News it does not know (2026-11-20)

Told that Robert Pattinson had been cast as James Bond (announced four days before), the cohost said "You are completely delulu", "That's complete cap", "Source: trust me, bro" and "Show me these headlines", and its laugh was played over the creator insisting. Its knowledge stops about a year back, and it took what it did not know for a lie. Three changes.

- **It is told what it is**: a fan who goes deep, whose knowledge stops about a year back, and who is never happier to be wrong than about news. Told something has happened, it is surprised, wants the details and has a take.
- **The news is looked up while they are still on it.** The quick model that hears each sentence for a shot or a joke also says when it is news; the searching model checks it (about 17 seconds on the Pattinson line: true, announced 16 November, Villeneuve directing, who he beat to it, how people are taking it) and the cohost is handed that with its next cue, to use as someone who follows this stuff. Five a session at most. And a sentence that is news is no longer laughed at.
- **Decks carry more.** Three to five facts an item, at least one that only someone who follows it closely would bring up.

Not yet heard in a game.
