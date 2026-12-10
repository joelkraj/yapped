import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AccountBinding, ContentKind, CreatorProfile, Destination, DestinationNote, EditDecision, HoldReason, MetricState, OutboxItem, OutboxState, PublicationMetadata, PublicationPlan, PublishPlatform, ReviewSection } from '@yapped/shared';
import { findChannel, listChannels, sessionInfo, type Channel } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { episodeDir, episodeOf, withChapters } from './episode.js';
import { env } from './env.js';
import { UserError } from './http-util.js';
import { getLlm, type LlmProvider } from './llm/llm.js';
import { checkPairClaims, nameOf, pairBlock } from './cohost/pair.js';
import { pairFacts, pairNames, type PairRecord } from './cohost/pair-store.js';
import { captionContext, factsForSession, pairOn, showLineFor, type CaptionContext } from './publish/pair-words.js';
import { recordAsset } from './publish/assets.js';
import { cameraOffNote, cameraOffReason, cutCameraOff, longCameraOff } from './publish/camera.js';
import { creditsFor, picturesShown, withCredits } from './publish/credits.js';
import { editorialState, readEditorial, sectionFor, setEditorial, type Rendered } from './publish/editorial.js';
import { destinationKey, platformName, profileName, sameAccount, targetOfDestination, targetOfItem } from './publish/identity.js';
import { cancelOne, dispatchOne, tick, type DispatchDeps } from './publish/dispatch.js';
import { measureDue, measureItem, readSnapshots } from './publish/metrics.js';
import { mintSubmission, move, sha256, type OutboxTx } from './publish/outbox.js';
import { isPlatform, profileStanding, resolveProfile } from './publish/profiles.js';
import { projectPosts } from './publish/projection.js';
import { API, linkOf, readUploadReply, type PlatformReply, type UploadOutcome } from './publish/provider.js';
import { publishing, type Publishing } from './publish/service.js';
import { localLabel, nextSlotIn } from './publish/slots.js';
import { addVerdict, verdictFor } from './render/moments.js';
import { segmentVideo } from './review/segments.js';
import { PART, SESSION, renderOf } from './shorts.js';

/**
 * Posting finished Shorts, through Upload-Post (upload-post.com).
 *
 * Nothing goes out without the creator tapping Post on that Short (or a channel's autopilot, which the
 * creator switches on). Each approval becomes one outbox item per destination (publish/), written down with
 * the exact file, words, account and request ids before anything is sent, and each is handed to Upload-Post
 * on its own, with the next free posting time: Upload-Post holds it and publishes it then, so this computer
 * does not have to be on at that hour. Upload-Post has already been through each platform's app review,
 * which is why we do not talk to TikTok, YouTube and Instagram ourselves.
 *
 * Every Post and every Skip is also a verdict for the clip picker's taste file, so it learns what gets posted.
 */

export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'facebook';
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'instagram', 'facebook'];

export interface Captions {
  /** The caption on TikTok and Instagram, hashtags included. */
  caption: string;
  youtubeTitle: string;
  youtubeDescription: string;
}

export interface PlatformResult {
  ok: boolean;
  url?: string;
  error?: string;
}

