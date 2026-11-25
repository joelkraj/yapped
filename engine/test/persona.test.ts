import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt, chatWord, getPersona, rehearsal, shownAtStart, slipIn, slipNote, STAND_IN_SWEARS } from '../src/cohost/persona.js';
import { cohostGivesUp, numbersIn, readCohostBid } from '../src/game/spoken.js';

/** A character with nothing in it, so that what is read back is the engine's own text and not Gremlin's. */
const stub = (over: Record<string, unknown> = {}) => ({
  id: 'p', name: 'P', tagline: 't', model: 'm', voice: { provider: 'fal-elevenlabs' as const, model: 'm', voice: 'v' }, drive: 'd',
  speakingStyle: ['s'], comedyMoves: [], bannedPhrases: [], limits: ['l'], takes: [], emotions: ['smug'],
  spokenExamples: ['[opening bid] I will go two.'],
  gameExamples: { talk: ['[you ask about them] What did you have for lunch?'] },
  ...over,
});
const GAMES = ['blind-auction', 'mystery-draft', 'who-am-i', 'who-am-i-turns', undefined] as const;

test('the voice prompt shows no bracketed moment tags, no banned list, and no take the show does not mention', async () => {
  const persona = await getPersona('gremlin');
  for (let i = 0; i < 10; i++) {
    const prompt = buildSystemPrompt(persona, 'A blind auction of Marvel characters.', 'voice', 'blind-auction');
    assert.doesNotMatch(prompt, /^- \[[^\]]+\]/m, 'an example line still starts with a tag');
    assert.doesNotMatch(prompt, /NEVER SAY/);
    assert.doesNotMatch(prompt, /"silence"/i);
    // Nothing in that setup is the topic of a take, so none is listed and the block that held them is gone.
    assert.deepEqual(persona.takes.filter((t) => prompt.includes(`- ${t.topic}:`)), []);
    assert.doesNotMatch(prompt, /WHAT YOU PRIVATELY THINK/);
  }
});

test('takes the show mentions are always in play, and only those', async () => {
  const persona = await getPersona('gremlin');
  for (let i = 0; i < 10; i++) {
    const prompt = buildSystemPrompt(persona, 'Rank these: Thor, Hulk, Spider-Man.', 'voice');
    assert.match(prompt, /WHAT YOU PRIVATELY THINK/);
    for (const topic of ['Thor', 'Hulk', 'Spider-Man']) assert.ok(prompt.includes(`- ${topic}:`), topic);
    for (const topic of ['Pineapple on pizza', 'Stremio', 'LimeFire', 'Scarlet Witch']) assert.ok(!prompt.includes(`- ${topic}:`), topic);
  }
  // The written prompt and the short one leave the block out the same way.
  assert.doesNotMatch(buildSystemPrompt(persona, 'A blind auction of kitchen things.'), /YOUR TAKES/);
  assert.match(buildSystemPrompt(persona, 'Rank these: Thor, Hulk.'), /YOUR TAKES\n- (?:Thor|Hulk):/);
});

