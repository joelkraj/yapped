# What game themes are drawing views

Read on 2026-11-16 from the Shorts pages of four reference channels (the 40 to 48 most recent Shorts each, titles and view counts). The planner (`engine/src/plan.ts`) reads this file when it picks themes for new games, so keep it current and keep it short.

**How far to trust it:** one snapshot, one day. Views are not adjusted for a video's age or the channel's size, so compare within a channel, not across. A theme that worked once is a lead, not a law.

## This week's topics come first (2026-11-19)

The planner now looks up what everybody is talking about this week (`engine/src/trends.ts`, a searching model, kept a day and a half in `projects/_plan/trends.json`) and puts at least two of every three new games on one of those topics: a series with a new entry becomes a blind ranking of every entry, a new release with a cast becomes an auction built from its world, a casting or a nomination list becomes a ranking or an auction of the people in it. The deck writer is told what is new, since it cannot know. `npx tsx scripts/trends.ts --plan` in `engine` shows the topics and what the planner would make of them; `scripts/write-deck.ts` writes one by hand.

## Rules of thumb from the scripts (2026-11-19, see `what-works.md`)

- **The test for a theme: can a stranger take a side without knowing anything?** Everyday things beat anything that needs knowledge of rosters or lore.
- **For an auction, build ONE thing from its parts** ("build the better burrito", "bunker", "car", "school lunch", "backyard"): on Makeshift these have a median of 2.7M views against 875K for "a team of" members of a category (rappers, cities, TV shows, golf courses).
- **Food first.** Auction Shorts about food: median 3.0M. Everything else: 961K.
- **"A team of" only for the very biggest fandoms** (Avengers 11M, Pokémon 7.9M, World Cup 7.5M). Niche ones are the bottom of the list: Mario Kart courses 68K, golf courses 146K, Minecraft blocks 217K, WWE roster 391K.
- **Which game:** Who Am I and the mystery draft (category hidden from the players) are at the top on every channel that plays them. Blind ranking and Top 10 are near the bottom on every channel that plays them.
- **For a mystery draft, a category in which a wrong pick is a disaster** (role models, things to bring to a fight, holidays, who you would let date your daughter): the Short is the player finding out what they bought.

## The Last Picks (@lastpicksofficial): the closest channel to ours

Two or three friends, auction drafts and guessing games. Formats we already have.

| Views | Theme | Format |
|---|---|---|
| 10M | (muted auction, category hidden from the players) | mystery draft |
| 8.3M | "Nuclear bomb vs coughing baby": absurd things that fight each other | mystery draft |
| 2.8M | Made-up holidays ("national shower with your friend day") | mystery draft |
| 1.7M | Villains ("Does Lord Farquaad solo?") | mystery draft |
| 1.4M | Sports to build around ("Is pickleball the greatest sport?") | build your perfect / auction |
| 547K | Cartoon characters ("Does Aviva solo?") | mystery auction |
| 378K | NBA players nobody has heard of | draft |
| 251K | Superpowers ("Is shape shifting overpowered?") | mystery draft |
| 202K | Celebrities ("Is Saucy Santana underrated?") | mystery auction |
| 199K | Film and cartoon protagonists ("Is Thor the strongest protagonist?") | mystery auction |
| 180K | Best feelings ("Is sleeping in class top 5 feelings?") | auction |
| 166K | Food | guessing scale battle |
| 134K | Who you would let date your daughter | mystery auction |
| 93K | The year something happened ("Was America founded in 1685?") | guess the number |
| 87K | Places for a first date ("a sewage plant") | mystery auction |
| 75K | The ideal roommate | draft |

What did poorly there: narrow NFL questions (18K to 54K each, many of them), "Build your perfect pool" (4.4K), salary and weight guessing (18K to 31K).

## Banter TV: the same games in India, bigger numbers

| Views | Theme | Format |
|---|---|---|
| 9M, 4.5M | "Who am I" with famous people | who am I |
| 1.6M | Bollywood auction (film stars) | auction |
| 1.5M | Countries for World War 3 | draft |
| 1M, 720K | "Anti draft": guess the category from the picks | mystery draft |
| 970K | Surprise draft | mystery draft |
| 215K | Anime characters | auction |

## Full Squad and Barely Friends

Not our formats (imposter games with food, "red flag or green flag" with a guest), so they say little about themes. One thing carries over: Barely Friends' top Shorts (1M to 19M) are all about dating and judging a person, the same pull as "who would you let date your daughter".

## What this says about picking a theme

- **The category hidden from the players is the strongest format.** The top five on The Last Picks are all mystery drafts.
- **Everyday and absurd beats expert.** Made-up holidays, feelings, first-date places and things that fight each other out-drew every sports-statistics theme. A viewer needs no knowledge to have an opinion.
- **Characters with a fan base work**: villains, cartoon characters, superheroes and superpowers, anime, film stars.
- **Dating and judging people** pulls views on two channels.
- **Avoid narrow sports knowledge** (one league's draft class, one player's stats) and builds nobody argues about (a pool).
- **Who am I works best with famous people and characters**, not objects.

## Themes worth trying next

- Mystery draft: villains; cartoon characters; superpowers; made-up holidays; best feelings; worst places for a first date; things that would win a fight; who your daughter can date (celebrities); countries to have on your side in a war.
- Who am I: famous people; anime characters; film villains.
- Blind ranking: villains; feelings; holidays; cartoon characters.
- Guess the number: the year something happened.
- Guessing scale battle: food; fruit.

## Titles

The Last Picks titles almost all follow one shape: a provocative question about a single pick, with three question marks. "Does Lord Farquaad solo???", "Is pickleball the greatest sport of all time???", "Would you let Clav date your daughter???". The pick that sounds wrong is the hook.

## Things newer than the models know (2026-11-19)

The models that write a deck and play it stop knowing about a year back. A ranking of GTA VI's story missions, asked for on the day it came out, would have been invented, and the cohost spoke of the game as not yet out. So every themed deck is now looked up on the web as it is written (`lookUp` in `engine/src/trends.ts`, the searching Gemini model, about half a minute): the real things for the theme with two or three true facts each, and what has happened in the last year. The writer builds from those names; the facts stay on each item (`facts`) and the cohost's argument notes are written from them; the news goes on the deck (`news`) and into what the cohost is told at the start, with "never talk about it as something still to come".

First deck written this way: `rank-gta-6-story-missions-cd0a` (ten named missions, three facts each). Played once, spoken: it argued from the missions ("Prison bar brawl, I'm in.", "You put Buck Me at one when it needs a dialogue choice to share savings?") and never called the game unreleased. The facts are whatever the search found on day one and have not been checked by a person.