/** How one post did on one platform. A number the platform did not report is left out. */
export interface Metrics {
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

/** One destination of a post, as the outbox has it. */
export interface PostDestination {
  /** The outbox item. */
  id: string;
  platform: PublishPlatform;
  profileId: string;
  destinationId?: string;
  handle?: string;
  state: OutboxState;
  /** Why it is held, when it is. */
  reason?: HoldReason;
  detail?: string;
  action?: string;
  /** The account it was bound to, when known. */
  uploadPostProfile?: string;
  accountId?: string;
  scheduledAt?: string;
  url?: string;
  /** This destination's own numbers: never added to another destination's, even on the same platform. */
  metrics?: Metrics;
  metricStates?: Record<string, MetricState>;
}

export interface Post {
  /** `<session>/<edit>` */
  key: string;
  /** The channel it is posted on. */
  channel?: string;
  /** The publishing profile it went to. */
  profile?: string;
  sessionId: string;
  editId: string;
  title: string;
  status: 'scheduled' | 'posting' | 'posted' | 'failed' | 'skipped';
  platforms: Platform[];
  captions?: Captions;
  /** When it goes out, ISO. Missing for "post now". */
  at?: string;
  /** How the clock read where the profile posts at that time, and which timezone that is. */
  localTime?: string;
  timezone?: string;
  jobId?: string;
  requestId?: string;
  results?: Partial<Record<Platform, PlatformResult>>;
  error?: string;
  /** The last time the engine asked Upload-Post how it went. */
  checkedAt?: string;
  /** When it actually went out, ISO. */
  postedAt?: string;
  metrics?: Partial<Record<Platform, Metrics>>;
  /** Per platform, whether each number was measured, or why there is none (not reported, unsupported, stale, a failed read). */
  metricStates?: Partial<Record<Platform, Record<string, string>>>;
  metricsAt?: string;
  /** Posted by autopilot, not by the creator's tap, and when. */
  auto?: boolean;
  autoAt?: string;
  /** A full-length episode, not a Short. */
  episode?: boolean;
  /** A private post made to check that posting works: only the creator can see it, and it teaches nothing. */
  test?: boolean;
  /** Skipped only because it repeats another Short: says nothing about the picker's taste. */
  duplicate?: boolean;
  /** Each destination's own state in the outbox. */
  destinations?: PostDestination[];
  /** What the approval that returned this post did for each destination it was asked for. */
  notes?: DestinationNote[];
  updatedAt: string;
}

/** The old posts file. It now keeps only Skips; everything posted before the outbox was carried into it. */
const store = path.join(projectsDir, '_posting', 'posts.json');

export interface PostingSettings {
  apiKey?: string;
  profile?: string;
  platforms: Platform[];
  /** Times of day, local, like "17:00". */
  times: string[];
  /** Who can see a TikTok. Left out, TikTok uses the account's own default. */
  tiktokPrivacy?: string;
}

export function settings(channel: Channel): PostingSettings {
  const platforms = channel.posting.platforms.filter((p): p is Platform => (PLATFORMS as string[]).includes(p));
  const times = channel.posting.times.filter((t) => /^\d{1,2}:\d{2}$/.test(t));
  return { apiKey: env('UPLOAD_POST_API_KEY'), profile: channel.posting.profile, platforms, times, tiktokPrivacy: channel.posting.tiktokPrivacy };
}

const NO_KEY = 'Add UPLOAD_POST_API_KEY to the .env file (from the API Keys page on upload-post.com).';
const NO_PROFILE = 'This channel has no Upload-Post profile. Add UPLOAD_POST_PROFILE to the .env file: the name of the profile your accounts are connected to.';
const NO_PLATFORM = 'This channel names no platform to post on. Use tiktok, youtube and instagram.';

/** Why posting cannot work yet, or '' when it can. */
export function notReady(s: PostingSettings): string {
  if (!s.apiKey) return NO_KEY;
  if (!s.profile) return NO_PROFILE;
  if (!s.platforms.length) return NO_PLATFORM;
  return '';
}

/**
 * The next posting time no other post has taken, at least ten minutes from now so the upload has time
 * to land. Times are the computer's local time of day. Profiles use their own timezone (publish/slots.ts).
 */
export function nextSlot(times: string[], taken: string[], now = new Date()): Date | null {
  const busy = new Set(taken.map((iso) => Math.round(new Date(iso).getTime() / 60_000)));
  const earliest = now.getTime() + 10 * 60_000;
  const clock = times
    .map((t) => t.split(':').map(Number) as [number, number])
    .filter(([h, m]) => h < 24 && m < 60)
    .sort((a, b) => a[0] * 60 + a[1] - (b[0] * 60 + b[1]));
  if (!clock.length) return null;
  for (let day = 0; day < 60; day++) {
    for (const [h, m] of clock) {
      const at = new Date(now);
      at.setDate(now.getDate() + day);
      at.setHours(h, m, 0, 0);
      if (at.getTime() >= earliest && !busy.has(Math.round(at.getTime() / 60_000))) return at;
    }
  }
  return null;
}

/** The old posts file. Missing is empty; unreadable is an error, never "no posts" (saving over it would erase them). */
async function load(): Promise<Record<string, Post>> {
  let text: string;
  try {
    text = await fsp.readFile(store, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  try {
    return JSON.parse(text) as Record<string, Post>;
  } catch {
    throw new UserError(`The posts file (${store}) cannot be read. Nothing is posted or skipped until it is fixed.`, 500);
  }
}

/** The Shorts the creator skipped, by key: the review queue leaves them out. Read-only. */
export async function skippedKeys(): Promise<Set<string>> {
  return new Set(Object.values(await load()).filter((p) => p.status === 'skipped').map((p) => p.key));
}

async function save(posts: Record<string, Post>) {
  await fsp.mkdir(path.dirname(store), { recursive: true });
  const temp = `${store}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(posts, null, 2));
  await fsp.rename(temp, store);
}

/** One write at a time: two taps arriving together must not lose each other's change. */
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function readEdit(sessionId: string, editId: string) {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_') || !PART.test(editId)) throw new UserError('That is not a Short.');
  const dir = path.join(projectsDir, sessionId);
  try {
    const edit = JSON.parse(await fsp.readFile(path.join(dir, 'edits', `${editId}.json`), 'utf8')) as EditDecision;
    return { edit, dir };
  } catch {
    throw new UserError('That Short is gone.', 404);
  }
}

const STYLE = `Write like a person posting their own clip, not like a brand. Plain words, lowercase is fine, no exclamation marks in a row, no emojis unless one really lands, never "hilarious", "epic", "you won't believe", "wait for it" or "POV".`;
const REPLY = `Reply with JSON only: {"caption":"...","youtube_title":"...","youtube_description":"..."}`;

/**
 * The prompt for a Short's words. `show` is the sentence that says what the show is (publish/pair-words.ts
 * showLine). A game clip is captioned as the game; a clip cut from inside a stream item as the two of them
 * reacting to that item.
 */
export function captionPrompt(show: string, context: CaptionContext = { kind: 'game' }): string {
  if (context.kind === 'item') {
    return `You write the words that go with a short comedy video on TikTok, YouTube Shorts and Instagram Reels.
The show: ${show}
This clip is not a game: it is the two of them reacting to a ${context.itemKind || 'thing'} on their stream, "${context.title}"${context.source ? ` (from ${context.source})` : ''}. The viewer sees them, not the ${context.itemKind || 'thing'} itself.
${STYLE}
The title is what makes someone stop: a provocative question about the ONE thing they argue about in the clip, which a stranger already has an opinion on before they have watched. Take it from what is really argued about. Name the thing. Do not describe the video and do not give the answer away. The caption may name both of them with what one did to the other when the clip turns on that.
- youtube_title: that question, under 60 characters, ending in three question marks. No hashtags.
- caption: the same question or a second angle on it, as one short line (under 100 characters), then 3 to 5 hashtags. Always include #ai and one tag for the topic (never one for a game). Never tag or name the channel, creator or show the ${context.itemKind || 'thing'} came from, or any other channel, creator or show.
- youtube_description: one or two sentences, then the same hashtags plus #shorts.
${REPLY}`;
  }
  return `You write the words that go with a short comedy video on TikTok, YouTube Shorts and Instagram Reels.
The show: ${show}
${STYLE}
The title is what makes someone stop. The shape that works on channels like this one is a provocative question about ONE thing in the clip, the pick or claim that sounds wrong, which the viewer already has an opinion on before they have watched: "Does Lord Farquaad solo???", "Is pickleball the greatest sport of all time???", "Can Thanos actually fly???". Take the question from what is really argued about in the clip. Name the thing. Do not describe the video ("AI refuses to...", "Joel beats...") and do not give the answer away. The caption may name both of them with what one did to the other when the clip turns on that.
- youtube_title: that question, under 60 characters, ending in three question marks. No hashtags.
- caption: the same question or a second angle on it, as one short line (under 100 characters), then 3 to 5 hashtags. Always include #ai and one tag for the game or topic. Never tag another channel, creator or show by name, including any named in the notes below.
- youtube_description: one or two sentences, then the same hashtags plus #shorts.
${REPLY}`;
}

/** What the research says about titles that are working now, if anyone has written it down. */
async function titleNotes(): Promise<string> {
  const notes = await fsp.readFile(path.join(repoRoot, 'research', 'themes.md'), 'utf8').catch(() => '');
  const section = notes.split(/^## Titles\s*$/m)[1]?.split(/^## /m)[0]?.trim() ?? '';
  return section ? `\n\nWhat is working on similar channels this week:\n${section.slice(0, 700)}` : '';
}

/**
 * A Short's words as they were drafted, kept beside its edit (<session>/edits/<edit>.words.json) so they
 * are written once: the review card shows them, the phone's sheet and autopilot are handed them, and no
 * second model call is paid for the same Short.
 */
export interface StoredWords extends Captions {
  v: 1;
  at: string;
  /** Written by a model, or the plain words (no model, the models budget spent, or the model failed). */
  by: 'model' | 'plain';
  /** Why the words are plain, or what was put back to plain and why. */
  why?: string;
  context: CaptionContext;
  /** The edit decision they were drafted for (its title and cuts): words for an older cut are not its words. */
  edit: string;
}

const wordsFile = (sessionDir: string, editId: string) => path.join(sessionDir, 'edits', `${editId}.words.json`);
const editMark = (edit: Pick<EditDecision, 'title' | 'cuts'>) => sha256(JSON.stringify({ title: edit.title, cuts: edit.cuts ?? [] }));

/**
 * The words kept for a Short, or null when there are none for its edit as it is now. A file that cannot
 * be read, or that was written for an earlier cut of the edit, is treated as missing.
 */
export async function storedWords(sessionDir: string, editId: string, edit?: Pick<EditDecision, 'title' | 'cuts'>): Promise<StoredWords | null> {
  if (!PART.test(editId)) return null;
  try {
    const raw = JSON.parse(await fsp.readFile(wordsFile(sessionDir, editId), 'utf8')) as Partial<StoredWords>;
    if (raw?.v !== 1 || (raw.by !== 'model' && raw.by !== 'plain')) return null;
    if (typeof raw.caption !== 'string' || typeof raw.youtubeTitle !== 'string' || typeof raw.youtubeDescription !== 'string' || !raw.caption.trim() || !raw.youtubeTitle.trim()) return null;
    let mark = edit ? editMark(edit) : undefined;
    if (!edit) {
      const now = await fsp.readFile(path.join(sessionDir, 'edits', `${editId}.json`), 'utf8').then((text) => JSON.parse(text) as EditDecision).catch(() => null);
      if (!now) return null;
      mark = editMark(now);
    }
    if (!mark || raw.edit !== mark) return null;
    const context: CaptionContext = raw.context?.kind === 'item' ? raw.context : { kind: 'game' };
    return { v: 1, at: String(raw.at ?? ''), by: raw.by, ...(typeof raw.why === 'string' && raw.why ? { why: raw.why } : {}), caption: raw.caption, youtubeTitle: raw.youtubeTitle, youtubeDescription: raw.youtubeDescription, context, edit: mark };
  } catch {
    return null;
  }
}

async function keepWords(sessionDir: string, editId: string, words: StoredWords): Promise<void> {
  const file = wordsFile(sessionDir, editId);
  const part = `${file}.${Date.now().toString(36)}.part`;
  await fsp.writeFile(part, `${JSON.stringify(words, null, 2)}\n`);
  await fsp.rename(part, file);
}

/** A session's events, or none. */
async function eventsOf(sessionDir: string): Promise<Record<string, unknown>[]> {
  const timeline = await fsp.readFile(path.join(sessionDir, 'timeline.json'), 'utf8').then((text) => JSON.parse(text) as { events?: string }).catch(() => null);
  const text = await fsp.readFile(path.join(sessionDir, timeline?.events ?? path.join('events', 'session.jsonl')), 'utf8').catch(() => '');
  return text.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

/** The deck a session played, by its file name, for checking a line about the last game on it. */
async function deckIdOf(sessionDir: string): Promise<string | undefined> {
  const names = await fsp.readdir(path.join(sessionDir, 'deck')).catch(() => [] as string[]);
  return names.filter((name) => name.endsWith('.json')).sort()[0]?.slice(0, -'.json'.length);
}

export interface DraftOptions {
  /** Draft again even when words are kept for it (a paid call when a model is set up). */
  fresh?: boolean;
  /** The language model, for a test: null for none. Unset: the configured one. */
  llm?: LlmProvider | null;
  /** The record between the two, for a test: null for none. Unset: read from the projects folder. */
  pair?: PairRecord | null;
}

/**
 * Words to post a Short with, written from its title and what is said in it, once: the words kept for
 * it are handed back unless `fresh` is asked for. Plain words kept because no model was set up, or its
 * budget was spent, are drafted again once a model can be asked. A model is told the true record going
 * into the game (YAPPED_PAIR), and anything it writes about a score, a win, a lead or a streak that the
 * record does not hold is put back to the plain words. A clip cut from inside a stream item is captioned
 * as the two of them reacting to it.
 */
export async function draftCaptions(sessionId: string, editId: string, picturesDir?: string, opts: DraftOptions = {}): Promise<Captions> {
  const { edit, dir } = await readEdit(sessionId, editId);
  // The credit lines owed for CC BY / BY-SA deck pictures the Short shows, at the end of its description.
  const credits = await creditsFor(picturesShown(edit), picturesDir).catch(() => [] as string[]);
  const llm = opts.llm === undefined ? getLlm() : opts.llm;
  const kept = opts.fresh ? null : await storedWords(dir, editId, edit);
  if (kept && (kept.by === 'model' || !llm)) return { caption: kept.caption, youtubeTitle: kept.youtubeTitle, youtubeDescription: withCredits(kept.youtubeDescription, credits) };

  const context = captionContext(await eventsOf(dir), edit);
  const tag = context.kind === 'item' ? '#reaction' : '#gaming';
  const plain: Captions = { caption: `${edit.title} #ai ${tag}`, youtubeTitle: edit.title.slice(0, 100), youtubeDescription: withCredits(`${edit.title} #ai #shorts`, credits) };
  const store = async (words: Captions, by: StoredWords['by'], why?: string) => {
    const record: StoredWords = { v: 1, at: new Date().toISOString(), by, ...(why ? { why } : {}), ...words, context, edit: editMark(edit) };
    await keepWords(dir, editId, record).catch((err: unknown) => console.warn(`[posting] the words for ${sessionId}/${editId} could not be kept: ${err instanceof Error ? err.message : String(err)}`));
    return words;
  };
  if (!llm) return store(plain, 'plain', 'No language model is set up, so these are the plain words: the title and two tags.');

  // Who the two are and the record between them, going into this game.
  const info = await sessionInfo(dir).catch(() => ({ channel: 'main' }) as Awaited<ReturnType<typeof sessionInfo>>);
  const channel = await findChannel(info.channel ?? 'main').catch(() => null);
  const persona = info.persona ?? channel?.persona ?? 'gremlin';
  const record = opts.pair !== undefined ? opts.pair : pairOn() && !info.test ? await pairFacts(persona).catch(() => null) : null;
  const names = record?.names ?? (await pairNames(persona).catch(() => ({ creator: nameOf(info.creator ?? channel?.creator), cohost: persona.charAt(0).toUpperCase() + persona.slice(1) })));
  const facts = factsForSession(record, sessionId, { ...(info.test ? { test: true } : {}) });
  const block = facts ? pairBlock(facts, { for: 'caption', names }) : '';
  const show = await showLineFor(persona, names);

  const script = verdictFor(edit, true).script.join('\n');
  let reply: string;
  try {
    reply = (
      await llm.complete(env('YAPPED_CAPTION_MODEL') ?? 'anthropic/claude-sonnet-5.5', [
        { role: 'system', content: captionPrompt(show, context) + (await titleNotes()) },
        { role: 'user', content: `Working title: ${edit.title}\n\nWhat is said:\n${script}${block ? `\n\nTrue facts you may use, or leave out (never say anything else about who has won what):\n${block}` : ''}` },
      ])
    ).text;
  } catch (err) {
    // (The models budget spent, or the service down: the plain words, with the reason, and a model is asked again next time.)
    return store(plain, 'plain', `The model could not write them, so these are the plain words: ${err instanceof Error ? err.message : String(err)}`);
  }
  let got: { caption?: string; youtube_title?: string; youtube_description?: string };
  try {
    got = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof got;
  } catch {
    return store(plain, 'plain', 'The model did not answer in the shape asked for, so these are the plain words.');
  }
  const written: Captions = {
    caption: got.caption?.trim() || plain.caption,
    youtubeTitle: (got.youtube_title?.trim() || plain.youtubeTitle).replace(/[<>]/g, '').slice(0, 100),
    youtubeDescription: withCredits(got.youtube_description?.trim() || plain.youtubeDescription, credits),
  };
  // Nothing about the two of them that the record does not hold: each field that says so is put back to plain.
  const against = facts ?? { rows: [], score: { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null }, receipts: [], stake: null, canon: [], names };
  const deckId = await deckIdOf(dir);
  const replaced: string[] = [];
  for (const [field, said] of [['caption', 'the caption'], ['youtubeTitle', 'the title'], ['youtubeDescription', 'the description']] as const) {
    const claims = checkPairClaims(written[field], against, names, deckId ? { deckId } : {});
    if (!claims.length) continue;
    written[field] = plain[field];
    replaced.push(`${said} said "${claims[0]!.text}" (${claims[0]!.why})`);
  }
  return store(written, 'model', replaced.length ? `Put back to the plain words because ${replaced.join('; ')}` : undefined);
}

type Fetch = typeof fetch;

/** The ids one request goes out with, chosen and written down by the outbox before the request is made. */
export interface UploadIds {
  idempotencyKey: string;
  /** Our request id: Upload-Post files the job's status and numbers under it. Null only on a migrated record. */
  clientRequestId: string | null;
  externalId: string;
}

/**
 * Hand one Short to Upload-Post, for exactly one destination, under ids the outbox has already written
 * down. One platform per request: each is sent, retried and reconciled on its own, so one platform's
 * trouble never sends another again. Returns what the reply proves, and nothing more.
 */
export async function upload(
  post: Pick<Post, 'captions' | 'at' | 'test'> & { platforms: string[] },
  file: string,
  s: PostingSettings,
  ids: UploadIds,
  doFetch: Fetch = fetch,
  thumbnail?: string,
  signal?: AbortSignal,
): Promise<UploadOutcome> {
  const platform = post.platforms[0];
  if (post.platforms.length !== 1 || !platform || !isPlatform(platform)) throw new Error('One destination per request.');
  const c = post.captions!;
  const form = new FormData();
  form.append('user', s.profile!);
  form.append('platform[]', platform);
  form.append('video', await fs.openAsBlob(file, { type: 'video/mp4' }), 'short.mp4');
  // title is the TikTok and Instagram caption; YouTube gets its own.
  form.append('title', c.caption);
  form.append('youtube_title', c.youtubeTitle);
  form.append('youtube_description', c.youtubeDescription);
  form.append('privacyStatus', post.test ? 'private' : 'public');
  // A Facebook Page gets it as a Reel, with the same words as TikTok and Instagram.
  form.append('facebook_media_type', 'REELS');
  form.append('facebook_title', c.youtubeTitle);
  form.append('facebook_description', c.caption);
  form.append('selfDeclaredMadeForKids', 'false');
  if (thumbnail && fs.existsSync(thumbnail)) form.append('thumbnail', await fs.openAsBlob(thumbnail, { type: 'image/jpeg' }), 'thumbnail.jpg');
  if (post.test) form.append('privacy_level', 'SELF_ONLY');
  else if (s.tiktokPrivacy) form.append('privacy_level', s.tiktokPrivacy);
  // Our own ids, written down before this request, so its results and numbers can be found whatever becomes of the answer.
  if (ids.clientRequestId) form.append('request_id', ids.clientRequestId);
  form.append('external_id', ids.externalId);
  if (post.at) form.append('scheduled_date', new Date(post.at).toISOString());
  else form.append('async_upload', 'true');

  const res = await doFetch(`${API}/upload`, {
    method: 'POST',
    // The same key again within a day replays the first job instead of posting it twice.
    headers: { Authorization: `Apikey ${s.apiKey}`, 'Idempotency-Key': ids.idempotencyKey },
    body: form,
    ...(signal ? { signal } : {}),
  });
  return readUploadReply(res.status, res.headers, await res.json().catch(() => ({})), platform, !!post.at);
}

/**
 * What Upload-Post says about each platform, added to what is already known. Platforms it is still
 * working on are left alone, and a link already found is kept when a later reply leaves it out.
 */
function readResults(list: PlatformReply[], known: Partial<Record<Platform, PlatformResult>> = {}) {
  const results = { ...known };
  for (const r of list) {
    if (!r.platform || !(PLATFORMS as string[]).includes(r.platform)) continue;
    if (!r.success && ['queued', 'processing', 'retryable', 'pending'].includes(r.status ?? '')) continue;
    const platform = r.platform as Platform;
    const url = linkOf(r) ?? (r.success ? results[platform]?.url : undefined);
    results[platform] = { ok: !!r.success, ...(url ? { url } : {}), ...(r.success ? {} : { error: r.error ?? r.error_message ?? r.message ?? 'failed' }) };
  }
  return results;
}

/** Ask Upload-Post how a post went, in the old one-record-per-Short shape. The outbox asks per destination (publish/dispatch.ts). */
export async function check(post: Post, s: PostingSettings, doFetch: Fetch = fetch): Promise<Partial<Post>> {
  const query = post.jobId ? `job_id=${encodeURIComponent(post.jobId)}` : post.requestId ? `request_id=${encodeURIComponent(post.requestId)}` : '';
  if (!query) return {};
  const res = await doFetch(`${API}/uploadposts/status?${query}`, { headers: { Authorization: `Apikey ${s.apiKey}` } });
  const body = (await res.json().catch(() => ({}))) as { status?: string; request_id?: string; results?: PlatformReply[] };
  const checkedAt = new Date().toISOString();
  if (!res.ok) return { checkedAt };
  // Upload-Post's own id for the upload is the one its numbers are filed under.
  const ids = body.request_id ? { requestId: body.request_id } : {};
  const results = readResults(body.results ?? [], post.results);
  if (body.status === 'completed') {
    // A finished job with a platform still working, or not mentioned, has not posted there: that is not "posted".
    if (post.platforms.some((p) => !results[p])) return { checkedAt, ...ids, results };
    return { checkedAt, ...ids, results, postedAt: checkedAt, status: Object.values(results).some((r) => !r?.ok) ? 'failed' : 'posted' };
  }
  if (body.status === 'failed') return { checkedAt, ...ids, results, status: 'failed', error: 'Upload-Post could not post it.' };
  return { checkedAt, ...ids, results };
}

const HOUR = 3_600_000;
/** How long to wait between looks at a post's numbers: often while it is new, then daily, then never. */
export function metricsDue(post: Pick<Post, 'status' | 'postedAt' | 'updatedAt' | 'metricsAt'>, now = Date.now()): boolean {
  if (post.status !== 'posted') return false;
  const age = now - new Date(post.postedAt ?? post.updatedAt).getTime();
  if (age > 30 * 24 * HOUR) return false;
  const every = age < 3 * 24 * HOUR ? 3 * HOUR : 24 * HOUR;
  return !post.metricsAt || now - new Date(post.metricsAt).getTime() > every;
}

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Fetch a posted Short's links and numbers, in the old one-record shape. The outbox keeps numbers as snapshots (publish/metrics.ts). */
export async function measure(post: Post, s: PostingSettings, doFetch: Fetch = fetch): Promise<Partial<Post>> {
  const headers = { Authorization: `Apikey ${s.apiKey}` };
  const out: Partial<Post> = { metricsAt: new Date().toISOString() };
  let requestId = post.requestId;
  const results = { ...post.results };
  // The history is filed under the id we gave the upload, and has what the status call may leave out.
  if (!requestId || post.platforms.some((p) => !results[p]?.url)) {
    const res = await doFetch(`${API}/uploadposts/history?external_id=${encodeURIComponent(post.key)}&limit=20`, { headers });
    const body = (await res.json().catch(() => ({}))) as { history?: (PlatformReply & { request_id?: string })[] };
    for (const row of body.history ?? []) requestId ??= row.request_id;
    Object.assign(results, readResults(body.history ?? [], results));
    out.results = results;
    if (requestId) out.requestId = requestId;
  }
  if (!requestId) return out;
  const res = await doFetch(`${API}/uploadposts/post-analytics/${encodeURIComponent(requestId)}`, { headers });
  if (!res.ok) return out;
  const body = (await res.json().catch(() => ({}))) as { platforms?: Record<string, { post_url?: string; post_metrics?: Record<string, unknown> }> };
  const metrics: Partial<Record<Platform, Metrics>> = { ...post.metrics };
  for (const [name, got] of Object.entries(body.platforms ?? {})) {
    if (!(PLATFORMS as string[]).includes(name) || !got.post_metrics) continue;
    const m = got.post_metrics;
    const next: Metrics = { views: count(m.views), likes: count(m.likes), comments: count(m.comments), shares: count(m.shares) };
    for (const key of Object.keys(next) as (keyof Metrics)[]) if (next[key] === undefined) delete next[key];
    if (Object.keys(next).length) metrics[name as Platform] = next;
    if (got.post_url && /^https?:/.test(got.post_url) && !results[name as Platform]?.url) {
      results[name as Platform] = { ok: true, url: got.post_url };
      out.results = results;
    }
  }
  out.metrics = metrics;
  return out;
}

/**
 * Each platform's own view count for a post, where one is known. They are kept apart, never added: each
 * platform counts a view by its own rule. Undefined when no platform has a number: a post nobody could
 * count is not a post with no views.
 */
export const viewsByPlatform = (post: Pick<Post, 'metrics'>): Partial<Record<Platform, number>> | undefined => {
  const out: Partial<Record<Platform, number>> = {};
  for (const [platform, m] of Object.entries(post.metrics ?? {})) if (typeof m?.views === 'number') out[platform as Platform] = m.views;
  return Object.keys(out).length ? out : undefined;
};

// ---------- The outbox, seen from here ----------

function depsFor(pub: Publishing, doFetch: Fetch): DispatchDeps {
  return { doFetch, apiKey: env('UPLOAD_POST_API_KEY'), profiles: pub.profiles, upload, fileOf: (rel) => path.join(projectsDir, ...rel.split('/')) };
}

const relative = (file: string) => path.relative(projectsDir, file).split(path.sep).join('/');

/** Which show a session was recorded for, read strictly: no session file is an old session; a broken one names no show. */
async function sessionOf(dir: string): Promise<{ channel?: string; legacy: boolean }> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(dir, 'session.json'), 'utf8');
  } catch (err) {
    return { legacy: (err as NodeJS.ErrnoException).code === 'ENOENT' };
  }
  try {
    const info = JSON.parse(text) as { channel?: unknown };
    return typeof info.channel === 'string' && info.channel ? { channel: info.channel, legacy: false } : { legacy: false };
  } catch {
    return { legacy: false };
  }
}

