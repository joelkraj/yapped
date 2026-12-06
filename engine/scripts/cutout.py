"""Make a matte for a piece of camera video: white where the person is, black where the room is.

It runs on this machine (rembg and its model, already installed), so the creator's video goes nowhere.
The matte is a grey video of the same size, rate and length as the piece, for ffmpeg to cut them out
with (alphamerge). Beside it, <matte>.json says how many frames the model lost the person in and had to
be covered with the last good one, for the studio to decide whether the cut-out is fit to show.

  python cutout.py <video> <matte.mp4> [start seconds] [length seconds] [model]
  python cutout.py <video> <sample.mp4> --sample <frames> [model]

With --sample it mattes only that many frames, spread evenly over the video, with the same model and the
same firming, and writes them small, two a second, for the studio to judge the cut-out before it spends
half an hour or more on the full matte (b6e509's whole game took 3 hours before it fell back).
"""
import json, os, subprocess, sys, tempfile

os.environ.setdefault('NUMBA_CACHE_DIR', os.path.join(tempfile.gettempdir(), 'numba-cache'))
os.makedirs(os.environ['NUMBA_CACHE_DIR'], exist_ok=True)
import cv2
import numpy as np


def black_key(frame):
    """The matte for a camera whose background has already been taken out and left pure black (NVIDIA
    Broadcast does this as it records). The background is the black that touches the edge of the picture;
    black hair, a black hoodie and black headphones are not, because they are not flat zero and the
    person is between them and the edge. Far cleaner than the model at the edges, and many times faster."""
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    dark = (gray <= 6).astype(np.uint8)
    _, labels = cv2.connectedComponents(dark)
    edge = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    edge = edge[edge != 0]
    mask = np.where(np.isin(labels, edge), 0, 255).astype(np.uint8)
    # (Black clothes and hair can touch the background and be eaten into from the edge: bites are closed up.)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    # (The studio softens the matte's edge before it cuts: on a key that ends exactly at the black, half of
    # that soft edge was the black room, a dark rim round the shoulder. The edge is pulled in a little first.)
    return cv2.erode(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))


def firm(mask):
    """The model's matte, made surer of itself: what it half believes is the room goes, what it mostly
    believes is the person stays whole. Its grey was a see-through creator and grey smudges on the wall."""
    return np.clip((mask.astype(np.float32) - 0.2 * 255) / 0.6, 0, 255)


def fade_top(mask, share=0.04):
    """A person whose head runs off the top of the camera is cut by a flat line there; the top few rows
    are faded in, so the line is soft hair and not a ruler's edge across the room."""
    rows = max(1, int(round(mask.shape[0] * share)))
    out = mask.astype(np.float32).copy()
    out[:rows] *= np.linspace(0, 1, rows, endpoint=False, dtype=np.float32)[:, None]
    return out


def judge(mask):
    """How much of the picture a matte calls the person (0 to 1), and how much of that it is unsure of."""
    m = mask.astype(np.float32) / 255
    kept = m > 0.15
    unsure = (kept & (m < 0.85)).sum() / max(1, kept.sum())
    return float(m.mean()), float(unsure)


class Steady:
    """Holds the last good matte over the frames the model loses the person in.

    Measured on the studio mattes of the final set (2026-12-05): the keyed cameras are sure of 95% of
    what they keep on every frame; the model, on a moving head, goes grey all over now and then (b5596f
    at 2.5 s: the creator a ghost) or keeps a sliver of them (e1f767). A frame counts as lost when more
    than `unsure` of what it keeps is grey, or when it keeps less than `collapse` of what the good frames
    before it kept. A lost frame is covered with the last good one, for up to `hold` frames: past that the
    person has really moved, and the new matte is taken.
    """

    def __init__(self, hold=45, unsure=0.45, collapse=0.45, remember=30):
        self.hold, self.unsure, self.collapse, self.remember = hold, unsure, collapse, remember
        self.good = None
        self.covers = []
        self.held = 0
        self.frames = 0
        self.covered = 0
        self.longest = 0

    def lost(self, mask):
        share, unsure = judge(mask)
        if share < 0.01:
            return True
        if unsure > self.unsure:
            return True
        if self.covers:
            usual = float(np.median(self.covers))
            if share < self.collapse * usual:
                return True
        return False

    def take(self, mask):
        self.frames += 1
        if self.good is not None and self.held < self.hold and self.lost(mask):
            self.held += 1
            self.covered += 1
            self.longest = max(self.longest, self.held)
            return self.good
        self.held = 0
        self.good = mask
        self.covers = (self.covers + [judge(mask)[0]])[-self.remember:]
        return mask

    def report(self):
        return {'frames': self.frames, 'covered': self.covered, 'longestHeld': self.longest}


