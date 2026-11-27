# Making the live conversation feel real

Written 2026-11-17, after two real sessions that felt wrong: a draft auction recorded on the desktop and a blind ranking recorded on the phone, two minutes each. The bar the creator set: talking to the cohost has to feel like debating an actual cohost, and the game and the producer around it have to be right too.

This is what the logs and the recordings showed, what was changed, and how to check it.

## What went wrong, and why

| What the creator saw | What was actually happening |
|---|---|
| The cohost said "To make the thought process simpler, no further moves are required here." four times in two minutes | Gemini Live answers **every** move (tool call) with one more reply, whatever it is told. With the words said first and the move made after, that extra reply has nothing to say, so it says something like this. |
| A bid was skipped ("I bid one", three times, then the item was set aside) | A reply hung on the voice service and it stopped hearing the creator for 30 seconds. The game only took the creator's moves from that service. The transcriber on this computer heard every word. |
| The cohost answered in Spanish, then in Chinese | The service took a breath and a mutter for speech in another language ("y lograré", "谢谢") and answered in kind. Nothing told it to stay in English. |
| The cohost did not seem present in the argument | Five of its replies were cut off, two before a word was out. The studio cut it off after a tenth of a second of almost any sound: a scoff, "mm", or the tail of the creator's own sentence. |
| It felt like a digression | Both games opened on a memory from a different game ("Last time you put mind reading first", to open a bunker auction). |
| "They put it at one?" | The producer's cues call the creator "they", and the cohost copied it. The creator asked "Who's they?" and got no answer. |
| Subtitles glitching on the phone | The words of a reply that had been cut off kept arriving, and were shown as a new subtitle that began in the middle of a sentence nobody had said. |

## What was measured about Gemini Live

`pnpm tsx scripts/gemini-tool-probe.ts <variant>` in `engine/` asks the service for four bids and prints everything it sends back.

- **Words first, then the move:** a second, unasked reply follows, every time ("It's your move, don't just stare.").
- **Move first, in silence, then the words:** the reply that follows the move *is* the line. One line per move, four out of four, and the first sound is still about a second after the cue.
- Moves that do not block (`NON_BLOCKING`): it says the line and makes the move twice.
- A short result ("Done.") in place of a long one: it still speaks ("Waiting on the results now.").
- Cancelling the extra reply with a message of our own (client content with the turn left open): unreliable. It repeated the move and, twice, never finished the turn. This is why memories are no longer sent that way during a game.
- Turning thinking off or down: refused by this model.
- A reply the service has not started saying yet is dropped if the creator speaks, whatever `NO_INTERRUPTION` says.

## What changed

**The cohost moves first and speaks after** (on Gemini only; `moveFirst` in the game options). The auction and the blind ranking tell it to make its move in silence and say its line the moment the move is recorded, and each move's result tells it what to say. If the creator talks in the half second between the move and the line, the line is waited for in the answer to them, and asked for if it never comes.

**A reply nobody asked for is not played.** If the cohost does speak first and move after, the reply that follows is dropped, unless the creator has spoken or a new move has been made since.

**The producer hears the creator itself.** Every sentence the transcriber on this computer finishes goes to the game and to the memory desk. So a bid lands when it is said, even when the service missed it. If the service wrote nothing down for a sentence, the words are passed to it as text, so the cohost answers them.

**The voice service is given less to mishear.** It is slower to decide someone has started talking and quicker to decide they have stopped. Sound well under the level of the creator's own voice is turned right down before it goes up. And it is told, in Google's own wording, to answer in English.

**A swallowed cue is asked again**, once. So is a reply that came back empty after the creator said a whole sentence.

**Small sounds no longer cut the cohost off.** The creator has to keep talking over a reply that is already audible, for about 0.4 seconds at the default setting. A reply that is cut off fades out instead of stopping on a click, and its unheard words are not shown.

**The opening line is about today's game.** A memory comes into it only as the score between the two of them, or when it is about this very game.

**The cohost talks to the creator, not about them**, and answers what they just said before it gets to the game (two lines added to the rules every game shares).

## Second pass, the same day: the three of them together

The creator recorded two more sessions on the new build (`2026-11-17-16-52-12-731f3d`, phone ranking, and `2026-11-17-16-56-36-b5596f`, desktop auction, seven minutes). The arguments were real this time. What was still wrong was everything around them: how the producer, the cohost and the creator fit together.