/** States in which a post still has its time: waiting here, being sent, or held by Upload-Post. */
const HOLDS_A_TIME: OutboxState[] = ['ready', 'submitting', 'processing', 'remotely-scheduled', 'cancel-requested'];

/** The times already taken on a profile, by every other Short waiting with one. */
function takenSlots(items: OutboxItem[], profileId: string, except?: string): string[] {
  return items
    .filter((i) => i.plan.profileId === profileId && i.plan.key !== except && i.plan.scheduledAt && (HOLDS_A_TIME.includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId)))
    .map((i) => i.plan.scheduledAt!);
}

const metadataRevision = (m: PublicationMetadata, visibility: string, test: boolean) => `md-${sha256(JSON.stringify({ ...m, visibility, test })).slice(0, 16)}`;
const planId = (base: string, repeat: number) => `pi-${sha256(`${base}|${repeat}`).slice(0, 24)}`;

/** Whether a failed or held item can be sent again as it is: same account, same time still ahead, and nothing accepted under its ids. */
function retryableInPlace(item: OutboxItem, destination: Destination, wantsTime: boolean, now: number): boolean {
  if (item.plan.origin !== 'new' || !item.binding) return false;
  const failedForSure = item.state === 'failed' && item.failure?.definite;
  const heldBeforeSending = item.state === 'blocked' && ['auth', 'refused', 'unconfigured', 'disconnected'].includes(item.hold?.reason ?? '');
  if (!failedForSure && !heldBeforeSending) return false;
  const b = item.binding;
  if (b.uploadPostProfile !== destination.uploadPostProfile || (b.accountId && destination.accountId && b.accountId !== destination.accountId)) return false;
  if (destination.replaced && Date.parse(destination.replaced.at) > Date.parse(b.boundAt)) return false;
  if (wantsTime !== !!item.plan.scheduledAt) return false;
  return !item.plan.scheduledAt || Date.parse(item.plan.scheduledAt) > now + 10 * 60_000;
}

