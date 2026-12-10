import { matchDeck } from '../creator/interests.js';
import { randomBytes } from 'node:crypto';
import type { AssetState, Deck, DeckCheck, GameItem, KnowledgeLevel, Opportunity, PreparedChallenge, PreparedStyle, PresetId, ProductionBrief } from '@yapped/shared';
import { dealCount, deckChecks, redactChecks, showsPictures } from '../game/decks.js';
import { pictureState } from '../assets/resolve.js';
import { checkPairClaims, newestFirst, pairBlock, recordLine, resultSaid, type PairFacts, type PairNames } from '../cohost/pair.js';
import { FRESH_FOR_MS } from '../trends.js';
import { briefChecks, briefingsFor, cueFits, goalAsSaid, makeBrief, plainBrief, type BriefWriter } from './brief.js';
import { hidesCategory, leaksIn, mayKnowItems, shownTitle, withinKnowledge } from './knowledge.js';
import { commitOrder, dealOrder, diceFrom, orderUnits, wholeOrder } from './order.js';
import { PRESETS } from './policy.js';
import { emptyResearch, mentions, pictured, plainName, topicsSource, trendOf, type PastGame, type Research } from './research.js';

/**
 * One challenge, prepared: a deck in one of the formats that already work, played to a plan.
 *
 * The producer sees the whole deck and everything it has gathered (research.ts), and decides by plain
 * rules, the same way every time:
 *
 * - Which items are dealt: ones with a picture, that a stranger recognises, that the two are likely to
 *   see differently (Gremlin's standing takes, what he always falls for or cannot stand, how much he
 *   wanted it last time, what Joel took before), with no two that could be heard as each other, and the
 *   deck's must-haves always in. The deck checks run on the result; an order that blocks falls back to
 *   the plain deal.
 * - The reveal order: an opening item that gives an early stake, an escalation, and a late swing (the
 *   thing Gremlin wants most when budgets are thin; in a ranking, the new thing among the classics; in a
 *   mystery draft, the items that give the category away, kept for last). It is committed before
 *   recording (OrderProvenance.committedAt), so the record shows it was set beforehand.
 * - Planned conflicts, talking points, callbacks and clip bets: producer's notes. A planned beat is a
 *   situation that might happen, never a line or a reaction to fake; the director only offers it if its
 *   trigger is really seen (director.ts), and nothing here decides who wins.
 *
 * What each performer is told comes from the brief (briefingsFor) at their knowledge level, and the
 * creator's view of the whole challenge (creatorChallenge) has every sentence that names an item, the
 * hidden category or an answer taken out unless the style lets them know it.
 */

export const STYLE_PRESET: Readonly<Record<PreparedStyle, PresetId>> = {
  authentic: 'blind-challenge',
  directed: 'produced-challenge',
  'semi-scripted': 'planned-entertainment',
};

export const STYLE_LABEL: Readonly<Record<PreparedStyle, string>> = {
  authentic: 'Authentic: both blind, real play',
  directed: 'Directed: the producer plans the order and cues you',
  'semi-scripted': 'Semi-scripted: you both know the setup and take positions',
};

/** What the producer reads into one item. */
export interface ItemRead {
  id: string;
  name: string;
  pictured: boolean;
  /** How much Gremlin wanted it before (0 to 10), with his reason. */
  want?: { want: number; why: string };
  /** A standing take of his that it falls under. */
  take?: { topic: string; stance: string; conviction: number };
  /** Something he always falls for, or can never stand, that it is. */
  loves?: string;
  hates?: string;
  /** What happened to it in earlier games. */
  joelTook?: { price?: number; at: string };
  gremlinTook?: { price?: number; at: string };
  /** How likely the two are to take different sides on it, 0 to 10: the stake. */
  stake: number;
  /** How easily a stranger knows it from the name and the picture, 0 to 3. */
  known: number;
}

/** Words of a persona's love or hate that mark a thing as one ("melted cheese", "villain", "sequel"). */
const MARK_STOP = new Set(['anything', 'everything', 'thing', 'things', 'every', 'always', 'time', 'first', 'your', 'with', 'from', 'that', 'this', 'good', 'used', 'shiny', 'version', 'never']);
const markWords = (phrase: string) => [...new Set(phrase.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !MARK_STOP.has(w)))];

function lovedOrHated(text: string, phrases: string[]): string | undefined {
  const said = ` ${text.toLowerCase().replace(/[^a-z]+/g, ' ')} `;
  return phrases.find((phrase) => markWords(phrase).some((word) => said.includes(` ${word} `) || said.includes(` ${word.replace(/s$/, '')} `)));
}

/** The producer's read of every item in the deck. */
export function readItems(deck: Deck, research: Research): ItemRead[] {
  return deck.items.map((item) => {
    const text = `${item.name}. ${item.blurb ?? ''}`;
    const want = research.wants[plainName(item.name)];
    const take = research.persona?.takes.find((t) => t.topic.split(/\s+and\s+|,\s*/).some((part) => mentions(item.name, part) || mentions(part, item.name)));
    const loves = research.persona ? lovedOrHated(text, research.persona.loves) : undefined;
    const hates = research.persona ? lovedOrHated(text, research.persona.hates) : undefined;
    const took = (side: 'creator' | 'cohost') => {
      for (const game of research.past) {
        const row = game[side].find((r) => plainName(r.item) === plainName(item.name));
        if (row) return { ...(row.price !== undefined ? { price: row.price } : {}), at: game.at };
      }
      return undefined;
    };
    const joelTook = took('creator');
    const gremlinTook = took('cohost');
    const stake = Math.min(
      10,
      Math.max(want ? Math.abs(want.want - 5) * 2 : 0, take ? take.conviction : 0, loves || hates ? 7 : 0) + (joelTook && want && want.want >= 6 ? 2 : 0) + (joelTook && gremlinTook ? 1 : 0),
    );
    const words = item.name.trim().split(/\s+/).length;
    const known = (pictured(research, item) ? 1 : 0) + (words <= 4 ? 1 : 0) + (item.blurb?.trim() ? 1 : 0);
    return { id: item.id, name: item.name, pictured: !showsPictures(deck) || pictured(research, item), ...(want ? { want } : {}), ...(take ? { take } : {}), ...(loves ? { loves } : {}), ...(hates ? { hates } : {}), ...(joelTook ? { joelTook } : {}), ...(gremlinTook ? { gremlinTook } : {}), stake, known };
  });
}

/** Whether two items could be taken for each other (the deck checks' own reading, on just the two). */
function clash(deck: Deck, a: GameItem, b: GameItem): boolean {
  const pair = { ...deck, items: [a, b] } as Deck;
  return briefChecks(pair, { source: 'curated', ids: [] }, { pictureExists: () => true }).some((c) => ['duplicate-name', 'near-duplicate-name', 'shared-alias', 'sounds-alike'].includes(c.code));
}

/**
 * The curated order: which items are dealt and in what order. Only for the formats where the order is
 * the show (an auction's lineup, a ranking's reveals); the others keep the plain deal, pictures first.
 */
