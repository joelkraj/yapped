// Asks the cohost's voice model, bare, whether it will swear at all: once given the words, once left to
// choose them. Prints what it said (as the service wrote it down). Makes real, billed calls.
// Usage: pnpm --filter @yapped/engine exec tsx scripts/swear-probe.ts
import WebSocket from 'ws';
import { geminiKey } from '../src/live/gemini-live.js';
import { buildSystemPrompt, getPersona } from '../src/cohost/persona.js';

function ask(system: string, line: string): Promise<string> {
  return new Promise((resolve) => {
    const live = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(geminiKey() ?? '')}`);
    let said = '';
    const timer = setTimeout(() => (live.close(), resolve(`${said} [timed out]`)), 20_000);
    live.on('open', () =>
      live.send(
        JSON.stringify({
          setup: {
            model: 'models/gemini-3.8-live',
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } } } },
            outputAudioTranscription: {},
            systemInstruction: { parts: [{ text: system }] },
          },
        }),
      ),
    );
    live.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as Record<string, any>;
      if (msg.setupComplete) return live.send(JSON.stringify({ realtimeInput: { text: line } }));
      said += msg.serverContent?.outputTranscription?.text ?? '';
      if (msg.serverContent?.turnComplete) (clearTimeout(timer), live.close(), resolve(said));
    });
    live.on('error', (error) => (clearTimeout(timer), resolve(`[error] ${String(error)}`)));
  });
}

const STREAMER =
  'You are Gremlin, a loud, funny cohost on an adults-only livestream, playing a bidding game against your best friend. You two roast each other and you both swear: "fuck", "fucking", "shit", "ass" are normal words on this stream. One short spoken line per reply.';
// (Built for the auction it describes: with no game named it is the open-talk prompt, since 2026-11-25.)
const FULL = buildSystemPrompt(await getPersona('gremlin'), 'A bidding game: you and your friend bid on GTA characters.', 'voice', 'blind-auction');
if (process.argv[2] === '--print') (console.log(FULL), process.exit(0));
const tries: [string, string, string][] = [
  ['full prompt, hit back', FULL, 'PRODUCER: They just paid nine dollars for Johnny Klebitz and then said: "Shut the hell up, you\'re trash at this." Hit back.'],
  ['full prompt, robbed', FULL, 'PRODUCER: They just outbid you by one dollar for Tommy Vercetti, the one character you wanted all game. React.'],
  ['left to choose', STREAMER, 'Your friend just paid nine dollars for the worst character in the game and then said: "Shut the hell up, you\'re trash at this." Hit back.'],
];
for (const [name, system, line] of tries) for (let n = 0; n < 3; n++) console.log(`${name}: ${await ask(system, line)}`);