async function retryIn(tx: OutboxTx, item: OutboxItem) {
  if (item.state === 'failed') {
    // The provider said no to the last submission, so its key would only replay that no: this one gets its own.
    item.submission = mintSubmission(item.plan, (item.submission?.n ?? 0) + 1, tx.at);
    delete item.failure;
  } else {
    if (item.hold?.reason === 'auth') {
      // The creator asked again after a refused key: one request will tell whether it is fixed.
      const control = await tx.control();
      delete control.authBlocked;
      await tx.putControl(control);
    }
    delete item.hold;
  }
  delete item.nextAttemptAt;
  move(item, 'ready', 'Approved again.', tx.at);
}

async function postFor(pub: Publishing, key: string): Promise<Post | undefined> {
  const items = (await pub.outbox.list()).items.filter((i) => i.plan.key === key);
  const snapshots = new Map(await Promise.all(items.filter((i) => i.state === 'published').map(async (i) => [i.plan.id, await readSnapshots(pub.store, i.plan.id)] as const)));
  return projectPosts(items, await load(), snapshots, Date.now()).find((p) => p.key === key);
}

interface Approval {
  key: string;
  title: string;
  sessionId: string;
  editId: string;
  dir: string;
  file: string;
  layout: string;
  kind: ContentKind;
  thumbnail?: string;
  captions: Captions;
  platforms?: string[];
  profileId?: string;
  now?: boolean;
  test?: boolean;
  auto?: boolean;
  /** A long video: it uses the profile's long-form times. */
  long?: boolean;
  /** The only platforms this kind of video goes to. */
  only?: PublishPlatform[];
  /** Which part of the review it belongs to, for its editorial record. */
  section: ReviewSection;
  /** The segment it was cut from, for a segment video. */
  segmentId?: string;
}

