"""
A stand-in for faster-whisper, for engine/test/ears.test.ts: the live ears script is run as the engine
runs it, with this folder ahead of the real package, so its loop is tested with no graphics card and
no model.

Every reading "says" which model made it, how many seconds of sound it was given and the cap on its
length ("small.en 0.8s cap20", with " hot" after it when the session's hotwords came with it). Silence
reads as nothing, as it does with the real thing. The environment makes it fail the ways a real
computer does:

  FAKE_MISSING=small.en          that model is not on this computer: loading it raises
  FAKE_CARD_FREE_MB=300          what the graphics card says it has free (8000 unless set)
  FAKE_BREAKS=small.en:2         that model raises from its second reading on (the card ran out of room)
  FAKE_HEARS_NOTHING=small.en    that model reads everything as nothing
  FAKE_DEAF_UNDER=1.0            every model reads less than this many seconds of sound as nothing
  FAKE_UNSURE=small.en           that model says it is unsure of every reading (a log-probability of -1.2)
  FAKE_MS=300                    every reading takes this long
"""
import os
import subprocess
import time

_run = subprocess.run


def _asked(command, *args, **kwargs):
    # The script asks nvidia-smi how much room the card has before it loads a second model.
    if command and command[0] == "nvidia-smi":

        class Answer:
            stdout = os.environ.get("FAKE_CARD_FREE_MB", "8000") + "\n"

        return Answer()
    return _run(command, *args, **kwargs)


subprocess.run = _asked


class Segment:
    def __init__(self, text, avg_logprob):
        self.text = text
        self.avg_logprob = avg_logprob


class WhisperModel:
    def __init__(self, name, device="auto", compute_type="default", local_files_only=False, **more):
        if name in os.environ.get("FAKE_MISSING", "").split(","):
            raise RuntimeError("no " + name + " on this computer")
        self.name = name
        self.readings = 0

    def transcribe(self, audio, **options):
        self.readings += 1
        breaks = os.environ.get("FAKE_BREAKS", "")
        if breaks and breaks.split(":")[0] == self.name and self.readings >= int(breaks.split(":")[1]):
            raise RuntimeError("CUDA failed with error out of memory")
        time.sleep(float(os.environ.get("FAKE_MS", "0")) / 1000)
        if not audio.any() or self.name in os.environ.get("FAKE_HEARS_NOTHING", "").split(","):
            return [], None
        if len(audio) / 16000 < float(os.environ.get("FAKE_DEAF_UNDER", "0")):
            return [], None
        text = "%s %.1fs cap%d" % (self.name, len(audio) / 16000, options.get("max_new_tokens"))
        unsure = self.name in os.environ.get("FAKE_UNSURE", "").split(",")
        return [Segment(text + (" hot" if options.get("hotwords") else ""), -1.2 if unsure else -0.2)], None
