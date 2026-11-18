"""
Listen to a microphone as it is spoken into, and say what has been said so far, a few times a second.

  python whisper-live.py <sample rate of the audio coming in> [model]

Raw 16-bit mono audio is written to this script's standard input as it arrives. It prints one line of
JSON at a time:

  {"ready": true, "device": "cuda", "model": "medium"}      once, when it can listen
  {"text": "do you remember what grade", "final": false}    while someone is talking
  {"text": "do you remember what grade I got", "final": true, "ms": 180}   when they stop

This is not the transcript anyone reads. It exists so the producer knows what the creator is saying
BEFORE they finish, which the voice service does not tell it: a memory can then reach the cohost in
time for its answer. So it favours being quick over being exact, and re-reads the whole sentence so
far each time instead of keeping a careful running text.
"""
import glob
import json
import os
import site
import sys
import threading
import time


def find_nvidia() -> None:
    """Let Windows find NVIDIA's libraries when they were installed with pip."""
    folders = []
    for packages in site.getsitepackages() + [site.getusersitepackages()]:
        folders += glob.glob(os.path.join(packages, "nvidia", "*", "bin"))
    for folder in folders:
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(folder)
    if folders:
        os.environ["PATH"] = os.pathsep.join(folders) + os.pathsep + os.environ.get("PATH", "")


def say(**line) -> None:
    sys.stdout.write(json.dumps(line) + "\n")
    sys.stdout.flush()