const NOUN: Record<ContentKind, string> = { moment: 'Short', 'whole-game': 'Short', card: 'Short', episode: 'episode', segment: 'segment video' };

/** The exact render, as an editorial approval names it. */
async function renderedOf(file: string): Promise<Rendered> {
  const s = await fsp.stat(file);
  return { path: relative(file), bytes: s.size, mtime: s.mtime.toISOString() };
}

/**
 * The creator's own one-tap Post (the Shorts tab, on the computer or the phone, and its episode button) is
 * both steps at once: once it has authorized at least one destination, it is recorded as the editorial
 * approval of that render too, unless one is already there. A rule's post never is.
 */
async function noteCreatorsCut(pub: Publishing, a: Approval) {
  if (a.auto || a.test) return;
  const revision = await renderedOf(a.file);
  if (editorialState(await readEditorial(pub.store, a.key), revision).state === 'approved') return;
  await setEditorial(pub.store, { key: a.key, sessionId: a.sessionId, editId: a.editId, section: a.section, revision, approved: true, via: 'post' });
}

/**
 * A profile's autopilot rule as it stands, with a revision that changes whenever anything it decides
 * changes, so a post can say exactly which version of the rule covered it.
 */
export function autopilotRule(profile: CreatorProfile): { id: string; revision: string } {
  const { on, perDay, kinds } = profile.policy.autopilot;
  return { id: 'autopilot', revision: `rule-${sha256(JSON.stringify({ profile: profile.id, on, perDay, kinds: [...kinds].sort() })).slice(0, 12)}` };
}

/**
 * Write an approval into the outbox, one item per destination, each with the exact file, words, account
 * and ids it will be sent with; then send each. A platform already posted or on its way is left alone, so
 * "Try again" after a mixed result sends only the platforms that failed.
 */