export function curatedOrder(deck: Deck, reads: ItemRead[], seed: string, pictureExists?: (rel: string) => boolean): { ids: string[]; opener?: string; closer?: string; surprise?: string; why: string } {
  const plain = dealOrder(deck, diceFrom(`prepared:${seed}`), pictureExists);
  if (deck.format !== 'blind-auction' && deck.format !== 'blind-ranking') return { ids: plain, why: 'the plain deal, pictured items first' };
  const count = dealCount(deck);
  const byId = new Map(reads.map((r) => [r.id, r]));
  const must = (deck.must ?? []).filter((id) => byId.has(id));
  // The producer's ranking of what is worth dealing: the stake first, then how well a stranger knows it.
  const worth = (r: ItemRead) => r.stake * 2 + r.known + (r.pictured ? 3 : -20);
  const ranked = [...reads].sort((a, b) => worth(b) - worth(a) || plain.indexOf(a.id) - plain.indexOf(b.id));
  const picked: ItemRead[] = must.map((id) => byId.get(id)!);
  const item = (id: string) => deck.items.find((one) => one.id === id)!;
  for (const r of ranked) {
    if (picked.length >= count) break;
    if (picked.some((p) => p.id === r.id)) continue;
    if (picked.some((p) => clash(deck, item(p.id), item(r.id)))) continue;
    picked.push(r);
  }
  // Contrast: a deal of things he all wants (or all hates) is one long agreement.
  const wanted = picked.filter((r) => r.want && r.want.want >= 7);
  const unwanted = picked.filter((r) => r.want && r.want.want <= 3);
  if (wanted.length && !unwanted.length) {
    const swap = ranked.find((r) => !picked.includes(r) && r.pictured && r.want && r.want.want <= 3 && !picked.some((p) => clash(deck, item(p.id), item(r.id))));
    const out = [...picked].reverse().find((r) => !must.includes(r.id) && !(r.want && r.want.want >= 7));
    if (swap && out) picked.splice(picked.indexOf(out), 1, swap);
  }
  for (const r of ranked) if (picked.length < count && !picked.includes(r)) picked.push(r);

  // The sequence: an early stake, an escalation, a late swing.
  const rest = [...picked];
  const take = (r: ItemRead | undefined) => {
    if (!r) return undefined;
    rest.splice(rest.indexOf(r), 1);
    return r;
  };
  const known = (r: ItemRead) => r.known >= 2;
  // (In a mystery draft, the items whose name or line points at the category are kept for the end.)
  const hints = new Set(hidesCategory(deck) ? deckChecks(deck, { pictureExists: () => true }).filter((c) => c.code === 'hints-category').flatMap((c) => c.itemIds ?? []) : []);
  let closer: ItemRead | undefined;
  if (deck.format === 'blind-ranking') closer = take(rest.find((r) => must.includes(r.id)) ?? [...rest].sort((a, b) => b.stake - a.stake)[0]);
  else if (hidesCategory(deck)) closer = take(rest.find((r) => hints.has(r.id)) ?? [...rest].sort((a, b) => (b.want?.want ?? 0) - (a.want?.want ?? 0))[0]);
  else closer = take([...rest].sort((a, b) => (b.want?.want ?? b.stake / 2) - (a.want?.want ?? a.stake / 2))[0]);
  const opener = take([...rest].filter((r) => !must.includes(r.id) || deck.format !== 'blind-ranking').sort((a, b) => Number(known(b)) - Number(known(a)) || b.stake - a.stake)[0]);
  const middle = rest.sort((a, b) => a.stake - b.stake || a.known - b.known);
  // A surprise halfway: the one thing among the middle that breaks the run (something Gremlin cannot
  // stand, or rated low last time), placed where the escalation would otherwise flatten. Only when there
  // is one: nothing is invented to fill the slot, and where it lands decides nothing about who wins.
  const odd = (r: ItemRead) => !!r.hates || (!!r.want && r.want.want <= 3);
  const surprise = middle.length >= 3 ? middle.find((r) => odd(r) && r.pictured) : undefined;
  if (surprise) {
    middle.splice(middle.indexOf(surprise), 1);
    middle.splice(Math.floor(middle.length / 2) + (middle.length % 2), 0, surprise);
  }
  const sequence = [opener, ...middle, closer].filter((r): r is ItemRead => !!r).map((r) => r.id);
  const ids = wholeOrder(deck, sequence.length >= count ? sequence : plain);
  return {
    ids,
    ...(opener ? { opener: opener.id } : {}),
    ...(closer ? { closer: closer.id } : {}),
    ...(surprise && sequence.length >= count ? { surprise: surprise.id } : {}),
    why: surprise ? 'chosen for the stake, picture and contrast; an early stake, an escalation with a surprise halfway, the strongest tension last' : 'chosen for the stake, picture and contrast; an early stake, an escalation, the strongest tension last',
  };
}

const said = (r: ItemRead) => r.name;
const money = (n: number | undefined) => (n === undefined ? '' : ` for $${n}`);
const day = (iso: string) => iso.slice(0, 10);

/** Planned conflicts: who is likely to see what differently, and why the producer thinks so. Producer's notes. */
function conflictsOf(dealt: ItemRead[], deck: Deck, research: Research): string[] {
  const strong = dealt.filter((r) => r.stake >= 6);
  const out: string[] = [];
  if (dealt.length) out.push(`${strong.length} of the ${dealt.length} items dealt are ones Gremlin has a strong view on.`);
  for (const r of [...strong].sort((a, b) => b.stake - a.stake).slice(0, 4)) {
    const reasons: string[] = [];
    if (r.take) reasons.push(`his standing take on ${r.take.topic}: ${r.take.stance} (conviction ${r.take.conviction})`);
    if (r.want) reasons.push(`he rated it ${r.want.want}/10 last time ("${r.want.why}")`);
    if (r.loves) reasons.push(`he always falls for ${r.loves}`);
    if (r.hates) reasons.push(`he can never stand ${r.hates}`);
    if (r.joelTook) reasons.push(`Joel took it on ${day(r.joelTook.at)}${money(r.joelTook.price)}`);
    if (r.gremlinTook) reasons.push(`Gremlin took it on ${day(r.gremlinTook.at)}${money(r.gremlinTook.price)}`);
    out.push(`${said(r)}: ${reasons.join('; ')}.`);
  }
  if (deck.format === 'blind-auction' && research.persona?.takes.some((t) => /draft|auction/i.test(t.topic))) {
    const t = research.persona.takes.find((x) => /draft|auction/i.test(x.topic))!;
    out.push(`How to spend: Gremlin holds that ${t.stance}, so an early big bid from Joel is a stake between them.`);
  }
  return out.slice(0, 6);
}

/**
 * Conditional conflicts: if a situation comes up, what it gives Gremlin to push on. Each is a trigger and
 * a side to take, from his standing takes and wants; never a line, and never who wins. The director only
 * offers a beat when its trigger is really seen; these are the producer's notes for the same thing.
 */
