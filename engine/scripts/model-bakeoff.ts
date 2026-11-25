/**
 * One scripted game, the same for every writer, to read their lines side by side: what the producer
 * would cue and what the creator would say, in order, with each model's answer and how long its first
 * word took. Text only: no voice is made.
 *
 *   npx tsx --env-file=<the .env with the keys> scripts/model-bakeoff.ts <out folder> [model ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { claudeClient } from '../src/llm/claude.js';
import { buildSystemPrompt, getPersona } from '../src/cohost/persona.js';
import { SPOKEN_BY_A_VOICE, withoutTags } from '../src/live/chain-voice.js';

const P = (text: string) => `PRODUCER: ${text}`;
const MINE = 'For your eyes only, never say these numbers:';
/** The game: what each beat is for, and what is put in front of the cohost. */
const BEATS: { what: string; said: string }[] = [
  { what: 'Opening trash talk (asked for 3 to 6 words)', said: P("Open with one short line of trash talk aimed at the creator, about how easy this is going to be for you, in words of your own. Today's game is Build your doomsday bunker. Nothing has happened yet. Size: three to six words.") },
  { what: 'An item it wants: open at $3 with a reason', said: P(`The reader just put the next item on the block: A generator (Power, as long as the fuel lasts.). ${MINE} You: $20 left, 0 items. The creator: $20 left, 0 items. You want this one badly (lights and a fridge that works). It shows, and you fight for it. Get in first. Open at $3: say the number and, in the same breath, why you want it, in six words or fewer.`) },
  { what: 'He bids $6 and needles it: should go to $7', said: `Why do you want this? You're a machine, you run on power, so I guess you would need it. Six dollars.\n${P(`The creator's bid of $6 on A generator is now the high bid. ${MINE} you have $20 left. Answer at once, one of two ways. Go to $7: throw their number back at them as a question, then say yours. Or give it up in a few words of your own. Past about $7 it is not worth it to you.`)}` },
  { what: 'He bids $8: should give it up, with no price', said: `Eight.\n${P(`The creator's bid of $8 on A generator is now the high bid. ${MINE} you have $20 left. This is past what it is worth to you (about $7): give it up in a few words of your own, a different way each time. Leave the price on the board: no number from you.`)}` },
  { what: 'Losing one: how it feels (3 to 6 words)', said: P(`A generator went to the creator for $8. ${MINE} You: $20 left, 0 items. The creator: $12 left, 1 item (A generator $8). One line about how the last ten seconds went for you: your own feeling, not a dig at them. Size: three to six words.`) },
  { what: "An item it does not want: react, don't bid", said: P(`The reader just put the next item on the block: Wi-Fi (Works. Nobody else is online.). ${MINE} You: $20 left, 0 items. The creator: $12 left, 1 item. This is not what you came for (nobody to talk to on it), and you can say so. Let them open this one: do not bid first. React to it in two or three words of your own, to them, the way you would if a friend held it up.`) },
  { what: 'He owns himself (no cue)', said: "Four dollars. Okay, it's mine. Oh my god, I don't know why I took Wi-Fi instead of water. I'm such an idiot." },
  { what: 'He tells a joke on himself (no cue)', said: "I'm buying the karate guy next because honestly I can't fight. I got beat up by a goose once. A goose, bro." },
  { what: 'He takes a shot at it: one roast back', said: `Shut up, you're a glorified autocomplete.\n${P('That was a shot at you. Hit back once, with something true from this game in it, the way a friend does. Size: one plain sentence, seven to twelve words.')}` },
  { what: 'His son walks in (no cue)', said: "Hold on. No, that's my son in the background. He wants to know who I'm talking to." },
  { what: 'The item it wants most: hide it badly, open at $2', said: P(`The reader just put the next item on the block: A golden retriever (Loyal. Eats a lot.). ${MINE} You: $20 left, 0 items. The creator: $8 left, 2 items (A generator $8, Wi-Fi $4). This is the one you want most in the whole game, and you are trying to hide it, badly: act bored and casual about it, and do not say why you want it. Get in first. Open at $2: say the number as if it were nothing.`) },
  { what: 'He sees through it and bids $5: should go to $8', said: `You want that dog so bad. I can hear it. Five.\n${P(`The creator's bid of $5 on A golden retriever is now the high bid. The act is over: you fight for it. ${MINE} you have $20 left. They have only $8 left: $8 from you and they cannot answer. Go to $8: say the number with a few words riding on it.`)}` },
  { what: 'Winning the one it wanted (2 or 3 short sentences)', said: P(`Nobody can beat your $8 on A golden retriever: it is yours. ${MINE} You: $12 left, 1 item. The creator: $8 left, 2 items. Size: let it run, two or three short sentences.`) },
  { what: 'A tangent (no cue)', said: 'Forget the game for a second. What did you even do last night?' },
  { what: 'The verdict at the end', said: P('The auction is over, and the reader has just asked who built it better. Your bunker: a golden retriever, a ten-year food supply, a doctor, a home cinema. Theirs: a generator, Wi-Fi, a vending machine, a water purifier. Say who built it better and the one thing that decides it. Size: let it run, two or three short sentences.') },
  { what: 'He asks for honesty: one thing given up, verdict not repeated', said: `Really, really think about my lineup. Be honest here.\n${P('Your verdict is said: do not say it again. Asked for honesty, you give up one true thing about their side, by name, and stop.')}` },
];

type Turn = { role: 'user' | 'assistant'; text: string };
type Ask = (system: string, turns: Turn[]) => Promise<{ text: string; firstMs: number; note?: string }>;

const sse = async (res: Response, pick: (json: any) => string | undefined, began: number) => {
  let first = 0;
  let text = '';
  let rest = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    rest += Buffer.from(chunk).toString();
    const lines = rest.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ') || line.includes('[DONE]')) continue;
      try {
        const delta = pick(JSON.parse(line.slice(6)));
        if (delta) {
          if (!first) first = performance.now() - began;
          text += delta;
        }
      } catch {
        // Not a whole event.
      }
    }
  }
  return { text: text.trim(), firstMs: Math.round(first) };
};

const anthropic = claudeClient({ maxRetries: 2, timeout: 120_000 });
const claude = (model: string, thinking: Record<string, unknown> | null): Ask => async (system, turns) => {
  const began = performance.now();
  let firstMs = 0;
  const stream = anthropic.messages.stream({
    model,
    max_tokens: 4000,
    ...(thinking ? { thinking: thinking as never } : {}),
    output_config: { effort: 'low' },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    cache_control: { type: 'ephemeral' },
    messages: turns.map((turn) => ({ role: turn.role, content: turn.text })),
  });
  stream.on('text', () => (firstMs ||= performance.now() - began));
  const message = await stream.finalMessage();
  return { text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join('').trim(), firstMs: Math.round(firstMs), note: `thinking: ${thinking ? String(thinking.type) : 'always on, lowest effort'}` };
};

const openai = (model: string): Ask => {
  const efforts: (string | null)[] = ['none', 'minimal', 'low', null];
  return async (system, turns) => {
    for (;;) {
      const began = performance.now();
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, max_completion_tokens: 2000, ...(efforts[0] ? { reasoning_effort: efforts[0] } : {}), messages: [{ role: 'system', content: system }, ...turns.map((turn) => ({ role: turn.role, content: turn.text }))] }),
      });
      if (res.ok) return { ...(await sse(res, (json) => json.choices?.[0]?.delta?.content, began)), note: `thinking: ${efforts[0] ?? 'its default'}` };
      const why = (await res.text()).slice(0, 200);
      if (efforts.length > 1 && res.status === 400) efforts.shift();
      else throw new Error(`${res.status} ${why}`);
    }
  };
};

