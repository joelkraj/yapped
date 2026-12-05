"""
Read what Gremlin actually said across recorded sessions and measure it (research/gremlin-review.md).

    python -I scripts/gremlin-review.py [projects dir] [--from 2026-11-17] [--json out.json] [--lines]

Offline: it reads each project's events/session.jsonl (the cohost's replies with their length and
whether they were cut off, his lines, the game), events/words.json (every word of both voices on the
session clock) and, where there is one, the session's live log in _live-logs (how long each reply
took to start). Nothing is asked of any model or service, and nothing is written but the optional JSON.

Every count is a fixed word list over the transcript, so it is rough: what each list is, is written
next to it, and the review quotes lines so the counts can be checked by eye.
"""
import collections
import glob
import json
import os
import re
import statistics
import sys

args = sys.argv[1:]
flag = lambda name: args[args.index(name) + 1] if name in args else None
root = next((a for i, a in enumerate(args) if not a.startswith('--') and not (i and args[i - 1].startswith('--'))), None) or os.environ.get('YAPPED_PROJECTS') or os.path.join(os.path.dirname(__file__), '..', '..', 'projects')
since = flag('--from') or '2026-11-17'

# A line that is only a game move: a number, a bid, giving the item up. Not counted as a repeated joke.
MOVE = re.compile(r"^(?:(?:i'?ll go|i'?m going|going|fine,?|okay,?|ok,?)\s+)?(?:\$?\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)(?:\s+dollars?)?(?:\.\d+)?[.!?]*(?:\s+(?:barely|yeah)[.!?]*)?$|^take it(?: for \S+)?[.!?]*$|^(?:it'?s )?yours[.!?]*$|^you got it[.!?]*$", re.I)
# The stand-in swear words and the real ones (persona: swears 'soft').
SWEARS = re.compile(r"\b(damn(?:it)?|dang|heck|crap|crappy|freaking|frickin'?|freakin'?|effing|hell|shit\w*|fuck\w*|ass|bitch\w*|screw (?:you|that|this|it)|sucks?)\b", re.I)
# The persona's lingo list plus the common online words it was offered on 2026-11-19.
SLANG = re.compile(r"\b(chat|cooked|mid|lowkey|locked in|bruh|bro|dude|let'?s go|no cap|cap|aura|glazing|crash(?:ing)? out|ragebait|delulu|bet|fr|deadass|sus|rizz|goated|W|L|slaps|bussin|vibe check|ratio|NPC|based)\b")
# Saying the rules, the state of the game or the process out loud, rather than playing.
EXPOSITION = re.compile(
    r"no further moves|moves? (?:are|is) required|to make the thought process|the category is|you have \$?\d+ (?:left|dollars)|i have \$?\d+ (?:left|dollars)|"
    r"\d+ slots?|slots? left|your budget|my budget|the rules|the game (?:is|works)|each (?:player|of us)|let'?s keep going|ready for the next|next one|"
    r"plenty of time|let'?s see what we get|let'?s (?:just )?wait|get back to (?:it|the game)|the producer|i'?m here\b|still here|i hear you|what'?s next|"
    r"we(?:'ve| have) got time|no worries|take your time|whenever you'?re ready",
    re.I,
)
# Agreeing, or a line with nothing of its own in it.
GENERIC = re.compile(
    r"^(?:yeah|yep|yes|true|fair|fair enough|exactly|right|okay|ok|sure|fine|cool|nice|good|got it|gotcha|ah,? gotcha|i guess|if you say so|you'?re right|that'?s fair|"
    r"sounds (?:good|like it|right)|makes sense|good point|let'?s keep going|let'?s see|no worries|let'?s do it)\b[^.?!]{0,25}[.?!]*$",
    re.I,
)
# A view of its own: a judgement of the thing, a want, a comparison.
OPINION = re.compile(r"\b(i think|i feel like|i'?d rather|i love|i hate|i need|i want|best|worst|overrated|underrated|better than|worse than|nobody|no way|trash|garbage|steal|perfect|useless|the whole game|mine|obviously)\b", re.I)
# What it says when it loses a lot or gives one up: credit or a sore line.
# ("Enjoy the headache." is a jab, not credit, so "enjoy" is not on the list.)
CREDIT = re.compile(r"\b(fine|good (?:pick|one|move)|smart|you got (?:it|me)|fair|i'?ll give you|okay,? that|well played|take it)\b", re.I)
SORE = re.compile(r"\b(come on|you don'?t even|no way|bailed|every time|i didn'?t want|whatever|ugh|seriously|cooked|wasting)\b", re.I)


def words_of(text):
    return re.findall(r"[a-z0-9$']+", text.lower())


def norm(text):
    return ' '.join(words_of(text))


def grams(text, n=4):
    w = words_of(text)
    return {' '.join(w[i:i + n]) for i in range(len(w) - n + 1)}


def live_log(project):
    stamp = project[:19]
    name = stamp[:10] + 'T' + stamp[11:] + '-'
    hits = glob.glob(os.path.join(root, '_live-logs', name + '*.jsonl'))
    return hits[0] if hits else None