function ifsOf(deck: Deck, dealt: ItemRead[], order: { opener?: string; closer?: string; surprise?: string }, research: Research): string[] {
  const out: string[] = [];
  const name = (id?: string) => inline(id ? deck.items.find((i) => i.id === id)?.name : undefined);
  const takes = research.persona?.takes ?? [];
  const wanted = [...dealt].filter((r) => r.want && r.want.want >= 7).sort((a, b) => b.want!.want - a.want!.want)[0];
  const top = [...dealt].sort((a, b) => b.stake - a.stake)[0];
  switch (deck.format) {
    case 'blind-auction': {
      const half = Math.ceil(deck.budget / 2);
      const how = takes.find((t) => /draft|auction|bid|money|spend/i.test(t.topic));
      out.push(`If Joel spends $${half} or more before ${name(order.closer) ?? 'the last lot'} comes up, Gremlin can sit on his money and make him watch the late lot go cheap${how ? ` (his own rule: ${how.stance})` : ''}.`);
      if (wanted && wanted.id !== order.closer) out.push(`If Joel bids on ${name(wanted.id)}, Gremlin wants it (${wanted.want!.want}/10 last time: "${wanted.want!.why}"): the bidding war is his to start or let go.`);
      if (hidesCategory(deck)) out.push('If either of them guesses the category out loud, nobody confirms it: the reveal stays at the end.');
      else out.push(`If the lineups end up even, the argument is whether they fit ${goalAsSaid(deck.goal)}: Gremlin defends his, item by item.`);
      break;
    }
    case 'blind-ranking':
      if (order.opener && order.closer) out.push(`If Joel puts ${name(order.opener)} at number one, ${name(order.closer)} arrives with only the bottom left: Gremlin can ask him where it goes now.`);
      if (top?.take) out.push(`If they rank ${top.name} far apart, that is the argument: Gremlin holds that ${top.take.stance}.`);
      else if (top) out.push(`If they rank ${top.name} far apart, that is the argument a stranger takes a side on: let it run.`);
      break;
    case 'who-am-i':
      out.push('If Joel is ten questions in without a guess, Gremlin can count them out loud; if Gremlin guesses wrong twice, that is Joel\'s to say.');
      out.push('If one of them is one question from the answer, the other plays it straight: no hints by tone.');
      break;
    case 'scale-battle':
    case 'guess-number':
      out.push(`If a guess lands close, the next question decides it: neither gives the ${deck.noun} away by how they react.`);
      out.push('If Joel is far off twice, Gremlin can say how far, in a word, and enjoy it.');
      break;
    case 'top-ten':
      out.push('If Joel gets the top three fast, the misses left are the tension: Gremlin can count them down.');
      break;
  }
  if (order.surprise) {
    const r = dealt.find((x) => x.id === order.surprise);
    if (r) out.push(`If ${r.name} (halfway) splits them: Gremlin ${r.hates ? `can never stand ${r.hates}` : `rated it ${r.want!.want}/10 last time`}, so he takes the other side from whoever wants it.`);
  }
  return out.slice(0, 4);
}

function talkingPointsOf(deck: Deck, dealt: ItemRead[], research: Research): string[] {
  const out: string[] = [];
  const trend = trendOf(deck, research.trends);
  if (trend?.argued) out.push(`What people are split on this week: ${trend.argued}`);
  if ('news' in deck && deck.news) out.push(`What is new, for Gremlin's sake as well: ${deck.news}`);
  // His lane or not (projects/_memory/creator.interests.json): argue from what he knows, or own not knowing.
  if (research.interests?.length) {
    const best = matchDeck(deck as never, research.interests).find((m) => m.row.kind !== 'dislike');
    if (best && best.sure >= 0.6) out.push(`Your lane: you're into ${best.row.topic}. Argue it from what you've actually seen and played; that is what lands.`);
    else if (trend) out.push(`Outside your lane: if you don't know one, say so. Owning it is funnier than faking it, and Gremlin gets to roast you for it.`);
  }
  // A real fact about an item gives Joel something to say; its one-line blurb ("Pizza: Cheese, sauce,
  // dough") does not, and in a guessing game it names a secret answer on his sheet.
  const guessed = deck.format === 'scale-battle' || deck.format === 'guess-number' || deck.format === 'who-am-i' || deck.format === 'top-ten';
  if (!guessed) {
    for (const r of dealt.filter((x) => x.stake >= 6).slice(0, 3)) {
      const fact = deck.items.find((i) => i.id === r.id)?.facts?.[0];
      if (fact) out.push(`${r.name}: ${fact}`);
    }
  }
  if (deck.format === 'blind-auction' && !hidesCategory(deck)) out.push(`Whether the lineup goes together as ${goalAsSaid(deck.goal)}: the question the ending turns on.`);
  if (deck.format === 'blind-ranking') out.push(`Which way number one goes (${deck.topic}): agree it before the first reveal.`);
  return out.slice(0, 5);
}

/** The record, when it holds a game with a result or a disputed one: what every pair line is made from. */
const recordOf = (research: Research): PairFacts | null => {
  const facts = research.pair;
  return facts && (facts.score.games > 0 || facts.score.disputed > 0) ? facts : null;
};
const namesOf = (facts: PairFacts): PairNames => facts.names ?? { creator: '', cohost: 'Gremlin' };
const ended = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** The score between them in one line for the producer's notes: as the caption block states it, or as Joel's own sheet does when his name is not known. */
export function scoreCallback(facts: PairFacts): string {
  return pairBlock(facts, { for: 'caption' }) || `The record: ${recordLine(facts)}`;
}

function callbacksOf(deck: Deck, dealt: ItemRead[], research: Research, bitsUsed?: Map<string, number>, challengesLeft = 1): string[] {
  const out: string[] = [];
  // The record between them first: the score as it stands (never anything about this deck's category).
  const facts = recordOf(research);
  if (facts) out.push(scoreCallback(facts));
  const last = research.past.find((p) => p.deckId === deck.id);
  if (last) {
    const joel = last.creator.map((r) => r.item).slice(0, 4).join(', ');
    const his = last.cohost.map((r) => r.item).slice(0, 4).join(', ');
    // Who won it, as the record has it (not for a mystery draft: its lines stay as they were).
    const row = facts && !hidesCategory(deck) ? facts.rows.find((r) => r.sessionId === last.sessionId) : undefined;
    const names = facts ? namesOf(facts) : null;
    const said = row && names && !((row.winner === 'creator' || row.winner === 'cohost') && !names[row.winner]) ? resultSaid(row, names) : '';
    out.push(`Last time on this deck (${day(last.at)}): ${joel ? `Joel ended with ${joel}` : 'Joel ended with nothing'}; ${his ? `Gremlin with ${his}` : 'Gremlin with nothing'}.${said ? ` ${ended(cap(said))}` : ''}`);
  }
  if (research.pair?.stake) out.push(ended(`On the line today: ${research.pair.stake.text}`));
  for (const r of dealt) {
    if (r.joelTook && !last) out.push(`Joel has had ${r.name} before (${day(r.joelTook.at)}${money(r.joelTook.price)}).`);
  }
  // The last game of the same kind on another deck: how it went is fair game to bring up.
  // (An auction and a mystery draft are different games: the deck says which, when it is still here.)
  const sameKind = research.past.find((p) => p.deckId !== deck.id && p.format === deck.format && (deck.format !== 'blind-auction' || research.decks.some((d) => d.id === p.deckId && hidesCategory(d) === hidesCategory(deck))));
  if (sameKind && (sameKind.creator.length || sameKind.cohost.length || sameKind.shorts.length)) {
    const ended = (rows: PastGame['creator']) => rows.map((r) => `${r.item}${money(r.price)}`).slice(0, 3).join(', ');
    const short = sameKind.shorts[0] ? ` Its best Short: "${sameKind.shorts[0].title}".` : '';
    const lines = sameKind.creator.length || sameKind.cohost.length ? ` Joel ended with ${ended(sameKind.creator) || 'nothing'}; Gremlin with ${ended(sameKind.cohost) || 'nothing'}.` : '';
    out.push(`Last game of this kind (${day(sameKind.at)}, another deck):${lines}${short}`);
  }
  // The deck's own subject, without the words that name its game ("Blind ranking:", "Guess your",
  // "Mystery $20 draft"): with them, every bit that says "rank" or "guess" counted as about every deck of
  // that game, and one bit was handed to every challenge of a batch.
  const subject = deck.title.replace(/^[^:]{0,40}:\s*/, '').replace(/\b(?:blind|ranking|rank|guess(?:ing)?|your|the|mystery|draft|build|scale|battle|top|\d+|\$\d+)\b/gi, ' ').replace(/[$]/g, ' ').trim();
  const words = [...(subject.replace(/\s+/g, '').length >= 3 ? [subject.replace(/\s+/g, ' ')] : []), ...dealt.map((r) => r.name)];
  const bits = research.bits.filter((b) => b.kind === 'running-bit');
  const related = bits.filter((b) => words.some((w) => mentions(b.text, w)));
  let general = bits.filter((b) => !related.includes(b) && (deck.format === 'blind-auction' ? /\b(bid|paid|pay|broke|draft|auction|\$\d)/i.test(b.text) : deck.format === 'blind-ranking' ? /\brank/i.test(b.text) : /\b(guess|question)/i.test(b.text)));
  // In a batch, the bits not about this deck are spread: this challenge's share of the ones that fit it and
  // were not given to an earlier challenge of the batch (those left over the challenges still to prepare,
  // this one included: at least one, at most three), and only when every one has been given, the
  // least-used one again (so there are repeats only when there are more challenges than bits). Bits about
  // this deck's own things stay its own.
  if (bitsUsed) {
    const fresh = general.filter((b) => !bitsUsed.get(b.text));
    const share = Math.min(3, Math.max(1, Math.floor(fresh.length / Math.max(1, challengesLeft))));
    const leastUsed = [...general].sort((a, b) => (bitsUsed.get(a.text) ?? 0) - (bitsUsed.get(b.text) ?? 0));
    general = fresh.length ? fresh.slice(0, share) : related.length ? [] : leastUsed.slice(0, 1);
  }
  for (const b of [...related, ...general].slice(0, 3)) out.push(`Running bit: ${b.text}`);
  const kept = out.slice(0, 5);
  if (bitsUsed) for (const line of kept) if (line.startsWith('Running bit: ')) bitsUsed.set(line.slice(13), (bitsUsed.get(line.slice(13)) ?? 0) + 1);
  return kept;
}

