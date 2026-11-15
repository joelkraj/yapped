# How long after the cohost's bid lands on the board is it heard? Reads live-session logs.
# Usage: python engine/scripts/bid-lag.py [how many of the latest logs, default 1]
import glob, json, statistics as st, sys
n = int(sys.argv[1]) if len(sys.argv) > 1 else 1
for f in sorted(glob.glob('projects/_live-logs/*.jsonl'))[-n:]:
    ev = []
    for line in open(f, encoding='utf8'):
        try: ev.append(json.loads(line))
        except Exception: pass
    model = next((e.get('model') for e in ev if e.get('type') == 'model'), '?')
    lags, chased = [], 0
    for i, e in enumerate(ev):
        if e.get('type') == 'game' and (e.get('highBid') or {}).get('by') == 'cohost' and not (i and ev[i-1].get('type') == 'game' and ev[i-1].get('highBid') == e.get('highBid')):
            prev = next((p for p in reversed(ev[:i]) if p.get('type') == 'game'), None)
            if prev and prev.get('highBid') == e.get('highBid') and prev.get('item') == e.get('item'): continue
            # speech already under way when the bid landed counts as zero lag
            started = [p['t'] for p in ev[:i] if p.get('type') == 'cohost-start']
            done = [p['t'] for p in ev[:i] if p.get('type') == 'cohost-said']
            if started and (not done or started[-1] > done[-1]) and e['t'] - started[-1] < 3: lags.append(0.0); continue
            nxt = next((p for p in ev[i:] if p.get('type') == 'cohost-start'), None)
            if nxt and nxt['t'] - e['t'] < 8:
                lags.append(round(nxt['t'] - e['t'], 1))
                if any('asks for a reply' in str(p.get('what')) for p in ev[i:ev.index(nxt)]): chased += 1
    # From the creator's bid landing to the cohost's voice answering it.
    answers = []
    for i, e in enumerate(ev):
        if e.get('type') == 'game' and e.get('phase') == 'bidding' and (e.get('highBid') or {}).get('by') == 'creator':
            prev = next((p for p in reversed(ev[:i]) if p.get('type') == 'game'), None)
            if prev and prev.get('highBid') == e.get('highBid'): continue
            nxt = next((p for p in ev[i:] if p.get('type') == 'cohost-start'), None)
            if nxt and nxt['t'] - e['t'] < 8: answers.append(nxt['t'] - e['t'])
    if answers: print(f"    creator's bid -> cohost's voice: median {st.median(answers):.1f} s, worst {max(answers):.1f} s ({len(answers)} bids)")
    if lags: print(f"{f[-29:-6]} {model:7} bids {len(lags):2}  heard after: median {st.median(lags):.1f} s, mean {st.mean(lags):.1f} s, worst {max(lags):.1f} s   said in a second step: {chased}")
    else: print(f[-29:-6], model, 'no cohost bids')