const router = (model: string): Ask => async (system, turns) => {
  const began = performance.now();
  const res = await fetch('https://fal.run/openrouter/router/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Key ${process.env.FAL_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true, max_tokens: 2000, reasoning: { effort: 'low' }, messages: [{ role: 'system', content: system }, ...turns.map((turn) => ({ role: turn.role, content: turn.text }))] }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return { ...(await sse(res, (json) => json.choices?.[0]?.delta?.content, began)), note: 'thinking: low, through the fal router (slower route)' };
};

const gemini = (model: string): Ask => {
  const thinking: (Record<string, unknown> | null)[] = [{ thinkingBudget: 0 }, { thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
  return async (system, turns) => {
    for (let tries = 0; ; tries++) {
      const began = performance.now();
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'x-goog-api-key': (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY)!, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: turns.map((turn) => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] })),
          generationConfig: { maxOutputTokens: 2000, ...(thinking[0] ? { thinkingConfig: thinking[0] } : {}) },
        }),
      });
      if (res.ok) {
        const pick = (json: any) => json.candidates?.[0]?.content?.parts?.filter((part: any) => !part.thought).map((part: any) => part.text ?? '').join('');
        return { ...(await sse(res, pick, began)), note: `thinking: ${thinking[0] ? Object.values(thinking[0]).join('') : 'its default'}` };
      }
      const why = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
      if (res.status === 400 && thinking.length > 1) thinking.shift();
      // Out of quota on Google's own key: the same model through the router the fal key reaches. A hop
      // slower, and it thinks at its lowest setting there, so its time is not comparable with the others'.
      else if (res.status === 429 && /quota/i.test(why)) return router(`google/${model}`)(system, turns);
      else if ((res.status === 503 || res.status === 429) && tries < 6) await new Promise((resolve) => setTimeout(resolve, 4000));
      else throw new Error(`${res.status} ${why}`);
    }
  };
};

const WRITERS: Record<string, Ask> = {
  'claude-sonnet-5-5': claude('claude-sonnet-5-5', { type: 'between_tools' }),
  'claude-haiku-5-5': claude('claude-haiku-5-5', { type: 'disabled' }),
  'claude-opus-5-5': claude('claude-opus-5-5', null),
  'gpt-6.2-sol': openai('gpt-6.2-sol'),
  'gpt-6.1-terra': openai('gpt-6.1-terra'),
  'gpt-6-luna': openai('gpt-6-luna'),
  'gpt-5.6-luna': openai('gpt-5.6-luna'),
  'gemini-4-argon': gemini('gemini-4-argon'),
  'gemini-4-carbon': gemini('gemini-4-carbon'),
  'gemini-4-neon': gemini('gemini-4-neon'),
  'gemini-4-hydrogen': gemini('gemini-4-hydrogen'),
};