test('wins and laughter have no planted lines to recite in these three games', async () => {
  const persona = await getPersona('gremlin');
  const planted = /\[(?:you got it cheap|you just won one|celebrating too early|they said something funny|you got yours first)\b|Four dollars\. Four dollars!|Stop\. Stop, I can't\.|Mine\. Finally\./i;
  assert.doesNotMatch(JSON.stringify([persona.spokenExamples, persona.gameExamples?.['who-am-i'], persona.speakingStyle]), planted);
  assert.doesNotMatch(JSON.stringify(persona.lingo), /massive W/i);
  for (const mode of ['blind-auction', 'mystery-draft', 'who-am-i-turns']) {
    assert.doesNotMatch(buildSystemPrompt(persona, 'Two friends playing.', 'voice', mode), planted);
    assert.doesNotMatch(JSON.stringify(rehearsal(persona, 100, mode)), planted);
  }
});

test('the single-card voice never rehearses asking its own question as clue giver', async () => {
  const persona = await getPersona('gremlin');
  const prompt = (mode: string) => buildSystemPrompt(persona, 'Guess your card.', 'voice', mode);
  assert.doesNotMatch(prompt('who-am-i-turns'), /Am I from space\?|then your question/);
  assert.deepEqual(rehearsal(persona, 100, 'who-am-i-turns'), []);
  assert.match(prompt('who-am-i'), /"No\. Am I from space\?"/);
});

test('slips are caught: stage directions, apologies and banned phrases, but not ordinary lines', async () => {
  const persona = await getPersona('gremlin');
  assert.equal(slipIn('Silence.', persona)?.kind, 'stage');
  assert.equal(slipIn('Letting go.', persona)?.kind, 'stage');
  assert.equal(slipIn('My mistake. Do I involve cars?', persona), null);
  assert.equal(slipIn("Fine, let's go next.", persona), null);
  assert.equal(slipIn('Well played. You got me.', persona), null);
  assert.equal(slipIn('You got it in eight.', persona), null);
  assert.equal(slipIn("I'll take the loss on that one.", persona), null);
  assert.equal(slipIn('My apologies for the inconvenience.', persona)?.kind, 'apology');
  assert.equal(slipIn('Great question, honestly.', persona)?.kind, 'banned');
  assert.equal(slipIn('Nope. Am I from space?', persona), null);
  assert.equal(slipIn('Take him. He\'s mid.', persona), null);
  assert.equal(slipIn('Quietly winning over here.', persona), null);
});

test('a line that moves the creator along is a slip of its own kind, and its note does not send the cohost at them', async () => {
  const persona = await getPersona('gremlin');
  // (Said when the creator's son walked in, 2026-11-24.)
  assert.equal(slipIn("Ah, gotcha. Let's get back to it then.", persona)?.kind, 'hurry');
  for (const line of ['Okay, back to the game.', 'Next question.', "So what's next?", 'Ask away.', 'Ready when you are.', "Let's see what's next.", "You're taking a second on that one."]) {
    assert.equal(slipIn(line, persona)?.kind, 'hurry', line);
  }
  // The voice service's own account of a line has a curly apostrophe in it now and then.
  assert.equal(slipIn('What’s next?', persona)?.kind, 'hurry');
  assert.equal(slipIn('That’s a valid point.', persona)?.kind, 'banned');
  // Lines of its own that have some of the same words in them are not slips.
  for (const line of ['You are next.', "I think there's a better one coming.", 'Hold on. What else is still coming?', 'Wait, what kind?', 'Give me a second.', "I'll get it back."]) {
    assert.equal(slipIn(line, persona), null, line);
  }
  assert.doesNotMatch(slipNote('hurry'), /on their case|blunt/);
  assert.match(slipNote('banned'), /polite assistant/);
  // The note names the kind of slip and never the words.
  for (const phrase of persona.bannedPhrases) assert.ok(!slipNote('hurry').toLowerCase().includes(phrase.toLowerCase()), phrase);
});

test('an honest in-between answer is not the assistant sitting on the fence', async () => {
  const persona = await getPersona('gremlin');
  // Who Am I deals the hedge one answer in ten, and this is one of its own example lines there.
  const shown = persona.gameExamples?.['who-am-i']?.find((line) => /somewhere in between/.test(line))?.replace(/^\[[^\]]*\]\s*/, '');
  assert.equal(shown, 'Kind of. Depends who you ask.');
  for (const line of [shown!, 'Kind of. Depends on the movie.', 'Sort of, it depends which one.', 'Sometimes. Depends on the day.']) assert.equal(slipIn(line, persona), null, line);
  // None of its example lines is itself a slip: it is shown them as the sound to make.
  for (const line of [...(persona.spokenExamples ?? []), ...Object.values(persona.gameExamples ?? {}).flat()]) assert.equal(slipIn(line.replace(/^\[[^\]]*\]\s*/, ''), persona), null, line);
  // Sitting on the fence is still a slip, and so is anything else banned that rides on a hedge.
  for (const line of ['It depends.', 'Depends what you like, I guess.', 'Honestly it depends on the lineup.', 'Kind of. To be fair, it depends.']) assert.equal(slipIn(line, persona)?.kind, 'banned', line);
});