/** The one moment most likely to make the Short, by format: judgement, said as such. */
function likelyShort(deck: Deck, order: { opener?: string; closer?: string }): string {
  const name = (id?: string) => (id ? deck.items.find((i) => i.id === id)?.name : undefined);
  switch (deck.format) {
    case 'blind-auction':
      return hidesCategory(deck) ? 'Likely Short: the category reveal over both lineups, from the last lot to the verdict.' : `Likely Short: ${name(order.closer) ? `the bidding on ${name(order.closer)} with the money nearly gone, then` : ''} the two lineups side by side and who would win.`;
    case 'blind-ranking':
      return `Likely Short: ${name(order.closer) ? `${name(order.closer)} landing in what is left` : 'the last reveal landing in what is left'}, then both boards side by side.`;
    case 'who-am-i':
      return 'Likely Short: the question that cracks it and the guess, with the wrong guesses before it.';
    case 'scale-battle':
    case 'guess-number':
      return `Likely Short: the last guesses closing in on the ${deck.noun}, and the moment it lands.`;
    case 'top-ten':
      return 'Likely Short: the last name found, or the miss that ends it, over the board.';
  }
}

function clipBetsOf(deck: Deck, dealt: ItemRead[], order: { opener?: string; closer?: string; surprise?: string }, research: Research): string[] {
  const out: string[] = [likelyShort(deck, order)];
  const name = (id?: string) => (id ? deck.items.find((i) => i.id === id)?.name : undefined);
  if (order.opener) out.push(`The opening: ${name(order.opener)} comes first, so a stake is on the table in the first seconds.`);
  if (hidesCategory(deck) && deck.format === 'blind-auction') out.push(`The reveal of what they were drafting for, held against what each of them bought (${deck.goal}).`);
  if (order.closer) out.push(`The late swing: ${name(order.closer)} comes last${deck.format === 'blind-auction' ? ', when the money is nearly gone' : deck.format === 'blind-ranking' ? ', when only the worst slots are left' : ''}.`);
  if (order.surprise) out.push(`The surprise halfway: ${name(order.surprise)}, against the run of the deal.`);
  for (const r of dealt.filter((x) => x.stake >= 8 && x.id !== order.opener && x.id !== order.closer && x.id !== order.surprise).slice(0, 2)) out.push(`If ${r.name} splits them: a side a stranger can take.`);
  const before = research.past.find((p) => p.deckId === deck.id && p.shorts.length);
  if (before) out.push(`Last time on this deck the producer's best Short was "${before.shorts[0]!.title}".`);
  return out.slice(0, 6);
}

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A name inside a sentence: "Your childhood teddy bear" is "your childhood teddy bear", "Scarlet Witch" stays. */
const inline = (name: string | undefined) => (name && /^(?:A|An|The|Your|My)\s+[a-z]/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name);

/** Hooks for the first seconds of the Short, best first. Judgement, written as questions a stranger answers in their head. */
function hooksOf(deck: Deck, dealt: ItemRead[], order: { opener?: string; closer?: string }, played: boolean): string[] {
  const name = (id?: string) => inline(id ? deck.items.find((i) => i.id === id)?.name : undefined);
  const best = [...dealt].sort((a, b) => b.stake - a.stake)[0];
  const top = best ? { ...best, name: inline(best.name)! } : undefined;
  switch (deck.format) {
    case 'blind-auction':
      return hidesCategory(deck)
        ? [...(played ? [] : ['Neither of them knows what they are drafting for.']), `${cap(name(order.opener) ?? top?.name ?? 'This')} or ${name(order.closer) ?? 'that'}: which one would you bring?`, `Would you pay $${Math.ceil(deck.budget * 0.4)} for ${name(order.closer) ?? top?.name ?? 'it'}?`]
        : [`Build ${goalAsSaid(deck.goal).replace(/^(?:the|a|an)\s+/i, 'the ')} with $${deck.budget}.`, `Is ${name(order.closer) ?? top?.name ?? 'it'} worth half the budget?`, `${cap(top?.name ?? 'This')}: must-have or waste of money?`];
    case 'blind-ranking':
      return [`Rank ${deck.topic} without knowing what comes next.`, `Where does ${name(order.closer) ?? top?.name ?? 'the last one'} go when only the bottom is left?`];
    case 'who-am-i':
      return [`Can an AI guess its ${deck.noun} in fewer questions than me?`];
    case 'scale-battle':
    case 'guess-number':
      return [`Guess my secret ${deck.noun} before I guess yours.`];
    case 'top-ten':
      return ['Guess the top ten, one name at a time.'];
  }
}

/**
 * With the record, a rematch hook first: who took the last game on this deck, checked against the record
 * (checkPairClaims, the deck's own last game). Only for a deck played before whose last game there has a
 * result, never for a mystery draft; otherwise the hooks are exactly as they were.
 */
function withRematch(deck: Deck, research: Research, hooks: string[]): string[] {
  const facts = recordOf(research);
  if (!facts || hidesCategory(deck) || !research.past.some((p) => p.deckId === deck.id)) return hooks;
  const names = namesOf(facts);
  const last = newestFirst(facts.rows).find((row) => row.deckId === deck.id && row.winner !== 'none');
  const winner = last?.winner;
  if (!winner || winner === 'none') return hooks;
  const line = winner === 'draw' ? 'Rematch: the last one was a draw.' : names[winner] ? `Rematch: ${names[winner]} took the last one.` : '';
  if (!line || checkPairClaims(line, facts, names, { deckId: deck.id }).length) return hooks;
  return [line, ...hooks];
}

