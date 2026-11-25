# Handover: where Yapped stands (21 November 2026)

Written for whoever picks the work up next. Everything here is on `main` at commit `375fe8c` unless it says otherwise. The detail behind each section is in `research/` (named below); this file is the map.

**Replay update (21 Nov):** Joel played all three games after this handover. The real baselines in `projects/_live-logs/` start at `04-29-10` (bunker), `04-32-50` (mystery lift draft) and `04-37-24` (Marvel, turn-based Who Am I), UTC. Gremlin's bids and tastes held up; all three endings pushed it to argue even after a point was settled. Current changes target those game cues, the premature Groot ruling and repeat questions, and voice playback/turn-taking. The next live comparison is against **these** sessions. No new audio verdict yet. Look for browser `playback-gaps` events in the next live log; these measure missing time in Gremlin's playback queue, not gaps in Joel's recorded mic.

**Second replay (21 Nov, UTC).** The next real logs start at `06-14-38` (Who Am I), `06-18-50` (mystery lift) and `06-24-47` (bunker). In Who Am I, Joel solved Hulk in eight and Gremlin solved Black Widow in five. The board waited for Joel's ruling. The recording cut off a premature question before its words played, but two identical taunts did play. In mystery, Gremlin praised the lift repairman, then refused to concede when asked. In bunker, the empty-court joke worked and the toilet-water joke got a second put-down. All six logged draft laughs accompanied words. No browser playback gaps were reported across 104 reply starts, and all three mic capture checks passed. These sessions predate the follow-up changes to the draft endings, laugh handling and single-card voice cues.

## Simulation checks after the second replay

On 21 November, synthetic Joel played all three games through the Gemini Live connection. The bunker tests used the studio audio client in Chromium. The other tests used the engine socket. The local transcripts and price ledgers are in `lab/runs/polish-20261121-140300/` and `lab/runs/polish-mystery-final/`.

- **Build-off.** In one game Gremlin held the purifier and ten years of food. It credited Joel’s doctor and kept its vote for its own bunker under pressure. In a different deal Joel held the purifier and doctor. Gremlin gave him the win and stuck with it. Draft handovers on Gemini now wait for the complete generated transcript and check any recognized quoted price against the standing bid before the studio plays it.
- **Mystery.** One replay caught Gremlin awarding the round to the repairman, then switching to Shrek on a straight request for its vote. The engine now reminds it what it actually said when asked again. In the repeat it voted for Joel’s repairman. The two microphone punchlines each got one recorded laugh and no spoken follow-up. We removed the written victory cheers and fixed the timing that used to let Gemini’s extra words through.
- **Who Am I.** Joel’s repeated opener counted once. He solved Ant-Man in three and Gremlin solved Hulk in twelve. Joel’s yes or no settled each spoken guess. A second match turned up an old tool response replaying an already-asked question. After fixing the replay and the timeout that could prompt a second guess, the final opener check had four different clues, four deliberate waits for Joel, and no repeat.
- **Bunker follow-up.** One replay found Gremlin mixing up which board held food and movies. A request for its vote now also supplies each player’s picks. A two-card check put the empty court on Joel’s board and the purifier on Gremlin’s. It kept those straight, defended clean water when pressed, and let both mic jokes end on a laugh. The basketball joke included a second sentence. The cooldown now starts when the laugh audio actually goes out.
- **Voice.** Chromium reported three gaps in one reply in the first bunker run, the longest 432 ms. The next 47 played replies across two full bunker games and the two-card check had none. The socket-only simulations have no browser playback telemetry. A real-mic session is still needed to judge how this build sounds in Joel’s room.

## What this is

One person runs a content brand from one app. The proof being built is **Gremlin**, an AI cohost that plays viral Shorts games against the creator (Joel) by voice, live. The end goal is daily 2 to 5 hour livestreams; Shorts are the validation step. The benchmark is to outdo the channels the games are copied from, chiefly Makeshift Project and The Last Picks.

