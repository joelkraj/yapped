"""
Play a recorded microphone track into the live ears as if it were being spoken now, and say how late
each line was read.

  python ears-replay.py <creator-mic.wav> [--script whisper-live.py] [--squeeze 2.5] [--from 0] [--to 0]
                        [--out lines.json] [--label name] [-- anything after this goes to the ears script]
  python ears-replay.py --burn 1.0 [--for 400]     keep the graphics card busy, to stand in for a real session

Nothing here leaves this computer: the track is read from disk, written to the ears script's standard
input at the speed it was spoken (24 kHz, 40 ms at a time), and every line the script prints is kept
with the moment it arrived. The track is also listened to here with the script's own test for a voice
(two loud tenths of a second start a line, five quiet ones end it), so "how late" is measured from his
last sound on the recording, not from the script's own account of itself.

What it prints, for lines of 1.6 s or less at their pause (1.9 s by the final) and for longer ones: how
long after his last sound the final reading arrived, how many lines had a reading at the pause with the
same words, and how long the readings ran. --out keeps every line, to compare two runs word for word.

--squeeze shortens every silence longer than that many seconds to that many seconds, so a five minute
session with two minutes of talk does not take five minutes.

--burn is for other terminals, started before the replay: each one reads noise with Whisper over and
over (for that share of the time, for that many seconds or until stopped). An idle graphics card reads
four times faster than the card did in his real sessions (104 ms a reading against 380 to 640 ms), so a
replay on an idle card flatters everything. Three of them at 1.0 made the main model's readings take as
long as they did in those sessions (measured 2026-11-25: two gave 0.33 to 0.38 s a reading, four 0.58
to 0.68 s). What really loads the card during a session is not known; this only stands in for it.
"""
import json
import os
import re
import statistics
import subprocess
import sys
import threading
import time
import wave

import numpy as np

RATE_IN = 24000  # what the studio sends the ears
CHUNK = RATE_IN // 25  # 40 ms
RATE = 16000
FRAME = RATE // 10

NUMBER = r"(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)"
BARE_BID = re.compile(r"^(?:(?:i'?ll (?:go|say|do|bid)|i bid|make it|okay|ok|yeah|uh|um|fine|and|all right|alright|well)[,\s]+)*\$?\s*" + NUMBER + r"(?:\s+(?:dollars?|bucks?))?[.!?]*$", re.I)


def words(text: str) -> list:
    return re.findall(r"[a-z0-9']+", text.lower())


def same_words(a: str, b: str) -> bool:
    """Whether two readings are the same line: four words in five of each are in the other."""
    wa, wb = words(a), words(b)
    if not wa or not wb:
        return False
    sa, sb = set(wa), set(wb)
    return sum(1 for w in wa if w in sb) / len(wa) >= 0.8 and sum(1 for w in wb if w in sa) / len(wb) >= 0.8


