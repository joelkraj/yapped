"""
Make the blink frames for the cohost's avatar: <pose>-blink.png, the pose with its eyes shut.

  python scripts/make-blinks.py ../personas/gremlin-avatar [pose ...]

For each pose, Gemini's image model is asked to close the eyes and change nothing else. The model's
edit has no transparency and adds faint noise along the outlines, so only the part that really changed
(the eyes) is taken from it and laid onto the original art, which keeps its own outline and transparency.
"""
import base64
import json
import os
import sys
import urllib.request
from io import BytesIO

from PIL import Image, ImageChops, ImageFilter

MODEL = os.environ.get('BLINK_MODEL', 'gemini-3-pro-image')
PROMPT = (
    'Edit this image. Keep EVERYTHING exactly the same, pixel for pixel: same pose, same size, same position, '
    'same outlines, same colours, same white background. Change only the eyes: draw them fully closed, as a '
    'mid-blink (the eyelids shut, shown as a curved line with the eyelid skin colour filling where the eye was). '
    'Do not move or redraw anything else.'
)


def key() -> str:
    found = os.environ.get('GEMINI_API_KEY') or os.environ.get('GOOGLE_API_KEY')
    if found:
        return found
    env = os.path.join(os.path.dirname(__file__), '..', '..', '.env')
    for line in open(env, encoding='utf-8') if os.path.exists(env) else []:
        name, _, value = line.strip().partition('=')
        if name in ('GEMINI_API_KEY', 'GOOGLE_API_KEY') and value:
            return value.strip().strip('"')
    sys.exit('No GEMINI_API_KEY or GOOGLE_API_KEY.')


def close_eyes(on_white: Image.Image) -> Image.Image:
    buf = BytesIO()
    on_white.save(buf, 'PNG')
    body = {
        'contents': [{'role': 'user', 'parts': [{'inlineData': {'mimeType': 'image/png', 'data': base64.b64encode(buf.getvalue()).decode()}}, {'text': PROMPT}]}],
        'generationConfig': {'responseModalities': ['IMAGE'], 'imageConfig': {'aspectRatio': '1:1'}},
    }
    req = urllib.request.Request(
        f'https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent',
        data=json.dumps(body).encode(),
        headers={'content-type': 'application/json', 'x-goog-api-key': key()},
    )
    reply = json.load(urllib.request.urlopen(req, timeout=240))
    cand = reply['candidates'][0]
    if 'parts' not in cand.get('content', {}):
        raise RuntimeError(f"no image: {cand.get('finishReason')} {cand.get('finishMessage', '')}"[:200])
    for part in cand['content']['parts']:
        if part.get('inlineData', {}).get('data'):
            return Image.open(BytesIO(base64.b64decode(part['inlineData']['data']))).convert('RGB')
    raise RuntimeError('no image in the reply')


def blink(folder: str, pose: str) -> str:
    art = Image.open(os.path.join(folder, f'{pose}-closed.png')).convert('RGBA')
    on_white = Image.new('RGBA', art.size, (255, 255, 255, 255))
    on_white.alpha_composite(art)
    on_white = on_white.convert('RGB')
    # The model's edit is kept, so the eyes can be laid on again without asking for a new one.
    kept = os.path.join(folder, 'raw', f'{pose}-eyes-shut.png')
    if os.path.exists(kept) and '--fresh' not in sys.argv:
        edited = Image.open(kept).convert('RGB')
    else:
        edited = close_eyes(on_white).resize(art.size, Image.LANCZOS)
        os.makedirs(os.path.dirname(kept), exist_ok=True)
        edited.save(kept)

    # What changed, as the biggest change in any one colour: yellow eye to green lid is a change of hue more
    # than of brightness, so a grey-level difference misses it. Then an opening drops the outline noise,
    # and the mask is grown and feathered.
    r, g, b = ImageChops.difference(on_white, edited).split()
    changed = ImageChops.lighter(ImageChops.lighter(r, g), b).point(lambda v: 255 if v > 40 else 0)
    mask = changed.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(25)).filter(ImageFilter.GaussianBlur(3))
    box = mask.getbbox()
    if not box or (box[2] - box[0]) * (box[3] - box[1]) > art.size[0] * art.size[1] * 0.25:
        raise RuntimeError(f'{pose}: the edit changed too much, or nothing ({box})')

    out = art.copy()
    eyes = edited.convert('RGBA')
    eyes.putalpha(ImageChops.multiply(mask, art.getchannel('A')))
    out.alpha_composite(eyes)
    file = os.path.join(folder, f'{pose}-blink.png')
    out.save(file)
    return f'{pose}: eyes at {box}'


if __name__ == '__main__':
    folder = sys.argv[1] if len(sys.argv) > 1 else os.path.join('..', 'personas', 'gremlin-avatar')
    poses = [arg for arg in sys.argv[2:] if not arg.startswith('--')] or sorted(name[: -len('-closed.png')] for name in os.listdir(folder) if name.endswith('-closed.png'))
    for pose in poses:
        try:
            print(blink(folder, pose), flush=True)
        except Exception as err:  # one bad pose should not stop the rest
            print(f'{pose}: FAILED {err}', flush=True)
