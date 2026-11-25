import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt, chatWord, forgetRetired, getPersona, recitable, rehearsal, retireExample, shownAtStart, slipIn, slipNote, STAND_IN_SWEARS } from '../src/cohost/persona.js';
import { cohostGivesUp, numbersIn, readCohostBid } from '../src/game/spoken.js';
import { spokenByAVoice } from '../src/live/chain-voice.js';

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
  // What a game is about is its deck: a take's name in the rules' own quoted examples is not, and
  // neither is a word that is only part of a name (2026-11-25, the creator's decision on the takes).
  const scale = 'You are playing the GUESSING SCALE BATTLE against the creator: "Guessing scale battle: food".\n- Say your theory in a few words ("Forty for pizza. I think it is bread.").';
  assert.doesNotMatch(buildSystemPrompt(persona, scale, 'voice', 'scale-battle'), /WHAT YOU PRIVATELY THINK/);
  const topTen = 'You are playing GUESS THE TOP 10 against the creator: "Guess the top 10".\n- A name they only mention ("I\'ll come back to Black Panther") is not a guess.\n- A black mark for every miss.';
  assert.doesNotMatch(buildSystemPrompt(persona, topTen, 'voice', 'top-ten'), /WHAT YOU PRIVATELY THINK/);
  assert.match(buildSystemPrompt(persona, 'You are playing BLIND AUCTION LINEUP against the creator: "Build your pizza".', 'voice', 'blind-auction'), /\n- Pineapple on pizza:/);
  assert.match(buildSystemPrompt(persona, 'Rank these: Black Widow, Captain America.', 'voice'), /\n- Hawkeye and Black Widow:/);
  assert.match(buildSystemPrompt(persona, 'Rank these: spider-man and his friends.', 'voice'), /\n- Spider-Man:/);
});

test("the deck's things bring in the takes on what is in it, and are never written into the prompt (2026-11-25)", async () => {
  const persona = await getPersona('gremlin');
  const setup = 'You are playing BLIND AUCTION LINEUP against the creator: "Build your Marvel team".';
  const deckItems = ['Scarlet Witch', 'Thor', 'Hulk', 'Iron Man', 'Spider-Man', 'Hawkeye'];
  const shown = (prompt: string) => persona.takes.filter((take) => prompt.includes(`- ${take.topic}:`)).map((take) => take.topic).sort();
  const marvel = ['Hawkeye and Black Widow', 'Hulk', 'Scarlet Witch', 'Spider-Man', 'Thor'];
  // The title alone names none of them.
  assert.deepEqual(shown(buildSystemPrompt(persona, setup, 'voice', 'blind-auction')), []);
  for (const voice of [{ deckItems }, { deckItems, chain: true }]) {
    const prompt = buildSystemPrompt(persona, setup, 'voice', 'blind-auction', voice);
    assert.deepEqual(shown(prompt), marvel);
    // Only a take's own words: no thing of the deck that no take is about.
    assert.doesNotMatch(prompt, /Iron Man/);
  }
  assert.deepEqual(shown(buildSystemPrompt(persona, setup, 'text', undefined, { deckItems })), marvel);
  // Still none in Who Am I, where the deck's things are the cards on their heads.
  assert.deepEqual(shown(buildSystemPrompt(persona, 'Guess your Marvel character.', 'voice', 'who-am-i', { deckItems })), []);
  // A deck of other things brings in nothing.
  assert.deepEqual(shown(buildSystemPrompt(persona, setup, 'voice', 'blind-auction', { deckItems: ['A generator', 'Canned food'] })), []);
});