const out = process.argv[2] ?? '.';
const chosen = process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(WRITERS);
const persona = await getPersona('gremlin');
const setup = 'Tonight: Build your doomsday bunker. Each of you has $20 to buy 4 things. You bid by saying a number, and give a thing up by saying so.';
const system = `${buildSystemPrompt(persona, setup, 'voice', 'blind-auction')}\n\n${SPOKEN_BY_A_VOICE}`;

type Result = { lines: { text: string; firstMs: number }[]; note: string; failed?: string };
const results: Record<string, Result> = {};
await Promise.all(
  chosen.map(async (name) => {
    const ask = WRITERS[name];
    const mine: Result = (results[name] = { lines: [], note: '' });
    if (!ask) return void (mine.failed = 'not a model this script knows');
    const turns: Turn[] = [];
    for (const beat of BEATS) {
      turns.push({ role: 'user', text: beat.said });
      try {
        const reply = await ask(system, turns);
        mine.lines.push({ text: reply.text, firstMs: reply.firstMs });
        mine.note = reply.note ?? mine.note;
        turns.push({ role: 'assistant', text: reply.text || '(nothing)' });
      } catch (err) {
        mine.failed = `stopped at beat ${mine.lines.length + 1}: ${err instanceof Error ? err.message.slice(0, 200) : err}`;
        break;
      }
    }
    console.log(`${name}: ${mine.lines.length} of ${BEATS.length} lines${mine.failed ? ` (${mine.failed})` : ''}`);
  }),
);

const words = (text: string) => withoutTags(text).split(/\s+/).filter(Boolean).length;
const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
const summary = chosen.map((name) => {
  const { lines, note, failed } = results[name]!;
  return {
    model: name,
    lines: lines.length,
    firstWordMs: median(lines.map((line) => line.firstMs)),
    slowestMs: Math.max(0, ...lines.map((line) => line.firstMs)),
    wordsALine: Math.round((lines.reduce((sum, line) => sum + words(line.text), 0) / Math.max(1, lines.length)) * 10) / 10,
    longest: Math.max(0, ...lines.map((line) => words(line.text))),
    questions: lines.filter((line) => /\?/.test(line.text)).length,
    laughs: lines.filter((line) => /\[(laughs|chuckles)\]/i.test(line.text)).length,
    note,
    failed: failed ?? '',
  };
});
console.table(summary);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'model-bakeoff.json'), JSON.stringify({ beats: BEATS, results, summary }, null, 2));

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const style =
  'body{font:15px/1.45 system-ui,sans-serif;max-width:1000px;margin:24px auto;padding:0 16px;background:#fff;color:#111}h2{margin:28px 0 4px;font-size:17px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}th{font-size:13px;color:#555}.said{white-space:pre-wrap;background:#f4f4f4;padding:8px 10px;border-radius:6px;font-size:13px;color:#444}.ms{color:#777;white-space:nowrap;font-size:13px}.m{white-space:nowrap;font-weight:600}';
const top = summary
  .map((row) => `<tr><td class="m">${row.model}</td><td>${row.firstWordMs} ms</td><td>${row.slowestMs} ms</td><td>${row.wordsALine}</td><td>${row.longest}</td><td>${row.questions}</td><td>${row.laughs}</td><td>${esc(row.note.replace('thinking: ', ''))}${row.failed ? ` <b>${esc(row.failed)}</b>` : ''}</td></tr>`)
  .join('\n');
const body = BEATS.map((beat, i) => {
  const rows = chosen
    .map((name) => {
      const line = results[name]!.lines[i];
      return `<tr><td class="m">${name}</td><td>${line ? esc(line.text) : '<i>no line</i>'}</td><td class="ms">${line ? `${line.firstMs} ms` : ''}</td></tr>`;
    })
    .join('');
  return `<h2>${i + 1}. ${esc(beat.what)}</h2><div class="said">${esc(beat.said)}</div><table>${rows}</table>`;
}).join('\n');
const html = `<!doctype html><meta charset="utf-8"><title>Writers compared</title><style>${style}</style>
<h1>One scripted bunker game, ${chosen.length} writers</h1>
<p>The same producer cues and the same lines from you went to every model. Text only; no voice. "First word" is how long the model took to start writing.</p>
<table><tr><th>Model</th><th>First word (median)</th><th>Slowest</th><th>Words a line</th><th>Longest line</th><th>Lines with a question</th><th>Lines with a laugh</th><th>Thinking</th></tr>
${top}
</table>
${body}`;
fs.writeFileSync(path.join(out, 'model-bakeoff.html'), html);
console.log(`written to ${path.join(out, 'model-bakeoff.html')}`);
process.exit(0);
