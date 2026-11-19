# What works in the competitors' scripts

Research of 2026-11-19. The question: among the Shorts of the channels this is measured against, what do the most watched have that the least watched do not?

## Evidence, and how far to trust it

- **Makeshift Project**: 80 of its "$20 auction" Shorts with a turn-by-turn transcript (already on disk), each with its view count. Script features were measured and ranked against views. `lab/research/makeshift/works.py`.
- **The Last Picks, Barely Friends, Full Squad**: every Short's title and views (yt-dlp: 216, 517 and 1,841 Shorts). For The Last Picks, the 25 most and 25 least watched were downloaded (yt-dlp, audio and upload details) and transcribed here; 47 came out usable. `lab/research/others/lastpicks.py`.
- **54 Shorts watched by Gemini** (the best and worst of those three channels), each reported as hook, structure, best moment, ending, tone. `lab/research/others/watched/`, `moments.py`.
- Limits. Views are a snapshot and older videos have had longer; where an upload date was to hand, views per day were used. "Worst" on a channel with 49M-view hits is still half a million views. The watch reports are a model's reading of a video, good for what happened and weak for counts (it gave every Short an energy of 8). Nothing here is retention data: nobody outside those channels has it. Captions could not be fetched (YouTube refused every request), which is why audio was transcribed instead.

## 1. Inside one format, the script's pace does not predict views. The topic does.

Makeshift, 80 auction Shorts, 68K to 11M views:

| | Top third | Bottom third | Rank correlation with views |
|---|---|---|---|
| Length | 85 s | 82 s | 0.00 |
| Turns a minute | 44 | 46 | -0.08 |
| Words a second | 4.0 | 4.1 | -0.07 |
| Share of lines that are a bid | 39% | 42% | -0.13 |
| Seconds after the last item | 7 | 12 | -0.17 |
| Seconds an item | 14 | 31 | -0.23 |

Every one of their Shorts is cut to the same pace, so pace cannot tell them apart. It is the price of entry, not what wins.

What does tell them apart is what is being built:

| | n | Median views | Over 2M | Under 500K |
|---|---|---|---|---|
| ONE thing built from parts (a burrito, a bunker, a car, a school lunch) | 44 | 2.7M | 68% | 5% |
| A team or lineup of members of a category (rappers, cities, golf courses, TV shows) | 37 | 875K | 19% | 30% |
| Food | 32 | 3.0M | | |
| Not food | 49 | 961K | | |

The "team of" Shorts are mostly older than the "build" ones, so some of this is the channel growing; among the newer 300 uploads it is still 2.7M against 961K, on five "team" Shorts. The exceptions at the top are the three biggest fandoms there are: Avengers 11M, Pokémon 7.9M, World Cup 7.5M. The bottom twelve are all niche: Mario Kart courses 68K, golf courses 146K, Minecraft blocks 217K, WWE roster 391K, NY athletes 497K.

Why it would be so: every viewer has eaten a burrito and has an opinion about what goes in one. Nobody needs to know anything to take a side.

## 2. Which game matters more than how it is played

Median views by game, on each channel (not comparable across channels):

| Channel | Best | | Worst | |
|---|---|---|---|---|
| Full Squad (1,841) | Who is lying | 2.2M (n=330) | Top 10 | 37K (n=6) |
| | Guess your X (card on the head) | 1.3M (n=476) | Rank | 68K (n=10) |
| | | | Draft | 79K (n=4) |
| Barely Friends (517) | Who is lying | 1.45M (n=100) | Draft | 187K (n=6) |
| | Guess your X | 1.3M (n=165) | | |
| The Last Picks (216, median 21K) | Muted auction, category hidden | 135K (n=15, best 10M) | Impostor | 1.7K (n=3) |
| | Scale battle | 89K (n=3, best 482K) | Plain draft | 18K (n=23) |
| Makeshift (latest 100, from the earlier study) | $20 auction build | 1.8M | Top 10 | 269K |
| | | | Blind ranking | 349K |