def speech_gate(rate: int):
    """The ears script's own test for a voice (SpeechGate in whisper-live.py, beside this one)."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("whisper_live", os.path.join(os.path.dirname(os.path.abspath(__file__)), "whisper-live.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SpeechGate(rate)


def resample(audio, rate: int, to: int):
    if rate == to or not len(audio):
        return audio.astype(np.float32)
    positions = np.arange(0, len(audio), rate / to)
    return np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)


def read_track(path: str, start: float, end: float, squeeze: float):
    with wave.open(path) as track:
        rate = track.getframerate()
        channels = track.getnchannels()
        audio = np.frombuffer(track.readframes(track.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    audio = audio[int(start * rate) : int(end * rate) if end else len(audio)]
    audio = resample(audio, rate, RATE_IN)
    if squeeze <= 0:
        return audio
    # Shorten the long silences. A silence is anything the script's own test does not take for a voice.
    tenth = RATE_IN // 10
    count = len(audio) // tenth
    gate = speech_gate(RATE_IN)
    band = gate.band(audio)
    loud = [gate.hear(band[i * tenth : (i + 1) * tenth]) for i in range(count)]
    keep = np.ones(count, dtype=bool)
    most = int(squeeze * 10)
    i = 0
    while i < count:
        if loud[i]:
            i += 1
            continue
        j = i
        while j < count and not loud[j]:
            j += 1
        if j - i > most:
            keep[i + most // 2 : j - (most - most // 2)] = False
        i = j
    return np.concatenate([audio[i * tenth : (i + 1) * tenth] for i in range(count) if keep[i]] or [audio[:0]])


def lines_spoken(audio24) -> list:
    """Where his lines are on the track, by the ears script's own test for a voice."""
    audio = resample(audio24, RATE_IN, RATE)
    gate = speech_gate(RATE)
    band = gate.band(audio)
    talking = False
    loud_frames = 0
    quiet_frames = 0
    spoken = []
    line = {}
    for i in range(len(audio) // FRAME):
        loud = gate.hear(band[i * FRAME : (i + 1) * FRAME])
        if not talking:
            loud_frames = loud_frames + 1 if loud else 0
            if loud_frames >= 2:
                talking, quiet_frames = True, 0
                line = {"start": (i - 1) / 10, "end": (i + 1) / 10, "frames": min(3, i + 1)}
        else:
            line["frames"] += 1
            quiet_frames = 0 if loud else quiet_frames + 1
            if loud:
                line["end"] = (i + 1) / 10
            if quiet_frames >= 5:
                line["over"] = (i + 1) / 10  # the earliest moment a final reading could be made
                line["audio"] = line["frames"] * 100
                spoken.append(line)
                talking, loud_frames = False, 0
    return spoken


def burn(share: float, seconds: float) -> None:
    """Keep the graphics card busy for about this share of the time, for that long (0: until stopped)."""
    import glob
    import site

    # Let Windows find NVIDIA's libraries when they were installed with pip (as whisper-live.py does).
    folders = []
    for packages in site.getsitepackages() + [site.getusersitepackages()]:
        folders += glob.glob(os.path.join(packages, "nvidia", "*", "bin"))
    for folder in folders:
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(folder)
    if folders:
        os.environ["PATH"] = os.pathsep.join(folders) + os.pathsep + os.environ.get("PATH", "")
    from faster_whisper import WhisperModel

    # The small model, so that several of these fit on the card beside the ears: the card shares its time
    # between programs, and it is the number of programs asking that slows each one.
    model = WhisperModel("small.en", device="cuda", compute_type="float16", local_files_only=True)
    noise = (np.random.default_rng(1).standard_normal(RATE * 20) * 0.05).astype(np.float32)
    print(f"burning: reading 20 s of noise, busy about {int(share * 100)}% of the time (Ctrl+C to stop)", flush=True)
    until = time.time() + seconds if seconds else float("inf")
    while time.time() < until:
        began = time.time()
        list(model.transcribe(noise, language="en", beam_size=5, temperature=0.0, max_new_tokens=96, condition_on_previous_text=False, without_timestamps=True)[0])
        ran = time.time() - began
        time.sleep(ran * (1 - share) / max(share, 0.05))


def spread(values: list) -> str:
    if not values:
        return "none"
    ordered = sorted(values)
    pick = lambda share: ordered[min(len(ordered) - 1, int(len(ordered) * share))]
    return f"median {statistics.median(ordered):.2f}  p75 {pick(0.75):.2f}  p90 {pick(0.9):.2f}  worst {ordered[-1]:.2f}  (n {len(ordered)})"


def main() -> None:
    args = sys.argv[1:]
    extra = []
    if "--" in args:
        extra = args[args.index("--") + 1 :]
        args = args[: args.index("--")]

    def option(name: str, fallback: str) -> str:
        return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else fallback

    if "--burn" in args:
        burn(float(option("--burn", "0.6")), float(option("--for", "0")))
        return
    if not args or args[0].startswith("--"):
        sys.exit(__doc__)
    here = os.path.dirname(os.path.abspath(__file__))
    script = option("--script", os.path.join(here, "whisper-live.py"))
    audio = read_track(args[0], float(option("--from", "0")), float(option("--to", "0")), float(option("--squeeze", "0")))
    spoken = lines_spoken(audio)
    pcm = (np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes()
    label = option("--label", os.path.basename(script))
    print(f"{label}: {len(audio) / RATE_IN:.0f} s of track, {len(spoken)} lines of his on it", flush=True)

    # Nothing is fetched: a model that is not already on this computer is an error, not a download.
    child = subprocess.Popen(
        [sys.executable, script, str(RATE_IN), option("--model", "auto"), *extra],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=0,
        env={**os.environ, "HF_HUB_OFFLINE": "1"},
    )
    said = []
    ready = threading.Event()
    began = [0.0]

    def listen() -> None:
        for raw in child.stdout:
            try:
                line = json.loads(raw)
            except Exception:
                continue
            if line.get("ready"):
                print("  ears:", json.dumps(line), flush=True)
                ready.set()
            else:
                line["at"] = round(time.time() - began[0], 3) if began[0] else 0
                said.append(line)

    threading.Thread(target=listen, daemon=True).start()
    if not ready.wait(120):
        child.kill()
        sys.exit("the ears never said they were ready")
    began[0] = time.time()
    for sent in range(0, len(pcm), CHUNK * 2):
        # A piece of sound cannot be sent before its last moment has been spoken.
        due = began[0] + (sent / 2 + CHUNK) / RATE_IN
        wait = due - time.time()
        if wait > 0:
            time.sleep(wait)
        child.stdin.write(pcm[sent : sent + CHUNK * 2])
    # A second of quiet, so the last line is ended by silence and not by the track running out.
    child.stdin.write(bytes(RATE_IN * 2))
    time.sleep(3)
    child.stdin.close()
    child.wait(20)

    # Each final reading belongs to the line of his that ended before it and is as long as it says it read.
    at = 0
    pauses = []
    for line in said:
        if "text" not in line:
            continue
        if not line.get("final"):
            if line.get("pause"):
                pauses.append(line)
            continue
        # (A line of his that was read as nothing has no final reading: the next one said is not its own.)
        # and a tenth of a second either way in its length is the two of us cutting the sound into tenths
        # at slightly different moments.)
        could = [i for i in range(at, len(spoken)) if spoken[i]["over"] <= line["at"] + 0.15 and abs(spoken[i]["audio"] - line.get("audio", 0)) <= 110]
        if not could:
            continue
        pick = min(could, key=lambda i: (abs(spoken[i]["audio"] - line.get("audio", 0)), -i))
        his = spoken[pick]
        at = pick + 1
        his["text"] = line["text"]
        his["late"] = round(line["at"] - his["end"], 3)
        his["ms"] = line.get("ms")
        his["by"] = line.get("by")
        his["reused"] = bool(line.get("reused"))
        mine = [p for p in pauses if p["at"] >= his["start"]]
        his["pauses"] = [{"text": p["text"], "at": p["at"], "ms": p.get("ms"), "by": p.get("by")} for p in mine]
        his["pause_same"] = any(same_words(p["text"], line["text"]) for p in mine)
        pauses = []

    read = [line for line in spoken if "text" in line]
    short = [line for line in read if line["audio"] <= 1900]
    longer = [line for line in read if line["audio"] > 1900]
    talk = [line for line in read if len(words(line["text"])) >= 2 and not BARE_BID.match(line["text"].strip())]
    print(f"  final readings: {len(read)} of {len(spoken)} lines (the rest were too short or read as nothing)")
    print(f"  his last sound to the final, lines of 1.6 s or less at the pause: {spread([line['late'] for line in short])}")
    print(f"  his last sound to the final, longer lines:                        {spread([line['late'] for line in longer])}")
    covered = sum(1 for line in talk if line["pause_same"])
    print(f"  talk lines (2+ words, not a bare bid) with a pause reading of the same words first: {covered} of {len(talk)}" + (f" ({100 * covered // len(talk)}%)" if talk else ""))
    for kind, group in [
        ("final", [line for line in said if line.get("final") and not line.get("reused")]),
        ("reused final", [line for line in said if line.get("final") and line.get("reused")]),
        ("pause", [line for line in said if line.get("pause") and not line.get("final")]),
        ("in passing", [line for line in said if "text" in line and not line.get("final") and not line.get("pause")]),
    ]:
        ran = [line["ms"] / 1000 for line in group if line.get("ms") is not None]
        models = sorted({str(line.get("by")) for line in group if line.get("by")})
        print(f"  {kind:13s} readings ran: {spread(ran)}" + (f"  by {', '.join(models)}" if models else ""))
    warm = [line["warm"] for line in said if "warm" in line]
    if warm:
        print(f"  warm-up readings: {len(warm)}, median {statistics.median(warm):.0f} ms")
    out = option("--out", "")
    if out:
        with open(out, "w", encoding="utf8") as file:
            json.dump({"label": label, "spoken": spoken, "said": said}, file, indent=1, ensure_ascii=False)


if __name__ == "__main__":
    main()