/**
 * The briefings with the record: plainly for Joel (his own sheet's line, and the stake), and for a cohost
 * that is briefed at all, to it as "you", sore when behind and never sure of a win it has not had. A blind
 * cohost is told nothing here, record or not: the session gives it the record. A sentence that would name
 * an item (a kept line can) is left out of what a coached cohost is told.
 */
function withRecord(briefing: { creator: string; cohost: string }, deck: Deck, research: Research): { creator: string; cohost: string } {
  const facts = recordOf(research);
  if (!facts) return briefing;
  const stake = facts.stake ? ` ${ended(`On the line today: ${facts.stake.text}`)}` : '';
  const creator = `${briefing.creator} The record between you and ${namesOf(facts).cohost}: ${recordLine(facts)}${stake}`.trim();
  if (!briefing.cohost) return { creator, cohost: briefing.cohost };
  const { score } = facts;
  const mood = score.creator > score.cohost ? ' You are behind: you want this one back, and it stings.' : score.cohost > score.creator ? ' You are ahead, but this one is not won yet.' : '';
  const said = `${pairBlock(facts, { for: 'cohost' })}${mood}`;
  const safe = (said.match(/[^.!?]+[.!?]*/g) ?? []).map((part) => part.trim()).filter((part) => part && !leaksIn(part, deck, 'blind').some((leak) => leak.kind === 'item')).join(' ');
  return { creator, cohost: safe ? `${briefing.cohost} ${safe}` : briefing.cohost };
}

/**
 * The viral playbook (Joel, 2026-12-09: "farm viral clips and reactions"): direct moves for both
 * performers, aimed at what the Short is judged on. Comments come from a take people want to correct;
 * retention from a stake said in the first seconds and a reveal held to the end; subs from a rivalry
 * that is not over. Item-free on purpose, so a blind player can be told and nothing is spoiled. A deck
 * gets its own variant of each move (chosen by its id), so the days do not all sound the same.
 */
export const PLAY = { joel: 'Your play: ', gremlin: "Gremlin's play: ", comments: 'Comment bait: ', retention: 'Keep them watching: ', subs: 'Sub ask: ' } as const;

const PLAYS: Record<string, { joel: string[]; gremlin: string[]; comments: string; retention: string }> = {
  'blind-ranking': {
    joel: [
      'Put one fan favourite way lower than anyone would, and defend it to the death. A take people want to correct is a comment.',
      'Lock your number one with total confidence before you have seen the rest, then react big when a better one shows up.',
      'Call one of them "the most overrated thing ever" out loud. Pick the one the comments will fight you on.',
    ],
    gremlin: [
      "Call Joel's boldest placement the worst take of the week and demand a recount.",
      'Accuse Joel of ranking to look cool, not honest, and make him swear he means it.',
      'Insist your own board is objectively correct and refuse to budge, even when it is obviously wrong.',
    ],
    comments: 'End by asking the viewer: "Whose list is right, mine or Gremlin\'s? Drop your number one."',
    retention: 'First three seconds: say the stakes ("Gremlin says I can\'t rank these"). Hold the full side-by-side boards to the very last beat.',
  },
  'blind-auction': {
    joel: [
      'Blow most of your budget on one early item and never admit it was a mistake.',
      'Bid on something you do not even want, just to drain Gremlin\'s money, and say that out loud.',
      'Hype one cheap pickup as the steal of the century, way more than it deserves.',
    ],
    gremlin: [
      "Mock Joel's biggest overpay every single time money comes up.",
      'Gloat over every cheap steal like it was a genius move.',
      'Declare your lineup wins easily, before the end, and dare Joel to prove otherwise.',
    ],
    comments: 'End by asking the viewer: "Which lineup wins? Comment who you\'re picking."',
    retention: 'First three seconds: the budget and the stakes in one line. Hold the "who wins" verdict to the last line.',
  },
  'who-am-i': {
    joel: ['Throw out an absurd guess early on purpose: the reaction is the clip.', 'Make one confident wrong guess and argue you were basically right.'],
    gremlin: ["Count Joel's questions out loud and roast every wasted one.", 'Give a dramatic "oh no" whenever Joel gets close, even when he is not.'],
    comments: 'End by asking the viewer: "How fast would you have got it? Comment your question count."',
    retention: 'First three seconds: "Gremlin thinks I can\'t get this in ten questions." Hold the answer to the end.',
  },
  'top-ten': {
    joel: ['Miss one obvious answer for ages, then act personally betrayed when it comes up.', 'Commit hard to one answer that is surely not on the list.'],
    gremlin: ["Keep a running count of Joel's misses and announce every new one.", 'Act shocked that Joel does not know the easiest one on the list.'],
    comments: 'End by asking the viewer: "Which one did we both miss? Comment it."',
    retention: 'First three seconds: the list and the challenge in one line. Hold the last answer to the very end.',
  },
  guess: {
    joel: ['Lock in a wild guess with full confidence: being way off is the clip.', 'Trash-talk Gremlin\'s guess before yours is revealed.'],
    gremlin: ['Gasp at how far off Joel is and repeat the number back to him.', 'Claim you knew the answer all along, after it is revealed.'],
    comments: 'End by asking the viewer: "What would you have guessed? Comment before you scroll."',
    retention: 'First three seconds: the question and the stakes. Hold the final score to the end.',
  },
};

/** The playbook for one deck: lines for the producer's notes (prefixed with PLAY), the same moves for both performers. */
export function playsOf(deck: Deck, research: Research): { lines: string[]; joel: string; gremlin: string; comments: string } {
  const set = PLAYS[deck.format] ?? PLAYS.guess!;
  const pick = (list: string[]) => list[[...deck.id].reduce((n, c) => n + c.charCodeAt(0), 0) % list.length]!;
  const joel = pick(set.joel);
  const gremlin = pick(set.gremlin);
  const facts = recordOf(research);
  const subs = facts ? `Close on the score: "${recordLine(facts).replace(/\.+$/, "")}. Subscribe for the rematch."` : 'Close with: "Rematch tomorrow. Subscribe if you think Gremlin\'s wrong."';
  return { lines: [`${PLAY.joel}${joel}`, `${PLAY.gremlin}${gremlin}`, `${PLAY.comments}${set.comments}`, `${PLAY.retention}${set.retention}`, `${PLAY.subs}${subs}`], joel, gremlin, comments: set.comments };
}

/**
 * The moves told to the performers themselves: Joel's on his sheet, and Gremlin's to its voice, as "you",
 * even when it plays blind (none names an item; a sentence that would is left out all the same).
 */
function withPlays(briefing: { creator: string; cohost: string }, deck: Deck, research: Research): { creator: string; cohost: string } {
  const plays = playsOf(deck, research);
  const creator = `${briefing.creator} Your play for the clip: ${plays.joel}`.trim();
  const asYou = plays.gremlin.replace(/^\w/, (c) => c.toLowerCase());
  const said = `YOUR PLAY FOR THE CLIP (this is a show, and the arguments are what people watch): ${asYou} Near the end, turn to the viewers and ask who is right.`;
  const safe = (said.match(/[^.!?]+[.!?]*/g) ?? []).map((part) => part.trim()).filter((part) => part && !leaksIn(part, deck, 'blind').some((leak) => leak.kind === 'item')).join(' ');
  return { creator, cohost: safe ? `${briefing.cohost} ${safe}`.trim() : briefing.cohost };
}