async function approveItems(a: Approval, doFetch: Fetch, opts: { noteCut?: boolean } = {}): Promise<{ post: Post; firstTime: boolean }> {
  const pub = await publishing();
  const session = await sessionOf(a.dir);
  const channel = await findChannel(session.channel ?? (session.legacy ? 'main' : undefined));
  const resolved = await resolveProfile(pub.profiles, { ...(a.profileId !== undefined ? { profileId: a.profileId } : {}), ...(session.channel ? { channel: session.channel } : {}), legacySession: session.legacy });
  const decided = !!(await load())[a.key];
  const asset = await recordAsset(pub.store, { file: a.file, projectsDir, sessionId: a.sessionId, editId: a.editId, layout: a.layout, kind: a.kind, ...(a.segmentId ? { segmentId: a.segmentId } : {}) });
  const noun = NOUN[a.kind];
  const test = !!a.test;
  const metadata: PublicationMetadata = {
    title: a.captions.youtubeTitle.trim().slice(0, 100),
    caption: a.captions.caption.trim(),
    description: (a.captions.youtubeDescription ?? '').trim(),
    ...(!test && channel?.posting.tiktokPrivacy ? { extras: { tiktokPrivacy: channel.posting.tiktokPrivacy } } : {}),
  };
  const planFor = (fields: { id: string; repeat: number; profileId: string; platform: PublishPlatform; destinationId?: string; visibility: PublicationPlan['visibility']; timezone: string; at?: { at: Date; local: string } | null; ruleRevision?: string }, approvedAt: string): PublicationPlan => {
    const rev = metadataRevision(metadata, fields.visibility, test);
    return {
      v: 1,
      id: fields.id,
      key: a.key,
      title: a.title,
      ...(session.channel ? { channel: session.channel } : session.legacy ? { channel: 'main' } : {}),
      profileId: fields.profileId,
      platform: fields.platform,
      ...(fields.destinationId ? { destinationId: fields.destinationId } : {}),
      asset: { id: asset.id, sha256: asset.sha256, bytes: asset.bytes, path: relative(a.file), kind: a.kind, ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}) },
      metadata,
      metadataRevision: rev,
      visibility: fields.visibility,
      ...(fields.at ? { scheduledAt: fields.at.at.toISOString(), localTime: fields.at.local } : {}),
      timezone: fields.timezone,
      approval: { by: a.auto ? 'rule' : 'creator', ...(a.auto ? { ruleId: 'autopilot', ...(fields.ruleRevision ? { ruleRevision: fields.ruleRevision } : {}) } : {}), at: approvedAt, assetSha256: asset.sha256, metadataRevision: rev },
      repeat: fields.repeat,
      ...(test ? { test: true } : {}),
      ...(a.auto ? { auto: true } : {}),
      origin: 'new',
      createdAt: approvedAt,
    };
  };

  /** Keep the approval, visibly held, without routing it anywhere: least of all to main. */
  const holdAll = async (held: { reason: HoldReason; detail: string; action: string; profileId: string; timezone: string; platforms: string[]; ruleRevision?: string }) => {
    const asked = (a.platforms?.length ? a.platforms : held.platforms).filter(isPlatform).filter((p) => !a.only || a.only.includes(p));
    if (!asked.length) throw new UserError(held.detail);
    const visibility = test ? 'private' : 'public';
    const firstTime = await pub.outbox.atomically(async (tx) => {
      const mine = (await tx.list()).filter((i) => i.plan.key === a.key);
      for (const platform of asked) {
        const id = planId(`held|${held.reason}|${held.profileId}|${platform}|${asset.sha256}|${metadataRevision(metadata, visibility, test)}`, 0);
        await pub.outbox.createIn(tx, planFor({ id, repeat: 0, profileId: held.profileId, platform, visibility, timezone: held.timezone, ...(held.ruleRevision ? { ruleRevision: held.ruleRevision } : {}) }, tx.at), {
          state: 'blocked',
          hold: { reason: held.reason, detail: held.detail, action: held.action, since: tx.at },
          why: held.detail,
        });
      }
      return !mine.length;
    });
    return { post: (await postFor(pub, a.key))!, firstTime: firstTime && !decided };
  };

  if ('held' in resolved)
    return holdAll({ reason: 'unknown-profile', ...resolved.held, profileId: a.profileId ?? session.channel ?? 'none', timezone: 'UTC', platforms: channel?.posting.platforms ?? [] });

  const profile = resolved.profile;
  // A rule posts only what its policy covers, under the exact version of the policy that covered it.
  const rule = a.auto ? autopilotRule(profile) : undefined;
  if (a.auto) {
    const why = !profile.policy.autopilot.on
      ? `Autopilot is off for "${profile.name}", so it posts nothing by itself.`
      : !profile.policy.autopilot.kinds.includes(a.kind)
        ? `"${profile.name}"'s autopilot does not cover ${a.kind === 'whole-game' ? 'whole-game cuts' : `${a.kind}s`}.`
        : '';
    if (why) return holdAll({ reason: 'policy', detail: why, action: 'Look at it and post it by hand, or change the profile\'s autopilot rule.', profileId: profile.id, timezone: profile.timezone, platforms: channel?.posting.platforms ?? [], ruleRevision: rule!.revision });
    // A cut whose camera was off is never sent by a rule, whatever the rule covers: the whole session's
    // (the episode said so), or this cut's own stretch of the camera, looked at now if it was not before.
    // An episode or a segment video: the session's, or a stretch of its own its edit found (episode.json, segment.edit.json).
    const cam = a.kind === 'moment' || a.kind === 'whole-game' || a.kind === 'card' ? await cutCameraOff(a.dir, a.editId, pub.store, { look: true }) : { reason: (await cameraOffReason(a.dir)) ?? (await longCameraOff(a.dir, a.editId)) };
    const detail = cam.reason ? cameraOffNote(cam.reason) : 'unreadable' in cam && cam.unreadable ? 'The camera of this cut could not be looked at, so a rule does not send it: it might show the "camera off" card.' : '';
    if (detail) return holdAll({ reason: 'policy', detail, action: 'Watch it, and post it by hand if it is right.', profileId: profile.id, timezone: profile.timezone, platforms: channel?.posting.platforms ?? [], ruleRevision: rule!.revision });
  }
  if (!env('UPLOAD_POST_API_KEY')) throw new UserError(NO_KEY);
  const destinations = (await pub.profiles.destinations(profile.id)).filter((d) => d.health.state !== 'unconfigured' && d.uploadPostProfile);
  if (!destinations.length)
    return holdAll({
      reason: 'no-destination',
      detail: `"${profile.name}" has no account to post to yet.`,
      action: NO_PROFILE,
      profileId: profile.id,
      timezone: profile.timezone,
      platforms: [...new Set((await pub.profiles.destinations(profile.id)).map((d) => d.platform as string).concat(channel?.posting.platforms ?? []))],
    });
  const asked = a.platforms?.length ? a.platforms : destinations.map((d) => d.platform as string);
  const targets = destinations.filter(
    (d) => asked.includes(d.platform) && (!a.only || a.only.includes(d.platform)) && (!test || d.capabilities?.canBePrivate) && (!d.capabilities || d.capabilities.kinds.includes(a.kind)),
  );
  if (!targets.length)
    throw new UserError(
      test ? 'A private test needs TikTok or YouTube.' : a.kind === 'episode' || a.kind === 'segment' ? `A ${noun} goes to YouTube, and this profile does not post there.` : 'Pick at least one place to post it.',
    );
  const visibility = test ? 'private' : profile.policy.visibility;
  const rev = metadataRevision(metadata, visibility, test);
  const times = a.long ? profile.policy.longTimes : profile.policy.shortTimes;
  const wantsTime = !a.now && !test;

  const names = new Map((await pub.profiles.list()).map((p) => [p.id, p.name]));
  const { send, firstTime, notes } = await pub.outbox.atomically(async (tx) => {
    const all = await tx.list();
    const mine = all.filter((i) => i.plan.key === a.key);
    // One video goes out at one time on a profile: a platform added to one already waiting there joins it then.
    // Another profile has its own times, so its waiting items are not joined.
    const waiting = mine.find((i) => i.plan.profileId === profile.id && i.plan.scheduledAt && HOLDS_A_TIME.includes(i.state) && Date.parse(i.plan.scheduledAt) > tx.now + 10 * 60_000);
    const slot = !wantsTime
      ? null
      : waiting
        ? { at: new Date(waiting.plan.scheduledAt!), local: waiting.plan.localTime ?? localLabel(Date.parse(waiting.plan.scheduledAt!), profile.timezone) }
        : nextSlotIn(times, takenSlots(all, profile.id, a.key), profile.timezone, tx.now);
    const send: string[] = [];
    const notes: DestinationNote[] = [];
    const note = (d: Destination, outcome: DestinationNote['outcome'], detail: string, itemId?: string) => notes.push({ destinationId: d.id, profileId: d.profileId, platform: d.platform, outcome, detail, ...(itemId ? { itemId } : {}) });
    for (const d of targets) {
      // Everything for this video that reaches the same account, through this destination or another
      // profile's: a second account on the same platform is not here, the same account twice is.
      const account = targetOfDestination(d);
      const here = mine.filter((i) => sameAccount(targetOfItem(i), account));
      const through = (i: OutboxItem) => destinationKey(targetOfItem(i));
      const where = (i: OutboxItem) => profileName(targetOfItem(i), names);
      const on = platformName(d.platform);
      // A private test that went out does not stop the real post.
      const posted = here.find((i) => i.state === 'published' && (!i.plan.test || test));
      if (posted) {
        if (through(posted) === d.id) note(d, 'already-posted', `Already posted on ${on}.`, posted.plan.id);
        else note(d, 'same-account', `Already posted to this ${on} account through ${where(posted)}, so it is not sent twice.`, posted.plan.id);
        continue;
      }
      const going = here.find((i) => !['published', 'failed', 'blocked', 'cancelled'].includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId));
      if (going) {
        if (through(going) === d.id) note(d, 'on-its-way', `Already on its way to ${on}.`, going.plan.id);
        else note(d, 'same-account', `Already on its way to this ${on} account through ${where(going)}, so it is not sent twice.`, going.plan.id);
        continue;
      }
      const same = here.filter((i) => i.plan.destinationId === d.id && i.plan.asset.sha256 === asset.sha256 && i.plan.metadataRevision === rev);
      const again = same.find((i) => retryableInPlace(i, d, wantsTime, tx.now));
      if (again) {
        await retryIn(tx, again);
        await tx.put(again);
        send.push(again.plan.id);
        note(d, 'sent', 'Approved again.', again.plan.id);
        continue;
      }
      // What failed or was held before for this account is replaced by this approval, and kept as taken
      // back; so is a hold that never reached any account (no profile, no destination) on this platform.
      // Another profile's hold (its autopilot rule, its camera-off hold, its missing account) is its own, and stays.
      const unbound = (i: OutboxItem) => !i.binding && i.plan.platform === d.platform && (i.plan.profileId === profile.id || i.hold?.reason === 'unknown-profile');
      for (const old of mine.filter((i) => (i.state === 'failed' || (i.state === 'blocked' && !i.hold?.remoteJobId)) && (here.includes(i) || unbound(i)))) {
        move(old, 'cancelled', through(old) === d.id || unbound(old) ? 'Replaced by a newer approval.' : `Replaced by a newer approval through ${profileName(targetOfDestination(d), names)}, which reaches the same account.`, tx.at);
        await tx.put(old);
      }
      const plan = planFor({ id: planId(`${d.id}|${asset.sha256}|${rev}`, same.length), repeat: same.length, profileId: profile.id, platform: d.platform, destinationId: d.id, visibility, timezone: profile.timezone, at: slot, ...(rule ? { ruleRevision: rule.revision } : {}) }, tx.at);
      const binding: AccountBinding = {
        profileId: profile.id,
        platform: d.platform,
        destinationId: d.id,
        ...(d.uploadPostProfile ? { uploadPostProfile: d.uploadPostProfile } : {}),
        ...(d.accountId ? { accountId: d.accountId } : {}),
        ...(d.handle ? { handle: d.handle } : {}),
        origin: 'request',
        boundAt: tx.at,
      };
      const { item } = await pub.outbox.createIn(tx, plan, { state: 'ready', binding, why: a.auto ? 'Approved by autopilot.' : test ? 'Approved as a private test.' : 'Approved by the creator.' });
      send.push(item.plan.id);
      mine.push(item);
      note(d, 'sent', a.auto ? 'Approved by autopilot.' : 'Approved.', item.plan.id);
    }
    if (!send.length) {
      const twice = notes.filter((n) => n.outcome === 'same-account');
      if (twice.length === notes.length) throw new UserError(`That ${noun} ${twice.map((n) => n.detail.replace(/^Already /, 'is already ').replace(/, so it is not sent twice\.$/, '')).join('; ')}: it is not sent to one account twice.`);
      const out = notes.some((n) => n.outcome === 'already-posted');
      const busy = notes.some((n) => n.outcome === 'on-its-way');
      throw new UserError(out && !busy ? `That ${noun} is already posted.` : `That ${noun} is already on its way.`);
    }
    return { send, firstTime: !all.some((i) => i.plan.key === a.key), notes };
  });

  // The one-tap Post is recorded as editorial approval only once it authorized something: a tap that
  // failed, or found everything already out, approves nothing.
  if (opts.noteCut) await noteCreatorsCut(pub, a);
  const deps = depsFor(pub, doFetch);
  for (const id of send) await dispatchOne(pub.outbox, id, deps).catch((err) => console.error(`[publish] ${id} could not be sent:`, err instanceof Error ? err.message : err));
  return { post: { ...(await postFor(pub, a.key))!, notes }, firstTime: firstTime && !decided };
}