Blind ranking and Top 10 are near the bottom on every channel that plays them. The card-on-the-head game and the hidden-category draft are at the top on every channel that plays them. Who is lying needs three or more people.

The Last Picks, the closest channel to this one, is a small channel (median 21K) with five Shorts over a million, and four of the five are the same game: the muted $20 draft where the players do not know the category. Of its 24 best, 12 are muted drafts; of its 23 worst, 1 is. Its worst are almost all NFL and NBA trivia.

## 3. The moment that carries a Short is someone confidently wrong, in front of a viewer who knows

The best moment of each of the 54 watched Shorts, labelled by kind:

| | Top (33) | Bottom (21) |
|---|---|---|
| A player confidently wrong, fooled or mistaken, and the viewer can see it | 70% | 52% |
| A clever line said on purpose | 12% | 24% |
| A feat (a quick right answer, a clutch) | 12% | 14% |

It is the staple everywhere and more so at the top. The examples are the whole lesson:

- 10M: he bids his money on Epstein, Stalin and Dahmer, then learns the category was role models.
- 8.4M: through the headphones he hears "fort" as "fork" and ends up in a fight to the death with a fork and a paperclip.
- 49M: asked the youngest age he would date, he holds up "14"; he had been given a different question.
- 38M: the impostor, bluffing about Messi, says "Tall."
- 31M: "there are only two animals in the ocean", then he guesses jellyfish.

Every one of those games is built so that the viewer knows something a player does not: the category, the card on their head, the real question. The cleverest line of the night is the best moment in one Short in eight. Nobody at the top is winning with wit.

## 4. How the top ones open, run and end

- **Open on the first item, with the game on screen.** First words of the 10M Short: "First up is Jeffrey Epstein." On screen: "Muted $20 Draft / They don't know the category: (Role Models)". The game was explained out loud in 7 of 33 top Shorts. First move within 2 seconds on the big channels.
- **Several short rounds.** Top Shorts on Barely Friends and Full Squad: 4 to 5 rounds of 11 to 18 seconds. Their worst: one round of 23 to 35 seconds.
- **They are not all a minute.** The Last Picks' best run a median of 143 seconds (its two biggest are 154 and 177); its worst, 95. Makeshift's auctions are 60 to 100. A whole game that earns it can run to three minutes.
- **End on the reaction, not the verdict.** The Last Picks' best end on a punchline or simply stop on the reaction to the reveal (10 of 15: "Oh my god." "And finally, you got Godzilla!"); its worst end on a winner being declared (9 of 12). The games differ between those groups, so this is a lead, not a finding.
- **The title is a question about the most arguable thing in it.** "Does Lord Farquaad solo???" "Is pickleball the greatest sport of all time???" 18 of The Last Picks' 24 best are a question; 7 of its 23 worst.
- **They like each other.** Every tone report, top and bottom, is "playful" and "teasing", with laughter (4 to 6 laughs a Short). None reads as mean.

## What this says to do here

In order of how much evidence is behind it:

1. **Play the two games that win everywhere: Who Am I and the mystery draft.** Both exist here. Both put the viewer ahead of a player, which is the moment in section 3. Blind ranking and Top 10, where most of the last days' testing went, are the weakest formats on every channel measured.
2. **Pick topics by one test: can a stranger take a side with no knowledge?** Build one thing from parts; food first; then a place to live in or a thing to drive. A "team of" only for the very biggest fandoms. Nothing that needs the viewer to know rosters.
3. **Let the cohost be the one who is wrong.** In the mystery draft, its theory of the category said out loud and held to; in Who Am I, its bad guess said with certainty. The viewer sees the card and the category. An AI that is sure of itself and wrong is the same moment as "Tall.", and it is the one thing those channels cannot do with it.
4. **Stop spending on live pace.** It does not separate their hits from their misses, and the cut supplies it.
5. **Cut the whole game, end it on the reveal and the first reaction, and title it as a question.** Up to three minutes when the game holds.

Not known from this: whether any of it holds for a human playing an AI. No channel measured does that.