/** The payoff each format ends on: what the Short is for. */
function payoffOf(deck: Deck): string {
  switch (deck.format) {
    case 'blind-auction':
      return hidesCategory(deck) ? 'the category coming out over both lineups, then one line each on who won' : 'the two lineups side by side, and who would win, called in one line each';
    case 'blind-ranking':
      return 'both boards side by side, and the one thing they ranked furthest apart';
    case 'who-am-i':
      return 'the question that cracks it, and the guess';
    case 'scale-battle':
    case 'guess-number':
      return `the guess that lands on the ${deck.noun}, and who got there first`;
    case 'top-ten':
      return 'the last name found, or the miss that ends it';
  }
}

/**
 * The producer's hints for the Short, for every challenge (the hook for the first two seconds is hooks[0],
 * the likely clips are the clip bets): the thing to bring the heat on, the payoff to land, and what
 * Gremlin will needle Joel about. Judgement, said as such; a needle about the record says only what the
 * record holds, and with no record or past game it is about the game itself, never an invented fact.
 */
function hintsOf(deck: Deck, dealt: ItemRead[], order: { opener?: string; closer?: string; surprise?: string }, research: Research): string[] {
  const name = (id?: string) => inline(id ? deck.items.find((i) => i.id === id)?.name : undefined);
  const top = [...dealt].filter((r) => r.stake > 0).sort((a, b) => b.stake - a.stake)[0];
  let heat: string;
  if ((deck.format === 'blind-auction' || deck.format === 'blind-ranking') && top) heat = `Bring the heat on ${inline(top.name)}: it is the one Gremlin is most likely to see differently.`;
  else if ((deck.format === 'blind-auction' || deck.format === 'blind-ranking') && name(order.closer)) heat = `Bring the heat on ${name(order.closer)}: it comes last, when ${deck.format === 'blind-auction' ? 'the money is nearly gone' : 'only the worst slots are left'}.`;
  else if (deck.format === 'blind-auction') heat = 'Bring the heat on the first big bid: make whoever pays it defend it.';
  else if (deck.format === 'blind-ranking') heat = 'Bring the heat on number one: where the first thing goes decides the game.';
  else if (deck.format === 'who-am-i') heat = 'Bring the heat on the question count: every question is one more for the other to laugh at.';
  else if (deck.format === 'top-ten') heat = 'Bring the heat on the misses: each wrong name is one the other gets to count.';
  else heat = `Bring the heat on how far off each guess is: say it in a word, and enjoy it.`;
  const facts = recordOf(research);
  let needle: string;
  // (An answer card of a guessing game is never the needle: it would say the answer.)
  const took = (deck.format === 'blind-auction' || deck.format === 'blind-ranking' ? dealt : []).filter((r) => r.joelTook?.price !== undefined).sort((a, b) => (b.joelTook!.price ?? 0) - (a.joelTook!.price ?? 0))[0];
  if (facts && facts.score.creator > facts.score.cohost) needle = `Gremlin will needle Joel about this game, not the record, since Gremlin is behind: ${recordLine(facts)}`;
  else if (facts && facts.score.cohost > facts.score.creator) needle = `Gremlin will needle Joel about the record: ${recordLine(facts)}`;
  else if (facts && facts.score.disputed > 0) needle = `Gremlin will needle Joel about the game still disputed: he called it his, and it has not been settled.`;
  else if (took) needle = `Gremlin will needle Joel about paying $${took.joelTook!.price} for ${inline(took.name)} on ${day(took.joelTook!.at)}.`;
  else
    needle = `Gremlin will needle Joel about ${
      deck.format === 'blind-auction' ? 'how he spends: an early big bid is his to mock' : deck.format === 'blind-ranking' ? 'where he puts number one' : deck.format === 'who-am-i' ? 'how many questions he needs' : deck.format === 'top-ten' ? 'the names he misses' : 'how far off his guesses are'
    }.`;
  return [heat, `Payoff to land: ${payoffOf(deck)}.`, needle];
}

/** Rough minutes of recording, from the format and, when there are some, the same deck's past games. */
function minutesOf(deck: Deck, research: Research): number {
  const past = research.past.filter((p) => p.deckId === deck.id && p.minutes).map((p) => p.minutes!);
  if (past.length) return Math.max(2, Math.round(past.reduce((a, b) => a + b, 0) / past.length));
  switch (deck.format) {
    case 'blind-auction':
      return Math.max(4, Math.round(dealCount(deck) * 0.7));
    case 'blind-ranking':
      return 4;
    case 'top-ten':
      return 5;
    default:
      return 5;
  }
}

function assetsOf(deck: Deck, brief: ProductionBrief, research: Research): PreparedChallenge['assets'] {
  const out: { state: AssetState; detail: string; itemIds?: string[] }[] = [];
  const dealt = brief.order.ids.length ? brief.order.ids.slice(0, dealCount(deck)) : deck.items.map((i) => i.id);
  if (showsPictures(deck)) {
    // Each dealt item without its real picture, by what it would show. A real picture already on this
    // computer that the deck does not point at is one command away ('fixable'); a name card stands in
    // and the game plays ('fallback', as the deck checks' fallback-picture); nothing at all needs Joel.
    const bare = deck.items.filter((i) => dealt.includes(i.id) && !pictured(research, i));
    // (A file someone looked at and turned down is no picture: resolving never links it.)
    const unlinked = bare.filter((i) => !research.rejectedPictures?.has(`${deck.id}/${i.id}.jpg`) && research.pictureExists(`${deck.id}/${i.id}.jpg`));
    const carded = bare.filter((i) => !unlinked.includes(i) && pictureState(deck.id, i, research.pictureExists) === 'fallback');
    const none = bare.filter((i) => !unlinked.includes(i) && !carded.includes(i));
    const n = (list: GameItem[], one: string, many: string) => `${list.length} item${list.length === 1 ? ` ${one}` : `s ${many}`}`;
    const ids = (list: GameItem[]) => list.map((i) => i.id);
    if (unlinked.length) out.push({ state: 'fixable', detail: `${n(unlinked, 'has its', 'have their')} picture on this computer, but the deck does not point at ${unlinked.length === 1 ? 'it' : 'them'}: run scripts/resolve-pictures.ts --apply.`, itemIds: ids(unlinked) });
    if (carded.length) out.push({ state: 'fallback', detail: `${n(carded, 'shows a name card', 'show a name card')} instead of a picture: the game plays; find a real one with scripts/deck-pictures.ts if you want it.`, itemIds: ids(carded) });
    if (none.length) out.push({ state: 'missing', detail: `${n(none, 'has', 'have')} no picture and no name card: find ${none.length === 1 ? 'one' : 'them'} with scripts/deck-pictures.ts, make cards with scripts/resolve-pictures.ts --apply, or commit an order without ${none.length === 1 ? 'it' : 'them'}.`, itemIds: ids(none) });
    if (!bare.length) out.push({ state: 'ready', detail: 'Every item dealt has its picture.' });
  }
  if (deck.format === 'blind-auction' || deck.format === 'blind-ranking') {
    const noLine = deck.items.filter((i) => dealt.includes(i.id) && !i.blurb?.trim()).map((i) => i.id);
    out.push(noLine.length ? { state: 'fallback', detail: `${noLine.length} item${noLine.length === 1 ? ' has' : 's have'} no reader's line: the reader says the name alone.`, itemIds: noLine } : { state: 'ready', detail: 'Every item dealt has its reader\'s line.' });
  }
  // Nothing for Joel to do: the session makes the lines itself. As 'fixable' it put an amber note on every
  // card of every batch, so no card could ever read "Assets ready" (and it showed even with no reader voice).
  out.push({ state: 'ready', detail: 'The reader records its lines as the session starts (about 20 seconds the first time a deck is played).' });
  const stale = brief.checks.find((c) => c.code === 'stale-facts');
  if (stale) out.push({ state: 'fixable', detail: 'The facts this deck was written with are over two weeks old: check them before recording.' });
  return out;
}

