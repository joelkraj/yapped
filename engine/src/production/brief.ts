import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AuctionDeck, Deck, DeckCheck, KnowledgeLevel, Opportunity, OpportunityTrigger, OrderProvenance, ProductionBrief, ProductionPolicy } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { deckChecks, hasPicture, redactChecks, showsPictures } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { describeLeak, hidesCategory, leaksIn, mayKnowItems, shownTitle, withinKnowledge } from './knowledge.js';
import { dealOrder, dealtItems, diceFrom, wholeOrder } from './order.js';
import { allowsDiscretionary, checkPolicy, cueScope, PRESET_LABELS, presetPolicy } from './policy.js';

/**
 * The preproduction brief: a small plan for one recording, made from a deck and a preset before anyone
 * is on camera.
 *
 * It is written by a model when one is configured, and by the plain rules below when not (or when the
 * model is slow, wrong or absent): a brief never depends on a model answering. Whatever wrote it, what
 * each performer is told is put together here from the brief and their knowledge level, and every
 * sentence of it is checked against the deck (knowledge.ts): a blind performer's briefing never names an
 * item, a hidden category or an answer.
 *
 * Nothing in a brief is footage. The opportunities are things that might happen; they are only offered
 * if their trigger is really observed, and no plan picks a winner or decides what anyone feels.
 */

/** One question to a model: the system prompt and the request. Resolves to its reply, or null when it has none. */
export type BriefWriter = (system: string, user: string) => Promise<string | null>;

export const briefsDir = () => path.join(projectsDir, '_briefs');
const BRIEF_ID = /^[a-z0-9][a-z0-9-]{0,90}$/;

/** A cue fits a live performance: three to seven words. */
export const cueFits = (text: string) => {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words >= 3 && words <= 7;
};

// ---------- The plain producer ----------

const money = (n: number) => `$${n}`;

/** Most words a premise may take: past this, a viewer has not got it in one breath (as the deck checks, game/decks.ts). */
const PREMISE_WORDS = 12;
const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * What an auction's lineup is for, as a viewer hears it. A deck's goal often ends "against the other
 * lineup" or ", beating the other lineup's" (the deck writer's own example reads that way), and that tail
 * tells a viewer nothing they cannot see: every auction holds two lineups up against each other. The
 * reference channels put the whole game on screen in a few words ("Muted $20 Draft"), so the tail goes and
 * what is left is the premise. A goal that is long without it is still long.
 */
