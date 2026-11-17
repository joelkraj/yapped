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

## How to check it

- `pnpm replay-test <sessionId>` in `engine/` plays a recorded session's real microphone into a new live game and prints what the voice service heard next to what the producer's ears heard, what the cohost said, and what the board did. The two sessions that started this are `2026-11-17-15-44-25-37c146` (desktop auction) and `2026-11-17-15-41-53-cae512` (phone ranking). The recorded creator is answering lines that are no longer being said, so read it for hearing, moves and manner, not as a conversation.
- `pnpm game-test draft-bunker` plays a whole typed auction and checks the money adds up.
- Every cue is now in the session's log (`> asked: …`), with what was dropped or asked again.

## What a replay cannot show

- The cut-off rule and the fade run in the studio, on the creator's own microphone. They have not been tried with a voice.
- The recordings are two minutes each. Nothing here has been run for the length of a real game with a person answering.
- Who Am I and the two guessing games still have the cohost speak before some of its moves, by design: there the reply after the move is its reaction to the result.