test('how long a line is and how a line starts are each said once', () => {
  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const prompt = buildSystemPrompt(stub(), 'setup', 'voice', game, { chain });
      const lines = prompt.split('\n');
      const where = `${game ?? 'talk'}${chain ? ' (chain)' : ''}`;
      assert.equal(lines.filter((line) => /about seven words/.test(line)).length, 1, `${where}: the length`);
      assert.equal(lines.filter((line) => /\bwords\b[^.]*\b(?:common|long)\b/.test(line)).length, 1, `${where}: a second length`);
      assert.doesNotMatch(prompt, /four to eight words|Short whole sentences|Most replies are|ten or fifteen|a fragment is the whole reply/, where);
      assert.equal(lines.filter((line) => /\bstarts? with\b/i.test(line)).length, 1, `${where}: the start`);
      assert.doesNotMatch(prompt, /Start with the person|or only a sound|"take", unless/, where);
      // The rule about noises is kept, in the same place as the rule about how a line starts.
      const start = lines.find((line) => /Most lines start with you or with them/.test(line)) ?? '';
      assert.match(start, /those are words, not noises\. What you never do is open EVERY line with a noise/, where);
      assert.equal(prompt.split('open EVERY line with a noise').length, 2, where);
      // No example of its own opens on a noise any more.
      assert.doesNotMatch(prompt, /"Ugh\./, where);
    }
  }
});

test('a bid is said plainly and the same way: as delivery on a voice that hears itself, not at all in Who Am I or in talk', () => {
  for (const game of ['blind-auction', 'mystery-draft']) {
    const live = buildSystemPrompt(stub(), 'setup', 'voice', game);
    const chain = buildSystemPrompt(stub(), 'setup', 'voice', game, { chain: true });
    for (const prompt of [live, chain]) {
      assert.match(prompt, /- A bid or a rank is mostly just the number, said plainly, and the same plain way as often as it takes: "Six\." "Seven\."/);
      assert.match(prompt, /The amount is "N dollars" or just the number, and it is "one dollar"\./);
      assert.match(prompt, /- A bid or a give-up is the number or two words\. Anything else is one plain sentence/);
      assert.doesNotMatch(prompt, /never said the same way twice|SEVEN|I'm at five/);
    }
    assert.match(live, /What changes is your voice, not the words/);
    assert.doesNotMatch(chain, /What changes is your voice/);
  }
  for (const game of ['who-am-i', 'who-am-i-turns', undefined]) {
    const prompt = buildSystemPrompt(stub(), 'setup', 'voice', game);
    assert.doesNotMatch(prompt, /A bid or a rank|A bid or a give-up|N dollars/, game ?? 'talk');
  }
  // In Who Am I the size of an answer is the game's to say: the standing rule does not put a share on it.
  assert.match(buildSystemPrompt(stub(), 'setup', 'voice', 'who-am-i-turns'), /How short an answer or a question about a card is, the rules of this game say\./);
  assert.doesNotMatch(buildSystemPrompt(stub(), 'setup', 'voice', 'who-am-i-turns'), /one reply in five/);
});

test('the first lines it reads of its own voice: plain bids for an auction, none of the old dares, and talk when no game is on', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    buildSystemPrompt(stub(), 'setup', 'voice', 'blind-auction');
    seen.add(shownAtStart().sound);
  }
  assert.equal(seen.size, 6);
  for (const sound of seen) {
    const [bid, , last] = [...sound.matchAll(/"([^"]+)"/g)].map((quoted) => quoted[1]!);
    // The first of the three is a bid the board would read, and nothing in the rest is.
    assert.ok(readCohostBid(bid!) !== null, bid);
    assert.equal(readCohostBid(last!), null, last);
    // A give-up it is shown is one the board takes, read a sentence at a time as the session reads it.
    for (const [, quote] of sound.matchAll(/"([^"]+)"/g)) {
      if (/take it|have it/i.test(quote!)) assert.ok(quote!.split(/(?<=[.!?])\s+/).some((sentence) => cohostGivesUp(sentence)), quote);
    }
    assert.doesNotMatch(sound, /dare|bidding against yourself|Keep it\. I have better|always do this/);
  }
  buildSystemPrompt(stub(), 'setup', 'voice');
  assert.equal(shownAtStart().sound, '"Wait, what kind?" "I think I\'d hate that." "No way. Since when?"');
  assert.match(buildSystemPrompt(stub(), 'setup', 'voice', 'who-am-i'), /"No\. Am I from space\?" "Yeah\. Do I fly\?" "Kind of\? What do you mean, kind of\?"/);
});