- `engine/` Node + tsx. The live voice session, the games, the edit. Start everything with `pnpm dev` from the repo root; the studio is at http://localhost:5173.
- `studio/` the browser app the creator plays in (desktop and phone).
- `shared/` types shared by both.
- `personas/` Gremlin's character, art, recorded laughs, puppet and studio.
- `games/decks/` the decks (JSON) and their pictures.
- `research/` what was studied and why things are the way they are. Read these before changing behaviour.
- `lab/` and `projects/` are local only (not in git): research data, and recorded sessions.

## Rules the creator has set

- **Copy viral formats as they are; do not invent formats.** The work is in how Gremlin plays and how the Short is cut.
- **Match the reference edits as closely as possible.** Measure them; do not trust a model's description (see "How to check things").
- **Pace is the edit's job.** Gremlin never hurries the creator.
- **Swearing and slang are light:** stand-in words only ("effing", "dang"), about once a game, three at most. It must land, never forced.
- **Posting to public accounts is the creator's call.** Nothing is auto-posted. Sessions recorded by tests are never cut or posted.
- **Ask before anything leaves the machine.** The creator's video is cut out locally for that reason.
- **Never `rm`.** Move things aside instead. Other sessions may be working in the same checkout: stage your own files by name.
- **Keys** live in `.env` at the repo root, which wins over system environment variables. Never print them. The Google key in `.env` is the creator's own; a different, unknown key is set system-wide and must not be used (it is someone else's and is capped).
- Commit on `pictures-den-body`, push to `origin`, and push to `main` when the creator has asked for the work to be playable (they have, for this stretch).

## The three games

Chosen by views on every channel measured (`research/what-works.md`). Blind ranking and Top 10 are near the bottom everywhere and are parked.

| Game | In the engine | Reference | Live play | Edit |
|---|---|---|---|---|
| **Build-off draft** ("Who can build the better X with $20") | `game/blind-auction.ts`, `style: draft`, not secret | Makeshift | Most tested. Played live by the creator several times | Closest to the reference. One real session rendered end to end |
| **Mystery draft** (they do not know the category) | same file, `secret: true` | The Last Picks, "Muted $20 Draft" (Makeshift does not make this) | Played live a few times, on older builds | Layout built; only tested on an old dim recording. Not seen on a good one |
| **Who Am I** (card on the head) | `game/who-am-i-turns.ts` (a turn at a time) | Makeshift's "Who Am I?!" | Three sessions on 21 Nov, with real faults (below) | Built and rendered for one round; three rounds cut and not rendered |

### Build-off draft
- Works: bidding by voice, giving an item up, the reader, wants (what Gremlin will fight for), boasts held and thrown back, roasts.
- Fixed 20 Nov, **not yet replayed live**: a groaned bid ("Oh my god, six?") counts; a bid Gremlin heard and the board missed is entered; "one dollars".
- Known and open: Gremlin sometimes echoes the creator's number ("6." "Six.") before giving up; a second insult during fast bidding can go unanswered.

### Mystery draft
- Gremlin states a theory of the category and holds it (`theoryDue`), which is the moment the format runs on.
- Edit layout exists (below) but the lower half of the frame is empty table, and the lists were enlarged without a re-render.

### Who Am I
- Played a turn at a time: the creator guesses until they have it or give up, then Gremlin guesses. **One card each** (forced; decks still say `rounds: 3`, which is ignored outside tests; `YAPPED_WHO_CARDS` overrides).
- Faults seen on 21 Nov and fixed the same day, **none replayed**:
  - Gremlin asked a question about itself on the creator's turn ("Do I fly?"). It is now told at once if it does.
  - It answered wrongly (Black Panther and Deadpool "have no powers") and argued when caught. Each card now gets a checked fact sheet written by Sonnet before the game (`SHEET_WRITER`), and Gremlin's character says a wrong fact is owned in one line.
  - The creator did not know whose turn it was. The screen now says so.
- Still open: Gremlin miscounts questions out loud ("ten" when it was seven); it offered a hint and charged a question for it; the voice connection dropped four times in one session (cause unknown; renders running at the same time may have contributed).

## Gremlin's character

