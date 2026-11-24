"""Make a matte for a piece of camera video: white where the person is, black where the room is.

It runs on this machine (rembg and its model, already installed), so the creator's video goes nowhere.
The matte is a grey video of the same size, rate and length as the piece, for ffmpeg to cut them out
with (alphamerge).

  python cutout.py <video> <matte.mp4> [start seconds] [length seconds] [model]
"""
import os, subprocess, sys, tempfile

os.environ.setdefault('NUMBA_CACHE_DIR', os.path.join(tempfile.gettempdir(), 'numba-cache'))
os.makedirs(os.environ['NUMBA_CACHE_DIR'], exist_ok=True)
import cv2
import numpy as np
from rembg import new_session, remove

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
    return cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))


ok, first = cap.read()
cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
keyed = False
if ok:
    g0 = cv2.cvtColor(first, cv2.COLOR_BGR2GRAY)
    corners = [g0[:40, :40], g0[:40, -40:]]
    keyed = (g0 <= 4).mean() > 0.2 and all(c.max() <= 8 for c in corners)
print('background already removed by the camera: keying the black' if keyed else 'cutting the person out with the model', flush=True)
if not keyed:
    session = new_session(model)
# The model looks at a small copy anyway: hand it one, and grow the matte back.
small = (512, int(512 * h / w) // 2 * 2) if w >= h else (int(512 * w / h) // 2 * 2, 512)
writer = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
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
        mask = cv2.resize(np.asarray(mask), (w, h), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    # A matte that flickers from frame to frame is worse than a soft one: lean on the frame before.
    if before is not None and not keyed:
        mask = 0.65 * mask + 0.35 * before
    before = mask
    writer.stdin.write(np.clip(mask, 0, 255).astype(np.uint8).tobytes())
    done += 1
    if done % 60 == 0:
        print(f'{done}/{total} frames', flush=True)
writer.stdin.close()
writer.wait()
print(f'matte: {done} frames at {fps:.2f} a second, {w}x{h} -> {out}')