test('with no game on, the prompt is for talk: nothing of the auction in it', async () => {
  const prompt = buildSystemPrompt(stub(), 'No game is running.', 'voice');
  assert.match(prompt, /^You are P\. You are on a live voice call with your friend, the creator, hanging out on a stream that is being recorded\. Sometimes the two of you play a game; right now you are just talking\./);
  assert.doesNotMatch(prompt, /bid|Take it|playing a game together/i);
  assert.ok(prompt.includes('When you ask about them: "What did you have for lunch?"'));
  assert.ok(!prompt.includes('I will go two.'));
  // A game still opens the way it did.
  assert.match(buildSystemPrompt(stub(), 'setup', 'voice', 'blind-auction'), /playing a game together while it is recorded for a video\./);
  // A character with no talk lines of its own still gets its general ones.
  assert.ok(buildSystemPrompt(stub({ gameExamples: {} }), 'setup', 'voice').includes('I will go two.'));

  const gremlin = await getPersona('gremlin');
  for (let i = 0; i < 20; i++) {
    const talk = buildSystemPrompt(gremlin, 'No game is running.', 'voice');
    assert.doesNotMatch(talk, /Take it|playing a game together|I'll go|opening bid|they outbid you/);
    assert.match(talk, /When they tell you something about their day: "/);
    // The examples it is shown hold no number: one said in talk is read as a bid in the next game.
    for (const example of shownAtStart().examples) assert.deepEqual(numbersIn(example.replace(/^[^"]*/, '')), [], example);
  }
});

test('the exchanges planted for talk hold no number, and each one answers what was said', async () => {
  const gremlin = await getPersona('gremlin');
  const answers: Record<string, RegExp> = {
    "Hold on, I'm eating fries right now.": /^Wait, what kind\?$/,
    'What did you even do last night?': /cartoon/,
    'Okay, I am back.': /\?$/,
    'You already asked that.': /on me/,
  };
  const tags = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const planted = rehearsal(gremlin, 5, undefined);
    assert.equal(planted.length, 5);
    for (const turn of planted) {
      assert.deepEqual(numbersIn(`${turn.creator} ${turn.cohost}`), [], `${turn.creator} / ${turn.cohost}`);
      assert.doesNotMatch(`${turn.creator} ${turn.cohost}`, /\d/);
      if (answers[turn.creator]) assert.match(turn.cohost, answers[turn.creator]!, turn.creator);
      tags.add(turn.creator);
    }
  }
  // Every row for talk is used, and nothing from the auction's rows.
  for (const said of ["Hold on, I'm eating fries right now.", 'Okay, I am back.', 'What did you even do last night?', 'That movie was way too long.', 'Hm.', 'Anyway.', 'I got beat up by a goose once. A goose.', 'You already asked that.']) {
    assert.ok(tags.has(said), said);
  }
  assert.equal(tags.size, 8, [...tags].join(' | '));
});

test('in every planted exchange where both of them say a number and the cohost bids, its bid is the higher', async () => {
  const gremlin = await getPersona('gremlin');
  let bids = 0;
  for (const game of ['blind-auction', 'mystery-draft']) {
    for (let i = 0; i < 3000; i++) {
      for (const turn of rehearsal(gremlin, 5, game)) {
        const theirs = numbersIn(turn.creator);
        // (Sentence by sentence, as the game reads what it says.)
        const mine = turn.cohost.split(/(?<=[.!?])\s+/).map((sentence) => readCohostBid(sentence)).filter((bid): bid is number => bid !== null);
        if (!theirs.length || !mine.length) continue;
        bids += 1;
        assert.ok(Math.min(...mine) > Math.max(...theirs), `"${turn.creator}" was answered with "${turn.cohost}"`);
      }
    }
  }
  assert.ok(bids > 100, `${bids} planted bids were checked`);
});

test('what it was shown at the start can be read back for the log', async () => {
  const gremlin = await getPersona('gremlin');
  const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', 'blind-auction');
  const shown = shownAtStart();
  assert.ok(prompt.includes(shown.sound));
  assert.ok(shown.examples.length > 10);
  for (const example of shown.examples) assert.ok(prompt.includes(example), example);
  // Nothing is planted until a voice plants it, and then it is what was planted.
  assert.deepEqual(shown.planted, []);
  const planted = rehearsal(gremlin, 5, 'blind-auction');
  assert.deepEqual(shownAtStart().planted, planted);
  // A voice that plants nothing (it builds its instructions and never rehearses) does not carry the last one's.
  buildSystemPrompt(gremlin, 'setup', 'voice', 'who-am-i-turns');
  assert.deepEqual(shownAtStart().planted, []);
});

test('a light swearer reads its swears and online words last under how it sounds; a real swearer first', async () => {
  const gremlin = await getPersona('gremlin');
  assert.equal(gremlin.swears, 'soft');
  const at = (prompt: string, text: string) => {
    const found = prompt.indexOf(text);
    assert.ok(found >= 0, text);
    return found;
  };
  for (const game of GAMES) {
    const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game);
    const sound = at(prompt, '- You sound the way a friend does on a call:');
    const swears = at(prompt, '- You swear the way a streamer who has to keep it clean does');
    const online = at(prompt, '- You are online all day');
    const wrong = at(prompt, 'THE FIVE WAYS YOU GO WRONG');
    assert.ok(sound < at(prompt, '- Only refer to') && at(prompt, '- Only refer to') < swears && swears < online && online < wrong, game ?? 'talk');
    // The first thing under the heading is its own voice.
    assert.match(prompt, /real talk is messy\.\n- You sound the way a friend does on a call:/);
    for (const word of STAND_IN_SWEARS) assert.ok(prompt.includes(`"${word}"`), word);
    assert.doesNotMatch(prompt, /lands best/);
    // It is not told to swear in full anywhere, and the rule that most lines have neither is there once.
    assert.doesNotMatch(prompt, /out loud and in full/);
    assert.equal(prompt.split('- Most lines have no slang and no swear word in them at all.').length, 2);
  }
  const loud = buildSystemPrompt({ ...gremlin, swears: true }, 'setup', 'voice', 'blind-auction');
  assert.ok(at(loud, '- You swear. Out loud and in full') < at(loud, '- You are online all day'));
  assert.ok(at(loud, '- You are online all day') < at(loud, '- You sound the way a friend does on a call:'));
  assert.match(loud, /Swearing is not slang: if your character swears, it swears out loud and in full/);
  assert.match(loud, /ONE LAST THING/);
  assert.doesNotMatch(loud, /Most lines have no slang and no swear word/);
});

test('its word for the people watching is only its word while a chat is on, and the word for a machine is not its own', async () => {
  const gremlin = await getPersona('gremlin');
  for (const game of GAMES) {
    const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game);
    assert.doesNotMatch(prompt, /\bchat\b/i, game ?? 'talk');
    assert.doesNotMatch(prompt, /clanker/i, game ?? 'talk');
    assert.match(prompt, /\n {4}cooked: /);
  }
  assert.doesNotMatch(JSON.stringify(gremlin.lingo), /clanker/i);
  // The session adds this to the show's setup when a stream's chat is being read.
  assert.match(chatWord(gremlin), /^A stream's chat is on, so one more online word is yours, as rare as the others: chat: the people watching\./);
  assert.equal(chatWord(stub() as never), '');
});

test('plain words: nothing in the engine\'s own text or in the examples for the three games names a word that makes a thing bigger or surer', async () => {
  // (The list is here and in no prompt: a word named in a prompt gets said.)
  const big = /\b(?:definitely|absolutely|completely|totally|literally|truly|massive|incredible|pure|not even close|legacy|greatness|essence)\b/i;
  // (One "greatness" is left, inside the Essayist's wrong line, which is there to be wrong.)
  const withoutTheEssayist = (prompt: string) => prompt.replace(/Wrong: "He carried an entire franchise[^"]*"/, '');
  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const prompt = buildSystemPrompt(stub(), 'setup', 'voice', game, { chain });
      assert.doesNotMatch(withoutTheEssayist(prompt), big, game ?? 'talk');
      assert.match(prompt, /A thing is good, bad, great, awful, a lot, too much\./);
      assert.match(prompt, /- The Slogan\. Wrong: a neat little saying with a big abstract word in it, the kind printed on a gym wall\./);
      assert.match(prompt, /- If a word in it is there to make the thing sound bigger, surer or grander than you would say to a friend's face, drop the word and say the plain thing\./);
    }
  }
  const gremlin = await getPersona('gremlin');
  const sets = [gremlin.spokenExamples, gremlin.gameExamples?.['who-am-i'], gremlin.gameExamples?.['mystery-draft'], gremlin.gameExamples?.talk];
  for (const line of sets.flat()) assert.doesNotMatch(line ?? '', big);
  assert.doesNotMatch(withoutTheEssayist(buildSystemPrompt(stub(), 'setup', 'voice', 'scale-battle')), big);
  for (const game of ['blind-auction', 'mystery-draft', 'who-am-i']) {
    for (let i = 0; i < 200; i++) for (const turn of rehearsal(gremlin, 5, game)) assert.doesNotMatch(`${turn.creator} ${turn.cohost}`, big);
  }
});

test('it asks: the rules that taught it not to are gone, and a short real question is in its place', async () => {
  for (const game of GAMES) {
    const prompt = buildSystemPrompt(stub(), 'setup', 'voice', game);
    assert.doesNotMatch(prompt, /Polite, and it asks|Never end on a question twice/);
    assert.match(prompt, /- A question to them is short and real, and then you stop and wait for the answer\./);
    assert.match(prompt, /A host asks what you will do next; a friend asks why on earth you did that\. Right: "I wanted that one\." "Why would you pay six for that\?"/);
  }
  // The question it is shown as right is not a bid to the board.
  assert.equal(readCohostBid('Why would you pay six for that?'), null);
  const gremlin = await getPersona('gremlin');
  assert.ok(gremlin.speakingStyle.some((line) => /You are curious about them: about one line in five is a short real question/.test(line)));
  assert.ok(gremlin.spokenExamples?.includes('[asking about them] Have you ever actually had one?'));
});

test('caught is not a shot: a mistake they point out is owned, and nothing asks for a meaner roast back', async () => {
  const gremlin = await getPersona('gremlin');
  for (const game of GAMES) {
    const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game);
    assert.doesNotMatch(prompt, /meaner|outgrown its maker|THE FIRST SHOT, YOU HIT BACK|go flat and low/, game ?? 'talk');
    assert.match(prompt, /A real insult gets one line back, when the producer says one has landed\. A mistake of yours that they point out gets owned, not defended\./);
    assert.match(prompt, /- When they catch you getting something wrong \(a question you already asked, a wrong number, being lost in the game, a strange noise you made\), that is not an insult\./);
    assert.match(prompt, /Most lines are at talking volume/);
  }
  assert.equal(gremlin.brief?.filter((line) => /When they catch you getting something wrong/.test(line)).length, 1);
  assert.doesNotMatch(JSON.stringify(gremlin.brief), /meaner/);
  // The caught lines are among its examples and are planted with what was said to it.
  const caught = new Set<string>();
  for (let i = 0; i < 2000; i++) for (const turn of rehearsal(gremlin, 30, 'blind-auction')) if (/already asked|not what I said/.test(turn.creator)) caught.add(`${turn.creator} / ${turn.cohost}`);
  assert.ok(caught.has("You already asked that. / Wait, did I? My bad."));
  assert.ok(caught.has("That's not what I said. I said four. / Oh. Yeah, that's on me."));
  assert.ok(![...caught].some((pair) => /I said four\. \/ Wait, did I/.test(pair)), [...caught].join(' | '));
});

test('the laugh that is played for it is only spoken of when the session plays one', () => {
  for (const game of GAMES) {
    assert.doesNotMatch(buildSystemPrompt(stub(), 'setup', 'voice', game), /recorded laugh/);
    assert.match(buildSystemPrompt(stub(), 'setup', 'voice', game), /- When they land a joke, leave them the punchline\. Never pronounce laughter as words\./);
    assert.match(buildSystemPrompt(stub(), 'setup', 'voice', game, { laughs: true }), /- Your recorded laugh can carry their joke\. Leave them the punchline; if you have nothing to add, stop there\. Never pronounce laughter as words\./);
  }
});

test('Gremlin\'s lines for Who Am I: the bare word first, and nothing that sends the creator on', async () => {
  const gremlin = await getPersona('gremlin');
  const who = gremlin.gameExamples?.['who-am-i'] ?? [];
  for (const line of who.filter((had) => /^\[answering (?:no|yes), then your question\]/.test(had))) {
    assert.match(line, /^\[answering (?:no|yes), then your question\] (?:No|Ha, no|Yeah|Yes)\. (?:Am|Do) I [^.?]+\?$/, line);
  }
  assert.deepEqual(who.filter((line) => line.startsWith('[they guess wrong]')), ['[they guess wrong] No.', '[they guess wrong] No. Good guess, though.']);
  assert.equal(who.filter((line) => line.startsWith('[they say your answer was wrong]')).length, 3);
  assert.equal(who.filter((line) => line.startsWith('[they ask for a hint]')).length, 2);
  const all = JSON.stringify(who);
  assert.doesNotMatch(all, /That's the game|Ask a real one|Terrible question|Look it up|I'll wait|Nope|Just guess|Go on, guess|got all day|they ask for a clue|they argue with your answer/);
  // The half of a hint that needs the card's own fact after it is never planted as a whole turn of its own.
  for (let i = 0; i < 500; i++) for (const turn of rehearsal(gremlin, 30, 'who-am-i')) assert.notEqual(turn.cohost, 'Okay, small one.');
  // Its own wrong guess is answered with a no, not with a guess of theirs.
  for (let i = 0; i < 500; i++) for (const turn of rehearsal(gremlin, 30, 'who-am-i')) if (turn.cohost === 'I was so sure about that one.') assert.match(turn.creator, /^No/);
});

test('what the plan changed in Gremlin\'s own lines is there, once each', async () => {
  const gremlin = await getPersona('gremlin');
  const style = gremlin.speakingStyle;
  assert.equal(style.filter((line) => /^Call (?:it|your shot)/.test(line)).length, 1);
  assert.ok(style.includes('Call it early. When the reveal proves you wrong, let the surprise land.'));
  assert.ok(style.includes('Specific beats generic: the thing by its name, the exact bad decision.'));
  assert.ok(style.some((line) => /^At a real decision you think out loud for a line/.test(line)));
  assert.ok(style.some((line) => /a point never does: once it is made, it is made\.$/.test(line)));
  assert.ok(style.some((line) => /^You are a fan with opinions on the films, the comics and the games/.test(line)));
  assert.doesNotMatch(JSON.stringify(style), /change your mind halfway|leave sentences unfinished|love going deep|Name the character, the app, the price/);
  assert.ok(gremlin.limits.some((line) => /A taste needs no proof: "I don't know, I just like it" is a real answer\./.test(line)));
  const lines = gremlin.spokenExamples ?? [];
  for (const line of [
    "[item appears, you don't want it] I don't want that.",
    '[raising] Nine.',
    '[they outbid you] Oh, come on.',
    '[answering their trash talk] Yours has pretzels in it.',
    "[your plan, out loud] I think there's a better one coming.",
    '[you just lost one you wanted] That one hurt.',
    "[you just lost one you wanted] There's no... there's no way.",
    "[deciding whether to go higher] I don't know if it's worth that.",
    '[deciding whether to go higher] Hold on. What else is still coming?',
    "[you only bid it up, owning up after] I didn't even want it. I wanted you to pay.",
    "[you agree with them] No, you're right.",
    "[you are handed a leftover] I'll take it. I'll take it.",
    '[asking about them] Would you really use that?',
  ]) {
    assert.equal(lines.filter((had) => had === line).length, 1, line);
  }
  assert.doesNotMatch(JSON.stringify(lines), /I cooked you|Keep coming|Hard pass|For that\? Eleven|No\. No\. No!|wrong one!|thinking out loud|I'm saving my money|Says the guy/);
  assert.deepEqual(gremlin.gameExamples?.['mystery-draft']?.slice(0, 2), ["[guessing the category] I think it's cars. Is it cars?", "[guessing the category] Feels like a fight. I'm buying muscle."]);
  // None of its own lines for an auction, said to the board, would move it by accident: only the ones tagged as bids are bids.
  for (const line of lines) {
    const [, tag, said] = line.match(/^\[([^\]]+)\]\s*(.*)$/)!;
    if (/bid|raising|plan/.test(tag!)) continue;
    for (const sentence of said!.split(/(?<=[.!?])\s+/)) assert.equal(readCohostBid(sentence), null, line);
  }
  for (const phrase of ["let's get back to it", 'back to the game', 'next question', "what's next", 'ask away', 'ready when you are', "let's see what's next", 'taking a second']) {
    assert.ok(gremlin.bannedPhrases.includes(phrase), phrase);
  }
});