export function goalAsSaid(goal: string): string {
  const said = goal
    .trim()
    .replace(/[,;]?\s*(?:beats?|beating|against|over|versus|vs\.?)\s+(?:the\s+)?other\s+(?:lineup|team|player|side)(?:['’]s)?\s*[.!]?$/i, '')
    .trim();
  return said || goal.trim();
}

/** "$20 draft" or "$20 auction": the game, said the way the reference channels title it. */
const gameName = (deck: AuctionDeck) => `${money(deck.budget)} ${deck.style === 'draft' ? 'draft' : 'auction'}`;

/** The premise the producer weighs for one breath: what the lineup is for (auction), the ranking, the card. */
export function premiseOf(deck: Deck): string {
  return deck.format === 'blind-auction' ? goalAsSaid(deck.goal) : deck.format === 'blind-ranking' ? deck.topic : deck.format === 'top-ten' ? '' : deck.noun;
}

/** The format's premise in plain words: what a viewer is promised, the rule, how it opens and ends, and what could be worth a cue. */
function plainPlan(deck: Deck): Pick<ProductionBrief, 'promise' | 'rule' | 'opening' | 'ending' | 'fallback' | 'theme'> & { opportunities: Opportunity[] } {
  const fallback = 'If no real disagreement develops, finish the game cleanly and keep its best actual moment.';
  const quiet: Opportunity = { id: 'quiet', when: { kind: 'quiet', ms: 20_000 }, cue: 'Ask what he is thinking', why: 'A long quiet stretch loses viewers; a question restarts the exchange.' };
  const callback: Opportunity = {
    id: 'callback',
    when: { kind: 'claim-contradicted' },
    cue: 'Compare his earlier claim',
    cohost: 'If their choice goes against something they said earlier, you may point it out once, then let them answer.',
    why: 'A real claim followed by a choice that contradicts it is a callback the edit can use.',
  };
  switch (deck.format) {
    case 'blind-auction': {
      const big = Math.max(1, Math.ceil(deck.budget * 0.4));
      return {
        theme: deck.secret ? `${deck.goal} (kept from both players)` : deck.goal,
        // One breath, the way the reference channels put the game on screen: the game, then what it is for.
        promise: deck.secret ? `A ${gameName(deck)}, the category hidden from both: ${goalAsSaid(deck.goal)}.` : `A ${gameName(deck)}: ${goalAsSaid(deck.goal)}.`,
        rule:
          deck.style === 'draft'
            ? `Items come up one at a time and the highest bid takes each; each player fills ${deck.slots} slots, and the ${money(deck.budget)} has to last.`
            : `Items come up one at a time and the highest bid takes each, and the ${money(deck.budget)} has to last the whole lineup.`,
        opening: `Who opens the bidding on the first item, and how much of the ${money(deck.budget)} goes early.`,
        ending: deck.secret ? 'The goal is revealed and both lineups are held up against it; keep the strongest final exchange.' : 'Compare the two lineups and keep the strongest final exchange.',
        fallback,
        opportunities: [
          { id: 'creator-spends', when: { kind: 'spend-over', player: 'creator', amount: big }, cue: 'Sell why you paid that', cohost: 'They just paid a lot. Ask once what it adds, then let them answer.', why: 'A big spend is a choice the viewer can judge.' },
          { id: 'cohost-spends', when: { kind: 'spend-over', player: 'cohost', amount: big }, cue: 'Make him defend that purchase', cohost: 'You just spent big. Say briefly why it matters, then answer their actual objection.', why: 'Defending a big spend gives the round a stake.' },
          callback,
          quiet,
          { id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Compare the final lineups', why: 'The ending pays off when both lineups are held up side by side.' },
        ],
      };
    }
    case 'blind-ranking':
      return {
        theme: deck.topic,
        promise: `A blind ranking of ${deck.topic}: each one is locked in before the next is revealed.`,
        rule: `Each item takes a rank from 1 to ${deck.slots ?? 5} the moment it is read, and no rank can be used twice.`,
        opening: 'Where the first item goes: high, low, or held back in case something better comes.',
        ending: 'Read the two boards side by side and keep the biggest split.',
        fallback,
        opportunities: [
          { id: 'split', when: { kind: 'disagreement' }, cue: 'Make him defend that rank', cohost: 'If the two of you are far apart on this one, say why you are right, briefly, then hear them out.', why: 'Two ranks far apart are the argument a Short is built on.' },
          callback,
          quiet,
          { id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Compare both boards', why: 'The ending pays off when the boards are read side by side.' },
        ],
      };
    case 'who-am-i':
      return {
        theme: deck.noun,
        promise: `Each player has a ${deck.noun} they cannot see and has to work out who they are.`,
        rule: 'Yes-or-no questions only; whoever needs fewer questions wins.',
        opening: 'The first question: a wide one, or a wild early guess.',
        ending: 'Compare how many questions each card took.',
        fallback,
        opportunities: [
          { id: 'quiet', when: { kind: 'quiet', ms: 25_000 }, cue: 'Ask a wider question', why: 'A stuck guesser needs a new direction before the round drags.' },
          { id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Who needed fewer questions?', why: 'The count is the payoff.' },
        ],
      };
    case 'scale-battle':
    case 'guess-number':
      return {
        theme: deck.noun,
        promise:
          deck.format === 'scale-battle'
            ? `Each player hides a ${deck.noun}; the other names things and hears how close each one is, out of 100.`
            : `Each player hides a secret ${deck.noun}, and the other closes in on it by asking what life is like there.`,
        rule: deck.format === 'scale-battle' ? 'Name one thing at a time; the score says how close it is, and the first to name the secret wins.' : 'Ask about life at that number, narrow it down, and say the exact number to win.',
        opening: 'The first guess: a safe one, or a long shot.',
        ending: 'Compare who got there first, and keep the closest call.',
        fallback,
        opportunities: [quiet, { id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Replay the closest call', why: 'The near miss is the payoff.' }],
      };
    case 'top-ten':
      return {
        theme: deck.title,
        promise: 'Guess what is on a top ten list, one name at a time.',
        rule: 'Name things you think are on the list; each hit goes up at its rank, and the misses run out.',
        opening: 'The first guess: an obvious one, or a deep cut.',
        ending: 'Compare how many each found, and keep the best near miss.',
        fallback,
        opportunities: [quiet, { id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Compare how many you found', why: 'The count is the payoff.' }],
      };
  }
}

/**
 * Cues for the technical side only, for a competition where both go in blind (policy.cueScope). There
 * is no cue about a quiet stretch: pace is the edit's job, and "move on when you are ready" after twenty
 * seconds of quiet was a nudge to hurry (cue-eval.md). The ending is the one moment worth a word.
 */
const PACING: Opportunity[] = [{ id: 'finish', when: { kind: 'phase', phase: 'finished' }, cue: 'Land the ending cleanly', why: 'A clean ending makes the whole game usable.' }];

const ROMAN: Record<string, string> = { ii: 'two', iii: 'three', iv: 'four', v: 'five', vi: 'six', vii: 'seven', viii: 'eight', ix: 'nine', x: 'ten' };
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** How the reader should say a name, where it is not simply as written: "Grand Theft Auto VI" is "Grand Theft Auto six". */
export function sayable(name: string): string | undefined {
  const said = name
    .replace(/&/g, ' and ')
    .replace(/\bvs\.?\s/gi, 'versus ')
    .replace(/\b(II|III|IV|V|VI|VII|VIII|IX|X)\b(?=\s*[:\-]?\s*$|\s*:)/g, (numeral) => ROMAN[numeral.toLowerCase()] ?? numeral)
    .replace(/\b(\d{1,2})\b/g, (n) => DIGITS[Number(n)] ?? n)
    .replace(/\s+/g, ' ')
    .trim();
  return said !== name ? said : undefined;
}

/** Other ways a name gets said: without "the", without its punctuation, with its number in words. */
function aliasesFor(name: string, given: string[] = []): string[] {
  const out = [...given];
  const bare = name.replace(/^(?:a|an|the)\s+/i, '');
  if (bare !== name) out.push(bare);
  const unpunctuated = bare.replace(/[-:'’.]/g, ' ').replace(/\s+/g, ' ').trim();
  if (unpunctuated !== bare) out.push(unpunctuated);
  const said = sayable(bare);
  if (said) out.push(said);
  const seen = new Set<string>();
  return out.filter((alias) => {
    const key = alias.toLowerCase();
    if (!alias.trim() || key === name.toLowerCase() || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const sentence = (text: string) => {
  const t = text.trim();
  return !t ? '' : /[.!?]$/.test(t) ? t : `${t}.`;
};

/** A trigger said in words, to a performer who may be told the beats: "you" is whoever is reading it. */
function triggerInWords(when: OpportunityTrigger, deck: Deck, to: 'creator' | 'cohost'): string {
  switch (when.kind) {
    case 'spend-over':
      return `${when.player === 'either' ? 'Either of you spends' : when.player === to ? 'You spend' : to === 'creator' ? 'The cohost spends' : 'They spend'} ${money(when.amount)} or more on one item`;
    case 'claim-contradicted':
      return 'A choice goes against something said earlier';
    case 'item':
      return `${deck.items.find((item) => item.id === when.itemId)?.name ?? 'An item'} comes up`;
    case 'disagreement':
      return 'You two take opposite sides';
    case 'quiet':
      return `Nothing happens for ${Math.round(when.ms / 1000)} seconds`;
    case 'phase':
      return when.phase === 'finished' ? 'The game ends' : `The game reaches ${when.phase}`;
  }
}

/**
 * What each performer is told before recording, within their knowledge level. Built from the brief, so a
 * brief written by a model is briefed by the same rules; and every sentence is checked against the deck
 * at the end, so nothing a blind performer may not know gets through whoever wrote it.
 *
 * The cohost's briefing is added to what its voice is told at the start (after the game's own rules): a
 * blind cohost is told nothing more, exactly as before. A coached cohost gets its position and the beats,
 * never the lineup: a voice that knows what is coming is apt to say it before the reader does.
 */
export function briefingsFor(brief: Pick<ProductionBrief, 'policy' | 'promise' | 'rule' | 'opening' | 'ending' | 'fallback' | 'opportunities' | 'order'>, deck: Deck, positions: { creator?: string; cohost?: string } = {}): { creator: string; cohost: string } {
  const { policy } = brief;
  const premise = hidesCategory(deck) ? `A ${shownTitle(deck).replace(/\s+\S+$/, '').toLowerCase()}: what the lineups are for stays hidden until the end.` : brief.promise;
  const beats = brief.opportunities.filter((o) => o.cue).map((o) => `${triggerInWords(o.when, deck, 'creator')}: ${sentence(o.cue!)}`);
  const lineup = brief.order.ids.length ? dealtItems(deck, brief.order.ids).map((id) => deck.items.find((item) => item.id === id)?.name).filter(Boolean) : [];

  const creatorLevel = policy.knowledge.creator;
  const creator: string[] = [];
  if (creatorLevel === 'blind') {
    creator.push(`${PRESET_LABELS[policy.preset].name}: you know the rules and nothing else.`, sentence(brief.rule), 'Nothing will be told to you before it is read.');
    if (policy.cues.on) creator.push(cueScope(policy) === 'pacing' ? 'A cue on your monitor will only ever be about pace or a technical problem.' : 'A short cue may appear on your monitor now and then: only a suggestion.');
  } else {
    creator.push(sentence(premise), `The rule: ${sentence(brief.rule)}`, `How it opens: ${sentence(brief.opening)}`, `How it ends: ${sentence(brief.ending)}`, `If nothing sparks: ${sentence(brief.fallback)}`);
    if (mayKnowItems(creatorLevel)) {
      if (positions.creator) creator.push(`Your position: ${sentence(positions.creator)}`);
      if (beats.length) creator.push(`Beats to look for, only if they really happen: ${beats.join(' ')}`);
      if (lineup.length) creator.push(`The items, in order: ${lineup.join(', ')}.`);
      creator.push('Nothing here is decided: who wins, and how anyone feels, is still up to what happens.');
    } else {
      creator.push('You will not be told any item before it is read.');
      if (policy.cues.on) creator.push('A short cue may appear on your monitor now and then: only a suggestion, never an item.');
    }
  }

  const cohostLevel = policy.knowledge.cohost;
  const cohost: string[] = [];
  if (cohostLevel === 'outline') {
    cohost.push(`THIS RECORDING: ${sentence(premise)}`, `It opens on this: ${sentence(brief.opening)}`);
  } else if (mayKnowItems(cohostLevel)) {
    // A coached cohost may know the setup, never the lineup: a voice that knows what is coming is apt to
    // say it before the reader. Whatever wrote these (the plain rules, a model, Joel), a sentence that
    // names an item is left out.
    const noItem = (text: string) =>
      (text.match(/[^.!?\n]+[.!?]*/g) ?? [])
        .map((part) => part.trim())
        .filter((part) => part && !leaksIn(part, deck, 'blind').some((leak) => leak.kind === 'item'))
        .join(' ');
    cohost.push('THIS IS A PLANNED BIT, NOT A BLIND GAME.', noItem(sentence(premise)));
    const position = positions.cohost ? noItem(sentence(positions.cohost)) : '';
    if (position) cohost.push(`Your position: ${position}`);
    const motives = brief.opportunities
      .filter((o) => o.cohost && o.when.kind !== 'item')
      .map((o) => ({ o, said: noItem(sentence(o.cohost!)) }))
      .filter(({ said }) => said)
      .map(({ o, said }) => `${triggerInWords(o.when, deck, 'cohost')}: ${said}`);
    if (motives.length) cohost.push(`Beats to look for, only if they really happen: ${motives.join(' ')}`);
    cohost.push('Never name an item before it is read. You can still change your mind, concede or get it wrong: answer what they actually say.');
  }
  // (A blind cohost is told nothing here: the game's own rules are all it has ever had.)

  return {
    creator: withinKnowledge(creator.filter(Boolean).join(' '), deck, creatorLevel),
    cohost: withinKnowledge(cohost.filter(Boolean).join(' '), deck, cohostLevel),
  };
}

// ---------- Making one ----------

export interface BriefInput {
  deck: Deck;
  preset: string;
  /** A policy changed from the preset's (checked); the preset's own when left out. */
  policy?: ProductionPolicy;
  /** Cohost persona id. */
  cohost: string;
  profileId?: string;
  audience?: string;
  /** Which layout the edit will use, as preflight works it out ("studio", or "speaker: why"). */
  layout?: string;
  /** When the deck was written (its file's time), for stale facts. */
  writtenAt?: number;
  pictureExists?: (rel: string) => boolean;
  now?: number;
  id?: string;
}

const DEFAULT_AUDIENCE = 'People scrolling Shorts who have never seen the show.';

function newId(deck: Deck, now: number): string {
  return `${new Date(now).toISOString().slice(0, 10)}-${deck.id}-${randomBytes(2).toString('hex')}`;
}

/** The order a new brief starts with: a seeded deal is drawn when the session starts; a curated one is planned now and committed later. */
function startingOrder(policy: ProductionPolicy, deck: Deck, id: string, pictureExists?: (rel: string) => boolean): OrderProvenance {
  if (policy.reveal === 'seeded') return { source: 'seeded', ids: [] };
  // The plain producer's plan: a fixed deal, pictured items first and must-haves where they belong,
  // the same every time for this brief. Not committed: that is a separate, deliberate step.
  return { source: 'curated', ids: dealOrder(deck, diceFrom(`plan:${id}`), pictureExists) };
}

/**
 * The checks a brief carries: the deck's, with the dealt items in view when the order is known. The
 * whole order goes in (the checks count off what a game deals, by the Who Am I style when it is known);
 * a top ten's is its lists' entries.
 */
export function briefChecks(deck: Deck, order: OrderProvenance, opts: { writtenAt?: number; pictureExists?: (rel: string) => boolean; now?: number; whoStyle?: 'turns' | 'together' } = {}): DeckCheck[] {
  const checks = deckChecks(deck, { ...(order.ids.length ? { dealt: deck.format === 'top-ten' ? dealtItems(deck, order.ids) : order.ids } : {}), ...opts });
  // The premise is weighed as the brief says it (premiseOf): an auction's "against the other lineup" tail
  // is never said, so it no longer earns every produced auction a note. A premise long without it still
  // gets one, about the words that are said.
  const said = premiseOf(deck);
  return checks.flatMap((c) => (c.code !== 'long-premise' ? [c] : wordCount(said) > PREMISE_WORDS ? [{ ...c, message: `"${said}" takes too long to say: a viewer should get the premise in one breath.` }] : []));
}

/** A brief by the plain rules alone: no model, nothing leaves the machine, and the same deck and preset always give the same plan. */
export function plainBrief(input: BriefInput): ProductionBrief {
  const { deck } = input;
  const now = input.now ?? Date.now();
  const policy = checkPolicy(input.policy ?? presetPolicy(input.preset));
  if (policy.preset !== input.preset) throw new UserError('The policy is for another preset.');
  if (policy.reveal === 'discretionary' && !allowsDiscretionary(deck.format)) throw new UserError('This game deals its whole order when it starts: the producer cannot pick items during it. Choose a seeded or curated order.');
  const id = input.id ?? newId(deck, now);
  const plan = plainPlan(deck);
  const order = startingOrder(policy, deck, id, input.pictureExists);
  const opportunities = cueScope(policy) === 'pacing' ? PACING : plan.opportunities;
  const dealt = order.ids.length ? dealtItems(deck, order.ids) : [];
  const brief: ProductionBrief = {
    v: 1,
    id,
    createdAt: new Date(now).toISOString(),
    deckId: deck.id,
    format: deck.format,
    // (A mystery draft goes by the name the studio gives it: its own title can name what is hidden.)
    title: shownTitle(deck),
    theme: plan.theme,
    cohost: input.cohost,
    ...(input.profileId ? { profileId: input.profileId } : {}),
    audience: input.audience?.trim() || DEFAULT_AUDIENCE,
    promise: plan.promise,
    rule: plan.rule,
    opening: plan.opening,
    policy,
    order,
    items: deck.items.map((item) => {
      const say = sayable(item.name);
      return { id: item.id, name: item.name, aliases: aliasesFor(item.name, item.aliases), ...(item.picture ? { picture: item.picture } : {}), ...(say ? { say } : {}) };
    }),
    opportunities,
    ending: plan.ending,
    fallback: plan.fallback,
    prep: {
      picturesMissing: showsPictures(deck) ? deck.items.filter((item) => (dealt.length ? dealt.includes(item.id) : true) && !hasPicture(item, input.pictureExists)).map((item) => item.id) : [],
      // Not known until the game's lines exist, which is when the session starts (the reader keeps them after).
      readerLinesCached: null,
      voiceWarm: null,
      layout: input.layout ?? 'unknown',
    },
    deliverables: deck.format === 'blind-auction' || deck.format === 'blind-ranking' ? ['complete-challenge', 'moments'] : ['moments'],
    checks: briefChecks(deck, order, { writtenAt: input.writtenAt, pictureExists: input.pictureExists, now }),
    briefing: { creator: '', cohost: '' },
    madeBy: 'plain',
  };
  brief.briefing = briefingsFor(brief, deck);
  return brief;
}

const TRIGGERS = new Set(['spend-over', 'claim-contradicted', 'item', 'disagreement', 'quiet', 'phase']);

/** A trigger a model wrote, if it is one the session can actually observe. */
function readTrigger(raw: unknown, deck: Deck): OpportunityTrigger | null {
  const t = raw as Record<string, unknown> | null;
  if (!t || typeof t !== 'object' || !TRIGGERS.has(String(t.kind))) return null;
  switch (t.kind) {
    case 'spend-over':
      return deck.format === 'blind-auction' && ['creator', 'cohost', 'either'].includes(String(t.player)) && typeof t.amount === 'number' && t.amount > 0 && t.amount <= deck.budget ? { kind: 'spend-over', player: t.player as 'creator' | 'cohost' | 'either', amount: Math.round(t.amount) } : null;
    case 'item':
      return typeof t.itemId === 'string' && deck.items.some((item) => item.id === t.itemId) ? { kind: 'item', itemId: t.itemId } : null;
    case 'quiet':
      return typeof t.ms === 'number' && t.ms >= 5_000 && t.ms <= 120_000 ? { kind: 'quiet', ms: Math.round(t.ms) } : null;
    case 'phase':
      return typeof t.phase === 'string' && /^[a-z-]{2,20}$/.test(t.phase) ? { kind: 'phase', phase: t.phase } : null;
    default:
      return { kind: t.kind as 'claim-contradicted' | 'disagreement' };
  }
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ').slice(0, max) : null);

/** An opportunity's id, as a slug that names nothing: ids are shown in every view, a blind creator's too. */
function opportunityId(raw: unknown, i: number, deck: Deck): string {
  const id = text(raw, 40)?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return id && !leaksIn(id.replace(/-/g, ' '), deck, 'blind').length ? id : `o${i + 1}`;
}

const SYSTEM = [
  'You are the producer of a short, recorded party-game challenge between a creator and an AI cohost. You plan; you never decide outcomes.',
  'You see the whole prepared deck. The performers do not, except as the policy says; what each is told is put together from your plan elsewhere, and anything it may not know is cut, so write plainly for the producer.',
  'Write a small production brief as JSON and nothing else, with these fields:',
  '- promise: one sentence, what a viewer is promised.',
  '- rule: the one rule a viewer needs to follow it.',
  '- opening: the first choice, stake or disagreement that can become clear quickly.',
  '- ending: how it ends; fallback: what to do if the hoped-for tension never happens.',
  '- opportunities: at most five, each {"id", "when", "cue", "cohost", "why"}. "when" is one of {"kind":"spend-over","player":"creator"|"cohost"|"either","amount":N} (auctions only), {"kind":"claim-contradicted"}, {"kind":"item","itemId":"..."}, {"kind":"disagreement"}, {"kind":"quiet","ms":N}, {"kind":"phase","phase":"finished"}. "cue" is the creator\'s private cue, three to seven words. "cohost" is a motivation or focus for the cohost, never words to recite. "why" says why it could matter to the edit.',
  '- items: [{"id", "say", "aliases"}] where "say" is how the reader should pronounce the name, if not as written, and "aliases" other ways people will say it.',
  '- order: for a curated order only, the item ids in the order to reveal them, building toward the strongest; leave out items with no picture where you can.',
  '- positions: for a coached performer only, {"creator": "...", "cohost": "..."}: a side to take, not a script.',
  'Never pick a winner, decide how anyone feels, or write a punchline as if it will happen. Keep real uncertainty in the round.',
].join('\n');

/**
 * A brief written by a model, laid over the plain one: every field it gets right replaces the plain
 * one, everything else stays plain. A model that fails, is late or answers nonsense leaves the plain
 * brief as it was, saying so in madeBy.
 */
export async function makeBrief(input: BriefInput, writer?: { write: BriefWriter; name: string } | null): Promise<ProductionBrief> {
  const brief = plainBrief(input);
  if (!writer) return brief;
  const { deck } = input;
  const ask = JSON.stringify({
    deck,
    policy: brief.policy,
    preset: PRESET_LABELS[brief.policy.preset],
    cuesMayBeAbout: cueScope(brief.policy) === 'pacing' ? 'pace and technical problems only: both players are blind' : 'the round itself',
    audience: brief.audience,
    plainDraft: { promise: brief.promise, rule: brief.rule, opening: brief.opening, ending: brief.ending, fallback: brief.fallback, opportunities: brief.opportunities },
  });
  let reply: string | null = null;
  try {
    reply = await writer.write(SYSTEM, ask);
  } catch {
    reply = null;
  }
  const raw = (() => {
    const json = reply?.match(/\{[\s\S]*\}/)?.[0];
    try {
      return json ? (JSON.parse(json) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  })();
  if (!raw) return { ...brief, madeBy: `plain (${writer.name} gave no usable brief)` };

  for (const field of ['promise', 'rule', 'opening', 'ending', 'fallback'] as const) brief[field] = text(raw[field], 300) ?? brief[field];
  if (cueScope(brief.policy) === 'creative' && Array.isArray(raw.opportunities)) {
    const written: Opportunity[] = [];
    for (const [i, o] of (raw.opportunities as Record<string, unknown>[]).slice(0, 5).entries()) {
      const when = readTrigger(o?.when, deck);
      const cue = text(o?.cue, 60);
      const why = text(o?.why, 200);
      if (!when || !why || (cue && !cueFits(cue))) continue;
      const cohost = text(o?.cohost, 240);
      written.push({ id: opportunityId(o?.id, i, deck), when, ...(cue ? { cue } : {}), ...(cohost ? { cohost } : {}), why });
    }
    if (written.length) brief.opportunities = written;
  }
  if (Array.isArray(raw.items)) {
    for (const given of raw.items as Record<string, unknown>[]) {
      const item = brief.items.find((entry) => entry.id === given?.id);
      if (!item) continue;
      const say = text(given.say, 80);
      if (say) item.say = say;
      if (Array.isArray(given.aliases)) item.aliases = aliasesFor(item.name, [...item.aliases, ...given.aliases.map((a) => text(a, 40)).filter((a): a is string => !!a)]).slice(0, 8);
    }
  }
  // Its order is taken only if it is whole and blocks nothing the plain plan did not.
  if (brief.policy.reveal === 'curated' && Array.isArray(raw.order)) {
    try {
      const ids = wholeOrder(deck, raw.order);
      const order: OrderProvenance = { source: 'curated', ids };
      const blocks = (checks: DeckCheck[]) => checks.filter((c) => c.severity === 'block').length;
      const checks = briefChecks(deck, order, { writtenAt: input.writtenAt, pictureExists: input.pictureExists, now: input.now });
      if (blocks(checks) <= blocks(brief.checks)) {
        brief.order = order;
        brief.checks = checks;
      }
    } catch {
      // Not a whole order: the plain plan stands.
    }
  }
  const positions = (raw.positions ?? {}) as Record<string, unknown>;
  brief.briefing = briefingsFor(brief, deck, { creator: text(positions.creator, 200) ?? undefined, cohost: text(positions.cohost, 200) ?? undefined });
  brief.madeBy = writer.name;
  return brief;
}

/**
 * The configured model as a brief writer, or null when there is none. Loaded only when asked for, so a
 * test that never asks never loads a provider.
 */
export async function modelBriefWriter(timeoutMs = 60_000): Promise<{ write: BriefWriter; name: string } | null> {
  const { getLlm } = await import('../llm/llm.js');
  const llm = getLlm();
  if (!llm) return null;
  const model = process.env.YAPPED_BRIEF_MODEL?.trim() || 'anthropic/claude-sonnet-5.5';
  return {
    name: `model ${model}`,
    write: (system, user) => {
      const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.());
      const asked = llm
        .complete(model, [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ])
        .then((result) => result.text || null)
        .catch(() => null);
      return Promise.race([asked, late]);
    },
  };
}

// ---------- Keeping them ----------

function briefFile(id: string): string {
  if (!BRIEF_ID.test(id)) throw new UserError('Unknown brief.', 404);
  return path.join(briefsDir(), `${id}.json`);
}

export async function saveBrief(brief: ProductionBrief): Promise<ProductionBrief> {
  const file = briefFile(brief.id);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  // Written whole and then swapped in, so a brief being read at Start is never half a file.
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(brief, null, 2));
  await fsp.rename(part, file);
  return brief;
}

export async function loadBrief(id: string): Promise<ProductionBrief> {
  try {
    return JSON.parse(await fsp.readFile(briefFile(id), 'utf8')) as ProductionBrief;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError('Unknown brief.', 404);
    throw err;
  }
}

/** Every kept brief, newest first, as a line each: enough to choose one, nothing a blind creator may not see. */
export async function listBriefs(): Promise<{ id: string; createdAt: string; deckId: string; title: string; preset: string; madeBy: string; committed: boolean; blocked: number }[]> {
  const files = (await fsp.readdir(briefsDir()).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const briefs = await Promise.all(files.map((f) => loadBrief(f.slice(0, -5)).catch(() => null)));
  return briefs
    .filter((brief): brief is ProductionBrief => !!brief)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((brief) => ({
      id: brief.id,
      createdAt: brief.createdAt,
      deckId: brief.deckId,
      title: brief.title,
      preset: brief.policy.preset,
      madeBy: brief.madeBy,
      committed: brief.order.source !== 'curated' || !!brief.order.committedAt,
      blocked: brief.checks.filter((c) => c.severity === 'block').length,
    }));
}

/** What may be changed in a brief by hand. The deck, the id and when it was made stay as they were. */
export interface BriefEdit {
  title?: string;
  theme?: string;
  audience?: string;
  promise?: string;
  rule?: string;
  opening?: string;
  ending?: string;
  fallback?: string;
  profileId?: string | null;
  deliverables?: ProductionBrief['deliverables'];
  opportunities?: Opportunity[];
  items?: { id: string; aliases?: string[]; say?: string }[];
  policy?: ProductionPolicy;
  /** A briefing written by hand. Refused if it tells a performer what their level may not know. */
  briefing?: { creator?: string; cohost?: string };
}

/**
 * A brief with an edit applied: everything checked again (the policy, every opportunity, the deck checks)
 * and the briefings rebuilt from it, unless a briefing was written by hand, which is kept if it gives
 * nothing away and refused if it does.
 */
/**
 * @param opts.view whose view of the brief the edit was made from. From the creator's ('creator'), a
 * field they were shown cut down (a blind or outline creator never sees the sentences naming an item or
 * the hidden category) is the producer's: sent back as shown it is left as it is, and anything else is
 * refused, since it would replace text the creator never saw.
 */
export function applyEdit(brief: ProductionBrief, edit: BriefEdit, deck: Deck, opts: { writtenAt?: number; pictureExists?: (rel: string) => boolean; now?: number; view?: 'full' | 'creator' } = {}): ProductionBrief {
  if (deck.id !== brief.deckId) throw new UserError('That is not the deck this brief was made for.');
  const next: ProductionBrief = structuredClone(brief);
  const creatorLevel = brief.policy.knowledge.creator;
  const keptFrom = opts.view === 'creator' && !mayKnowItems(creatorLevel);
  for (const field of ['title', 'theme', 'audience', 'promise', 'rule', 'opening', 'ending', 'fallback'] as const) {
    if (edit[field] === undefined) continue;
    if (keptFrom) {
      const kept = withinKnowledge(brief[field], deck, creatorLevel);
      const shown = field === 'title' ? kept || shownTitle(deck) : kept; // (as creatorView shows it)
      if (kept !== brief[field]) {
        if ((edit[field] ?? '').trim() === shown.trim()) continue;
        throw new UserError(`Part of the ${field} is kept from you, so it cannot be rewritten from here: the producer's version stays.`);
      }
    }
    const value = text(edit[field], 400);
    if (!value) throw new UserError(`The ${field} cannot be empty.`);
    next[field] = value;
  }
  if (edit.profileId !== undefined) {
    if (edit.profileId === null || edit.profileId === '') delete next.profileId;
    else if (/^[a-z0-9-]{1,40}$/.test(edit.profileId)) next.profileId = edit.profileId;
    else throw new UserError('That is not a profile id.');
  }
  if (edit.deliverables !== undefined) {
    const kinds = ['complete-challenge', 'moments', 'segment'] as const;
    if (!Array.isArray(edit.deliverables) || !edit.deliverables.every((d) => kinds.includes(d))) throw new UserError('Deliverables are complete-challenge, moments or segment.');
    next.deliverables = [...new Set(edit.deliverables)];
  }
  if (edit.policy !== undefined) {
    const policy = checkPolicy(edit.policy);
    if (policy.reveal === 'discretionary' && !allowsDiscretionary(deck.format)) throw new UserError('This game deals its whole order when it starts: the producer cannot pick items during it.');
    // A change of how the order is chosen starts the order again: a seeded deal is drawn at Start, a curated plan has to be committed again.
    if (policy.reveal !== next.policy.reveal) next.order = startingOrder(policy, deck, next.id, opts.pictureExists);
    next.policy = policy;
  }
  if (edit.opportunities !== undefined) {
    if (!Array.isArray(edit.opportunities)) throw new UserError('Opportunities are a list.');
    next.opportunities = edit.opportunities.map((o, i) => {
      const when = readTrigger(o?.when, deck);
      if (!when) throw new UserError(`Opportunity ${i + 1} has a trigger that cannot be observed.`);
      if (o.cue !== undefined && !cueFits(o.cue)) throw new UserError(`Opportunity ${i + 1}'s cue should be three to seven words.`);
      const why = text(o.why, 200);
      if (!why) throw new UserError(`Opportunity ${i + 1} needs a reason it could matter to the edit.`);
      const cohost = text(o.cohost, 240);
      return { id: opportunityId(o.id, i, deck), when, ...(o.cue ? { cue: o.cue.trim() } : {}), ...(cohost ? { cohost } : {}), why };
    });
  }
  for (const given of edit.items ?? []) {
    const item = next.items.find((entry) => entry.id === given.id);
    if (!item) throw new UserError('That item is not in this brief.');
    if (given.aliases !== undefined) item.aliases = aliasesFor(item.name, given.aliases.map((a) => text(a, 40)).filter((a): a is string => !!a)).slice(0, 8);
    if (given.say !== undefined) {
      const say = text(given.say, 80);
      if (say) item.say = say;
      else delete item.say;
    }
  }
  next.checks = briefChecks(deck, next.order, opts);
  // The briefings are rebuilt only when what they are made from changed: a model's positions for a
  // coached performer live only in them, and a new alias is no reason to lose those.
  const feeds = (b: ProductionBrief) => JSON.stringify([b.policy, b.promise, b.rule, b.opening, b.ending, b.fallback, b.opportunities, b.order]);
  if (feeds(next) !== feeds(brief)) next.briefing = briefingsFor(next, deck);
  for (const who of ['creator', 'cohost'] as const) {
    const written = edit.briefing?.[who];
    if (written === undefined) continue;
    const level: KnowledgeLevel = next.policy.knowledge[who];
    const leaks = leaksIn(written, deck, level);
    if (leaks.length) throw new UserError(`That briefing would tell the ${who} ${describeLeak(leaks[0]!)}, and ${who === 'creator' ? 'you go' : 'it goes'} in ${level}.`);
    next.briefing[who] = written.trim().slice(0, 4000);
  }
  return next;
}

/** A brief as it may be shown before recording to someone at this knowledge level. */
export type BriefView = ProductionBrief & { view: 'full' | 'creator'; itemCount: number };

/**
 * The brief as a creator at their own knowledge level may see it. A coached or scripted creator sees it
 * all. A blind or outline creator sees the plan with every item, answer and hidden category taken out:
 * no item list, no order, no seed (a seed deals the game again), opportunities that name an item gone,
 * and the deck's problems without the names in them.
 */
export function creatorView(brief: ProductionBrief, deck: Deck): BriefView {
  const level = brief.policy.knowledge.creator;
  if (mayKnowItems(level)) return { ...brief, view: 'full', itemCount: brief.items.length };
  const keep = (value: string) => withinKnowledge(value, deck, level);
  return {
    ...brief,
    title: keep(brief.title) || shownTitle(deck),
    theme: keep(brief.theme),
    audience: keep(brief.audience),
    promise: keep(brief.promise),
    rule: keep(brief.rule),
    opening: keep(brief.opening),
    ending: keep(brief.ending),
    fallback: keep(brief.fallback),
    items: [],
    order: { source: brief.order.source, ids: [], ...(brief.order.committedAt ? { committedAt: brief.order.committedAt } : {}) },
    opportunities: brief.opportunities
      .filter((o) => o.when.kind !== 'item')
      .map((o, i) => ({ id: opportunityId(o.id, i, deck), when: o.when, ...(o.cue ? { cue: keep(o.cue) } : {}), why: keep(o.why) }))
      .filter((o) => o.cue !== '' && o.why),
    prep: { ...brief.prep, picturesMissing: [] },
    checks: redactChecks(brief.checks),
    briefing: { creator: keep(brief.briefing.creator), cohost: keep(brief.briefing.cohost) },
    view: 'creator',
    itemCount: brief.items.length,
  };
}