Source of truth: `personas/gremlin.json` (traits, examples, limits, `always`, `lingo`, `brief`) and `engine/src/cohost/persona.ts` (how the prompt is built). The voice prompt is about 4,600 words. A condensed version (`YAPPED_PROMPT=short`) was tested and lost on both games, so the long one stays. History and evidence: `research/personality.md`, `research/chemistry.md`, `research/reactions.md`.

What it is like now:
- **Wants to win, likes the creator.** Fast, blunt, sure of itself. Most lines are four to eight words.
- **Fixations that hold across games:** falls for melted cheese, the villain, the original of anything, dogs; cannot stand the obvious favourite, anything healthy, the new version.
- **When insulted** (studied from Drake with Adin Ross): the first shot gets a roast built from a fact in this game; a second straight after gets a pause and one quiet word; asked "you there?", it says it is and that it did not like that. One shot in four gets hurt feelings instead. The pause is made in code (`cohost/dig.ts`), not asked for in the prompt.
- **Laughs** with recorded takes (`personas/gremlin-sounds/laughs/`), played when a quick model judges the creator was being funny. **Off since 24 Nov** (the creator heard it as canned and asked for it gone); `laughs=on` on the session address turns it back on.
- **Chemistry changes of 20 Nov:** asks the creator short real questions (the game asks for them, about half the time after a disagreement); holds a boast to throw back; gives its verdict once; warmth every minute or two; agrees out loud; uses the creator's name.
- **A fan whose knowledge stops a year back.** News the creator tells it is looked up live (`checkClaim` in `engine/src/trends.ts`, about 17 s) and handed to it. It must never call news a lie.
- **Stubborn about opinions, not facts.**

Lessons that cost time:
- Quoting an example gets it recited word for word. Describe; do not quote.
- A rule stated twice, first and last, over-corrects. Add rules once and quietly.
- In a game, Gremlin's lines answer the game's cues, so a behaviour usually has to be asked for by the game at the right moment, not written into the character.

**A second way to run the cohost (built 24 Nov, not yet played by the creator).** `chain-sonnet` and `chain-haiku` in the studio's voice picker: this computer's Whisper writes down what the creator said, Claude writes the line, ElevenLabs v4 Turbo says it (`engine/src/live/chain-voice.ts`; needs `ELEVENLABS_API_KEY`, called directly because fal's endpoint took 2.2 s a line). Scripted bunker games with typed creator lines, one each: first sound 1.07 s after the line with Sonnet and 0.98 s with Haiku; $0.17 and $0.065 for two and a half minutes; about 300 ElevenLabs credits a game. Haiku runs long (12 words a line, one of 46) and wrote a stage direction; Sonnet kept to 6. What a typed test cannot show and is still unknown: the wait when the words come from Whisper (its finished sentence arrives about a second after the creator's last word, so expect roughly two seconds in all), interruptions, and how it holds up with a real microphone. Claude is only handed the game's tools when a tool move is possible: with them attached its first word took 1.3 to 1.9 s. Voice: `ELEVENLABS_VOICE`, else the creator's first pick ("Andrew", `QCOsaFukRxK1IUh7WVlM`); his second id was not in the account. `scripts/chain-probe.ts` times it with nobody at the microphone.

**The chain after its first real games (24 Nov, late).** The creator played one bunker game on each and ranked them Gemini Live, then Sonnet, then Haiku. From his last word to the cohost's first sound: 1.5 s (Gemini), 3.3 s (Sonnet), 2.2 s (Haiku); $7.22, $3.42 and $1.27 an hour. Haiku talked for 58% of its session, said his name in 35 lines of 50 and was cut off 13 times. Done since: a sentence is sent to the voice as soon as it looks finished; the cohost is told where the bid stands with every sentence of his; it is told its own habits (his name line after line, a phrase said three times); Haiku is held to two sentences; a dropped connection is tried once more; and `chain-sol` (GPT-6.2 Sol, $2 / $10 a million tokens, the same as Sonnet) is a third writer. Scripted games after those changes: first sound 0.83 s (Haiku), 1.35 s (Sol), 1.62 s (Sonnet); $1.44, $2.06 and $3.86 an hour; 10.4, 4.5 and 8.1 words a line. Sonnet's first word varied from 0.55 to 1.4 s across the evening with nothing changed here. Not done: starting to write at the ears' first pause instead of their final reading (about 0.4 s). The first game ever played on the chain took the engine down (a cancelled voice request failed with nothing waiting on it); that is fixed and `scripts/chain-cut-probe.ts` replays it.