| What happened | Why | What changed |
|---|---|---|
| The creator asked for the next item ("All right, next one") four times in one game and waited up to 25 seconds | The reader only came in after a long silence or a fixed 49 to 90 seconds. Nobody was listening for "next". | The producer listens for it. Asked, the reader comes in at the first breath, after giving the cohost a moment for a word ("Yeah, next."). |
| "Stop stalling and read the next one." "Waiting on you to name something." | Two causes. The cohost was never told a producer reads the items. And when it was the creator's turn to go first, the cohost was not told what the reader had read until much later: it cannot hear the reader, and the news was only noted, not sent. | The rules say who the producer is and that "next" is not for the cohost. Every item is now sent to the cohost the moment it is read; when the creator goes first it reacts in a word or three ("Too basic.") and waits. |
| The reader read over the cohost's line | The reader's latest moment fired whoever was talking. | It never reads over anyone: even past its latest moment it waits for a breath. |
| On the phone the reader almost never came in on a silence | The phone's room noise counted as the creator talking, so there never was a silence. | What counts as the creator's voice is learnt from how loud they are; the room no longer qualifies. |
| The board showed the cohost's bid or rank before it said it, once eight seconds before, once without it ever being said | The cohost now moves first and speaks after, and the board was updated at the move. When the creator talked in that gap, the service dropped the line. | The board, and the sale or lock sound, wait for the cohost's line. If the line is lost, the move is taken back (nothing was shown, and it does not block the creator's own move) and is made again the moment the cohost says it. |
| The cohost said the same line twice after a "that move did not count" | The voice service repeated a pair of moves; only the last move was being checked for repeats, so one of the pair failed. | Repeats are recognised among several moves, and the games treat the same bid or rank again as already done. |
| Real one-word bids were dropped as "the room" | A filter for sentences the transcriber invents was too narrow. | It only drops what is said when the microphone has carried no voice for six seconds, plus the stock phrases. |
| "Next" said while an item was still open did nothing | Nothing read it. | In the auction it walks away from the item: set aside if nobody has bid, the cohost's if its bid is standing. In the ranking the screen says to rank it first. |
| On the phone, the subtitle jumped around beside the cohost's window while it talked | The creator's words, written down by the producer's ears, arrive just after the cohost has started its answer. They were added as a new line under the cohost's, so its window stopped talking and the lines reshuffled mid-sentence. | A late account of the sentence being answered goes before the answer. The window talks for as long as the cohost's line is open, shows only its line while it speaks, and never empties while a picture loads. |

Six reviewers then went through the same two sessions and the day's code, in parallel, each with a different question (each session second by second, the timings, the Makeshift bar, and two bug hunts), and their findings were checked against the logs. What they added:

| What happened | Why | What changed |
|---|---|---|
| A bid said while the cohost was still talking never reached it: three of twelve bids had to be said twice | The voice service does not listen while it is speaking. The producer's ears heard the bid, but it was only passed on if the cohost was silent at that instant. | It waits in line and goes the moment the cohost's line ends, with what the game has to say about it. |
| A pass in the middle of a longer sentence counted 7.5 seconds late | The game only got a sentence when the creator stopped talking altogether. | A finished sentence inside what they are still saying goes to the game once it has read the same twice running. |
| The cohost's opening bid was never heard, or heard after the creator had read it off the board | Told to "get in first" only after the reader had finished, it spoke a second and a half later, by which time the creator had usually started. The service drops a reply it has not started when it hears the creator. | The cue goes as the reader starts, and the cohost's voice is held until the reader has finished, so its line lands on the reader's heels. Between a move and its line the creator's microphone is held back from the service (for 1.5 seconds at most), so their voice cannot cancel the line. A cue that asks for a line waits until the creator has stopped talking. |
| Every raise was one dollar and twelve of thirteen bids began "I'll go" | The cue said "go one dollar higher" every time and offered "I'll go" as the short way; the same phrase led the voice prompt. | The producer picks the number (a jump of two or three about one time in three, and it says when a bid would finish the creator off) and deals out the way to say it from six forms. The prompt's opening examples rotate. |
| A bid the creator could not answer was sold inside the move, in silence | The sale was made on the spot. | The cohost's unbeatable bid is said first and sold a beat after. |
| The game did not end | The last item waited out the same clock as any other, the reader said nothing, and the cohost was asked for an eight-word verdict. | With nothing left to bid on, the reader comes in at the first breath, closes with a question ("That's the auction. Who built it better?", "That's all of them. Whose list is right?"), and the cohost answers it by name. |
| Every sale got the same long tail | The cue after each one said to pick a fight with no hurry. | A cheap sale nobody fought over, or a rank they agree on, gets one line and the reader moves on at the first breath. "Whatever." or "All right, buddy." a while into an argument counts as asking for the next one. |
| "That's two" was heard as "That's true" and did not count; "a bed 3", "Avid 5" were not read as bids | The parsers took exact words. | While a rank is owed, a short line that only sounds like one is taken as one; the common mishearings of a short bid are bids. |
| The cohost made one point five times in the argument, and recited last game's words | Its memories of its own positions were stored in its own phrasing, loaded into every game, and it was never asked to do anything but repeat the point. | A position is stored as a position, comes back only for the same game, and with "a new reason and new words". The rules ask each answer to start from what was just said, bring a new reason, and put something back on the creator every second time. |
| Two unrelated memories were whispered into a game, 38 and 47 seconds late | One common word ("better") was enough to call one up, and in a game it could only ride in with the next cue. | One word is only enough if it is a name. In a game a memory comes back mid-game only when the creator asks for it, and then at once. |
| The ears froze for 17 seconds after a shout | The transcriber retried the hard stretch and held everything up; and the previous session's Shorts were being cut on the same graphics card. | One pass, capped. Cutting waits while a live session is open. |
| On the phone the cohost's own voice was shown as the creator's words | It leaks from the speaker into the microphone in short bursts. | A scrap inside a reply that is the reply's own words, or a filler word, is the cohost. |
| The cohost never used the creator's name on the phone | The name is typed per browser and the phone had none. | It falls back to the channel's. |
| A reader line and the cohost's line that overlapped erased each other in the recording | The track was assembled by copying. | The two are added. |
| A refused move was always chased, so the cohost said its line twice; a line already said could be taken back; a repeat cancelled a line still owed | Faults in the day's own changes. | Fixed, with the rest listed in the commit. |

## Third pass: the desktop session replayed on that build, and the reviewers' second look

The build above was then put through the desktop session again, start to finish, and four more reviewers were set against the first six: each took one reviewer's findings, tried to prove them wrong against the logs, the recorded tracks and the code, and said where the fix on the table was the wrong one. All but one finding held. What the replays and the second look added:

| What happened | Why | What changed |
|---|---|---|
| A bid said just as the cohost began a line was answered eight seconds later. Five replies in one game "never finished". | When it hears the creator, the voice service drops a reply it has only just begun, after sending the breath of silence a reply opens with, and says nothing about it. The app took the breath for the start of a reply and waited three to four seconds for the rest; everything else waited with it. | A reply has not started until there is sound in it, or words for it. One that stops at the breath is over after 0.9 s: the move it was the line for is taken back, and whatever was waiting goes. |
| The board showed the cohost's bid a second or two before it said the number, once under the reader's own line | The words of a line arrive in writing well before the voice reaches them, and the board went up when the number was written. | The board goes up where the voice reaches the number: 0.18 s, plus 44 ms a letter, plus a breath between sentences (measured on fifteen recorded lines; within a quarter of a second on all of them), and never before the reader has finished. |
| "One? Three.", to a creator whose one had not beaten its two | The cohost raised its own bid. | Where the move comes before the words, a raise over its own bid is simply not made, and it is told to say the creator's number does not beat it. |
| An item was sold from under the creator on the word "three" | The voice service reported a bid that was too low as a pass. | A reported pass has to be what the creator last said. A number is a bid. |
| "I'm not letting you have it", "No way you can have it" and "Go ahead, tell me how a hot tub helps" each gave the item away | The reading of a pass went by the words in it. | The opposite of a pass, a question, and a condition ("if I pass") are not passes. "You go" and "go ahead" hand over the opening, and only as a sentence of their own. |
| A real "One." was thrown away as the cohost's own voice | The echo test matched letters inside words, against its last two lines ("money", "day one"). | Whole words, the line being said, a number the same written "7" or "seven"; and a number is only taken for an echo when it is also far quieter than the creator. |
| The next item's bid came out as a second go at an old argument ("My code is smarter than you. Two dollars.") | A note on how to take the argument was held until the next thing asked, which was the next item. | A note that is only for the answer the cohost is about to give is dropped once it has answered. The order to answer a bid has a name: a newer bid replaces it, and the cohost's own bid or the sale takes it back. |
| One result told the cohost to make the move it had just made, three ways | It reported the creator's bid and made its own in one go; the answer to the report, the note the producer was holding and the result of its own bid all rode back together, with three different ways to say the bid. | When its own move went through in the same go, the report is just noted. One way to say it, and one number to go to, for each bid. |
| A speech was answered twice | The producer passed it on a tenth of a second before the service wrote it down. | It waits for 1.6 s of quiet (1.2 s for a bid), and a pass-on still waiting is dropped when the service's own account arrives. |
| A sentence begun under the cohost's line got no answer | Only its tail reached the service ("central", for "kind of overpaid, but water is so essential"), and that counted as heard. | For talk, heard means most of the words. What ended under its line goes to it the moment the line is over. |
| "Seven?" and then "My bad, forget that number." | A number in a refused move, asked back as a question, was taken for a claim to have made the move. | Only a number that is stated is a claim. A refused give-up is chased when the line says "take it". |
| "That one hurts." would have made a one-dollar bid that had been taken back | Any short line with the number in it did. | The number has to be a bid or a rank in a finished sentence, and not after "no" or "not". |
| The reply clock ran out while the creator was still talking, and twice in a row that drops the connection | The service sits on its reply until they stop; the clock did not know they were talking. | No clock runs out while the microphone carries their voice (for up to 25 s). |
| "That's true." locked the creator's rank at two | It sounds like "that's two", and it is also what people say. | It locks nothing: the screen asks for the number. Only "won", "tree", "fore", "fife" and "ate" are still taken as numbers. |
| The cohost kept giving its verdict after the game was over | Nothing told it the verdict was given once. | The closing cue says so. |
| Its opening line was the producer's cue read back, the same five lines | Five angles made five openers. | A dozen angles, each dealt with one of six shapes (a bet, a warning, fake sympathy), and told the words are the subject, not the line. |
| On the phone the lines beside the cohost's window blinked each time it spoke twice running | A reply that opened showed nothing until its words came, and with nothing to show the "Just talk" hint was drawn. | Until a reply has words the screen stays exactly as it was. |
| A Shorts cut began 0.9 s before the next game opened | The wait for the studio to be free was only made before the cut started. | It waits until no session has been open for 45 s, and checks again before the step that uses the graphics card. |
| "You're bidding against yourself", three times in one game, to a creator who held nothing | Told only that their number "does not count", and to say no number of its own, it made a reason up. | It is told what to say in so many words ("Five doesn't beat eight."), and the rules say a number that is too low is not bidding against yourself. |
| After a reply with no sound in it the service heard nothing for seconds: a remark went unanswered, and a rank had to be passed on by the producer | The service leaves such a turn open, and it does not listen while a turn of its own is open. Told it could "say nothing at all" about an item, the cohost answered with one of these on three items of three. | The producer ends the turn with a line of text, which the service swallows. And the cohost always has two or three words for an item it is not opening on, from examples that change every time. |
| An item was sold in the middle of the cohost's own "What's your bid on the doctor?" | The sale's latest moment fired whoever was talking. | Like the reader, it waits for a breath. |
| "Oh my god, what did we create?" got nothing back for ten seconds | The service heard it and said nothing. | A whole sentence that was heard and is not answered within three and a half seconds of quiet is put to the cohost again, once. |
| "Nine." was answered in German ("Du kannst da nicht mithalten.") | The service heard "Nein", and answers in the language it thinks it heard, whatever it has been told. | It is told that the creator's numbers are the words most often misheard, with the usual ones named. A line that still comes out in another language is asked for again in English. |
| After the game it gave its verdict three more times, word for word, to whatever the creator said | Each thing they said was answered as "who built it better?" again, and the cue's "do not give it again" did not hold. | Once a game is over a note can be put in front of it without making it speak, so when it repeats a whole sentence it is told so, and told to answer what they say next. |
| The reader came in on "let's go next" while the creator went on making their case for another six seconds | Any request took the first half second of quiet. | A request followed by more talk waits for a real pause (a second and a half), which is after the case has been made and answered. |
| Two Chinese characters in the middle of an English subtitle ("canned beans" and then the characters for "any") | The service's written account of its own English line. | Letters from other scripts are dropped from what it wrote. |
| When the service dropped two sessions at once, each tried again twice a second for a minute and a half, until the service said the account was over its quota | The wait between tries was reset by the age of the last connection that had worked, so two minutes into an outage every failed try reset it. | Only a connection that was made and held resets it; the wait grows to eight seconds, and to fifteen when the service says it is being asked too often. |

Also from the second look, and done: a line with sound and no words written down for it counts as said; the cohost's bid line is not cut off by the creator's reaction to the reader; its line waits for a breath after the reader (1.5 s at most); "whatever" and "keep going" no longer call the reader; a board held for a line is logged as it stood at the move; "Me" is not a name; talk is only passed on when it is five words or a question, never while it is still being said, and not when the answer began after their last word.

Not done, and why:

- **The gap before it answers is still 1.3 to 2 s.** Looked into in the fifth pass, below: nothing the service offers shortens it in a real game.
- **Cues are still worded when they are queued, not when they are sent.** A cue can wait up to six seconds for a quiet microphone. The named note above covers the worst case (the bid to answer); the general cure is for the game to hand over a function that words the cue at the moment it leaves.
- **A sentence the ears finish late is still dated by when it arrived.** The transcriber no longer stalls the way it did, but it does not yet say how old a sentence is.
- **What the cohost said and what the service wrote down for it can differ** (one closing verdict in the phone session was never said as captioned). The Shorts captions still trust the written account.
- **In an argument it made one point several times.** Addressed in the fourth pass, below.
- **It still makes a fact up now and then.** "Infinite snacks", for a vending machine the board says is stocked once, came back in the last replay, with the true description in front of it.
- **A dropped connection** still loses whatever is asked while it is down. (During the last replays the service stopped answering two sessions at the same moment, twenty seconds before it dropped them, and took two minutes to let them back: for those two minutes there was no cohost.)

What the last full replay of the seven-minute auction looked like, on the build with all of the above but the final three rows: 47 replies, none that hung, none chased, no cue swallowed, no move refused and no line asked for twice; a bid answered a second and a half after it was said ("I bid five." "Five? I'm going six." "7." "Eight."); the middle gap before a reply 1.8 s by the microphone.

## Fourth pass: things to argue from

In an argument the cohost made one point and then made it again in new words. Told to bring a new reason each time, it did not: it had no other reasons to hand, and nothing can be put in front of it between its replies.

So the reasons are written before the game (`engine/src/game/arguments.ts`). While the game is being set up, a small model that is not the cohost is asked once per item for nine labelled lines: what is known, three true things for the item, the catch its description states, two true things against it, and a question for each side. They are notes, not sentences, because what the cohost is handed word for word it says word for word. A note is thrown away if it brings in a number, an "always" or "infinite" the description does not have, or the item breaking down. It takes about 1.3 s an item, three at a time, and nothing waits for it: an item whose notes are not in is argued the way it always was.

The notes reach the cohost in a message it is getting anyway, once the game knows which side it is on:

| Game | Message | Notes |
|---|---|---|
| Ranking | "Both in" (its own rank's result, the asked cue after a rank made by hand, or the answer to its report of their rank) | For the thing if it ranked it higher than they did, against it if lower. None when they agree. |
| Ranking | The result of its own rank, when it commits first | Both ways they can still go, because a rank said out loud afterwards brings no message at all. |
| Auction | The sale cue; the result of its own "take it"; the result of a bid nobody can answer | For what it bought, against what they bought. |
| Both | The closing cue | One true thing against each of their picks and for each of its own. |

Where the message also says "one line, the next one is coming" (a cheap sale, a place apart, the last item), only the notes go. Where it says to pick a fight, the catch to admit and the question to ask go with them.

Measured on the recorded auction, one replay before and one after: questions 4% of its lines to 9%, concessions 0 to 13%, lines that only say its own is better 21% to 4%, absolute claims 13% to 4%. From the replay: "Fine, water is essential, but you still need food and heat in a cold bunker. How much would you pay for water that never runs out?" and "True, but mine requires no cooking. What food do you have when the machine runs empty?" No "infinite snacks".

A replay now deals the items in the order of the session it replays (`order`, test sessions only), so the recorded argument is about the item on the table. Before, it was about a random one, and nothing about an argument could be told from a replay.

Three reviewers went through the change and three more tried to disprove them. Fixed from that: the full set of orders was riding on cues that ask for one line; the sentence keeping the notes to their own item had "they" meaning the notes and then the creator; a rule added for these two games had leaked into the two guessing games, where it forbade the real-world facts they need; the item's real catch was thrown away when the writer put it as "never refills".

Not done: a give-up the cohost only says, without making the move, still gets no notes; the notes are sent twice when it commits first (once ahead, once when both are in); the writer's questions are whole sentences and are often said as written; whether it concedes when the creator actually raises the catch needs a real session, because the creator on a recording is answering other lines.

## Fifth pass: the gap before it answers

From the creator's last word to the cohost's first sound is about 1.8 s, and about 2 s after a bid. Where it goes, measured on 108 utterances played into the service one session at a time:

| Part | Time |
|---|---|
| The service waiting to be sure they have stopped | about 1.1 s |
| Its decision that the turn is over | 0.25 s |
| The move (a bid is a tool call first) | 0.4 s |
| From the move's result to the first sound | 0.6 s |

What was tried against the service, and what each did:

| Lever | Result |
|---|---|
| A shorter silence wait for everything (`silenceDurationMs`) | At 500 ms no gain on "I bid five", and it cuts the turn at their pauses (ten of 0.4 to 1.15 s in one seven-minute game). At 300 ms and below, turns split in the middle of sentences. |
| `activityEnd` while the service does its own listening | Ignored, four times of four. |
| Doing the listening ourselves (`activityStart` / `activityEnd`) | No faster (1.5 s), and an utterance sent without its own start got no reply at all. |
| The move sent as text while the audio runs | No change, ten of ten. |
| `clientContent` with `turnComplete` | Harmful, four of four. |
| `audioStreamEnd` with the microphone still flowing | Ends the turn 0.1 to 0.3 s later. Sent a quarter of a second after the last word, the first sound came 1.46 s after it against 1.87 s. Sent at 0.4 s, the gain was not provable. One line in twelve after it had a word of another language in it. |

So the last one was built: when the producer's ears have a complete move and the microphone has just gone quiet, the service is told the stream has ended. To be in time the ears had to be faster, so the transcriber now reads what was said the moment the voice stops (0.2 s of quiet), where a one-word bid used to get its first reading 0.6 to 0.8 s after it.

It did not pay in a real game. Replaying the seven-minute auction with it on, it could be sent for five moves of sixteen (the others were said under the cohost's line or the reader's, where the service is not listening anyway), and on those the voice came 1.4, 1.9, 2.2 and 3.1 s after the creator's: no sooner than without it. It is in the code and off (`YAPPED_EARLY_END=on` turns it on). The faster reading stays.

What is left of the gap is the service's own: about 1.2 s that no signal from the app removes, and the second of waiting that only it can shorten. The ways still open are not end-of-turn tricks: a bid answered without a tool call first (done in the sixth pass, below) (the producer's ears already put the creator's bid on the board, so the cohost's report of it is the part that could go), or a different voice service.

## Sixth pass: bids said, not filed

The fifth pass left one way open: a bid answered without a tool call first. That is now how the auction runs on Gemini. The cohost bids by saying the number and gives an item up by saying "take it"; it calls nothing and reports nothing. Each sentence of its line goes to the game as the service writes it down, which is ahead of the voice, and the board goes up where the voice reaches the word. The creator's bids come from the producer's own ears and the service's account, as before.

Measured on three replays of the recorded auction (a real game gave 1.7 s: see the seventh pass): its answer to a bid starts 1.2 to 1.4 s after the creator's last word (medians of 1.40, 1.20 and 1.37 s), where it took about 2 s. "I bid five." "Six. You really want it?"

Its bids are read by a reader of their own (`readCohostBid`), because they come in the shapes it is asked to use, a number with a reason or a jab riding on it: "Six, try me.", "Three, just to spite you.", "I'm going six.". Read with the creator's reader, one real bid in ten was missed, and the creator would have heard six and got the item for five. Giving up is read strictly too: "Have it your way" and "Take that!" are not giving anything up.

What happens when the words and the board cannot agree:

| It says | The game does |
|---|---|
| A bid it cannot pay | Nothing on the board; when its line is over it is told why, once, and asked to put it right |
| A number while it holds the bid, after the creator has spoken | Its bid goes up to that number: it heard a bid of theirs that the producer missed, and both of them heard its answer |
| A number while it holds the bid, to nobody | Talk |
| Their number said back, or a number under the bid | Talk |
| A bare number just after an item was sold (and not that item's price) | Told, once, that nothing is up |
| A bid in a line the studio cut off | Nothing more of that line is a move |

A line that is expected to be a move holds the floor for a moment, as a line after a tool call did, so the creator's reaction does not chop it in two.

`YAPPED_SPOKEN_BIDS=off` puts the tool calls back. The ranking still moves by tool call.

Not done: a bid whose line is cut off before its number still stands, where a called move used to be taken back; on draft decks keeping or dumping an item is still called, not said; without results from calls it has less to remind it of the board, and in one replay it misstated a price twice (it is now told the standings after giving an item up and after a bid nobody can answer).

## Seventh pass: the first two real games on that build

A ranking on the phone and an auction on the desktop, the first real games after the sixth pass, were gone through second by second against their audio by two auditors, and each finding was then argued against by a second reader. Everything below was confirmed against the recordings.

A correction to the sixth pass first. With a live person the answer to a bid started 1.7 s after it (1.39 to 1.87 s over eight bids), not the 1.2 to 1.4 s the replays gave: a recorded microphone ends more cleanly than a person does. Saying the bid saves about 0.3 s over calling it, and a bid is now answered as fast as talk (1.6 s), no faster.

What went wrong, and what was changed:

| What happened | Why | Now |
|---|---|---|
| "Three I'm pretty sure you can turn it off..." was not taken as a rank; the item sat open for a minute and the creator had to say it again | The partial readings came as "three." "3." "Three." and never matched twice; the final had no full stop, and the "don't" in the reasons made it a refusal | Partials are compared by their words; a rank that opens a line is the rank, unless a refusal follows it at once |
| "You copied me", three times. Both times the creator ranked first the cohost landed on their rank, and was then told to say they "only copied you" | It chose after hearing theirs | Its own order for the things is written before the game; where they go first its rank is settled when the item is read, and the agree line never says they copied when they went first |
| A reply talked over after 0.67 s left three to four seconds of nothing, then an answer to something else | The service holds a dropped turn open, deaf, and the watchdog waited 2.5 s and asked "You went quiet" | Once they stop, the turn is ended and the cohost is given what was heard of its line and what they said over it. The record, and memory, keep only the heard part. (Not yet seen in a real game: a replay has no talking over.) |
| "It just missed my ranking when I said three" brought back a memory of another game, said against the board on screen | "I said" counted as asking about the past | In a game only a plain look back does (remember, last time, last game, yesterday) |
| The reader came in half a second after "What hallways? Why are you making up these hallway scenarios?" | At the latest moment any breath would do | After a question or a real sentence of the creator's, the reader leaves 2.2 s for an answer to start |
| "Take it, have fun." did not give the doctor up; it sold twenty seconds later | The reader of give-ups wanted the sentence to end there | A tail after a comma or "and" is fine; "Take it, or I will" is still a fight |
| It raised its own $7 to $9 after the creator made a noise | Any sound of theirs armed "it heard a bid the producer missed" | Only a number of theirs above the bid does; otherwise the board stays and it takes the number back out loud |
| "I'll pass. You can have Wi-Fi for five." was read as a possible bid of five; 38 s unsold | A possible bid was returned before the pass was looked for | The pass wins, and so does the cohost's own price said with "you can have" |
| "Your $55 doesn't count" for "Five, five, five" | The service wrote 55 | A doubled digit they cannot pay is the digit; "five, five, five" is five |
| Eleven bids of twelve were "I'll go N", every raise a dollar | Where it bids by saying so, the order to answer a bid never reached it: it rode on the result of a call | The plan for the item (how to say the bid, when to walk away, no number while it holds the bid) goes with the item. In the replay: "Two dollars, need some protection." "Five." "Three." "Six dollars." |
| "He'll disarm them in those narrow hallways", three times; "What hallways?" | A scene note was sent under "true things" | A scene for is marked as a what-if to paint once; the scene against (an invented trouble) is no longer sent |
| "Your doctor is useless without supplies", of "a real one, with a full kit" | The card was last in front of it when the item sold | The standings carry each owned thing's card |
| "Let's have the next one" did nothing | Not one of the ways of asking | have, grab, bring, "skip to the next one"; and "the next one" is not a dollar |
| A sentence the service had heard and answered was passed on again, and the answer was started twice | The check for "said under its line" did not look at what the service had written | It does |

Not done, in the order it would pay:

- Done since: where the creator goes first, the game itself locks the cohost's rank when the item is read (from the cohost's own order, written before the game) and keeps it off both boards. The screen shows a lock from that moment, and the rank appears the instant the creator's is in. The cohost cannot move it. When the two agree it is told nobody copied anybody. In two replays the seal showed at the reveal and opened on the creator's rank (once from a partial reading, six seconds before the sentence ended); the cohost put two against their one and one against their three. It is told to make no calls on such an item and to say its rank as its first word; in the first two replays it did each in one item of two. Now its next line after the seal opens is looked at, and if the number is not in it, it is asked for, once. In a third replay it said the rank first on both sealed items ("Two. I had it at two first." "One. It's the ultimate, you can become anything."), made no calls, and nothing had to be asked. The cut video shows it too: while the rank is sealed the cohost's side of the board reads RANK SEALED beside a padlock (drawn as a shape, so no font is needed), and its rank appears on its board when the creator's is in (`scripts/board-frame-probe.ts` draws a frame of it to look at). Still open: three replays are not proof that it never makes the call, and no Short has yet been cut from a game with a sealed rank in it.
- Done since: when the creator is talking about the thing on the table and no move of theirs has been taken, the producer says so (`talkingPast` in `engine/src/game/player.ts`). After two things said, eight seconds, and a pause of 1.2 s: in a ranking the screen reads "Say your rank for X, or tap it." and the cohost asks where it goes; in an auction, with the cohost's bid standing, the screen reads "Gremlin holds X at $N. Bid higher, or say 'pass'." Once an item, or once a standing bid. In a replay of the auction it came up once, twenty seconds into the cohost's $8 on the doctor. (Silence already had its own nudge; this is for when they are not silent, which is when a move goes missing.)
- Done since, to the argument notes: (1) the writer's scene against, an invented trouble, is replaced by what the thing costs its owner or how narrow its use is ("takes up massive room for all those cans", "no help at all during the bright day"), so the side against has two true points and its catch; for an imaginary thing it may only say how seldom it matters, never a new limit. (2) What to press the other player on is written as a note of what to ask about ("how many people they have actually met"), not a finished question, which used to be said as written. (3) A side that comes back with one note is asked for once more and the fuller answer kept. (4) In a ranking, a place apart is argued in full, with something to concede and something to press them on, like any other disagreement: in a list of five most are one place. `scripts/argument-notes-probe.ts` prints the notes for five superpowers to read. In two replays no topic was said word for word; the cohost also asked only three questions in 63 lines, none of them from a topic, so whether the topics turn into pointed questions is not shown yet.
- Done since: a reply with a voice and no words is not played. In the first real auction three such replies were heard (the creator's own line said back, an "Okay.", the start of its last line again). When each reply's first words and first sound arrive is now logged (`reply timing` in the session log). Over two replayed games, all 64 replies with words had their first words written before their first sound was let out, and the one reply with none was 2.3 s of voice, played after "Wi-Fi is not worth it." So sound alone no longer starts a reply: it waits for a word, which costs a real reply nothing, and a turn that never gets one is dropped unheard and the creator's last line is put to the cohost again, once. In a second pair of replays with this in place, 63 replies, none was lost and the median wait for a reply was 1.29 s, as before; no wordless reply came up in them, so the dropping itself has not been seen happen. `YAPPED_WORDLESS=play` lets them through as before. If a real line ever arrives with nothing written for it, it will not be heard, and the cohost will be asked again.
- Done since: a reply talked over in its first second and a half is held, not dropped (`studio/src/hold.ts`). It stops, and starts again from its first sound once the creator has been quiet for 0.3 s; if they go on for more than 0.9 s it is cut off as before, and the engine answers what they said. One trailing word ("authentically") now costs a third of a second, not four. A reply is held once. Not yet seen in a real game: the browser used for checks has no microphone.
- Done since: the closing line of the auction waits for a pause (0.7 s of nobody talking, six seconds at most) instead of going out on a timer over the cohost's answer. The last item of a ranking is argued like any other, not hurried on, and if the creator's last line is still unanswered when the reader asks whose list is right, the cohost is told to answer it first and give its verdict after. Tested; not yet replayed to the end of a game.
- Done since: a session's memories are written again from its recording. They are still written the moment the session ends, from what was heard live, so the next game has them; when the recording's own word-by-word transcript is made (as its Shorts are cut), the rows that session left and that have never been brought up are taken out and written afresh from it (`rememberRecording`; the session leaves `events/memory.json` saying whose they are). Rows already brought up stay, and so does what is known about people in the chat, who are not on the recording. Tried on the phone ranking with a copy of the table as it was that night: "Joel claims he loves copying you" and "which you said leads to a mental breakdown" went, and what was written in their place is what was said (`scripts/memory-recording-probe.ts`). A session that is never cut keeps its live memories.
- Done since: why the ears' first reading of a one-word bid came so late. Every reading now carries where its time went (`timing` on `ears-hearing` and `ears-heard` in the session log: how long it ran, how much sound it read, how long the voice had been quiet, how much sound was waiting behind it). On a replayed auction the reading made at the creator's first pause ran for about 300 ms ("Five." 293, "Seven." 298, "One." 395), and the final reading of the same sound a moment later for about 110 ms: the graphics card is slow on its first decode after sitting idle, so the early reading arrived barely ahead of the final one. The card is now woken the moment they start to speak, on a reading nobody uses, and the early reading runs in about 105 ms ("Five." 111, "Seven." 107, "One." 105). And a line that is nothing but a plain move, read at that first pause with nobody else sounding, goes to the game then instead of waiting for the final: 0.2 to 0.3 s sooner again. Together a one-word bid or rank is on the board about half a second earlier. Not for a move said under the cohost's line, where its own voice in a phone's microphone could be taken for theirs. Measured on replays; with a live microphone the sound also has to get from the browser to the engine, which this does not shorten. With the first reading now arriving about a third of a second after the word, the early end of turn (`YAPPED_EARLY_END=on`) could at last be tried fairly, and it was: the auction replayed twice with it on and twice with it off. On, it was sent for every one-word bid said in the clear, 0.31 to 0.46 s after the creator's voice stopped. From the end of their voice to the first sound of the answer: on, 1.23 to 2.03 s over nine bids (median 1.55 s); off, 1.34 to 1.74 s over twelve (median 1.47 s). Word by word it went both ways ("Seven." 0.4 s sooner, "Five." and "Four." 0.2 to 0.4 s later), and the three slowest answers of all were with it on. No line came out in another language. So telling the service the turn is over does not make it answer sooner, even when it is told in time: the wait is not the service deciding they have finished. It stays off. What is left of the gap is the service's own time to start speaking.

## Memory, for Shorts now and for streams later

The cohost's memory is a table the producer keeps (`engine/src/cohost/memory.ts`), not the voice session's own context: a live session is billed for the whole conversation on every turn, answers slower the more it holds, drops old turns anyway, and is gone when it ends. The session keeps the last few minutes word for word; everything older reaches the cohost as a note, when it fits.

How the table is kept:

| | |
|---|---|
| Tags | A row from a game carries the kind of game and the deck. A row about someone other than the creator carries their name as the chat writes it. |
| Merging | The same thing learned again brings its row up to date and keeps the row's place and count. Two sessions in an evening no longer leave two rows about one argument. |
| Ageing | What happened in a game goes after 45 days unused, a position after 90, a joke after 60 or once it has come up six times. What is known about the creator stays; about a person, a year. Over 400 rows, the never-used and oldest go first. |
| Another game | In a game, a row about an earlier game is handed over with "that was another game: nothing bought, ranked or said in it is part of this one". The opening of a game brings back only the score from earlier games on the same deck, not what was bought. |
| This session | Every line is kept with its time. "What did I say earlier about the flamethrower?" in hour three is answered from hour one, and never from another day's game. |
| Long sessions | The writer reads a finished session 350 lines at a time (the last twelve pieces), so a four-hour stream is remembered from its start. |
| People | A chat message or a donation reaches a session as `{type: 'chat', who, text, gift?}`. What people say about themselves is written as `about-person` rows, with `open` on something to ask after. The first time someone the cohost knows speaks in a session, it is told what it remembers and greets them once. In a quiet stretch with no game on (20 s of nobody talking, at most every eight minutes) it asks after something left open: "leetgamer5, how did the exams go?". Asked once, then closed. In a game nobody is greeted, except someone who has just sent money. |

The memory screen on the phone lists people with the rest, and a row about a person can be added by hand.

Checked: unit tests for each row of the table above, and the writer run on a made-up stream (`scripts/memory-write-probe.ts`, into a scratch folder) gave one row each for three chatters, with the exams marked open.

The chat comes through Restream (`engine/src/live/restream.ts`), since the streams go out through it to Twitch, YouTube, Kick, Facebook and others. Restream gathers those chats into one WebSocket feed that pushes each message as it is written, with where it was written. "Stream chat: Through Restream" in the session's settings turns it on. It needs a Restream app (its two keys in `.env`, and this engine's `/restream/callback` as its redirect address) and the creator signing in once; the token lasts an hour and is renewed by one that lasts a year, both kept in the projects folder. Only what is written after the session starts is passed on; bots and the streamer's own messages are left out; Super Chats, memberships and Kick subscriptions arrive as money sent. A dropped or silent connection is opened again, and a message it sends twice is passed on once.

Everything goes to memory; the cohost itself is shown money always, a line with its name in it at most every six seconds, and otherwise one line in twenty seconds, so a busy chat is not all it hears. When the reading stops for a reason (not signed in, refused), the screen says so.

TikTok: Restream's documentation does not list it among the chats it gathers, and Restream itself says to keep TikTok's own chat open because it does not always pass it on. Whatever of it does arrive is read like the rest, without a place name.

A YouTube stream's chat can also be read directly (`engine/src/live/chat.ts`, a session started with `chat=<the stream's link>` and `YOUTUBE_API_KEY`), polled every eight seconds against a daily quota. Nothing in the studio offers it: with Restream it is not needed.

Not done: neither reader has run against the real service, because there are no keys on this machine yet; both are tested against stand-ins in the shape the documentation gives, and Restream's documentation gives the shape of its events only as type definitions. Twitch bits and subscriptions have no event of their own in the feed. The same person under different names in two places is two people. The stream's own log lives in the session: a stream that is stopped and started again begins a new one.

## Who Am I, a turn at a time

The clips of this game that do best ("Heads up", 18M views) are not played the way ours was. One card is on one head; the one wearing it asks question after question until they name it or give up, and everyone else only answers, heckles and hints. Ours had a card on each head at once, so every line was an answer to their question and a question of one's own, and it was hard to follow.

It is now played a turn at a time (`engine/src/game/who-am-i-turns.ts`): the creator's card first, then the cohost's, three each. What is kept is a tally: for each card, how many questions it took (a wrong name and a hint each count as one), or that it was given up on. More cards worked out wins; between equals, fewer questions. The tally is on both screens and over the frame in the cut video, with the card and the running count over whoever is guessing.

On the creator's turn the cohost has no card: it answers, and reports a name they guess or their giving up ("I give up", "just tell me"), which the producer's ears also catch. On its own turn its questions still come from the small model that has seen no card, now told that a wrong guess costs a question. It gives up after twelve questions or five wrong names. The game with a card on each head is still there (`YAPPED_WHO_TOGETHER=on`).

Played twice from start to finish against the real voice, with a scripted creator (`scripts/who-turns-test.ts`). The first game showed the picker guessing after three questions every time ("Am I Thor?" on four cards of six) and the cohost giving up on all three of its cards, a bare "Wrong." after every miss, and two reactions when the creator gave up. After those were put right: the creator got two cards in five questions each and gave up on one; the cohost got Thanos in five, Hulk in seven and Rocket Raccoon in five; it never said the name on the creator's card.

Not done: not yet played by a person, so the hints, the heckling of a stuck creator and the arguing between cards are untried; the two screens were only checked to load; no Short has been cut from such a game, so the tally over the frame has not been looked at.

## Who it is: seven things for the character

Everything above is timing and correctness. These are about the cohost being somebody.

| | What was wrong | What it does now | Checked |
|---|---|---|---|
| Wants that last | Its opinions were made fresh every game. In an auction it went for an item on the toss of a coin, and its walk-away price came from its budget alone. | Before a game a writer decides, as the character (its drive, its standing takes, what it argued in earlier games), how much it wants each thing from 1 to 10 and why. That is kept (`projects/_memory/<persona>.character.json`): the next time the thing comes up it wants it as much, for the same reason. In a ranking its order is these. In an auction it goes for what it wants (85 in 100 at 8 or more, 12 in 100 at 3 or less), pays up to half as much again for it, and says why it does not want the rest. | `scripts/wants-probe.ts`: the doctor 10, the hot tub 1, time travel 10, glowing in the dark 1; asked again with the first answers in view, every thing within a point. |
| Moods that carry | Its temper started from nothing every game. | The mood a game leaves it in (and what it is about: "they took the doctor off you for $7") goes into the next. Anger halves in a day and glee in eight hours; under a third it is dropped. It walks in sore, not shouting. | Tests. Not saved from replays, so not yet seen across two real games. |
| How it talks | Every cue ended "a short whole sentence, no noise in front of it": three lines in four were one tidy sentence of seven or eight words, none opened on a sound. | The shape of each line is dealt from a pack: four whole sentences in ten, two fragments, one of a word or two, one with a sound first, one that starts and drops a sentence, one of two sentences. | Replays: one-sentence lines 73% to 60-75%, three words or fewer 13% to 21-22%, fragments 23% to 21-31%. Moves in the right direction; it is not a large change. |
| Losing, and digging in | It always had a counter. | For some disagreements, decided as they start, it is told this is one it can lose (give the point the second time, no comeback) or one it will not hear reason on. Two and one a game at most, never the first. | Tests. The dice did not deal one in the replays. |
| Throwing things back | It only recalled an earlier moment when asked. | What the creator commits themselves to ("I am never paying more than five for that") is kept, and when the thing comes up again a minute or more later the cohost is handed their words to throw back. Twice a game, six times in open talk. | Tests. Replays run without the memory desk. |
| Seeing them | It only heard. | With "can see you" on (off by default, Gemini only) the studio sends a small still of the camera every six seconds and the engine passes on one in twelve to the voice model, which is told to use it as a friend on a video call would. Stills are not logged. | `scripts/vision-probe.ts` and `scripts/sees-test.ts`: shown a picture of a golden retriever it said "A golden retriever."; with sight off, "Bro, you're not even in frame." 64 to 256 tokens a still. Not tried with a real camera. |
| Sounds while they talk | It was silent while the creator spoke: the voice service does not listen and speak at once. | Six sounds were recorded once in its own live voice ("mm", "mhm", "hm", a laugh, a scoff, "oh?": `scripts/make-murmurs.ts`, kept in `personas/gremlin-sounds/`). With the setting on (off by default) the producer plays one, quietly, when they have talked for 3.5 s and take a breath: not over a question, not over a move, 12 s apart, six times in ten. | Replays with it on: two in a three-minute ranking, six in a five-minute auction, each after a long sentence. Nobody has listened to them yet. They are not in the recording, so not in a Short. |

Also found on the way: a want's reason handed over as a sentence was said as that sentence ("Two. To undo every stupid mistake made."), so reasons go as a gist to be put in its own words; a sound it is asked to make comes back written as "(scoff)", which is taken out of the captions; two Restream token renewals at once could use a token the first had replaced (that was the test that failed one run in ten).

## Two ways to play Who Am I, and Guess the Top 10

**Who Am I, both ways.** The game played a turn at a time and the one with a card on each head are both kept, to see which the viewers watch more of. Which one a game is played as is chosen in the session's settings ("How it is played", shown when the deck is a Who Am I deck; a turn each is the default), and it is in the session's record as `style: 'turns'` or `'together'` on every game event, so the Shorts cut from each can be told apart afterwards. Nothing compares their views yet.

**Guess the Top 10** (`engine/src/game/top-ten.ts`), after the Makeshift clip "Guess the top 10 most recognizable superheroes in the world". A list of ten is kept from the one guessing; they name things; each one on the list goes up at its place, each one that is not is a miss. The turn ends when all ten are up, on the fifth miss, or when they give up, and then the other one gets a different list. More found wins; between equals, fewer misses.

- On the creator's turn the cohost is told the whole list and is the one who tells them ("That's on there. Number three."). The board does not wait for it: names on the list are heard in what the creator says and go up at once, and a small model reads each line for names put forward as guesses that are not on it, so a miss is counted whether or not the cohost reports one ("I'm going to come back to Black Panther" is not a guess).
- On the cohost's turn the creator is shown the whole list. Left to itself the voice model simply knows such lists: asked for the ten biggest states it recited all ten in order without a miss, which is no contest. So its guesses are dealt to it as a hand, the way a person has one: five to nine of the ten (now and then all), the higher places likelier and sooner, and among them a few names that sound right and are not on it, written by the small model. It calls for its next guess and says the name it is handed.
- A deck is lists of ten (`games/decks/top10-starter.json` has three: superheroes, the biggest states, the biggest American cities), and the deck writer can write one from a theme: four lists by one plain, checkable measure. One list each is played.
- On both screens: what the list is of, its ten places, the names that were not on it, and how each did. In the cut video each side of the board is that player's own list, filling in as they find it.

Played twice from start to finish against the real voice with a scripted creator (`scripts/top-ten-test.ts`). The creator's turn: seven found, three wrong, each on the board within half a second of being said, each answered with its place. The cohost's turn, once it was dealt a hand: nine found and four wrong (Florida, New York, Pennsylvania, Michigan), then it gave up.

Not done: not yet played by a person. In that game the cohost once said a name it had not been handed and one line came out as garbled text. The lists a writer makes are only as true as the model that writes them, and nothing checks them. The hints with two left are untried. The screens were checked to load, and the board in the cut video is tested but has not been looked at in a rendered Short.

## The cohost's mood in every game

The mood the cohost carries from one game into the next (`cohost/character.ts`) and the lines that let it lose an argument outright or refuse to be told (`givingGround` in `game/player.ts`) were first wired into the auction and the ranking only. Now all six games take the mood in at the start and hand it on at the end, and what stung or pleased it is named ("they worked out Batman in four questions"), so the next game can open on it. The two new games, Who Am I a turn at a time and Guess the Top 10, also get the lose-it or dig-in line in the argument after each card or list. What it wants (the things it would overpay for or rank high) stays with the auction and the ranking, since nothing in the other games is wanted.

Checked by the type checker and the existing tests only. Not heard in a played game.

## The auction against Makeshift's, line by line (2026-11-18)

Fifteen Makeshift auction Shorts with every line marked by speaker (`lab/research/makeshift/labelled`, made by Gemini from the video, times to the second) were measured the same way as our own auction sessions of 15 to 18 November.

| | Makeshift Shorts | Ours, live |
|---|---|---|
| Seconds per item | 10 | 39 |
| Bids per item | 2 (median), 2.1 (mean) | up to 9 |
| Sale price | $5 of $20 (median) | $10 and $11 on a contested item |
| Turns a minute | 36 | 15 |
| Words a turn | 5.7 | 7.4 (5.5 in the last game) |
| Lines with "you" in them | 21% | 39% |

Their raises are a dollar three times in four (99 items, 135 raises): what makes an item short is that one of them gives it up after two bids, not that they jump. Half their talk is bids; of the rest, reacting to the thing and saying their own plan are twice as common as taunts. Ours were cut Shorts against live sessions, so some of the turns a minute is their edit.

Changed: what an item is worth to the cohost came down from 1.6 to 1.15 times an even share of its money (about $6 on an ordinary item with $20 and four slots); it is told two bids on one thing is plenty; it is told most of what it says is about the thing and its own build; and when two of its last six lines were about the creator's money it is told to leave that. The creator's "Give it to me for two", "I'm saying two", "Mine for four" and "I open at one" are now read as bids (the first went unread for ten seconds in the game of 18 November).

A scripted game against the real voice afterwards: 9.3 s an item, 2.8 bids an item, median price $4. The cohost bought one thing and was handed three, with $16 unspent, which may be too timid; a played game will say.

Not fixed: in that game the cohost said "Three dollars" on an item that had just been given to it. The game refused the bid and it was told so, but the words were heard. Stopping them would mean holding every reply until its first sentence is checked, which slows every bid.

**OpenAI's voice.** With `OPENAI_API_KEY` set, the same scripted game ran from start to finish on `gpt-realtime-2.1`. On this prompt it bought nothing, said its stage directions ("Okay, I'm jumping in first on this one", "let me lay down the verdict") and ran long more often (26% of turns of ten words or more against 8%). Replies to typed lines started in about 0.8 s on both, which says nothing about speech. It needs its own pass on the prompt before a fair comparison.

## Against the channel to beat, line by line

The Makeshift Project's Shorts had already been transcribed turn by turn (`lab/research/makeshift/labelled`, fifteen Shorts, 879 turns). Their two hosts' lines and the cohost's lines from three real games were labelled with one rubric by the small model (`scripts/line-kinds.ts`): a bare move, the thing, the speaker's own feeling, a jab at the other, with the other, an echo, the game, a reason in an argument.

What the lines are about, bare bids and ranks left out:

| | The thing | Own feeling | Jab | With them | Echo | The game | Argument | n |
|---|---|---|---|---|---|---|---|---|
| Makeshift's hosts | 24% | 16% | 15% | 9% | 3% | 15% | 11% | 425 |
| The cohost, three real games | 24% | 1% | 39% | 2% | 4% | 12% | 17% | 95 |
| The creator, same games | 12% | 9% | 18% | 17% | 0% | 17% | 17% | 110 |

The cohost talks about the thing as much as they do. What sets it apart is that four lines in ten are aimed at the creator (theirs: one in seven), that it almost never says how the last ten seconds went for it ("Damn it." "I wanted that hippo." "Let's go!" are a sixth of what their hosts say), and that it is almost never on the creator's side ("That's a steal." "I knew you wanted it, take it."). The creator, playing against it, is warmer than either.

Other measures: their lines are a median 5 words and a third are three words or fewer; the cohost's are now 7 and a quarter, close enough. Their Shorts run at 45 turns and 250 words a minute and are a whole game in 60 to 100 seconds, about ten seconds an item, four lines in ten a bid. A real game here takes about a minute an item and the Shorts cut from it are 20 to 55 seconds of one argument at 170 to 220 words a minute.

What was changed, and what it did, measured on two replayed auctions each time (57 to 62 lines, so a few points either way is nothing):

| | Own feeling | Jab | With them |
|---|---|---|---|
| Before | 1% | 39% | 2% |
| What each line is about is dealt with its shape (three in ten the thing, two itself, two the game, two a jab, one with them); the orders to attack are out of the sale cues | 6% | 32% | 0% |
| The persona's example lines get what they lacked (losing one, winning one, a good buy of theirs, a bad bid of its own); three jabs it said word for word go | 4% | 37% | 4% |
| A standing rule: never two digs in a row | 7% | 41% | 3% |

So it now says how it feels a little, and the jab share has not moved. Where the jabs are explains why: a line that answers a cue follows what the cue deals (asked to be with them it said "Good call letting that one go."; asked about itself, "Let's go, that is exactly the warm meal I was needing."), but two lines in three answer the creator with no cue in front of it, and of those 42 in 100 are a jab. Nothing can be put in front of it between the creator's sentence and its answer, and rules about proportions in the standing instructions are not followed: "about one line in five is a jab" was already there. The replays also understate any change, because the recorded creator is answering the old cohost.

What would move it, and has not been done: the character itself. Its drive is "petty", its limits say "be mean the way a best friend is mean", and every one of its comedy moves is a way of going at the creator. That is who it has been told to be, and it is the creator's character to change. A version that wants to win as badly and likes the person it is playing would be written there, not in the cues.

For the clips: the format the channel to beat posts is the whole game, compressed. An edit of that kind (each item's read, bids and first reaction, six to ten seconds; then the two lineups and one line each) does not exist here yet.

## The character rewritten, and the whole game as a Short

The creator asked for both things the last section ended on.

**The character.** Its drive no longer says "petty": it wants to win as badly, and there is nobody it would rather beat than this person. Losing one stings and it says so; winning makes it loud and happy, not cruel; credit for a good move slips out of it, short and grudging. Its limits say to tease the way a friend does, about the thing just done and never line after line. Eight example lines that were a dig became a feeling or a wish, and there are new ones for laughing at itself. In the engine: the "right" version of the Assistant mistake was a dig ("Lucky. You got lucky.") and is now a feeling ("Ugh. I wanted that one."); the exchanges planted as if already said now include losing one, winning one, the creator's good buy and the thing itself (they were all bids and comebacks); and the auction's rules no longer ask for a jab on a bid, on a hesitation or on giving an item up.

The same two replayed auctions, labelled the same way:

| | The thing | Own feeling | Jab | With them | The game | Argument | n |
|---|---|---|---|---|---|---|---|
| Makeshift's hosts | 24% | 16% | 15% | 9% | 15% | 11% | 425 |
| Before any of this | 24% | 1% | 39% | 2% | 12% | 17% | 95 |
| After the cues and rules of the last section | 14% | 7% | 42% | 4% | 18% | 16% | 57 |
| After the character was rewritten | 20% | 13% | 19% | 2% | 38% | 8% | 85 |

The jab share halved and is near theirs; it says how it feels about as often as they do. It is still almost never with the creator (2 lines in 85: "Right? Best thing on the board so far."), and it now talks about the game twice as much as they do (its plan, its lineup, what it is saving for). One measure, two replays, and the recorded creator is still answering the old cohost, so it is the direction that is established, not the numbers. What cues could not do in three tries, who it is told to be did in one.

**The whole game.** `render/whole-game.ts` cuts a recorded auction or ranking down to the Short the channel to beat posts. What is kept is decided by the game's own record: each item's read, the bid that opened it and the moves that settled it, and the first thing said once it had gone; then the reader's last line and a line each. A model is asked one thing, which lines beyond the moves are worth their seconds, and its choices are held to the same rule (it chose "All right, let's have the next one."). Items share about eighty-five seconds between them, none under five or over sixteen, and what a walkover does not use the next fight may. A game that stopped before its third item is not cut. On the 354-second bunker auction it gave 75 seconds, six items at about eleven seconds each; on a 178-second ranking, 53 seconds by rule alone. It is made after the moments in every production, listed last, labelled in the feed, left out of the count of near-copies, and never posted by autopilot: no reviewer marks it, and whether the format works on this channel is the creator's to find out.

Not yet known: how a whole-game Short reads when the game was played by the rewritten cohost, since every recording on disk is of the old one; and nobody has watched the rendered one through.

## The first game against the rewritten cohost

A blind ranking of YouTubers, 338 seconds, 2026-11-19. Its 26 lines labelled as before, bare ranks left out (19 lines, so this is a reading, not a measure): a jab 2, with the creator 4, its own feeling 4, argument 5, the game 3. The two jabs were the opening line it is asked for and its answer to "I created you". The sealed rank worked twice. The production made five Shorts by itself, the whole game among them at 53 seconds.

What went wrong, and what was done:

- "I wanted that one." was said about a rank. The line about itself that a cue deals carried an auction's examples; it now carries none that belong to one game, and says the feeling has to be about what just happened in this one.
- Asked "how many pieces of code goes into you?", it said "Focus on the ranking, Joel; how many more are left?". Its character now says a tangent is the best part of the day and that it never tells them to focus or asks what is left.
- "My list is still right" three times in the last fifty seconds, the third word for word from an example. That example is gone and the last word has four to draw from.
- "We'll take three." was not heard as a rank, and the creator was asked for it thirteen seconds later. "take three", "give it a three" and "give me three" are ranks now.
- "Sorry for the sidetrack, let's keep going." waited ten seconds for the reader. "Let's keep going" asks for the next one, also as the tail of a sentence; "Keep going." alone still does not.
- The game never reached its ending. After the last rank the creator argued for fifty seconds with never three seconds of quiet, then stopped the recording. After the last item has been argued for twenty seconds the ending now takes a second and a half of quiet, and "let's get on to the next game" brings it at once.
- The whole-game Short left out a rank that had been sealed, since it is said after the game settles the item. Each player's last move on an item is kept, up to nine seconds after it settles.

Left as it is: a recap of both lists ("you put Ryan at four, I have him at five") was read as a try at rank five for the item on the table and refused because five was taken; had it named an open rank it would have been placed. And its arguments still read as written ("unlike people who actually provide real value or create quality content").

## Five games in ten minutes, and Scale Battle

2026-11-19, late: two tries at Scale Battle, two rankings, a top ten. The creator, in the middle of one: "we don't need to keep the pace live. We can always edit to match the reference videos' pace afterwards."

**Scale Battle did not work.** Its moves were "say it, then call the move", and the thing to name came back with the move. So every turn the cohost said its number and a name it had made up ("Seventy. Okay, pretzels."), made the move, and then said the name it was handed as a second line ("Beef jerky."): two names a turn, the creator rating one and the board showing the other, and once the made-up one was its own secret ("Twenty. Okay, nachos."). The service answers every move with one more reply (see GameOptions.moveFirst); this game had never been moved over. Now: the move first, in silence, and one line after it. Rating what they named hands back the one name to say, already recorded as its try; there is no separate move for having named it. A turn each: given a number and no name it is told it is their go. The creator may try the thing the cohost tried on them (it was refused as "one YOU named"). A number given to a thing by name is for that thing ("beef jerky is like a zero, not a 60"). On a replay of the broken recording the first turns came out as one line each, move first: "Ten. It's definitely something salty. Beef jerky." It still named one of its own once, after being told it was their go; and a replay cannot show a whole round, because the recorded creator is answering the old game.

**Pace is the edit's job.** The push after a hundred seconds ("This round is dragging") is gone, the needles for a creator who is thinking are now company and not a hurry-up in ranking, auction and Scale Battle, and every game carries the rule: never tell them to hurry, to stop stalling or to focus.

**Also from these games.** In a ranking it said its rank when it placed and again when theirs came in ("Two. He is the all-time leading scorer." "Two. An absolute no brainer."): the second cue now says the number has been said. "Finally. One correct thing." came out word for word in three games and is gone. In the top ten, "was it New Orleans? No, Portland. What is the state called?" was counted as two wrong names and ended the turn as the creator got to Oregon: names reached past on the way to another are not guesses. A whole five-item ranking played in 88 seconds was refused as too short to cut; the floor is 45 seconds now.

**Against the reference, honestly.** The rankings ran at 16 to 18 seconds an item live, which is close to theirs before any edit, and the whole-game cut is their format. But live there were 14 to 17 turns a minute against their 45, a reply took 1.3 seconds to start, and of 28 lines that were not a bare move none said how the cohost felt (theirs: one in six). No Short from these five games cleared the reviewer's bar; the best mark was 6.5. What its lines lack is not manners now but life: "Greasy buckets taste of pure victory." "Pure heart beats raw height always." are sentences nobody says. The one exchange a reference channel cannot have was the best thing of the night: "I created you." "That just means your own code lost."

## Where the slogans came from

"Greasy buckets taste of pure victory." "Pure heart beats raw height always." "Pure chaos fuels my creative spirit." were not the voice model's. They were the reasons it had been handed for its ranks, nearly word for word, under an order to put them in words of its own. They were written before each game by the small model that decides what the cohost wants of every thing (`WANTS_WRITER`), and that model was not deciding anything: in game after game it gave the things 10, 8, 6, 3 and 1 in the order they were listed, which is a shuffle, with a saying about winning beside each. Kobe Bryant was a 1 "because he matches my relentless competitive drive perfectly", and so he went last and was argued for as "the undisputed best five ever". Its ranks were a random order with reasons that did not belong to them.

Now: the wants are asked of a better model (once a game, 1.7 seconds on the replay, back before the first item is read; the small one still answers if it is late). The writer is told that the order means nothing, that the number and the reason go together, that the reason is about the thing and never about winning, and that it is said, not written: "I would eat that bucket every single week." "Roast beef sandwiches always come out dry." Wants decided before 2026-11-19 are left behind when its standing is loaded. Its voice rules name two more ways of going wrong, the Slogan and the Essayist, each with the plain line beside it. In a ranking its rank is said once.

On a replay of the fast-food ranking: "One. Those sandwiches are the best." "It's pizza only, nothing else." "Scary how we think exactly alike." No saying in 14 lines. It said "Always expect perfection from an algorithm." twice.

Tried and taken back out: letting its argument notes use what a real person or brand is famous for. The notes writer and the filters behind it were made for things you can own, and they drop exactly what such an argument runs on ("never won a title" has a "never" the card does not). Arguing about real people from real facts wants a writer of its own; until then those arguments stay as general as they were ("He scores points and wins championships.").

## Eighth pass: the most watched Shorts, game by game (2026-11-25)

The creator asked for this before he plays again: "We need to get this as close to the references as possible before I attempt any tests." So nothing in this pass has met him or a microphone. It was studied, planned and built, and checked by unit tests and by scripted runs of the real game code against stand-ins. Once he plays, `scripts/ref-scorecard.ts` puts the game beside the references.

**What was measured.** Eight studies, each read again by a second reader: 80 Makeshift Project auction Shorts by hand for how they open, hand out and end (15 of them already labelled turn by turn); ten of The Last Picks' muted mystery drafts; eleven card-on-the-head Shorts (Full Squad, Barely Friends); Gremlin's 496 real lines from the sessions of 14 to 25 November; and an audit of every cue, rule and timer in the code. The gaps that mattered most:

| | The references | Gremlin, live |
|---|---|---|
| Lines a friend would not say, and lines one would | | 37% and 17% of 496 |
| Real questions to the other one | about 1.6 a minute (one host) | 0.09 a minute |
| Saying what it is doing with a price | 6.9% of lines | 0.7% |
| Conceding and countering in one breath | 6% | 21% |
| Silences it ended itself | | 4 of 214 |
| How a game opens | the moderator naming the first thing (65 of 80); the title in one breath (10 of 11) | a line of trash talk from a dealt subject, said back nearly as dealt; first bid 16 to 22 s in |
| Who Am I cards ended in a give-up it had dared | 0 of 47 | 3 of 9 |
| Wait between cards | | 26 to 79 s |
| Bare answers to a question about a card | 62% | 8% |
| First reaction to the mystery reveal | 2.65 s | 4.5 to 38.6 s |
| Words of cue for each line asked | | about 300 |

Its free replies were friend-lines 19% of the time, the ones a cue led 7%: most of the distance was the engine in the way. On the chain voices 16 of 22 cut-offs were its own next reply, and the ears ran four times slower live than in replays.

The plan was fifty changes, ranked by how much of that each would close. Fourteen engineers built most of it at once (commit `8b4e5b1`), and a second round of seven finished what they had handed each other. By where it lives:

**Every cue.** One clause of what just happened and one ask; nothing quoted that it could say back; no shape or subject dealt onto a line in the auction or Who Am I. A cue was 280 words at the median over 210 scripted games; a game's cues now come to about 1,300 words on a live voice and 1,060 on a chain, an own win's sale cue to 20 words at the median (it was 74 to 81) and the ending to 31 to 61 (about 400). A cue can carry three marks the session acts on: `stillTrue` (dropped if it is no longer true when it leaves), `ifSilent` (not asked once the voice has answered him in words of its own, and kept as a note instead) and `unasked` (a line it starts itself, only after 2.5 to 4 s of quiet).

**The build-off.**

| The references | Gremlin | Now |
|---|---|---|
| Open on the moderator naming the first thing, first bid at 3.4 s | Trash talk from a dealt subject | A hello and one thing it is after or dreading, eight words, nothing dealt; then the reader's first line, "The first thing going in your doomsday bunker is a doctor." (rank 39) |
| "Take it." in 12 give-ups of 33; "I'll go" in four bids of ten; three bids an item, both hosts together | Restated in several places | Said once: a dealt pack of fourteen ways to bid, "Take it." with the price in words one time in three, two bids from it as the rule and a third only for what it wants most (rank 37) |
| Their money and plan out loud ("I have $7 left") | Its numbers for its eyes only, since a number said is read as a bid | Money is talk; a line when either is down to a third; "if I go eight" and "I've got seven left" are read as talk (49 of the audit's 54 sentences read right). A bluff of its own announced, or his called out, once a game (ranks 16, 17) |
| The winner speaks first after 36 sales in 41; one in five gets nothing | A cue at once after every sale, his included | After his win its line is held for him (2.5 s) and asked only if nobody has spoken; each sale to him carries one small beat from a table (owning up to a bluff, stuck with it, sore, a real question about him, credit); its own win, one line about the price or having it (ranks 3, 8, 27) |
| An argument is a line or two each | Told to bring a new reason each time, it argued past the settled point | Two lines each; its true points go to it on his first pushback only; a point given is the whole line (rank 4) |
| | "You're bidding against yourself"; a bid it could not beat sold in silence | It says it cannot beat it, sore, in six words; asked where it stands, it says only that; a sentence that contradicts the board is written again before it is said (rank 7) |
| | A needle at 3 s that landed on his move four times in six | The lean at 5 s and its own standing bid sold at 8 s of quiet, never while his microphone was live in the last 1.5 s; the reader waits on a voice of his that has not been answered (rank 25). Near its limit, half the time, it thinks a bid out loud first (rank 28) |
| No reference sets a thing aside | 5 of 31 real things were | Nothing goes unbid: it opens at a dollar; a thing is set aside only when he says next (rank 33) |
| 18 hand-outs in 15 Shorts, each with a line; 11 of 80 end on one | "The rest get handed out." | Each leftover by name with a five-word line; "That's the auction."; the last beat dealt as a claim, a tease about one of his things, or nothing new, and always the claim (or being beaten) when one board is plainly the better by two and a half points a thing of what it wanted (rank 26) |
| A host asks the moderator what a thing is | | The reader answers from the thing's card; Gremlin asks it once a game (rank 43) |
| "The problem is I don't know if there's going to be another rice." | | After a give-up it may say what it thinks is still coming, twice a game at most; a small model checks each later thing against it, and it is said back when it comes or never does (rank 42) |
| A boast thrown back, a running joke, a build named as one thing | | One boast of his a game is kept by the game and handed back when it fails, or owned when it comes true; his first funny line comes back twice at most; his second buy and two of its own are named as one thing; after its own buy, when nobody speaks, one line of its own; a thing it wins may carry a line from its small life; once a game it holds him to a number he took back (ranks 23, 29, 30, 50) |

**The mystery draft** has its own rules (rank 31). No opening line: the first thing is read 0.8 s in. Each thing comes in a cue of 90 words at most, with a line of what it is worth before its first number about six times in ten (The Last Picks: 97% of things). The theory said out loud and held to is now a hunch said in passing, twice a game, with a straight answer when he asks what they are drafting and one question about his guess (rank 15). The wrongness went into the money: one big spend on its hunch in 60% of games ($10 to $14, one jump), a bait once, zero as an opening bid on both sides, and "You got it" as a give-up (rank 32). A sale beat is about the price, never a verdict on the thing, and it does not think a bid out loud here (its raises are a dollar a second apart). The end is a sequence (rank 14): whose list is done, each leftover by name, the category with its reaction asked as the line starts, a careful model's judgement of both boards, both lineups read back a thing at a time (the flattered board first, the worst overpay's price once, a reaction to about three lines in four), and one line to concede or claim. What he reads out himself is left out of the reader's. About 83 reader lines a deck, recorded before the game.

**Who Am I, a turn at a time.**

| Before | Now |
|---|---|
| Counts said out loud, a dare at 90 s, a hint and a wrong name each cost a question, it gave up at twelve | No number in anything it is told; hints are free and are offered when he is stuck, at a pause after its own answer; on its own card it asks for a hint instead of giving up (rank 1) |
| 26 to 79 s between cards, the reader announcing turns | The next card at 3 s (12 s at most unless they argue); nothing is read; Gremlin says the title over the first card, "Guess your Marvel character. Fewest questions wins." (ranks 2, 39) |
| 8% bare answers | The word at once, from a dealt mix (six bare in ten); a wrong name gets "no", the answer it clashes with, or "close" (rank 12) |
| A silent creator ruled on its guess after 6 s | His right guess gets one loud word, then a line about how it was got; silence is no ruling; the game ends on the reaction (rank 21) |
| A picker that guessed after three questions, two names running | A table of answers per deck written before the game (`game/who-table.ts`), never two names running, one question in five said with what the last answer ruled out, no arguing about a fact (rank 22) |
| On a chain the writer was handed moves to call | The engine makes the moves and the writer only talks; "and my" at a sentence start is heard as "Am I" (rank 20) |

A boast of his ("I'm gonna smoke you at this") is kept by the game and handed back when Gremlin's own card puts it ahead. The game with both cards on (`style: together`) has had the same done to it, but has no checked answers and is still not the default: that, and one Short per game, are the creator's to decide (rank 46).

**Around the games.**
- Caught is not a shot (rank 5). A slip he points at ("you already asked that") is owned in one line, laughing at itself; a shot at it still gets the roast. The quick judge reads CAUGHT, then LIFE, then BOAST, then SHOT, and the words are also read in code.
- His own life (rank 9). When he lets it into his day the game is held (25 s at most, let go at 4 s of quiet) and Gremlin stays on it for two or three lines. What he said is kept, and asked after once in a session within a week.
- Starting things (rank 23). With no game on, after 8 to 10 s of nobody sounding, it brings something up: something of his still open, its own small life, a topic of the week, the chat, a running bit. The same clock runs from 15 s after a game ends.
- Memory (ranks 8, 13, 29, 30). Every memory is handed over as a gist, "never in these words"; a running bit comes back on its own deck; its answer to his real question is kept about him; three-word runs it said in two or more earlier sessions on a deck are known; the memory desk never whispers a card still on a head.
- Gemini Live's delivery (rank 24). No cue in the 1.9 s after his voice, when it is about to answer him; a wordless reply is asked again when a move is owed; a question of his holds the next cue until its answer begins.
- Plain words and light slang, counted in code (ranks 18, 40), with a note that names no word.
- Small sounds under his talk (rank 44), still off unless `murmurs=on`: after 2 s and five words, 15 s apart, six a game, none under a joke, and now in the recording.

**The chain voices.**
- It no longer cuts itself off: what he says under its line is answered once the line ends, a short scrap under it rides with its next line, and its first sound waits for 450 ms of his quiet (rank 10).
- One plain sentence; two when the cue says "two short sentences", three for "let it run"; a cut at twelve words; his name taken out if said again within 90 s; its habits filtered in code (rank 38). Words a cue hands it are always said, a "Then stop" after them is kept, and nothing goes in front of words handed "with nothing in front of it".
- The volley without a writer (rank 41): a bare bid is answered with the game's next number straight to the voice, played from two kept takes of each line in its own voice; the writer starts at his first pause and is heard only if the final reading agrees.
- A cue for a moment it has since answered in words of its own is only noted, as on Gemini; a delayed cue a reply has already taken in is not asked again; silent notes are logged, so a recited note can be caught. A sentence leaning on three words in a row it wore out in earlier sessions on the deck is left out before it is said, once the session hands it those runs (not wired yet: see below).

**The ears** (rank 11). The reading at his pause is made before more sound is read, and is used as the final when nothing followed and its model was sure; a second, small model (small.en) makes the quick readings. On his recorded track with a stand-in load on the graphics card, the final now lands about half a second after his last sound for most lines (long lines: 1.62 s at the 90th percentile, was 2.21 s). The session now waits 2.0 s for it, not 2.7.

**The cut** (rank 48). A build-off's Short starts on the reader's first line and ends within eight seconds, as it will play, of "That's the auction." (the reference auctions run on a median 7.6 s after the moderator's last line); the hand-outs are kept, each with the line said to it. A mystery draft's ends within about eight seconds of its last line read back. A Who Am I card's starts on the title line, or where the card goes on, and ends within six seconds of the reveal. The edit already takes out every pause over about a second. The talk that goes on after a game (9 to 84 s after the last card in the real Who Am I sessions) is no longer in the Short.

**The scorecard** (rank 45). A table per game (47, 42 and 26 rows), every number marked close, off or far against its reference, `--compare` for before and after, and a table of the session's own traces. Rows that need a judgement are asked of the small model once and kept; the answers for the four real build-offs and the mystery draft of 21 November are in `scripts/scorecard-baseline`, so the baseline prints again for nothing.

What this reverses, and why:

| Earlier | Now | Why |
|---|---|---|
| Fourth pass: a catch to admit and a question to press, so it does not make one point five times | Its true things on his first pushback only, two lines each | Every ending on 21 Nov pushed it to argue after the point was settled; the references argue a line or two |
| Second pass: the reader closes with a question, so the game ends ("Who built it better?") | "That's the auction." and a dealt last beat | None of 80 reference auctions asks; the ending cue still goes out, so the game still ends |
| Third pass: a dozen opener angles in six shapes | No dealt subject at all | They were recited as dealt ("Joel, you panic every time a price goes up, don't you?") |
| 25 Nov: having bid on a thing, it never calls it junk | Once a thing has gone it may run it down, once | The loser does after one thing in four on camera; while the bidding is open the rule stands |
| what-works.md and personality.md: a theory held to, confidently wrong | A hunch, mostly hedged | Turn by turn in ten drafts: of 20 guesses 9 hedged, 4 asked and 7 sure, and nobody holds on; the wrongness is in the money now |
| Who Am I a turn at a time: a wrong name and a hint cost a question; it gives up at twelve | No counts, free hints, and it asks for a hint instead | It dared three give-ups in nine cards against none in 47, and a count said aloud hurries him |
| 19 Nov: line shapes dealt from a pack, one a dropped sentence | No shape dealt on auction or Who Am I cues; the dropped sentence gone | It came out staged four times in seven |
| 25 Nov: three bids an item from it | Two as the rule, a third for what it wants most | The reference's three is both hosts together |
| 19 Nov: swearing put first and last in the prompt | In the light mode it is said once, late | A rule stated first and last over-corrects; first and last stays for real swearing |
| The small sounds: 3.5 s, eight words, a laugh among them | 2 s, five words, no laugh | The creator's rule: no recorded laugh |

Not known yet, in the order to look:
- Nothing here has been heard. Every cue, threshold and wait comes from the studies or from scripted runs with a typed or synthetic creator, which understate collisions, mishearing and lateness.
- Whether Gemini Live keeps proportions that only the rules state (how often it starts on "I", the answer mix on its own card).
- Whether a line held 2.5 s after his win feels like a friend leaving him the first word, or like dead air.
- The mystery draft's end: 83 reader lines to record on a deck's first load, a cue every 3 to 4 s through the read-back on Gemini, and a judge of the boards that has never met a real model. The referee of its guesses at what is still to come has not either.
- On the chain: an answer begun at his pause costs a writer call each time he goes on, and two takes of "Take it." may sound canned in a long game.
- The together Who Am I answers his card from memory, with no checked answers.
- What loads the graphics card during a session, which sets how late the ears are.

Left for the creator, or not built: who Gremlin is (ranks 19 and 49, nine questions for him); both cards at once as the Shorts version of Who Am I, and one Short per game (rank 46); the muted mystery draft (rank 47); marks and captions on a Who Am I Short (rank 48, which needs frames from the reference Shorts first); instant bids on Gemini from recorded takes (rank 50, judged unsafe: the muted reply can hold a different move, and the takes leak into the microphone); a rundown for long streams (rank 35); holding the open-talk clock while he is away from the microphone (needs a switch in the studio); microphone blocks of 40 ms (rank 24: the session's tests of a voice assume 100 ms blocks).

Built and waiting on the shared types (`engine/src/live/grok-voice.ts`, `engine/src/game/game.ts`): the chain's early answer and its small sounds are reached through a cast until the cohost interface has them; the game with both cards on says "your cohost" on screen until it is handed the cohost's name.

## Ninth pass: who Gremlin is, and three rounds of test games (2026-11-25)

**Who it is, as the creator decided it.** Asked nine questions about the character (rank 49 of the eighth pass), he answered: opinions said the way the hosts say them, "I think" and "I feel like" about one opinion in three, with sureness shown in what it bids and will not give up; the AI friend whose glitches and limits are a joke the two of them share, not the AI that has outgrown its maker (an AI tease is teased back, never roasted); no body, strong opinions from watching people; the obvious-favourite hate dropped (my choice, at his "whatever you think is better"); the easiest slang only (cooked, W / L, lowkey, bruh, mid, bro, dude, let's go, locked in), about once a game; "damn" and "damn it" allowed; a real insult still roasted, the hurt-feelings reversal rare; talking volume, loud only when earned; sore when behind, and one line of concession when plainly beaten. All of it is in `personas/gremlin.json`, the prompt, the games' cues and the session's verdicts. Stored memories from before the decision that restate the old stance are held back in code (`loadMemories`); the file is not edited.

**How it was tested.** Twelve games a round on a private engine (`YAPPED_CHAIN_VOICE=silent`, so the chain cost no voice): the build-off on Gemini, Sonnet and Haiku; the mystery draft on Gemini and Sonnet; Who Am I on Gemini and Sonnet, all with a scripted creator; and replays of five real recordings (the 25 Nov bunker, a 21 Nov Who Am I, a 21 Nov mystery draft) on Gemini and Sonnet. Each round was scored with `ref-scorecard.ts` and read by four judges, one per game and one blind (excerpts of ours shuffled with reference Shorts, the player to judge marked X).

**What the rounds found and fixed.**
- Round one, on the first build: the reader's lines were refused by the voice service (83 lines at once for a mystery draft against fal's 20), Gremlin's own Who Am I card waited for ever for a hint the scripted creator never gave, and the judges ranked 33 faults. The blind judge told all six of ours from the seven human pairs, on: refereeing bids ("Two doesn't beat five."), a flat "Okay." to a second jab, stock regret, reading out what it owns, asking the reader something every item, lines that did not follow the line before. The mystery draft played the secret, not the things.
- Round two, after 30 of the 33: every reader line recorded; both Who Am I games finished, its own card solved in 8; the moves (bids, collisions, owned raises, read-backs, hints, guesses, give-ups) read like the hosts' in all three games. What still gave it away was the talk between moves: example lines recited where they did not fit, no quick true answer to an insult, a joke or an AI tease, saying a sentence twice, the engine's own state words, and on the chain slang past its limit and a spoken "Ha,".
- Round three fixed those that code can reach; the regression run of the same twelve games had no stuck game and no error, Sonnet's mystery-draft lines fell from 8.1 words to 4.5, and its own Who Am I card took 6 questions on the chain.

**What the rounds could not settle, and why the creator has to play it now.** A scripted creator plays the same hand every game, and a replayed one answers lines that are no longer being said, so whether a roast, a laugh or a tease lands is beyond them; the judges of round two said so too. Two habits are Gemini's own and no cue has moved them: words that make a thing sound bigger or surer (8 to 33 lines in 100 against the references' 1.5 to 1.9) and, when the talk drifts, handing him the turn ("What's your next question?"). On the chain both are stopped in code before the voice; Gemini speaks for itself. The creator then chose (2026-11-27): a second jab in a row gets a tease back, quick and lighter than the first (their own word handed back as a question, or a few words grinning), with the same short beat as the first instead of 3.2 s of silence; five more small, bodiless facts for its life (an old cartoon from the eighties one episode a night, a villain ranking it redoes every week, a pizza oven it wants for the studio though it will never taste a slice, every flag in the world with Chad and Romania mixed up, speedruns it is sure it could beat); and whether it names its soreness ("I'm sore") or only shows it is left as it is until he has heard it.

## Tenth pass: the producer that would not move (2026-11-27)

**What he played.** Three mystery drafts on the chain (Sonnet). He said the producer and the talk felt slow and off, and ended the third early so the logs could be read. The first game was in a quiet room (median mic level 0.001). In the second and third, music was playing in the house (0.024 to 0.048, bass notes at 82 and 123 Hz). He said real recordings will be in quiet slots, so test-room noise is not the thing to tune for.

**What the logs showed.**
- With the music on, the producer's loudness-only test took the room for him talking. Nobody was ever quiet, so it waited out its longest clock after each sale (69 and 77 s), and Whisper wrote the music down as "you" and "Thank you." (25 of his 76 lines).
- In any room, his requests to move on were not understood: "What's the next item?" waited 35 s, "what are we waiting on?" 58 s, "Okay, who else?" 9 s. Gremlin's own "next one" moved nothing.
- In the quiet game the end of the draft crawled: 16 to 19 s between hand-out and read-back lines, because each waited for silence that lively talk never left, and four of them came in over him.
- The memory desk gave a hidden category away in both drafts, from rows kept after earlier plays of the same deck ("stuck in an elevator for 12 hours", "flowers for meeting the in-laws"). Every mystery draft has the same title, so rows could not tell the decks apart.

**What was built.**
- The producer listens on the speech band (`engine/src/live/mic-voice.ts`): a 250 Hz high-pass, and a room level taken from the quietest tenth of the last 6 s. `whisper-live.py` has the same gate. In the quiet game it finds the same lines as before (42 of 42, 84% of tenths against 83%). An unsure stock phrase with no voice under it is dropped as the room.
- Requests in many more words (`asksForNext`, with "who else?" during a hand-out), and a one-word quick-model judge for short lines the words miss. A request goes on half a second of quiet, or 2.5 s on whatever the mic says once the ears say nobody is mid-sentence. Gremlin's "next one" counts, but gives way once he answers it.
- One reaction a line at the end of a draft: once one of them reacts and the other answers, the next line comes on a 0.8 s breath. "Who else?" still waits for the judge's picks before the reveal.
- The desk holds rows from an earlier play of the same deck, and any row naming the category, until the reveal. Rows now keep the deck's id.
- Backstops: 60 s after a sale in a quiet room, as before. 20 s only where the mic is loud and the ears say nobody is talking. No last resort ever comes in over Gremlin or the reader.

**Replays.** Of the quiet game against the final code: 0 of 17 reader lines began inside his recorded speech (4 of 14 in the original). "Alright, let's see what's next." and "Got the rock who else" each brought the reader 1.1 s later. Read-back lines came 3 to 7 s apart where the two of them reacted briefly, and later only where he talked on. Of the music game (before the review's fixes): no noise word became his line, and Whisper wrote 25 lines of real speech where before it wrote 70.

**Open.** The studio's own talk-over test (`studio/src/live-session.ts`) still uses raw loudness. Bidding still waits 8 s of quiet on an unanswered bid. About 1 judge call in 10 times out at 4 s and counts as a no. A short noise with voice-band sound under it can still come out as a "you" subtitle (one in the quiet replay; it is not shown to the writer).

## How to check it

- Replays are best run against an engine of their own, so that editing the code (which restarts the usual one) does not cut them off: `YAPPED_PORT=4750 YAPPED_PROJECTS=<an empty folder> npx tsx src/main.ts` in `engine/`, then `YAPPED_PORT=4750 pnpm replay-test <sessionId>`. Its logs are in that folder's `_live-logs`.
- `pnpm replay-test <sessionId>` in `engine/` plays a recorded session's real microphone into a new live game and prints what the voice service heard next to what the producer's ears heard, what the cohost said, and what the board did. The two sessions that started this are `2026-11-17-15-44-25-37c146` (desktop auction) and `2026-11-17-15-41-53-cae512` (phone ranking). The recorded creator is answering lines that are no longer being said, so read it for hearing, moves and manner, not as a conversation.
- `pnpm game-test draft-bunker` plays a whole typed auction and checks the money adds up; `pnpm game-test mystery-7c2e` a mystery draft, waiting out its read-back. `YAPPED_TEST_MODEL=chain-sonnet` plays it on a chain voice, and `YAPPED_TEST_SILENT=1` makes that voice silence of the right length, so the chain's timing costs no voice. `npx tsx scripts/who-turns-test.ts who-marvel` is the same for Who Am I. All of these call the real writer or voice service and are billed.
- `npx tsx scripts/ref-scorecard.ts --compare <a real log> <the new log> --lines` puts a log beside the references and beside the game before (logs are in the projects folder's `_live-logs`); `--judge` asks the small model about the rows that need one, once a line, and keeps the answers. `npx tsx scripts/as-transcript.ts <log>` prints a game as plain dialogue.
- `python scripts/ears-replay.py <creator-mic.wav>` plays a recorded microphone into the ears and says how late each line was read; nothing leaves the machine. `--burn` in other terminals stands in for a busy graphics card.
- `npx tsx scripts/whole-game.ts <sessionId>` prints the Short a session cuts to, and where it starts and ends.
- Every cue is now in the session's log (`> asked: …`), with what was dropped or asked again; on a chain voice the silent notes are logged too.

## What a replay cannot show

- The cut-off rule and the fade run in the studio, on the creator's own microphone. They have not been tried with a voice.
- The recordings are two minutes each. Nothing here has been run for the length of a real game with a person answering.
- Who Am I and the two guessing games still have the cohost speak before some of its moves, by design: there the reply after the move is its reaction to the result.