test('a character whose own words do not say how it takes being called an AI keeps the guard against hiding behind being software (2026-11-25)', async () => {
  const guard = '- When they say they built you or that you are just an AI, you never hide behind being software and never get formal about it.';
  for (const game of GAMES) assert.ok(buildSystemPrompt(stub(), 'setup', 'voice', game).includes(guard), game ?? 'talk');
  assert.ok(buildSystemPrompt(stub(), 'setup').includes(guard));
  assert.ok(buildSystemPrompt(await getPersona('squawkbeard'), 'setup', 'voice', 'blind-auction').includes(guard));
  // Gremlin's own character says how it takes it, once, so the guard is not said for it as well.
  assert.ok(!buildSystemPrompt(await getPersona('gremlin'), 'setup', 'voice', 'blind-auction').includes(guard));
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
  // (Nor, since 2026-11-25, the one with a card on each head: its questions are handed to it, and a
  // question it was quoted came back in place of the one it was handed.)
  assert.doesNotMatch(prompt('who-am-i'), /Am I from space\?|Do I fly\?|Am I old\?|Do I have powers\?/);
  assert.match(prompt('who-am-i'), /the word for their question \("No\." "Yeah\."/);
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
  // The session's cue when they bring their day in ends "The game waits.": said back, it is the game's pace said to them (H40).
  for (const line of ['The game can wait. What kind of fries?', 'Hey, the game waits. Tell me.']) assert.equal(slipIn(line, persona)?.kind, 'hurry', line);
  assert.equal(slipIn('I can wait for a better one.', persona), null);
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

test('how long a line is and how a line starts are each said once, counting what a chain writer reads after it', () => {
  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const own = buildSystemPrompt(stub(), 'setup', 'voice', game, { chain });
      // (A chain's writer reads its own rules after the character's, as chain-voice.ts hands them over.)
      const prompt = chain ? `${own}\n\n${spokenByAVoice(game)}` : own;
      const lines = prompt.split('\n');
      const where = `${game ?? 'talk'}${chain ? ' (chain)' : ''}`;
      assert.equal(lines.filter((line) => /\bseven words\b/i.test(line)).length, 1, `${where}: the length`);
      assert.equal(lines.filter((line) => /\bthirteen is long\b/.test(line)).length, 1, `${where}: a second length`);
      assert.equal(lines.filter((line) => /second sentence|A second about/i.test(line)).length, 1, `${where}: when a second sentence comes`);
      if (chain) assert.doesNotMatch(own, /seven words|thirteen|A second sentence/, `${where}: the character leaves the length to the writer's rules`);
      assert.doesNotMatch(prompt, /four to eight words|Short whole sentences|Most replies are|ten or fifteen|a fragment is the whole reply/, where);
      assert.doesNotMatch(prompt, /Start with the person|or only a sound|"take", unless/, where);
      // How a line starts is said once in the character, with the rule about noises in the same place.
      const ownLines = own.split('\n');
      assert.equal(ownLines.filter((line) => /\bstarts? with\b/i.test(line)).length, 1, `${where}: the start`);
      const whoAmI = game === 'who-am-i' || game === 'who-am-i-turns';
      const start = ownLines.find((line) => /starts? with you or with them/i.test(line)) ?? '';
      assert.match(start, /What you never do is open EVERY line with a noise/, where);
      assert.equal(prompt.split('open EVERY line with a noise').length, 2, where);
      // In Who Am I an answer is the word and a question starts on the question: the game's rules say how.
      assert.equal(/^- An answer or a question about a card starts the way the rules of this game say\. Anything else mostly starts with you or with them/.test(start), whoAmI, where);
      // The word or two that may come first when it answers them is said at most once: by the character
      // to a voice that speaks for itself outside Who Am I, and by the writer's own rules on a chain.
      assert.equal(prompt.split(/those are words, not noises|its own one-or-two-word sentence/).length, chain || !whoAmI ? 2 : 1, where);
      // "okay" is named as an opener only to a voice that speaks for itself, outside Who Am I.
      assert.equal(/"okay"/.test(start), !chain && !whoAmI, where);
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
      assert.match(prompt, /- A bid or a give-up is mostly the number or two words\./);
      assert.doesNotMatch(prompt, /never said the same way twice|SEVEN|I'm at five/);
    }
    assert.match(live, /What changes is your voice, not the words/);
    assert.doesNotMatch(chain, /What changes is your voice/);
    assert.match(live, /- A bid or a give-up is mostly the number or two words\. Anything else is one plain sentence/);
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
  assert.equal(shownAtStart().sound, '"Wait, which one?" "I feel like I\'d love that." "No. You did not."');
  assert.match(buildSystemPrompt(stub(), 'setup', 'voice', 'who-am-i'), /the word for their question \("No\." "Yeah\." "Kind of\? What do you mean, kind of\?"\), then the question you are handed\./);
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
  // Every row for talk is used, and nothing from the auction's rows. (The opinion said as its own has a
  // row of its own in talk since 2026-11-25: the auction's asks about "that one". The row for its own
  // small life went later that day, with the two quoted lines it planted.)
  for (const said of ["Hold on, I'm eating fries right now.", 'Okay, I am back.', 'Is that show any good?', 'I might get a boat.', 'That movie was way too long.', 'Hm.', 'Anyway.', 'I got beat up by a goose once. A goose.', 'You already asked that.']) {
    assert.ok(tags.has(said), said);
  }
  assert.equal(tags.size, 9, [...tags].join(' | '));
});

test('Gremlin\'s small life is described, never quoted, and comes up rarely, in passing and after their line is answered (2026-11-25)', async () => {
  const gremlin = await getPersona('gremlin');
  // In the test games of 2026-11-25 the same cartoon, villain and dog came up in four build-offs of five,
  // twice in one Gemini game, once in place of any reaction to winning. No line of it is quoted anywhere.
  const sets = [gremlin.spokenExamples, ...Object.values(gremlin.gameExamples ?? {})].flat();
  assert.ok(!sets.some((line) => /^\[something from your own small life\]/.test(line ?? '')), 'a quoted life line');
  assert.doesNotMatch(JSON.stringify(sets), /old cartoon till|Nobody's letting me/);
  const life = gremlin.speakingStyle.find((line) => line.startsWith('You have a life outside this game'))!;
  assert.match(life, /rarely, in passing, when the thing in front of you is that kind of thing or when they ask\./);
  assert.match(life, /Each of these once in a game at most, and never in place of an answer to what they just said: their line gets its answer first\./);
  const brief = gremlin.brief!.find((line) => /Your life is small and specific/.test(line))!;
  assert.match(brief, /rarely and in passing[^.]*once a game at most[^.]*never in place of an answer to what they just said\.$/);
  // The facts are the creator's and stay as he set them.
  for (const fact of ['You watch old films and old cartoons, always for the villain.', 'You want a dog and you are not allowed one.', 'You stay up too late and you are never sorry.']) assert.ok(life.includes(fact), fact);
  // A word named in a prompt gets said ("I guess I need that update." in a Who Am I replay): the words
  // for hiding behind being a program are held in code, as banned phrases, not listed in its character.
  assert.doesNotMatch(life, /protocols|diagnostics|updates|servers|training/);
  assert.equal(slipIn('I guess I need that update.', gremlin)?.kind, 'banned');
  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game, { chain });
      assert.doesNotMatch(prompt, /old cartoon till|Nobody's letting me|What did you even do last night/, `${game ?? 'talk'}${chain ? ' (chain)' : ''}`);
    }
  }
  for (let i = 0; i < 300; i++) for (const turn of rehearsal(gremlin, 30, undefined)) assert.doesNotMatch(`${turn.creator} ${turn.cohost}`, /last night|cartoon|a dog/i);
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
    // (Last under how it sounds: after the last of its other rules there, which was "- Only refer to..."
    // until that went, 2026-11-25: every game's rules say it as ONLY TRUE THINGS.)
    assert.ok(sound < at(prompt, '- If they leave you a setup') && at(prompt, '- If they leave you a setup') < swears && swears < online && online < wrong, game ?? 'talk');
    assert.doesNotMatch(prompt, /- Only refer to/);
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
    // (The price and the sale only where there is something to bid on, 2026-11-25.)
    const bidding = game === 'blind-auction' || game === 'mystery-draft';
    assert.match(prompt, bidding ? /A host asks what you will do next; a friend asks why on earth you did that\. Right: "I wanted that one\." "Why would you pay six for that\?"/ : /A host asks what you will do next; a friend asks why on earth you did that\. Right: "Wait, why\?"/);
    assert.equal(/pay six|Take him\./.test(prompt), bidding, game ?? 'talk');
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
  // (One line since 2026-11-25: "Oh. Yeah, that's on me." came back as an insult's answer, "Oh. Yeah,
  // that's on me, I did ask you that." in mystery-sonnet-scripted 45.9, and "Okay, I lost track. Where
  // are we?" asks to be told where the game is.)
  assert.deepEqual([...caught], ['You already asked that. / Wait, did I? My bad.']);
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
  // (The word alone since 2026-11-25: the question after it is the one it is handed, never one of its own.)
  const answering = who.filter((had) => /^\[answering (?:no|yes)\b/.test(had));
  assert.ok(answering.length >= 2);
  // (Not "Ha, no." since 2026-11-25: a written "Ha," is said by a chain voice as a word, five lines of
  // who-sonnet-replay opened on one, and the bare word is what the game's rules deal.)
  for (const line of answering) assert.match(line, /^\[answering (?:no|yes)\] (?:No|Yeah|Yes)\.$/, line);
  assert.ok(!who.some((line) => /^\[[^\]]*\] Ha\b/.test(line)), 'a line that opens on a written laugh');
  assert.ok(!who.some((line) => !/^\[you guess/.test(line) && /\b(?:Am|Do) I\b[^.?!]*\?$/.test(line)), 'a question of its own');
  assert.deepEqual(who.filter((line) => line.startsWith('[they guess wrong]')), ['[they guess wrong] No.', '[they guess wrong] No. Good guess, though.']);
  // (A third, "Hm. I thought he was. Fine, yes.", turned the answer to yes whatever the right one was.)
  assert.equal(who.filter((line) => line.startsWith('[they say your answer was wrong]')).length, 2);
  assert.ok(!who.some((line) => /Fine, yes\./.test(line)));
  // (None since 2026-11-25: both gave no hint, and one was planted as its answer to "Give me a hint.")
  assert.equal(who.filter((line) => line.startsWith('[they ask for a hint]')).length, 0);
  const all = JSON.stringify(who);
  assert.doesNotMatch(all, /That's the game|Ask a real one|Terrible question|Look it up|I'll wait|Nope|Just guess|Go on, guess|got all day|they ask for a clue|they argue with your answer/);
  // No count, and nothing that says how near they are: the game's rules keep both off its lips (H25).
  assert.doesNotMatch(all, /Three questions|Watch this|You have no idea|Not even close|Go on, ask/);
  // The half of a hint that needs the card's own fact after it is never planted as a whole turn of its own.
  for (let i = 0; i < 500; i++) for (const turn of rehearsal(gremlin, 30, 'who-am-i')) assert.doesNotMatch(turn.creator, /hint/i);
  // Its own wrong guess has no quoted line since 2026-11-25: the moment comes up every card, and "I was
  // so sure" opened two of its misses in 10 s (who-sonnet-scripted 37.2, 46.5; the game's own cue says
  // what a miss gets).
  assert.ok(!who.some((line) => line.startsWith('[you guess wrong]') || /so sure/i.test(line)));
  for (let i = 0; i < 500; i++) for (const turn of rehearsal(gremlin, 30, 'who-am-i')) assert.doesNotMatch(turn.cohost, /so sure/i);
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
  // (Not quoted since 2026-11-25: a line in its limits is in every prompt, and comes back as written.)
  assert.ok(gremlin.limits.some((line) => /A taste needs no proof: liking it is a real answer\./.test(line)));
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
    // (Not a question about what is still coming, 2026-11-25: the rules rule that question out.)
    '[deciding whether to go higher] Hold on. Something better might still be coming.',
    // (Its partner, "I didn't even want it. I wanted you to pay.", went on 2026-11-25: see the test of the lines said back.)
    '[THEY won it, and you were only bidding it up] Yeah, I was never taking that.',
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
  for (const phrase of ["let's get back to it", 'back to the game', 'next question', "what's next", 'ask away', 'ready when you are', "let's see what's next", 'taking a second', 'the game waits', 'the game can wait']) {
    assert.ok(gremlin.bannedPhrases.includes(phrase), phrase);
  }
});

test('read whole, the prompt says each thing once and does not argue with the games\' rules or cues (2026-11-25)', async () => {
  const gremlin = await getPersona('gremlin');
  const style = JSON.stringify(gremlin.speakingStyle);
  // The hurry rule is FACE_THEM's, in every game's rules; the words for hurrying are in code, not here.
  assert.doesNotMatch(style, /to focus, to get back to it or to hurry up|how much is left/);
  // When to say the creator's name is the session's to say (with the name) and the chain writer's: a
  // third answer here named other moments.
  assert.doesNotMatch(style, /their name/);
  // The mystery draft deals "say the number twice, in one breath" for a thing it wants.
  assert.doesNotMatch(style, /a number is said once/);
  // A line quoted in its style that is also one of its examples was quoted twice whenever it was drawn.
  const examples = new Set([...(gremlin.spokenExamples ?? []), ...Object.values(gremlin.gameExamples ?? {}).flat()].map((line) => line.replace(/^\[[^\]]*\]\s*/, '')));
  for (const [, quoted] of style.matchAll(/\\"([^"\\]+)\\"/g)) assert.ok(!examples.has(quoted!), quoted);
  assert.ok(gremlin.limits.includes('Follow the game state you are given exactly.'));
  // Opening bids run from one to five dollars in the auction's rules.
  for (const line of (gremlin.spokenExamples ?? []).filter((had) => had.startsWith('[opening bid]'))) {
    const bid = line.replace(/^\[[^\]]*\]\s*/, '').split(/(?<=[.!?])\s+/).map((sentence) => readCohostBid(sentence)).find((n) => n !== null);
    assert.ok(bid !== undefined && bid! >= 1 && bid! <= 5, line);
  }
  // A category to be wrong about is only in the mystery draft; a reveal is settled, and the creator is not sent off to do anything.
  assert.doesNotMatch(JSON.stringify(gremlin.spokenExamples), /It's not cars/);
  // ("It's not cars." until 2026-11-25: with "I think it's cars. Is it cars?" it put cars in every prompt twice.)
  assert.ok(gremlin.gameExamples?.['mystery-draft']?.includes("[you were wrong, giving it up] Fine. Fine! It's not that."));
  assert.doesNotMatch(JSON.stringify(gremlin.gameExamples?.['mystery-draft']), /Hear me out|Go on\./);

  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const where = `${game ?? 'talk'}${chain ? ' (chain)' : ''}`;
      const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game, { chain });
      const bidding = game === 'blind-auction' || game === 'mystery-draft';
      // The auction's rules say how often it is properly loud; Who Am I's do not.
      assert.equal(/two or three moments a game/.test(prompt), game !== undefined && !bidding, where);
      assert.equal(/That bid had the confidence/.test(prompt), bidding, where);
      // Saying what it has left is talk about money the auction asks for; the sale said back is the fault.
      assert.doesNotMatch(prompt, /sitting on plenty/, where);
      assert.equal(prompt.split('for the rest of the conversation').length, 2, where);
      assert.doesNotMatch(prompt, /Once you've owned a mistake|Never bid money you do not have/, where);
      // On a chain the writer's own rules say what to do with a line that made no sense.
      assert.equal(prompt.includes('If you did not catch what they said'), !chain, where);
      // Who Am I shows no takes (its rules' example names brought Thor and Hulk into every deck), and
      // what it always falls for waits while the card is on their head.
      const whoAmI = game === 'who-am-i' || game === 'who-am-i-turns';
      const named = buildSystemPrompt(gremlin, 'A guess is said as a question ("Am I Thor?"). When they guess ("Am I Hulk?")...', 'voice', game, { chain });
      assert.equal(/WHAT YOU PRIVATELY THINK/.test(named), !whoAmI, where);
      assert.equal(named.includes('except about the card on their head'), whoAmI, where);
    }
  }
});