Models: live voice `gemini-3.8-live` (voice Fenrir); quick judgements `gemini-3.1-flash-lite`; wants and fact sheets Claude Sonnet; web look-ups `gemini-3.8-flash` with search; reader voice ElevenLabs through fal. `gemini-2.5-flash-native-audio-latest` was tried (`YAPPED_GEMINI_LIVE_MODEL`) and was slower and muddled the bidding.

## Decks

- Written by `engine/src/game/deck-writer.ts`; `pnpm --filter @yapped/engine exec tsx scripts/write-deck.ts <format> "<theme>"`.
- Every themed deck is looked up on the web as it is written (`lookUp`), so a game about something new has real names and three to five facts per item (`facts`), and what happened (`news`) is told to Gremlin. Decks written before 20 Nov have neither.
- This week's topics: `engine/src/trends.ts`, cached 36 hours in `projects/_plan/trends.json`.

## The edit

Full account, with measurements: `research/editing.md`. Read the last five sections first.

### How a Short is made
1. A session is recorded to `projects/<id>/` (camera, mic, Gremlin's voice, the game's event log).
2. `pnpm --filter @yapped/engine exec tsx scripts/whole-game.ts <sessionId> --make` cuts it. A draft that fits in a Short is kept whole: every word, pauses up to about a second, only dead air removed, held under three minutes. Who Am I gives one Short per round.
3. `pnpm --filter @yapped/engine exec tsx scripts/studio-edit.ts <project folder | latest> <edit id | all>` renders it in the studio layout, to `edits/<id>/studio.mp4`.

**The studio layout is the default since 24 Nov** (`engine/src/render/layout.ts`, `renderShort`): automatic production and `whole-game.ts --make` both render in the studio, and a Who Am I session's cards are cut as Shorts by automatic production too. It falls back to the older "speaker" layout (`render/speaker.ts`), and records why in `produce.json`, when the cohost has no puppet or room, when the game is not a draft or Who Am I, when no game was played, or when the creator cannot be cut out cleanly (the matte is checked before the long render; `YAPPED_CUTOUT=any` skips the check). `YAPPED_LAYOUT=speaker` asks for the old layout. **Not yet seen on a real session end to end**: only the choice, the matte check (against eight real mattes) and the tests have been run.

### The studio layout (`engine/src/render/studio.ts`)
- One painted room (`personas/gremlin-studio/plate.png`), modelled on the reference channels' sets: bright, plain wall, shelves, a wooden desk. The desk's top runs to the bottom of the frame.
- The creator is cut out of their own camera on this machine (`scripts/cutout.py`). With NVIDIA Broadcast's black background it keys the black directly (fast, clean). Without it, it falls back to rembg (slow, and fails on dark recordings).
- Gremlin is the puppet (below), its mouth driven by its voice and held shut while the reader speaks.
- Three shots built at their own size: the pair, and a close shot of each.
- **Build-off:** title, each player's money in green, two builds side by side, the item being bid on in the middle with its price under it. Close shots of whoever is talking; a punch in on a sale.
- **Mystery draft:** one shot that never cuts; title, the category in red, the item with its name, money, numbered lists of what each has won, "Final Reveal".
- **Who Am I:** close shots only, back and forth; each wears their character over their head for the whole Short; title on the table.
- No captions (none of the references caption; `YAPPED_CAPTIONS=on` restores them). No music. One sound: a short bell at each sale (`engine/assets/sounds/ding.wav`), built to tones measured off Makeshift's soundtrack.