def lines_of(words, who):
    out = []
    for w in sorted((w for w in words if w.get('speaker') == who), key=lambda w: w['startSec']):
        if out and w['startSec'] - out[-1]['e'] <= 0.5:
            out[-1]['e'] = w['endSec']
            out[-1]['text'] += ' ' + w['text']
        else:
            out.append({'b': w['startSec'], 'e': w['endSec'], 'text': w['text']})
    return out


def session(path):
    events = [json.loads(l) for l in open(os.path.join(path, 'events', 'session.jsonl'), encoding='utf-8') if l.strip()]
    words_path = os.path.join(path, 'events', 'words.json')
    words = json.load(open(words_path, encoding='utf-8')) if os.path.exists(words_path) else []
    games = [e for e in events if e['type'] == 'game']
    fmt = next((g.get('format') for g in games if g.get('format')), None)
    title = next((g.get('title') for g in games if g.get('title')), '')
    replies = [e for e in events if e['type'] == 'cohost-reply' and e.get('reply', 0) > 0 and (e.get('text') or '').strip()]
    mine = lines_of(words, 'creator')
    reader = [(e['t'], e['t'] + (e.get('durationSec') or 2)) for e in events if e['type'] == 'reader-line']
    its_voice = [l for l in lines_of(words, 'cohost') if not any(b - 0.2 <= l['b'] <= e + 0.2 for b, e in reader)]

    s = {'project': os.path.basename(path), 'format': fmt, 'title': title, 'lines': len(replies)}
    texts = [r['text'].strip() for r in replies]
    talk = [t for t in texts if not MOVE.match(t.strip())]
    s['moves'] = len(texts) - len(talk)
    s['words'] = [len(words_of(t)) for t in texts]
    s['talkWords'] = [len(words_of(t)) for t in talk]
    s['long'] = [t for t in texts if len(words_of(t)) > 15]
    # Repeats inside the game: a line said again (not a move), and a four-word run said in two lines or more.
    seen = collections.Counter(norm(t) for t in talk)
    s['repeatedLines'] = {k: v for k, v in seen.items() if v > 1 and k}
    g4 = collections.Counter(g for t in talk for g in grams(t))
    s['repeatedRuns'] = {k: v for k, v in g4.items() if v > 1}
    s['grams'] = sorted(g4)
    s['lineset'] = sorted(set(norm(t) for t in talk))
    s['swears'] = [(t, m) for t in texts for m in SWEARS.findall(t)]
    s['slang'] = [(t, m) for t in texts for m in SLANG.findall(t) if not (m in ('W', 'L') and re.search(r"\b[WL]\b\.?$", t) is None and len(t) < 3)]
    s['exposition'] = [t for t in texts if EXPOSITION.search(t)]
    s['generic'] = [t for t in talk if GENERIC.match(t.strip())]
    s['opinion'] = [t for t in talk if OPINION.search(t)]
    s['questions'] = [t for t in talk if t.strip().endswith('?')]
    s['cut'] = sum(1 for r in replies if r.get('cut'))
    # Gaps: the end of a line of his to the start of its next line, where it began within 8 s and nothing of his came between.
    gaps = []
    over = 0
    for m in mine:
        nxt = next((c for c in its_voice if c['b'] >= m['e'] - 0.2), None)
        if nxt and nxt['b'] - m['e'] <= 8 and not any(o['b'] > m['e'] and o['b'] < nxt['b'] for o in mine):
            gaps.append(round(nxt['b'] - m['e'], 2))
    # It starting while he is mid-line (not a murmur: a reply of its own).
    for c in its_voice:
        if any(m['b'] < c['b'] - 0.3 and m['e'] > c['b'] + 0.3 for m in mine):
            over += 1
    s['gaps'] = gaps
    s['startedOverHim'] = over
    # Latency as the session measured it (cohost-start latencyMs in the live log).
    lat = []
    log = live_log(s['project'])
    if log:
        for l in open(log, encoding='utf-8'):
            try:
                e = json.loads(l)
            except ValueError:
                continue
            if e.get('type') == 'cohost-start' and isinstance(e.get('latencyMs'), (int, float)):
                lat.append(e['latencyMs'])
            if e.get('type') == 'model' and 'model' not in s:
                s['model'] = e.get('model')
    s['latency'] = lat
    s['log'] = os.path.basename(log) if log else None
    # The auction: its bids, what it raised, what it let go, who won, and what it said after losing a lot.
    if fmt == 'blind-auction':
        bids = []
        sold = []
        last = None
        for g in games:
            hb = g.get('highBid')
            if g.get('phase') == 'bidding' and hb and hb != last:
                bids.append((g['t'], hb['by'], hb['amount']))
                last = hb
            if g.get('phase') == 'sold' and g.get('lastResult'):
                r = g['lastResult']
                if not sold or sold[-1][1] != r.get('item'):
                    sold.append((g['t'], r.get('item'), r.get('winner'), r.get('price')))
            if g.get('phase') != 'bidding':
                last = None
        s['itsBids'] = sum(1 for b in bids if b[1] == 'cohost')
        s['hisBids'] = sum(1 for b in bids if b[1] == 'creator')
        s['itsRaises'] = sum(1 for a, b in zip(bids, bids[1:]) if a[1] == 'creator' and b[1] == 'cohost' and b[0] - a[0] < 15)
        s['won'] = collections.Counter(x[2] for x in sold)
        after = []
        for t, item, winner, price in sold:
            if winner != 'creator':
                continue
            # Its first words after the sale that are more than the move that gave it up ("Take it." is the move).
            said = [r['text'] for r in replies if t - 1.5 <= r['t'] <= t + 10]
            rest = [' '.join(x for x in re.split(r'(?<=[.!?])\s+', line) if x and not MOVE.match(x.strip())) for line in said]
            line = next((x for x in rest if x.strip()), None)
            if not line:
                after.append(('nothing', ' / '.join(said)))
            else:
                # (A first guess by word list only. Whatever matches neither list is 'unclassified', not
                # dismissive: the review's table of these lines is a hand count, line by line.)
                after.append(('credit' if CREDIT.search(line) else 'sore' if SORE.search(line) else 'unclassified', line))
        s['afterLosing'] = after
    return s