test('who Gremlin is, as the creator decided it on 2026-11-25', async () => {
  const gremlin = await getPersona('gremlin');
  const style = gremlin.speakingStyle;
  const all = JSON.stringify(gremlin);
  // 1. Opinions said the way the hosts say them, sure in what it goes for and not in big words.
  assert.ok(style[0]!.startsWith('Fast, plain and having a great time. You have an opinion about everything, and you say it the way people say opinions on a call: about one in three starts from you'));
  assert.match(style[0]!, /A bid and a fact are said straight\.$/);
  // (The short prompt has only the brief: it says how often, and where the sureness lives, too.)
  assert.match(gremlin.brief![0]!, /^Fast, plain, and having a great time\. About one opinion in three is said as yours \("I think", "I feel like"\); how sure you are shows in what you go for and will not give up, and a bid or a fact is said straight\./);
  assert.doesNotMatch(all, /already knows they are right|sure you are right|punchy and confident/);
  assert.deepEqual((gremlin.spokenExamples ?? []).filter((line) => line.startsWith('[an opinion, said the way people say one]')), [
    "[an opinion, said the way people say one] I think that's the best one so far.",
    "[an opinion, said the way people say one] I feel like that's too much for that.",
  ]);
  const opinions = new Set<string>();
  for (let i = 0; i < 300; i++) for (const turn of rehearsal(gremlin, 100, 'blind-auction')) if (/^(?:I think that's the best one so far|I feel like that's too much for that)\.$/.test(turn.cohost)) opinions.add(turn.creator);
  assert.deepEqual([...opinions].sort(), ['Is that any good?', 'What do you think of that one?']);
  // 2. The AI friend: one statement of it, a tease back or a laugh at itself, and nothing of having outgrown its maker.
  assert.equal(style.filter((line) => /teasing between friends/.test(line)).length, 1);
  // (A joke about what it is, on its own win, is the AI friend's and stays: "I'm a machine.")
  assert.doesNotMatch(all, /proud to be the AI|smarter than you|I'm smarter|outgrown|pulling rank/);
  // A guess is the move and sounds sure by being made, not by the words around it; a theory is a hunch.
  assert.doesNotMatch(all, /\[you guess, sure of it\]|I know this|so obvious|It's obvious|It's bread\./);
  // 3. No body, no childhood, no family: opinions about food from watching.
  assert.ok(style.some((line) => line.includes('You have never tasted anything and you have strong opinions about food anyway, from watching people eat')));
  assert.doesNotMatch(all, /eat badly|proud of it|My cousin/);
  // 4. The hate of the obvious favourite is gone; the loves and the other hates stay.
  assert.deepEqual(gremlin.always, {
    loves: ['anything with melted cheese on it', 'the villain, in anything: you root for the bad guy every time', 'the original of anything: the first game, the first film, the old cartoon, the way it used to be', 'dogs'],
    hates: ['anything healthy, green or good for you', 'the sequel, the reboot and the shiny new version of anything'],
  });
  // 5. The easiest online words only.
  assert.deepEqual((gremlin.lingo ?? []).map((entry) => entry.split(':')[0]), ['chat', 'cooked', 'W / L', 'mid', 'lowkey', 'locked in', 'bruh', 'bro', 'dude', "let's go"]);
  // 6. "damn" and "damn it" are stand-ins, and the quoted "Damn it." stays.
  for (const word of ['damn', 'damn it']) assert.ok(STAND_IN_SWEARS.includes(word), word);
  assert.ok(gremlin.spokenExamples?.includes('[you just lost one you wanted] Damn it.'));
  // 8. Loud is not its first trait.
  assert.doesNotMatch(gremlin.tagline, /loud/i);
  // 10. Behind, it is sore and says so; beaten with no argument left, it says that too. (Not "plainly
  // lost" since 2026-11-25: the persona's word came back as its own, "Yeah, I plainly lost this round.",
  // mid-game in mystery-gemini-replay 199.1. The condition is the creator's and stays.)
  assert.ok(style.includes('When you are behind you get sore, and you say so. When it is over and you have lost, with no argument left, you say that too, in one line, and you mean it.'));
  assert.ok(style.every((line) => !/plainly/.test(line)));
  assert.doesNotMatch(all, /MORE sure|exactly where I want to be/);

  for (const game of GAMES) {
    for (const chain of [false, true]) {
      const where = `${game ?? 'talk'}${chain ? ' (chain)' : ''}`;
      const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game, { chain });
      // The relationship is said once in what it reads, and nothing it reads says otherwise.
      assert.equal(prompt.split('teasing between friends').length, 2, where);
      assert.doesNotMatch(prompt, /they say they built you or that you are just an AI|outgrown|pulling rank|eat badly|on principle|obvious favourite|MORE sure|Let's go\./, where);
      // An online word it is to say about once a game is not quoted as a right line in every prompt.
      assert.doesNotMatch(prompt, /He's mid/, where);
      assert.ok(prompt.includes('"damn", "damn it"'), where);
    }
  }
  // The written prompt and the short one say it once too.
  assert.equal(buildSystemPrompt(gremlin, 'setup').split('teasing between friends').length, 2);
});

test('the example lines said back where they did not fit are cut, or tagged with whose moment it is (2026-11-25)', async () => {
  const gremlin = await getPersona('gremlin');
  const spoken = gremlin.spokenExamples ?? [];
  const who = gremlin.gameExamples?.['who-am-i'] ?? [];
  // Cut: each came back word for word in the second run of test games, where it did not fit.
  // "I didn't even want it. I wanted you to pay." just after it paid $6 (auction-gemini-scripted 43.2);
  // "Wow. Okay." twice in 9 s and "Okay." on things it never opened (auction-sonnet-replay 96.8, 105.4;
  // auction-gemini-replay 131.0, 157.5); "Oh. Yeah, that's on me." to an insult (mystery-sonnet-scripted 45.9).
  const cut = /Wow\. Okay|I wanted you to pay|that's on me|I lost track|pile on|go cold/;
  assert.doesNotMatch(JSON.stringify(spoken), cut);
  assert.ok(!spoken.some((line) => /^\[[^\]]*\] Okay\.$/.test(line)), 'the bare flat word');
  // Who Am I: no written laugh to open on, and no quoted miss.
  assert.ok(!who.includes('[answering no] Ha, no.'));
  assert.doesNotMatch(JSON.stringify(who), /so sure/);
  // Tagged with whose win it is: "I hate that that was smart." answered his credit for its own $6 doctor
  // (auction-haiku-scripted 124.0). Both lines of that moment keep one tag, so one is shown a session.
  const tagOf = (line: string) => line.match(/^\[([^\]]+)\]/)![1];
  assert.deepEqual(spoken.filter((line) => /that's a steal|that was smart/.test(line)).map(tagOf), ['THEY got a good one cheap, and you hate it', 'THEY got a good one cheap, and you hate it']);
  assert.deepEqual(spoken.filter((line) => /never taking that/.test(line)).map(tagOf), ['THEY won it, and you were only bidding it up']);
  assert.doesNotMatch(JSON.stringify(spoken), /\[they made a good buy\]|\[you only bid it up/);
  // Shown and planted as their moments, with what he said for each.
  const shown = new Set<string>();
  const planted = new Map<string, Set<string>>();
  for (const game of ['blind-auction', 'mystery-draft']) {
    for (let i = 0; i < 400; i++) {
      buildSystemPrompt(gremlin, 'setup', 'voice', game);
      for (const example of shownAtStart().examples) if (/^When THEY /.test(example)) shown.add(example);
      for (const turn of rehearsal(gremlin, 100, game)) {
        assert.doesNotMatch(turn.cohost, cut, turn.cohost);
        if (/that's a steal|that was smart|never taking that/.test(turn.cohost)) planted.set(turn.cohost, (planted.get(turn.cohost) ?? new Set()).add(turn.creator));
      }
    }
  }
  assert.deepEqual([...shown].sort(), [
    'When THEY got a good one cheap, and you hate it: "...okay, that\'s a steal."',
    'When THEY got a good one cheap, and you hate it: "I hate that that was smart."',
    'When THEY won it, and you were only bidding it up: "Yeah, I was never taking that."',
  ]);
  assert.deepEqual([...planted.get('I hate that that was smart.')!].sort(), ['Got it for three.', 'Two dollars. Mine.']);
  assert.deepEqual([...planted.get("Yeah, I was never taking that.")!].sort(), ["Wait. Were you just bidding me up?", "You didn't even want that, did you?"]);
  // The guard against reciting stays where it was.
  assert.match(buildSystemPrompt(gremlin, 'setup', 'voice', 'blind-auction'), /This is the sound, by moment\. They set the voice; never reuse one, vary every time\. Only the quoted words are speech:/);
});

test('a line said back word for word is not shown or planted again that session, and a move is never counted as one (2026-11-25)', async () => {
  const gremlin = await getPersona('gremlin');
  try {
    // What the session checks a finished line against: the quoted lines it was shown and planted, without
    // the moves (a bid, a give-up, the bare answer, a guess) and without the lines of a word or two.
    const persona = stub({
      spokenExamples: [
        '[opening bid] I will go two.',
        '[raising] I am going eight.',
        '[letting it go] Take it.',
        '[about the thing itself] That thing is terrifying.',
        '[they outbid you] Oh, come on.',
        '[you just lost one you wanted] Damn it.',
      ],
    });
    buildSystemPrompt(persona, 'setup', 'voice', 'blind-auction');
    assert.deepEqual(recitable(), ['That thing is terrifying.', 'Oh, come on.']);
    // A planted line is checked too, and a build with nothing planted carries none of the last one's.
    // (Gremlin plants no opening bid or raise, and its give-up is two words, so here the rule is the length.)
    const ownLines = rehearsal(gremlin, 30, 'blind-auction').map((turn) => turn.cohost);
    assert.ok(ownLines.length > 5);
    for (const line of ownLines) assert.equal(recitable().includes(line), line.split(/\s+/).length >= 3, line);
    buildSystemPrompt(persona, 'setup', 'voice', 'blind-auction');
    assert.deepEqual(recitable(), ['That thing is terrifying.', 'Oh, come on.']);

    // Once said back, it is left out of every later build and every planted exchange in the session.
    const smart = 'I hate that that was smart.';
    retireExample(smart);
    for (let i = 0; i < 300; i++) {
      for (const game of ['blind-auction', 'mystery-draft']) {
        const prompt = buildSystemPrompt(gremlin, 'setup', 'voice', game);
        assert.ok(!prompt.includes(smart), game);
        // The moment is still there, with its other line.
        assert.ok(prompt.includes('When THEY got a good one cheap, and you hate it: "...okay, that\'s a steal."'), game);
        for (const turn of rehearsal(gremlin, 100, game)) assert.notEqual(turn.cohost, smart);
      }
    }
    // A moment with no line left is not shown at all. (As a voice service writes it, with a curly apostrophe.)
    retireExample('...okay, that’s a steal.');
    for (let i = 0; i < 50; i++) {
      assert.doesNotMatch(buildSystemPrompt(gremlin, 'setup', 'voice', 'blind-auction'), /got a good one cheap/);
      assert.ok(!rehearsal(gremlin, 100, 'blind-auction').some((turn) => /that's a steal|that was smart/.test(turn.cohost)));
    }
    // A new session has them all again.
    forgetRetired();
    let back = false;
    for (let i = 0; i < 100 && !back; i++) back = buildSystemPrompt(gremlin, 'setup', 'voice', 'blind-auction').includes(smart);
    assert.ok(back);
    assert.match(buildSystemPrompt(gremlin, 'setup', 'voice', 'blind-auction'), /When THEY got a good one cheap, and you hate it: "/);
  } finally {
    forgetRetired();
  }
  // The note after it names the slip, never the line.
  const note = slipNote('recited');
  assert.match(note, /^Your last line was one of your examples, word for word\./);
  for (const line of [...(gremlin.spokenExamples ?? []), ...Object.values(gremlin.gameExamples ?? {}).flat()]) assert.ok(!note.includes(line.replace(/^\[[^\]]*\]\s*/, '')), line);
});
