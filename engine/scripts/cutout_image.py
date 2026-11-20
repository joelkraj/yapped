"""Cut the thing in a picture out of its background, on this machine: <picture> <out.png> (with transparency)."""
import os, sys, tempfile
os.environ.setdefault('NUMBA_CACHE_DIR', os.path.join(tempfile.gettempdir(), 'numba-cache'))
os.makedirs(os.environ['NUMBA_CACHE_DIR'], exist_ok=True)
from PIL import Image
from rembg import new_session, remove
out = remove(Image.open(sys.argv[1]).convert('RGB'), session=new_session('u2net'))
box = out.getbbox()
(out.crop(box) if box else out).save(sys.argv[2])
print('cut', sys.argv[2])