def main() -> None:
    find_nvidia()
    import numpy as np
    from faster_whisper import WhisperModel

    rate_in = int(sys.argv[1]) if len(sys.argv) > 1 else 24000
    wanted = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "auto" else None
    try:
        name = wanted or "medium"
        model = WhisperModel(name, device="cuda", compute_type="float16")
        # The first run on a graphics card is slow while it warms up; do it now, on silence.
        list(model.transcribe(np.zeros(16000, dtype=np.float32), language="en", beam_size=1)[0])
        device = "cuda"
    except Exception:
        # On the processor only a small model keeps up with speech.
        name = wanted or "base"
        model = WhisperModel(name, device="cpu", compute_type="int8")
        device = "cpu"
    say(ready=True, device=device, model=name)

    RATE = 16000
    FRAME = RATE // 10  # 100 ms
    lock = threading.Lock()
    incoming = bytearray()
    closed = threading.Event()

    def read() -> None:
        while True:
            chunk = sys.stdin.buffer.read1(8192) if hasattr(sys.stdin.buffer, "read1") else sys.stdin.buffer.read(8192)
            if not chunk:
                closed.set()
                return
            with lock:
                incoming.extend(chunk)

    threading.Thread(target=read, daemon=True).start()

    def resample(pcm: bytes):
        audio = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype=np.int16).astype(np.float32) / 32768.0
        if rate_in == RATE or not len(audio):
            return audio
        positions = np.arange(0, len(audio), rate_in / RATE)
        return np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)

    floor = 0.003  # how loud the room is when nobody is talking
    utterance = np.zeros(0, dtype=np.float32)
    pending = np.zeros(0, dtype=np.float32)
    talking = False
    loud_frames = 0
    quiet_frames = 0
    lead = np.zeros(0, dtype=np.float32)  # the last moments before speech started, so its first sound is kept
    last_read_at = 0.0
    last_len = 0
    last_text = ""
    end_read = False  # this pause in their voice has been read already
    read_now = False
    # A reading made after the graphics card has sat idle runs three times slower than the next one:
    # measured on a replayed game, about 300 ms for the first reading of "Seven." and 110 ms for the
    # final a moment later, on the same sound. That first one is the reading that matters for a
    # one-word move, and it arrived barely ahead of the final. So the card is woken the moment they
    # start to speak, on a reading nobody uses, and is quick by the time the word is over.
    warm_now = False
    last_decode_at = 0.0

    def timing(began: float, audio) -> dict:
        """Where the time went for one reading: how long it ran, how much sound it read, how long their
        voice had been quiet when it was started, and how much sound had piled up unread behind it."""
        with lock:
            waiting = len(incoming) / 2 / rate_in
        return {
            "ms": int((time.time() - began) * 1000),
            "audio": int(len(audio) / RATE * 1000),
            "quiet": quiet_frames * 100,
            "behind": int((waiting + len(pending) / RATE) * 1000),
        }

    def transcribe(audio) -> str:
        # One pass at temperature 0 and a cap on length. Left to its defaults the decoder retries a hard
        # stretch (a shout) at rising temperatures, and one slow decode stops everything behind it: the
        # ears once went quiet for 17 seconds and then delivered two stale sentences.
        nonlocal last_decode_at
        last_decode_at = time.time()
        segments, _ = model.transcribe(
            audio[-RATE * 20 :],
            language="en",
            beam_size=1,
            temperature=0.0,
            max_new_tokens=96,
            no_speech_threshold=0.6,
            condition_on_previous_text=False,
            without_timestamps=True,
        )
        return " ".join(segment.text.strip() for segment in segments).strip()

    while not closed.is_set() or len(incoming):
        with lock:
            taken = bytes(incoming)
            incoming.clear()
        if taken:
            pending = np.concatenate([pending, resample(taken)])
        while len(pending) >= FRAME:
            frame, pending = pending[:FRAME], pending[FRAME:]
            level = float(np.sqrt(np.mean(frame * frame)))
            loud = level > max(0.008, floor * 3)
            if not talking:
                floor = floor * 0.95 + level * 0.05 if not loud else floor
                lead = np.concatenate([lead, frame])[-FRAME * 3 :]
                loud_frames = loud_frames + 1 if loud else 0
                if loud_frames >= 2:
                    talking, quiet_frames, utterance, last_len, last_text = True, 0, lead.copy(), 0, ""
                    warm_now = time.time() - last_decode_at > 1.0
            else:
                utterance = np.concatenate([utterance, frame])
                quiet_frames = 0 if loud else quiet_frames + 1
                if loud:
                    end_read = False
                elif quiet_frames == 2 and not end_read:
                    # Their voice has just stopped. Read what there is now, without waiting for the half
                    # second that makes it final: "Seven." was first read 0.6 to 0.8 s after it was said
                    # (a short utterance got no reading at all until it was over), which is too late to
                    # tell the voice service they have finished before it works that out by itself.
                    end_read, read_now = True, True
                if quiet_frames >= 5:  # half a second of quiet: they have stopped (it was 0.7, and every move waited for it)
                    began = time.time()
                    text = transcribe(utterance) if len(utterance) > RATE * 0.4 else ""
                    if text:
                        say(text=text, final=True, **timing(began, utterance))
                    talking, loud_frames, lead, read_now = False, 0, np.zeros(0, dtype=np.float32), False
        if warm_now:
            warm_now = False
            began = time.time()
            transcribe(np.concatenate([utterance, np.zeros(RATE // 2, dtype=np.float32)]))
            say(warm=int((time.time() - began) * 1000))
        if read_now and talking and len(utterance) > RATE * 0.4:
            read_now = False
            last_read_at, last_len = time.time(), len(utterance)
            began = time.time()
            text = transcribe(utterance)
            if text:
                # Sent even when it reads the same as before: what matters is that it is the end of what they said.
                last_text = text
                say(text=text, final=False, pause=True, **timing(began, utterance))
        read_now = False
        # While they are still talking: read the sentence so far, about twice a second.
        if talking and len(utterance) - last_len >= RATE * 0.5 and time.time() - last_read_at >= 0.45 and len(utterance) > RATE * 0.8:
            last_read_at, last_len = time.time(), len(utterance)
            began = time.time()
            text = transcribe(utterance)
            if text and text != last_text:
                last_text = text
                say(text=text, final=False, **timing(began, utterance))
        time.sleep(0.02)


if __name__ == "__main__":
    main()