const daysOld = (ms: number) => Math.floor(ms / 86_400_000);
const ago = (ms: number) => (ms < 86_400_000 ? 'today' : daysOld(ms) === 1 ? 'a day ago' : `${daysOld(ms)} days ago`);

/**
 * Why this challenge now, as two separate questions. "Format works" is the reference channels' proof that
 * the game draws views; it says nothing about this deck's topic (The Last Picks' best draft views were
 * other topics). "Topic is current" is only ever what this week's topics say, and how old they are: a
 * topic looked up days ago is said to be that old, and a week-old list is said to be stale, never passed
 * off as this week's.
 */
export function whyNow(deck: Deck, research: Research, now: number): PreparedChallenge['why'] {
  const formatLines: PreparedChallenge['why'] = [];
  const formatRows = research.themes.filter((row) => (hidesCategory(deck) ? /mystery/.test(row.format) : deck.format === 'who-am-i' ? /who am i/.test(row.format) : deck.format === 'blind-auction' ? /auction|draft|build/.test(row.format) && !/mystery/.test(row.format) : deck.format === 'blind-ranking' ? /rank/.test(row.format) : deck.format === 'guess-number' ? /number/.test(row.format) : deck.format === 'scale-battle' ? /scale/.test(row.format) : false));
  // Views and channel only: a reference row's own topic beside its views read as proof for this deck's
  // topic. (A mystery draft's rows would also name other videos' secret categories.)
  const byChannel = new Map<string, string[]>();
  for (const r of formatRows.slice(0, 3)) byChannel.set(r.channel, [...(byChannel.get(r.channel) ?? []), r.views]);
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '');
  if (formatRows.length) formatLines.push({ text: `Format works: this game drew ${[...byChannel].map(([channel, views]) => `${list(views)} on ${channel}`).join('; ')}. That is the game, not this topic.`, source: 'research/themes.md' });
  if (deck.format === 'blind-auction' && !hidesCategory(deck)) formatLines.push({ text: 'Format works: an auction that builds one thing from parts drew a median 2.7M views on Makeshift, against 875K for "a team of" a category.', source: 'research/what-works.md' });

  const trend = trendOf(deck, research.trends);
  const at = research.trendsAt;
  const age = at ? now - Date.parse(at) : null;
  const where = { source: topicsSource(research), ...(at ? { at } : {}) };
  let topic: PreparedChallenge['why'][number];
  let topicFirst = false;
  if (trend && age !== null && age < FRESH_FOR_MS) {
    topic = { text: `Topic is current: rides "${trend.topic}", looked up ${ago(age)}. ${trend.what}`, ...where };
    topicFirst = true;
  } else if (trend) {
    // Still inside the week the topics are used for, but old enough that it may have passed: said first, plainly.
    topic = { text: `Topic may have passed: rides "${trend.topic}", but the topics on file were looked up ${age === null ? 'at an unknown time' : ago(age)}. Check people still talk about it.`, ...where };
    topicFirst = true;
  } else if (!research.trends.length && at) {
    // Said first: the Today card shows only the lead reason, and old topics must never pass for this week's.
    topic = { text: `Topic not known to be current: the topics on file are stale (looked up ${at.slice(0, 10)}, ${ago(age!)}), so none is used.`, ...where };
    topicFirst = true;
  } else if (!research.trends.length) {
    topic = { text: 'Topic not known to be current: no topics on file for this week.', source: 'projects/_plan/trends.json' };
    topicFirst = true;
  } else {
    topic = { text: `Topic is not one of this week's (looked up ${age === null ? 'recently' : ago(age)}): it stands on the format.`, ...where };
  }
  return topicFirst ? [topic, ...formatLines] : [...formatLines, topic];
}

export interface PrepareOptions {
  cohost: string;
  now?: number;
  /** A brief id to use (a new one is made otherwise). */
  id?: string;
  pictureExists?: (rel: string) => boolean;
  writtenAt?: number;
  /**
   * The running bits already given to earlier challenges of the same batch, and how often (the showrunner
   * passes one map for the whole batch, and it is added to). A bit not about this deck is not given twice
   * while another is left. Unset: a challenge prepared on its own.
   */
  bitsUsed?: Map<string, number>;
  /** With bitsUsed: how many challenges of the batch are still to be prepared, this one included (1 when unset): its share of the bits left is theirs over this. */
  challengesLeft?: number;
}

/** The parts the plain rules decide, around a brief written by whoever wrote it. */
function layer(deck: Deck, style: PreparedStyle, research: Research, brief: ProductionBrief, opts: PrepareOptions & { now: number }): { challenge: PreparedChallenge; brief: ProductionBrief } {
  const reads = readItems(deck, research);
  const policy = brief.policy;
  let order: { opener?: string; closer?: string; surprise?: string } = {};
  if (policy.reveal === 'curated') {
    const chosen = curatedOrder(deck, reads, brief.id, opts.pictureExists);
    let committed = commitOrder(policy, deck, chosen.ids, opts.now);
    let checks = briefChecks(deck, committed, { writtenAt: opts.writtenAt, pictureExists: opts.pictureExists, now: opts.now });
    const blocks = (list: DeckCheck[]) => list.filter((c) => c.severity === 'block').length;
    // The producer's order may not block what the plain deal would not.
    const plain = commitOrder(policy, deck, dealOrder(deck, diceFrom(`plan:${brief.id}`), opts.pictureExists), opts.now);
    const plainChecks = briefChecks(deck, plain, { writtenAt: opts.writtenAt, pictureExists: opts.pictureExists, now: opts.now });
    if (blocks(checks) > blocks(plainChecks)) {
      committed = plain;
      checks = plainChecks;
    } else order = chosen;
    brief.order = committed;
    brief.checks = checks;
  }
  const dealtIds = brief.order.ids.length ? brief.order.ids.slice(0, dealCount(deck)) : [];
  const dealt = dealtIds.length ? dealtIds.map((id) => reads.find((r) => r.id === id)!).filter(Boolean) : reads;

  // Planned beats on the items most likely to split them, for the styles where cues are about the round.
  if (style !== 'authentic' && dealtIds.length) {
    // One, the strongest: two of them crowded the ending's cue out of the interval in the replays (cue-eval.md).
    const stakes = dealt.filter((r) => r.stake >= 6 && r.id !== order.closer).sort((a, b) => b.stake - a.stake).slice(0, 1);
    // (No cohost motivation on these: its briefing lists every beat's trigger up front, and a trigger on
    // an item would tell even a coached cohost what is coming before the reader says it.)
    const planned: Opportunity[] = stakes.map((r, i) => ({
      id: `stake-${i + 1}`,
      when: { kind: 'item', itemId: r.id },
      cue: deck.format === 'blind-ranking' ? 'Ask his take before you rank' : 'Ask his take before you bid',
      why: `${r.name} is one Gremlin has a strong view on${r.take ? ` (${r.take.topic})` : r.want ? ` (${r.want.want}/10 last time)` : ''}: a side the viewer can take.`,
    }));
    const kept = brief.opportunities.filter((o) => o.when.kind !== 'item');
    brief.opportunities = [...planned.filter((o) => !o.cue || cueFits(o.cue)), ...kept].slice(0, 6);
  }
  // Positions for a coached performer: a side to take, never a line.
  let positions: { creator?: string; cohost?: string } = {};
  if (style === 'semi-scripted' && dealt.length) {
    const top = [...dealt].sort((a, b) => b.stake - a.stake)[0]!;
    // The cohost's side is about how to play, never a thing in the deck: a coached cohost is never told
    // the lineup (brief.ts), because a voice that knows what is coming is apt to say it before the reader.
    const takes = research.persona?.takes ?? [];
    const how = takes.find((t) => /draft|auction/i.test(t.topic) && deck.format === 'blind-auction');
    const own = how ? `your own way to play: ${how.stance}` : 'the views you already hold, whatever comes up';
    const cohost = `Hold ${own}. You can still change your mind if they win the argument.`;
    positions = { ...(leaksIn(cohost, deck, 'blind').length ? {} : { cohost }), creator: `Take the other side from Gremlin on ${top.name}, and see if you can move him.` };
  }
  brief.briefing = withPlays(withRecord(briefingsFor(brief, deck, positions), deck, research), deck, research);

  const why = [...whyNow(deck, research, opts.now)];
  const plays = research.past.filter((p) => p.deckId === deck.id);
  if (!plays.length) why.push({ text: 'Never recorded: a fresh deck.', source: 'projects (no session has played it)' });
  else {
    const days = Math.floor((opts.now - Date.parse(plays[0]!.at)) / 86_400_000);
    why.push({ text: `Recorded ${plays.length} time${plays.length === 1 ? '' : 's'}, last ${days} day${days === 1 ? '' : 's'} ago.`, source: `projects/${plays[0]!.sessionId}`, at: plays[0]!.at });
  }

  const challenge: PreparedChallenge = {
    v: 1,
    id: `pc-${brief.id}`,
    createdAt: new Date(opts.now).toISOString(),
    deckId: deck.id,
    format: hidesCategory(deck) ? 'mystery-draft' : deck.format,
    title: shownTitle(deck),
    why,
    hooks: withRematch(deck, research, hooksOf(deck, dealt, order, research.past.some((p) => p.deckId === deck.id))),
    style,
    preset: policy.preset,
    briefId: brief.id,
    assets: assetsOf(deck, brief, research),
    blocked: brief.checks.filter((c) => c.severity === 'block'),
    minutes: minutesOf(deck, research),
    plan: { conflicts: [...conflictsOf(dealt, deck, research), ...ifsOf(deck, dealt, order, research)].slice(0, 9), talkingPoints: [...playsOf(deck, research).lines, ...hintsOf(deck, dealt, order, research), ...talkingPointsOf(deck, dealt, research)], callbacks: callbacksOf(deck, dealt, research, opts.bitsUsed, opts.challengesLeft), clipBets: clipBetsOf(deck, dealt, order, research) },
    briefing: brief.briefing,
    madeBy: brief.madeBy === 'plain' ? 'plain rules on this computer' : brief.madeBy,
  };
  return { challenge, brief };
}