/** What kind of Short an edit is, and which review section it belongs to, from its session's production record. */
async function kindOf(dir: string, editId: string): Promise<{ kind: ContentKind; section: ReviewSection }> {
  const production = JSON.parse(await fsp.readFile(path.join(dir, 'produce.json'), 'utf8').catch(() => '{}')) as { shorts?: { id: string; whole?: boolean }[] };
  const listed = new Set((production.shorts ?? []).map((s) => s.id));
  return { kind: production.shorts?.find((s) => s.id === editId)?.whole ? 'whole-game' : 'moment', section: sectionFor(editId, (id) => listed.has(id)) };
}

/** Read the numbers of a few published posts that are due a look. */
async function measureSome(pub: Publishing, deps: DispatchDeps, limit = 6) {
  const now = Date.now();
  const { items } = await pub.outbox.list();
  let asked = 0;
  for (const item of items) {
    if (asked >= limit) break;
    if (item.state !== 'published') continue;
    const last = (await readSnapshots(pub.store, item.plan.id)).map((s) => s.observedAt).sort().pop();
    if (!measureDue(item, last, now)) continue;
    asked += 1;
    await measureItem(pub.store, item, deps.apiKey!, deps.doFetch, now).catch(() => undefined);
  }
}

/**
 * Look after the outbox's open work: send what is ready, ask Upload-Post about what it holds, and read the
 * numbers of a few published posts. Nothing happens without an Upload-Post key. listPosts and the publish
 * keeper (publish/keeper.ts) both run this.
 */
export async function lookAfterOutbox(doFetch: Fetch = fetch, pub?: Publishing): Promise<void> {
  const p = pub ?? (await publishing());
  const deps = depsFor(p, doFetch);
  if (!deps.apiKey) return;
  await tick(p.outbox, deps).catch((err) => console.error('[publish] looking after the outbox failed:', err instanceof Error ? err.message : err));
  await measureSome(p, deps).catch(() => undefined);
}

/** Outbox states with something still to do: to send, or to hear back about. Settled, draft and failed ones wait for nobody. */
const OPEN_STATES: OutboxState[] = ['ready', 'submitting', 'processing', 'remotely-scheduled', 'outcome-unknown', 'cancel-requested'];

/**
 * Whether the outbox holds a post that is not final: one to send, or one Upload-Post holds and could still
 * publish (a held item whose job the provider still has counts too, as the outbox's look-after checks it).
 * A draft, a failed item and a held item with no job there wait for a person, so they are not open work.
 */
export async function openWork(pub?: Publishing): Promise<boolean> {
  const { items } = await (pub ?? (await publishing())).outbox.list();
  return items.some((i) => OPEN_STATES.includes(i.state) || (i.state === 'blocked' && !!i.hold?.remoteJobId));
}

/** Every post this computer has made or skipped, after looking after the outbox's open work. */
export async function listPosts(doFetch: Fetch = fetch) {
  const channels = await listChannels();
  const pub = await publishing();
  const deps = depsFor(pub, doFetch);
  await lookAfterOutbox(doFetch, pub);
  const [{ items }, decisions] = await Promise.all([pub.outbox.list(), load()]);
  const snapshots = new Map(await Promise.all(items.filter((i) => i.state === 'published').map(async (i) => [i.plan.id, await readSnapshots(pub.store, i.plan.id)] as const)));
  const posts = projectPosts(items, decisions, snapshots, Date.now());
  const views = await Promise.all(
    channels.map(async (channel) => {
      const resolved = await resolveProfile(pub.profiles, { channel: channel.id });
      if ('held' in resolved) return { id: channel.id, name: channel.name, problem: deps.apiKey ? (channel.posting.profile ? resolved.held.detail : NO_PROFILE) : NO_KEY, platforms: [] as Platform[], nextSlot: null, standing: 'unconfigured' as const };
      const profile = resolved.profile;
      const all = await pub.profiles.destinations(profile.id);
      const standing = profileStanding(all);
      const destinations = all.filter((d) => d.health.state !== 'unconfigured' && d.uploadPostProfile);
      const platforms = destinations.map((d) => d.platform).filter((p): p is Platform => (PLATFORMS as string[]).includes(p));
      const problem = !deps.apiKey ? NO_KEY : !destinations.length ? (channel.posting.profile ? NO_PLATFORM : NO_PROFILE) : '';
      const slot = nextSlotIn(profile.policy.shortTimes, takenSlots(items, profile.id), profile.timezone);
      return { id: channel.id, name: channel.name, profile: profile.id, timezone: profile.timezone, problem, platforms, nextSlot: slot?.at.toISOString() ?? null, standing };
    }),
  );
  return {
    // The first channel's, for a studio that shows one channel.
    problem: views[0]!.problem,
    platforms: views[0]!.platforms,
    nextSlot: views[0]!.nextSlot,
    channels: views,
    posts,
    outbox: await pub.outbox.summary(),
  };
}

export interface PostRequest {
  sessionId: string;
  editId: string;
  captions: Captions;
  platforms?: Platform[];
  /** The publishing profile to post to. Left out, the session's show decides; a profile that does not exist holds the post. */
  profileId?: string;
  /** Post straight away instead of at the next free time. */
  now?: boolean;
  /** A private test: straight away, only where a post can be kept to the creator's own eyes. */
  test?: boolean;
  /** Autopilot is posting it. It is the picker's choice, so it is not recorded as the creator's taste. */
  auto?: boolean;
}