def main():
    projects = sorted(p for p in glob.glob(os.path.join(root, '20*')) if os.path.basename(p)[:10] >= since and os.path.exists(os.path.join(p, 'events', 'session.jsonl')))
    out = [session(p) for p in projects]
    out = [s for s in out if s['lines'] >= 10 and s['format']]
    print(f'{len(out)} sessions with 10 or more lines of the cohost, from {since}')
    # Across games: a line or a four-word run said in three sessions or more is a catchphrase.
    across_lines = collections.Counter(l for s in out for l in s['lineset'])
    across_runs = collections.Counter(g for s in out for g in s['grams'])
    catch_lines = [(k, v) for k, v in across_lines.most_common() if v >= 3]
    catch_runs = [(k, v) for k, v in across_runs.most_common() if v >= 3]
    rows = []
    for s in out:
        n = s['lines']
        talk = n - s['moves']
        lat = s['latency']
        row = {
            'project': s['project'][:19], 'format': s['format'], 'model': s.get('model'), 'lines': n, 'moves': s['moves'],
            'wordsMedian': statistics.median(s['words']) if s['words'] else 0, 'talkWordsMean': round(statistics.mean(s['talkWords']), 1) if s['talkWords'] else 0,
            'over15': len(s['long']), 'repeatedLines': sum(v - 1 for v in s['repeatedLines'].values()), 'repeatedRuns': len(s['repeatedRuns']),
            'swears': len(s['swears']), 'slang': len(s['slang']), 'exposition': len(s['exposition']),
            'generic': len(s['generic']), 'opinion': len(s['opinion']), 'questions': len(s['questions']), 'talk': talk,
            'cut': s['cut'], 'startedOverHim': s['startedOverHim'],
            'gapMedian': statistics.median(s['gaps']) if s['gaps'] else None, 'gapP90': sorted(s['gaps'])[int(len(s['gaps']) * 0.9)] if len(s['gaps']) >= 5 else None,
            'latencyMedianMs': statistics.median(lat) if lat else None, 'latencyP90Ms': sorted(lat)[int(len(lat) * 0.9)] if len(lat) >= 5 else None,
        }
        if s['format'] == 'blind-auction':
            row.update({'itsBids': s['itsBids'], 'hisBids': s['hisBids'], 'itsRaises': s['itsRaises'], 'wonBy': dict(s['won']), 'afterLosing': collections.Counter(k for k, _ in s['afterLosing'])})
        rows.append(row)
        print(json.dumps(row, default=dict))
    print('\nAcross sessions: lines said in 3 or more sessions (moves left out)')
    for k, v in catch_lines[:40]:
        print(f'  {v:2d}  {k}')
    print('\nAcross sessions: four-word runs said in 3 or more sessions')
    for k, v in catch_runs[:60]:
        print(f'  {v:2d}  {k}')
    if '--lines' in args:
        for s in out:
            print('\n==', s['project'], s['format'], s.get('model'))
            for k in ('repeatedLines', 'repeatedRuns'):
                print(' ', k, dict(sorted(s[k].items(), key=lambda kv: -kv[1])[:12]))
            for k in ('swears', 'slang', 'exposition', 'generic', 'long', 'afterLosing'):
                if s.get(k):
                    print(' ', k, s[k][:14])
    j = flag('--json')
    if j:
        json.dump({'rows': rows, 'catchLines': catch_lines, 'catchRuns': catch_runs, 'sessions': [{k: v for k, v in s.items() if k not in ('grams', 'lineset')} for s in out]}, open(j, 'w', encoding='utf-8'), indent=1, default=dict)


main()