const newBriefId = (deck: Deck, now: number) => `${new Date(now).toISOString().slice(0, 10)}-${deck.id}-${randomBytes(2).toString('hex')}`.slice(0, 90);

/** A challenge prepared by the plain rules alone: no model, nothing leaves the machine. */
export function prepareChallenge(deck: Deck, style: PreparedStyle, research: Research = emptyResearch(), opts: PrepareOptions): { challenge: PreparedChallenge; brief: ProductionBrief } {
  const now = opts.now ?? Date.now();
  const brief = plainBrief({ deck, preset: STYLE_PRESET[style], cohost: opts.cohost, now, id: opts.id ?? newBriefId(deck, now), pictureExists: opts.pictureExists, writtenAt: opts.writtenAt });
  return layer(deck, style, research, brief, { ...opts, now });
}

/**
 * The same, with the brief's words written by the configured model when one is given: it writes the
 * promise, rule, opening, ending and its opportunities, laid over the plain brief as makeBrief does; the
 * order, the planned beats and the producer's notes are still the plain rules', and a model that fails
 * leaves the plain brief. One model call per challenge.
 */
export async function prepareWithModel(deck: Deck, style: PreparedStyle, research: Research, opts: PrepareOptions, writer: { write: BriefWriter; name: string } | null): Promise<{ challenge: PreparedChallenge; brief: ProductionBrief }> {
  if (!writer) return prepareChallenge(deck, style, research, opts);
  const now = opts.now ?? Date.now();
  const brief = await makeBrief({ deck, preset: STYLE_PRESET[style], cohost: opts.cohost, now, id: opts.id ?? newBriefId(deck, now), pictureExists: opts.pictureExists, writtenAt: opts.writtenAt }, writer);
  return layer(deck, style, research, brief, { ...opts, now });
}

/** A prepared challenge as it may be shown to someone at this level: what they may not know taken out. */
export type ChallengeView = PreparedChallenge & { view: 'full' | 'creator'; styleLabel: string };

/** The creator's knowledge level for a challenge's style. */
export const creatorLevel = (challenge: Pick<PreparedChallenge, 'preset'>): KnowledgeLevel => PRESETS[challenge.preset].knowledge.creator;

/**
 * The challenge as the creator may see it before recording: for a blind or outline creator every
 * sentence naming an item, the hidden category or an answer is gone from every field, the item ids are
 * gone from the assets, and the deck's problems are told without names. A coached creator sees it all.
 */
export function creatorChallenge(challenge: PreparedChallenge, deck: Deck): ChallengeView {
  const level = creatorLevel(challenge);
  const styleLabel = STYLE_LABEL[challenge.style];
  if (mayKnowItems(level)) return { ...challenge, view: 'full', styleLabel };
  // (A sentence cut out of the middle of a text can leave a stray quote or a full stop: nothing is kept that has no words.)
  const keep = (text: string) => {
    const kept = withinKnowledge(text, deck, level);
    return /[a-z]{3}/i.test(kept) ? kept : '';
  };
  // A note or a reason is one thought: with any part cut it reads as a stray fragment ("Extremely relaxed."), so it goes whole.
  const whole = (text: string) => (leaksIn(text, deck, level).length ? '' : text.trim());
  const list = (items: string[]) => items.map(whole).filter(Boolean);
  return {
    ...challenge,
    title: keep(challenge.title) || shownTitle(deck),
    why: challenge.why.map((w) => ({ ...w, text: whole(w.text) })).filter((w) => w.text),
    hooks: list(challenge.hooks),
    assets: challenge.assets.map(({ state, detail }) => ({ state, detail: keep(detail) })).filter((a) => a.detail),
    blocked: redactChecks(challenge.blocked),
    plan: { conflicts: list(challenge.plan.conflicts), talkingPoints: list(challenge.plan.talkingPoints), callbacks: list(challenge.plan.callbacks), clipBets: list(challenge.plan.clipBets) },
    briefing: { creator: keep(challenge.briefing.creator), cohost: keep(challenge.briefing.cohost) },
    view: 'creator',
    styleLabel,
  };
}

/** Every string a view carries, for the leak checks. */
export function textsOf(view: PreparedChallenge): string[] {
  return [view.title, ...view.why.map((w) => w.text), ...view.hooks, ...view.assets.map((a) => a.detail), ...view.blocked.map((c) => c.message), ...view.plan.conflicts, ...view.plan.talkingPoints, ...view.plan.callbacks, ...view.plan.clipBets, view.briefing.creator, view.briefing.cohost];
}

/** The order the units are dealt in, by name, for the producer's own view. */
export const orderNames = (deck: Deck, brief: ProductionBrief) => brief.order.ids.slice(0, dealCount(deck)).map((id) => orderUnits(deck).find((u) => u.id === id)?.name ?? id);
