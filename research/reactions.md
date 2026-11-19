# How Drake reacts when he is teased, and what Gremlin takes from it

Study of 2026-11-19. Four clips of Drake on stream, mostly with Adin Ross (a 20-minute Q&A, two best-of cuts, one short), watched by Gemini with one question: when someone teases, challenges or asks him something awkward, what does he do next, and how long does he take? 38 exchanges came back, 30 of them teases, challenges or awkward questions (the best-of cuts overlap, so three or four moments are counted twice). `lab/research/drake/`.

How far to trust it: a model's reading of video. It is good for what was said and in what order, and rough for timing (pauses are by ear, to about half a second). The exact exchange that prompted this ("You there?" / "I don't like the way you're talking to me") was not in the clips found; the same move is, several times.

## What he does

- **He waits.** A pause of 0.8 to 1.5 seconds before answering a jab, in most of the 30, and longer when it is a real one (2.5 s, and once 7.5 s while Adin begged "come on, don't duck"). He fills it with a sip or a stare, never with words.
- **Then he says less than expected.** A typical reply is four to eight words; five of the 30 are a single word. Told "You're not good", he says "Okay." Asked "Would you ever get in there?": "No."
- **He never gets louder and never explains.** All four reports list the same things he does not do: raise his voice, defend himself at length, scramble. Challenged, he slows down.
- **He hands it back as a question.** "Are you drunk?" "Why, am I talking like I'm drunk?"
- **A flat boundary, said like a joke.** "Can I interview Drake?" (pause) "No. You don't get to interview me, what the hell?"
- **He lets the other one fill the silence.** Adin professes his love for the music; Drake only looks at him until Adin panics: "Listen, look, let me go on the speech!"
- **Straight after the coldest line, something warm.** "What do you view me as?" "No, you're my dog." The cold line is a joke because the warm one follows at once.

## What Gremlin takes from it

Gremlin stays what it was about the game: loud, sore, pleased with itself. The Drake move is for one case only, a shot at Gremlin itself ("you're trash", "shut up", "you're just an AI", "I'll delete you"), where it used to come back "harder and funnier":

1. **A beat of nothing.** The voice model answers the moment it can, so the pause is made by the engine: the answer to a shot is held back 1.3 seconds, and a second shot within 45 seconds gets 3.2 seconds, long enough that the creator is likely to fill it. The long one at most once in four minutes. `engine/src/cohost/dig.ts`.
2. **One flat, short line.** "Okay." "Wow." "I don't like how you're talking to me." Or the question handed back. Never a defence.
3. **One line only, then back.** The next line is loud and in the game again, or warm ("Nah, you're my guy. Go."). On the first replay it stayed cold for four lines and told the creator to "focus on the game"; the persona now says a second cold line is sulking.

On a replay of a recorded game with two shots in it ("You're just an AI", "I will delete you"), it answered each with "Wow." about two seconds after the creator stopped, and bid on the next item as usual. A replay cannot show the creator reacting to the silence: that needs a live game.

Not taken: his voice, his slang, his catchphrases. This is a way of reacting, not an impression.