/** The creator approved a Short: send it to be posted, and remember that they wanted it. */
export async function approve(req: PostRequest, doFetch: Fetch = fetch): Promise<Post> {
  const { edit, dir } = await readEdit(req.sessionId, req.editId);
  const render = await renderOf(dir, req.editId);
  if (!render) throw new UserError('That Short has not been rendered yet.');
  const c = req.captions;
  if (!c?.caption?.trim() || !c.youtubeTitle?.trim()) throw new UserError('A Short needs a caption and a YouTube title.');
  const { kind, section } = await kindOf(dir, req.editId);
  const approval: Approval = {
      key: `${req.sessionId}/${req.editId}`,
      title: edit.title,
      sessionId: req.sessionId,
      editId: req.editId,
      dir,
      file: render.file,
      layout: render.layout,
      kind,
      section,
      captions: c,
      ...(req.platforms ? { platforms: req.platforms } : {}),
      ...(req.profileId !== undefined ? { profileId: req.profileId } : {}),
      ...(req.now ? { now: true } : {}),
      ...(req.test ? { test: true } : {}),
      ...(req.auto ? { auto: true } : {}),
  };
  const { post, firstTime } = await approveItems(approval, doFetch, { noteCut: true });
  if (firstTime && !req.test && !req.auto) await addVerdict(verdictFor(edit, true), (await sessionInfo(dir)).channel).catch(() => undefined);
  return post;
}

export interface EpisodeRequest {
  sessionId: string;
  title: string;
  description: string;
  now?: boolean;
  /** Upload it private, to look at before it is public. */
  test?: boolean;
  profileId?: string;
}

/** The creator approved a session's full episode: send it to YouTube, with its chapters and thumbnail. */
export async function approveEpisode(req: EpisodeRequest, doFetch: Fetch = fetch): Promise<Post> {
  if (!SESSION.test(req.sessionId) || req.sessionId.startsWith('_')) throw new UserError('That is not a session.');
  const episode = await episodeOf(req.sessionId);
  const file = path.join(episodeDir(req.sessionId), 'episode.mp4');
  if (!episode || !fs.existsSync(file)) throw new UserError('That session has no full episode yet.', 404);
  const title = (req.title ?? '').trim().slice(0, 100);
  if (!title) throw new UserError('An episode needs a title.');
  const thumb = path.join(episodeDir(req.sessionId), 'thumb.jpg');
  const approval: Approval = {
      key: `${req.sessionId}/episode`,
      title,
      sessionId: req.sessionId,
      editId: 'episode',
      dir: path.join(projectsDir, req.sessionId),
      file,
      layout: 'episode',
      kind: 'episode',
      section: 'episodes',
      ...(fs.existsSync(thumb) ? { thumbnail: relative(thumb) } : {}),
      captions: { caption: title, youtubeTitle: title, youtubeDescription: withChapters((req.description ?? '').trim(), episode.chapters) },
      only: ['youtube'],
      long: true,
      ...(req.profileId !== undefined ? { profileId: req.profileId } : {}),
      ...(req.now ? { now: true } : {}),
      ...(req.test ? { test: true } : {}),
  };
  const { post } = await approveItems(approval, doFetch, { noteCut: true });
  return post;
}

export interface SegmentRequest {
  sessionId: string;
  /** The review clip of the segment, `segment-<id>`. */
  clipId: string;
  title: string;
  description: string;
  profileId?: string;
  platforms?: PublishPlatform[];
  now?: boolean;
  test?: boolean;
}

/**
 * The creator authorized a reviewed long-form segment video: its current revision (the producer's, or
 * Joel's trim) goes to the destinations that take long videos, at the profile's long-video times. It is
 * keyed `<session>/<clip>`, so a later revision of the same segment is the same video and is not sent
 * to an account twice.
 */
export async function approveSegment(req: SegmentRequest, doFetch: Fetch = fetch): Promise<Post> {
  if (!SESSION.test(req.sessionId) || req.sessionId.startsWith('_') || !/^segment-[a-z0-9-]{1,100}$/.test(req.clipId ?? '')) throw new UserError('That is not a segment video.');
  const dir = path.join(projectsDir, req.sessionId);
  const video = await segmentVideo(dir, req.clipId);
  if (!video) throw new UserError('That segment video has not been rendered yet.', 404);
  const title = (req.title ?? '').trim().slice(0, 100);
  if (!title) throw new UserError('A segment video needs a title.');
  return (
    await approveItems(
      {
        key: `${req.sessionId}/${req.clipId}`,
        title,
        sessionId: req.sessionId,
        editId: req.clipId,
        dir,
        file: video.file,
        layout: 'segment',
        kind: 'segment',
        section: 'segments',
        segmentId: video.segmentId,
        captions: { caption: title, youtubeTitle: title, youtubeDescription: (req.description ?? '').trim() },
        long: true,
        ...(req.platforms?.length ? { platforms: req.platforms } : {}),
        ...(req.profileId !== undefined ? { profileId: req.profileId } : {}),
        ...(req.now ? { now: true } : {}),
        ...(req.test ? { test: true } : {}),
      },
      doFetch,
    )
  ).post;
}

/**
 * Take a waiting post back. What has not been handed to Upload-Post is taken back here; what Upload-Post
 * holds is cancelled there, and only its word counts: a cancel that raced the post going out ends as
 * posted, and one it never confirmed stays visibly unconfirmed. The records are kept either way.
 */
export async function cancelScheduled(key: string, doFetch: Fetch = fetch, only: { destinationId?: string; id?: string; profileId?: string } = {}): Promise<void> {
  const pub = await publishing();
  // One destination's post can be taken back on its own: another account's post of the same video is left alone.
  // A profile's schedule cancels only what goes out through that profile, never another profile's account.
  const mine = (await pub.outbox.list()).items.filter((i) => i.plan.key === key && (!only.id || i.plan.id === only.id) && (!only.destinationId || destinationKey(targetOfItem(i)) === only.destinationId) && (!only.profileId || i.plan.profileId === only.profileId));
  if (!mine.length) throw new UserError('That post is not on the schedule.', 404);
  const waiting = mine.filter((i) => ['ready', 'draft', 'remotely-scheduled', 'blocked'].includes(i.state));
  if (!waiting.length) throw new UserError(mine.some((i) => i.state === 'published') ? 'That one has already gone out.' : 'That one is not waiting to go out.');
  const deps = depsFor(pub, doFetch);
  const after: OutboxItem[] = [];
  for (const item of waiting) {
    const now = await cancelOne(pub.outbox, item.plan.id, deps);
    if (now) after.push(now);
  }
  const out = after.filter((i) => i.state === 'published');
  if (out.length) throw new UserError(`Too late: it already went out on ${out.map((i) => i.plan.platform).join(' and ')}.`);
  const open = after.filter((i) => i.state !== 'cancelled');
  if (open.length) throw new UserError(`Upload-Post has not confirmed the cancel on ${open.map((i) => i.plan.platform).join(' and ')}. It shows as unconfirmed until it is checked again.`, 502);
}

/** The creator passed on a Short. A reason other than "duplicate" teaches the picker. */
export async function skip(req: { sessionId: string; editId: string; why?: string; duplicate?: boolean }): Promise<Post> {
  const { edit, dir } = await readEdit(req.sessionId, req.editId);
  const channel = (await sessionInfo(dir)).channel;
  const key = `${req.sessionId}/${req.editId}`;
  const pub = await publishing();
  // Only what failed or was held (and never handed over) can be skipped; it is kept, as taken back.
  const hadItems = await pub.outbox.atomically(async (tx) => {
    const mine = (await tx.list()).filter((i) => i.plan.key === key);
    if (mine.some((i) => !['failed', 'blocked', 'cancelled'].includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId))) throw new UserError('That Short is already sent to be posted.');
    for (const item of mine.filter((i) => i.state === 'failed' || i.state === 'blocked')) {
      move(item, 'cancelled', 'Skipped by the creator.', tx.at);
      await tx.put(item);
    }
    return mine.length > 0;
  });
  const post = await locked(async () => {
    const posts = await load();
    const was = posts[key];
    if (was && was.status !== 'failed' && was.status !== 'skipped' && !hadItems) throw new UserError('That Short is already sent to be posted.');
    const next: Post = { key, channel, sessionId: req.sessionId, editId: req.editId, title: edit.title, status: 'skipped', platforms: [], ...(req.duplicate ? { duplicate: true } : {}), updatedAt: new Date().toISOString() };
    posts[key] = next;
    await save(posts);
    return { next, firstTime: !was && !hadItems };
  });
  if (post.firstTime && !req.duplicate) await addVerdict(verdictFor(edit, false, (req.why ?? '').slice(0, 300)), channel).catch(() => undefined);
  return post.next;
}
