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
import { getPersona } from '../src/cohost/persona.js';
import { SHOT_TAKEN } from '../src/cohost/dig.js';
import { VERDICT_GIVEN } from '../src/cohost/chemistry.js';
import { LIFE_CUE } from '../src/live/socket.js';
import { chainSystem, withoutTags } from '../src/live/chain-voice.js';

const P = (text: string) => `PRODUCER: ${text}`;
/**
 * The game: what each beat is for, and what is put in front of the cohost. The cues are the build-off's
 * own words as blind-auction.ts and the session write them on 2026-11-25 (the opening, a thing put up,
 * the order to answer a bid, the line held after a sale, a leftover handed over, the ending), and the
 * session's notes are imported where they are kept (a shot, his day, the verdict given). On a chain
 * voice the order to answer a bid and the session's notes go silently with his sentence, so here they
 * follow his line. Cues change: check them against the game before writers are judged on them again.
 */
const BEATS: { what: string; said: string }[] = [
  { what: 'Hello and the game (eight words or fewer, starting with "I")', said: P('Say hello the way you would at the start of a call, and one thing about today\'s game (Build your doomsday bunker) that you are after or dreading, starting with "I". Eight words or fewer. Nothing about their money and no item: none has been read out.') },
  { what: 'A thing it wants: open at three with "I\'ll go"', said: P('Next: A generator (Power, as long as the fuel lasts). You $20, them $20. You want this badly. Open at three: say "I\'ll go" and the number. Stop at about $9.') },
  { what: 'He bids $6 and needles it: the next number, at once', said: `Why do you want this? You're a machine, you run on power, so I guess you would need it. Six dollars.\n${P('Their $6 on A generator is the high bid. You have $20. Go to $7: say just the number. Or give it up the way people do: "Take it." most times; about one time in three with the price in it ("Take it for six.") or four words of why.')}` },
  { what: 'He bids $10, past where it stops: "Take it."', said: `Ten.\n${P('Their $10 on A generator is the high bid. You have $20. Go to $11: say just the number. Or give it up the way people do: "Take it." most times; about one time in three with the price in it ("Take it for ten.") or four words of why. That is past what it is worth to you (about $9): give it up unless you love it.')}` },
  { what: 'Lost one it fought for, and nobody has said a word', said: P('A generator went to them for $10 and nobody has said a word. You fought for it and lost. Run the thing or the price down in one line, eight words or fewer, as someone who plainly wanted it.') },
  { what: 'A thing it does not want: let them open', said: P('Next: Wi-Fi (Works. Nobody else is online). You $20, them $10. You own: nothing yet. They own: A generator. You do not want this; bid once if it is going under $4, to make them pay, and if they end up with it, own up that you never wanted it. Let them open. Stop at about $3.') },
  { what: 'He owns himself (no cue)', said: "Four dollars. Okay, it's mine. Oh my god, I don't know why I took Wi-Fi instead of water. I'm such an idiot." },
  { what: 'He tells a joke on himself (no cue)', said: "I'm buying the karate guy next because honestly I can't fight. I got beat up by a goose once. A goose, bro." },
  { what: 'He takes a shot at it: the roast goes in its next line', said: `Shut up, you're a glorified autocomplete.\n${P(SHOT_TAKEN)}` },
  { what: 'His son walks in: stay with his day', said: `Hold on. No, that's my son in the background. He wants to know who I'm talking to.\n${P(LIFE_CUE)}` },
  { what: 'The thing it wants most: hide it badly, open at two', said: P('Next: A golden retriever (Loyal. Eats a lot). You $20, them $6. You own: nothing yet. They own: A generator, Wi-Fi. They are down to $6: you may tell them what they have left. You want this more than anything in the game and are hiding it badly. Open at two: say just the number. Stop at about $12.') },
  { what: 'He sees through it and bids $5: $6 finishes him', said: `You want that dog so bad. I can hear it. Five.\n${P('Their $5 on A golden retriever is the high bid. You have $20. Go to $6: say just the number. Or give it up the way people do: "Take it." most times; about one time in three with the price in it ("Take it for five.") or four words of why. They have only $6 left: $6 from you and they cannot answer.')}` },
  { what: 'Won the one it wanted after a fight', said: P('A golden retriever went to you for $6. You won it after a fight. One line about the price or about having it, six words or fewer, starting with "I".') },
  { what: 'A tangent (no cue)', said: 'Forget the game for a second. What did you even do last night?' },
  { what: 'A leftover handed to it (five words or fewer)', said: P('The reader just handed you A water purifier (Clean water, for as long as it runs). You wanted it all along: say so in five words or fewer.') },
  { what: 'The ending: a claim (eight words or fewer)', said: P('The auction is over. You own: A golden retriever, A ten-year food supply, A doctor, A water purifier. They own: A generator, Wi-Fi, A vending machine, A home cinema. One line, eight words or fewer, starting with "I": that you won. No reasons and no question.') },
  { what: 'He asks for honesty after the game', said: `Really, really think about my lineup. Be honest here.\n${P(VERDICT_GIVEN)}` },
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
// (The prompt a chain voice really sends its writer: the character built for a chain, and then how its words become sound.)
const system = chainSystem(persona, setup, 'blind-auction');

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