### The build that changes (`engine/src/render/builds.ts`)
In a build-off each player's build is a picture that changes with every item won: one bare starting picture, then each item added by the image model's edit endpoint (GPT Image through fal), each picture made from the one before. Painted automatically the first time a draft is cut. Known flaw: now and then the model changes the whole scene on one step.

## The 3D puppet and the studio

- Gremlin's flat art would not become a model. Repainted as a felt hand puppet, then run through an image-to-3D model on fal (Trellis 2), it holds from every side. Source: `personas/gremlin-puppet-avatar/source/` (`gremlin-puppet.png`, `gremlin-puppet.glb`).
- Blender 5.3 is installed and is driven without its window: `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background ... --python <script>`. Scripts in `engine/scripts/blender/`:
  - `jaw.py` cuts a hinged jaw into the model and saves a `.blend` (currently at `lab/out/3d/work/r5/gremlin-jaw.blend`, **not in git**; re-run `jaw.py` on the `.glb` to rebuild it).
  - `seat.py` renders the puppet for its seat, mouth shut and open, to `personas/gremlin-puppet-avatar/`.
  - `profile.py` measures the face.
- A Blender MCP server is configured for this machine and its tools may be available to an agent; the work so far used the scripts.
- What the puppet lacks: only one mood (smug); no blink; eyes, brows and arms do not move; a sliver of pink shows at the chin when the mouth is shut; the mic boom crosses the open mouth; two mouth positions only.
- It is a rendered still pair, not a live model. For streams it would need to be drawn live in the browser from the `.glb`.

## How to check things

- **Spoken test games:** `engine/scripts/format-test.ts`, against a private engine (`YAPPED_PORT=4750 YAPPED_PROJECTS=<empty folder> npx tsx src/main.ts`). See the header of the script for its switches. About 25 cents a game on the creator's key. Do not run them, or renders, while the creator is recording: the machine lags.
- **Real sessions are the best evidence.** Logs are in `projects/_live-logs/`. Every real fault this month was found by reading one.
- **Sound: read a spectrogram, never ask a model to listen.** Three model "listens" to one Short gave three different answers. `lab/research/makeshift/analyze.py` counts cuts and finds steady tones.
- **Edits: pull frames and look at them.** `ffmpeg -ss <t> -i studio.mp4 -frames:v 1`.
- Tests: `pnpm test` in `engine/` (319 pass).
- Nobody but the creator has judged a render with its sound on.

## What I would do next, in order

1. **Have the creator replay each of the three games on the current build.** A dozen fixes from 20 and 21 Nov have never been heard live.
2. **Render the three Who Am I rounds already cut** (in `projects/2026-11-21-01-01-34-3a4045` and `projects/2026-11-21-01-07-14-0130bf`) and get the creator's verdict on the layout.
3. ~~Make the studio layout the default~~ Done 24 Nov, on the branch `claude/recursing-almeida-3c12db`. Left: run one real session through automatic production and look at it.
4. **Mystery draft edit:** fill the lower half of the frame; test on a recording made with the lights on and NVIDIA Broadcast.
5. **Puppet:** more moods and a blink, so its face changes with the game. Then finer mouth positions.
6. **Build-off edit:** the item sliding into the build; a final side-by-side of the two finished builds; a picture for every item (a price with no picture floats at the moment).
7. **Who Am I play:** the question count Gremlin says aloud; hints; check the fact sheets are actually used.
8. **Uploads:** nothing has been posted. TikTok can take a trending sound through the posting connector; YouTube Shorts of two to three minutes are safest with no music.

## Loose ends in the working tree

- `.claude/launch.json` has an uncommitted second preview entry (`lab-3d`) used once to view the model.
- Untracked and not mine: `games/decks/rank-*.json` (three) and their pictures, `personas/gremlin-avatar-old/`, `personas/gremlin-den/candidates/`, `lab/out/`.
- Unused but still in the repo: `engine/assets/sounds/pop.mp3`, `cash.mp3`, `whoosh.mp3`, `music.mp3` (the creator rejected the music and the effects), `engine/scripts/cutout_image.py`.