def sample(src, out, count, model):
    """A few frames of the matte, spread over the video, small: judged as the full matte is, minus the
    frames held over (there are no neighbours to hold from) and the smoothing between frames."""
    cap = cv2.VideoCapture(src)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    wanted = sorted({min(total - 1, int((i + 0.5) * total / count)) for i in range(count)}) if total > 0 else []
    session = None
    # (Whether the camera keyed its own background is told from the first frame, as the full matte tells it.)
    ok, first = cap.read()
    keyed = False
    if ok:
        g0 = cv2.cvtColor(first, cv2.COLOR_BGR2GRAY)
        keyed = bool((g0 <= 4).mean() > 0.2 and all(c.max() <= 8 for c in [g0[:40, :40], g0[:40, -40:]]))
    if ok and not keyed:
        from rembg import new_session
        session = new_session(model)
    small = (512, int(512 * h / w) // 2 * 2) if w >= h else (int(512 * w / h) // 2 * 2, 512)
    # (Written small: the studio reads mattes at 64 by 64 to judge them.)
    side = (256, int(256 * h / w) // 2 * 2) if w >= h else (int(256 * w / h) // 2 * 2, 256)
    writer = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{side[0]}x{side[1]}', '-r', '2', '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', '-r', '2', out], stdin=subprocess.PIPE)
    index = 1
    done = 0
    for want in (wanted if ok else []):
        if want == 0:
            frame = first
        else:
            # (Read through rather than seek: a seek in H.264 lands on a key frame, not the frame asked for.)
            while index < want:
                if not cap.grab():
                    break
                index += 1
            got, frame = cap.read()
            index += 1
            if not got:
                break
        if keyed:
            mask = black_key(frame).astype(np.float32)
        else:
            from rembg import remove
            mask = remove(cv2.resize(frame, small, interpolation=cv2.INTER_AREA), session=session, only_mask=True)
            mask = firm(np.asarray(mask).astype(np.float32))
        mask = np.clip(fade_top(cv2.resize(mask, side, interpolation=cv2.INTER_AREA)), 0, 255)
        writer.stdin.write(mask.astype(np.uint8).tobytes())
        done += 1
    writer.stdin.close()
    writer.wait()
    with open(out + '.json', 'w') as f:
        json.dump({'sample': True, 'keyed': bool(keyed), 'frames': done, 'of': total}, f)
    print(f'matte sample: {done} of {total} frames -> {out}')


def main():
    if len(sys.argv) > 4 and sys.argv[3] == '--sample':
        sample(sys.argv[1], sys.argv[2], int(sys.argv[4]), sys.argv[5] if len(sys.argv) > 5 else 'u2net')
        return
    src, out = sys.argv[1], sys.argv[2]
    start = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0
    length = float(sys.argv[4]) if len(sys.argv) > 4 else 0.0
    model = sys.argv[5] if len(sys.argv) > 5 else 'u2net'

    cap = cv2.VideoCapture(src)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    total = int(length * fps) if length else int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    session = None  # the model is only loaded if it is needed

    ok, first = cap.read()
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    keyed = False
    if ok:
        g0 = cv2.cvtColor(first, cv2.COLOR_BGR2GRAY)
        corners = [g0[:40, :40], g0[:40, -40:]]
        keyed = (g0 <= 4).mean() > 0.2 and all(c.max() <= 8 for c in corners)
    print('background already removed by the camera: keying the black' if keyed else 'cutting the person out with the model', flush=True)
    if not keyed:
        from rembg import new_session, remove
        session = new_session(model)
    # The model looks at a small copy anyway: hand it one, and grow the matte back.
    small = (512, int(512 * h / w) // 2 * 2) if w >= h else (int(512 * w / h) // 2 * 2, 512)
    writer = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
    steady = Steady()
    done = 0
    before = None
    while done < total:
        ok, frame = cap.read()
        if not ok:
            break
        if keyed:
            mask = black_key(frame).astype(np.float32)
        else:
            mask = remove(cv2.resize(frame, small, interpolation=cv2.INTER_AREA), session=session, only_mask=True)
            mask = steady.take(np.asarray(mask).astype(np.float32))
            mask = cv2.resize(firm(mask), (w, h), interpolation=cv2.INTER_LINEAR)
            # A matte that flickers from frame to frame is worse than a soft one: lean on the frame before.
            if before is not None:
                mask = 0.65 * mask + 0.35 * before
            before = mask
        writer.stdin.write(np.clip(fade_top(mask), 0, 255).astype(np.uint8).tobytes())
        done += 1
        if done % 60 == 0:
            print(f'{done}/{total} frames', flush=True)
    writer.stdin.close()
    writer.wait()
    report = {'keyed': bool(keyed), **steady.report(), 'frames': done}
    with open(out + '.json', 'w') as f:
        json.dump(report, f)
    print(f'matte: {done} frames at {fps:.2f} a second, {w}x{h} -> {out} ({steady.covered} lost frames covered, longest {steady.longest})')


if __name__ == '__main__':
    main()
