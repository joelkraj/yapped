"""
Listen to a microphone as it is spoken into, and say what has been said so far, a few times a second.

  python whisper-live.py <sample rate of the audio coming in> [model] [--fast=small.en] [--hotwords=Am I Thor or Hulk? Do I?]

Raw 16-bit mono audio is written to this script's standard input as it arrives. It prints one line of
JSON at a time:

  {"ready": true, "device": "cuda", "model": "medium", "fast": "small.en"}   once, when it can listen
  {"text": "do you remember what grade", "final": false, "by": "small.en"}   while someone is talking
  {"text": "do you remember what grade I got", "final": false, "pause": true, "by": "medium"}   at a pause
  {"text": "do you remember what grade I got", "final": true, "reused": true, "ms": 0}   when they stop
  {"text": "", "final": true, "nothing": true, "by": "medium"}   when they stop, and what was said for the line was no words
  {"error": "CUDA failed with error out of memory", "by": "medium"}   a reading that could not be made

Every reading also says where its time went (see `timing` below) and how sure the model was of it.

This is not the transcript anyone reads. It exists so the producer knows what the creator is saying
BEFORE they finish, which the voice service does not tell it: a memory can then reach the cohost in
time for its answer. So it favours being quick over being exact, and re-reads the whole sentence so
far each time instead of keeping a careful running text.

Two models listen when the graphics card has room for both. The small one (--fast, small.en unless it
is 'off') makes every reading that has to be quick: the sentence so far while they talk, and a line of
1.6 s or less at its pause. The main one reads a longer line at its pause. The reading at the pause is
the final reading too when nothing but quiet follows and its model was sure of it; a line it was unsure
of is read once more when it is over, by the main model (not when the main model made it and the quiet
that ends the line was already queued: see pause_final). In his real sessions the main model alone took
380 to 640 ms a reading (104 ms on an idle card), every line was read twice, and a line was final 1.1 s
after his last sound when it was short and 1.7 s when it was long (three sessions, 2026-11-25). The
small model takes 47 ms on a short line. 'tiny' read his "$1." as "Wonderland" and is never loaded.

Measured the same day by replaying his recorded microphone (engine/scripts/ears-replay.py), from his
last sound to the final reading, median, short lines then longer ones: on an idle card 0.64 and 0.69 s
before, 0.53 and 0.52 s now (three sessions, 131 lines); with the card kept as busy as it was in those
sessions 0.99 and 1.59 s before, 0.53 and 0.99 s now (two sessions, 86 lines), and a reading at the
pause with the line's words on 54 of 57 talk lines where it was 30. All 26 bare bids in the replays,
and all 16 in the 59-line sample the change was planned on, read as the same amount as before.

--hotwords is a hint for a session whose names matter (the Who Am I deck's, inside the question a guess
is asked as: see whoAmIHotwords in engine/src/live/ears.ts). Whisper leans towards what is in it, so it
goes only with the reading of a short line, where a guess is. The auction is given none: a hint made
of bids made small.en read "Yup." as "Nope.".
"""
import glob
import json
import os
import site
import subprocess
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


# What the small model needs free on the graphics card before it is loaded beside the main one. It
# takes 456 MB there (small.en beside medium's 2.2 GB, float16, after 46 readings, 2026-11-25); the
# rest is left for whatever else grows during a session. The check is made here and not left to the
# load failing, because on Windows a full card does not refuse: it spills into ordinary memory, and
# every reading of both models (and the camera cut-out beside them) goes slow.
FAST_ROOM_MB = 1200


def card_room_mb():
    """How much memory the graphics card has free, in MB, or None when it will not say."""
    try:
        asked = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5)
        return int(asked.stdout.strip().splitlines()[0])
    except Exception:
        return None


# The test for a voice is the producer's own (engine/src/live/mic-voice.ts, where the measurements
# are): speech, not the room. It used to be loudness against a room level that moved only while nobody
# talked. From the second game of 2026-11-27 a low rumble on his microphone (a fan, or air on it, below
# 300 Hz) was over that bar nearly all the time: a line ran on until the rumble dipped, and Whisper wrote
# the rumble down as "you" and "Thank you." 30 times in one game (2026-11-27T19-46-20). So the level is
# taken above 250 Hz, against the quietest tenth of the last six seconds and a tenth of his own voice.
SPEECH_FROM_HZ = 250
ROOM_WINDOW = 0.02  # s: the gaps between words are this short, and they keep the room's level honest under talk
ROOM_SPAN = 6.0  # s
ROOM_SHARE = 0.1
ABOVE_ROOM = 4
QUIETEST_VOICE = 0.006
VOICE_AT_MOST = 0.02


class SpeechGate:
    """Whether a tenth of a second of the microphone is his voice. Sound goes through `band` as it
    arrives (the filter keeps its state from piece to piece), and each frame of that is judged by `hear`
    in turn; `voice` judges one ahead without counting it."""

    def __init__(self, rate: int):
        import math

        import numpy as np

        self.np = np
        # A fourth-order Butterworth high-pass: two second-order sections (RBJ's cookbook), as in mic-voice.ts.
        # Run in plain Python, under a millisecond a tenth of a second. (scipy's took a second to load, and
        # loaded, it changed how the sound sent in reached this script: an ears test that rests on that
        # timing failed 7 runs in 30 with it, and 1 in 30 without, as before.)
        self.sections = []
        for q in (0.5412, 1.3066):
            w = 2 * math.pi * SPEECH_FROM_HZ / rate
            alpha = math.sin(w) / (2 * q)
            cos = math.cos(w)
            a0 = 1 + alpha
            self.sections.append(((1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0, -2 * cos / a0, (1 - alpha) / a0))
        self.state = [[0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]]  # x1, x2, y1, y2 of each section
        self.window = max(1, int(round(rate * ROOM_WINDOW)))
        # It starts as a quiet room, so the first seconds are not taken for silence whatever is said in them.
        self.windows = np.full(int(round(ROOM_SPAN / ROOM_WINDOW)), 0.002)
        self.next = 0
        self.partial = np.zeros(0)
        self.room = 0.002
        self.voice_level = 0.04

    def band(self, audio):
        """The speech band of the next piece of sound."""
        np = self.np
        if not len(audio):
            return audio
        out = audio.astype(np.float64).tolist()
        for (b0, b1, b2, a1, a2), state in zip(self.sections, self.state):
            x1, x2, y1, y2 = state
            for i, x in enumerate(out):
                y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
                x2, x1, y2, y1 = x1, x, y1, y
                out[i] = y
            state[:] = [x1, x2, y1, y2]
        return np.array(out, dtype=np.float32)

    def voice_at(self) -> float:
        """The quietest sound that is his voice: a tenth of how loud he runs, between 0.006 and 0.02."""
        return min(VOICE_AT_MOST, max(QUIETEST_VOICE, self.voice_level * 0.1))

    def level(self, band) -> float:
        return float(self.np.sqrt(self.np.mean(band * band))) if len(band) else 0.0

    def voice(self, band) -> bool:
        return self.level(band) >= max(QUIETEST_VOICE, self.room * ABOVE_ROOM, self.voice_at())

    def hear(self, band) -> bool:
        np = self.np
        joined = np.concatenate([self.partial, band])
        whole = len(joined) // self.window
        for at in range(whole):
            piece = joined[at * self.window : (at + 1) * self.window]
            self.windows[self.next] = float(np.sqrt(np.mean(piece * piece)))
            self.next = (self.next + 1) % len(self.windows)
        self.partial = joined[whole * self.window :]
        level = self.level(band)
        self.voice_level = max(level, self.voice_level * 0.9995)
        share = int(len(self.windows) * ROOM_SHARE)
        self.room = float(np.partition(self.windows, share)[share])
        return self.voice(band)


def main() -> None:
    find_nvidia()
    import numpy as np
    from faster_whisper import WhisperModel

    plain = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    named = dict(arg[2:].split("=", 1) for arg in sys.argv[1:] if arg.startswith("--") and "=" in arg)
    rate_in = int(plain[0]) if plain else 24000
    wanted = plain[1] if len(plain) > 1 and plain[1] != "auto" else None
    hotwords = named.get("hotwords", "").strip() or None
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
    # The small model beside it, for the readings that have to be quick. Without it (switched off, not
    # on this computer, no room on the card, or no card at all) the main model makes every reading, as
    # it did before 2026-11-25. It is only ever taken from this computer's own store, never fetched.
    fast_name = named.get("fast", "small.en").strip() or "small.en"
    if "tiny" in fast_name:
        fast_name = "small.en"  # 'tiny' read his "$1." as "Wonderland" (59 of his lines, 2026-11-25)
    fast = None
    no_fast = ""
    if fast_name == "off":
        no_fast = "switched off"
    elif fast_name == name:
        no_fast = "the main model is that model"
    elif device != "cuda":
        no_fast = "no graphics card"
    else:
        room = card_room_mb()
        if room is not None and room < FAST_ROOM_MB:
            no_fast = f"{room} MB free on the graphics card"
        else:
            try:
                fast = WhisperModel(fast_name, device="cuda", compute_type="float16", local_files_only=True)
                list(fast.transcribe(np.zeros(16000, dtype=np.float32), language="en", beam_size=1)[0])
            except Exception as err:
                fast, no_fast = None, f"{fast_name} would not load ({str(err)[:80]})"
    say(ready=True, device=device, model=name, **({"fast": fast_name} if fast else {"no_fast": no_fast}))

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

    gate = SpeechGate(RATE)  # whether a frame is his voice
    utterance = np.zeros(0, dtype=np.float32)
    pending = np.zeros(0, dtype=np.float32)
    pending_band = np.zeros(0, dtype=np.float32)  # the speech band of the same sound, frame for frame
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
    # What the reading at their latest pause said, how much sound it had read, and which model made it.
    # If nothing louder than the room follows, the line ended at that pause and this IS the final
    # reading: reading the same sound again three tenths of a second later cost a whole second reading
    # (535 to 612 ms in his sessions of 2026-11-25) for the same words.
    pause_text = ""
    pause_len = 0
    pause_made = {}
    read_by = name  # the model that made the reading just finished
    read_logprob = 0.0  # and how sure it said it was: the average log-probability of its words, 0 is certain
    # A pause's reading stands as the final one only when its model was at least this sure of it. An
    # unsure one is still said at the pause, as every pause's reading always was, and the line is then
    # read again when it is over, by the main model with the half second of quiet behind it: the final
    # reading every line had before 2026-11-25.
    #
    # Measured on 234 of his short lines from 18 sessions, the small model at the pause: one in five
    # falls under this, and the misreads that would cost a game are among them ("Yup." read as "Nope"
    # at -1.19, "Eight." as "Kate." at -1.22, "Fuck." as "Ah" at -1.43; and in a replayed session
    # "Seven." as "of seven.", which is no bid, at -0.66). Held to it, the two models read his 60 bare
    # bids as well as the main model alone (58 against 57) and turned none of his 44 yes-or-no answers
    # into its opposite; with every pause reading taken as final, one "Yup." became "Nope". A bare
    # number is often under it while being right ("6" at -0.90: the model is torn between "6" and
    # "Six."), which costs that line nothing at the pause, where its bid is taken, and only the speed
    # of its final.
    SURE = -0.6
    # Whether the pause just read had the quiet that ends its line already queued behind it (see the
    # reading at the pause).
    pause_final = False
    # A reading the main model cannot make (the card out of room) loses that reading and not the ears:
    # it used to end this script, and on the chain nothing else hears him (2026-11-25). This many in a
    # row and the ears end themselves instead, for the engine to open them again (see keepEars in
    # engine/src/live/ears.ts): a new process gets this one's room on the card back, or falls back to
    # the processor. The number is a guess, about two seconds of his talk; nothing measured it.
    GIVE_UP_AFTER = 5
    failed = 0

    def made() -> dict:
        return {"by": read_by, "logprob": round(read_logprob, 2)}

    def timing(began: float, audio) -> dict:
        """Where the time went for one reading: how long it ran, how much sound it read, how long their
        voice had been quiet when it was started, and how much sound had piled up unread behind it.
        `quiet` plus `behind` is how long after their last sound the reading is said."""
        with lock:
            waiting = len(incoming) / 2 / rate_in
        return {
            "ms": int((time.time() - began) * 1000),
            "audio": int(len(audio) / RATE * 1000),
            "quiet": quiet_frames * 100,
            "behind": int((waiting + len(pending) / RATE) * 1000),
        }

    def transcribe(audio, quickly: bool = False, hinted: bool = False) -> str:
        # One pass at temperature 0 and a cap on length. Left to its defaults the decoder retries a hard
        # stretch (a shout) at rising temperatures, and one slow decode stops everything behind it: the
        # ears once went quiet for 17 seconds and then delivered two stale sentences.
        #
        # `hinted` gives the reading the session's hotwords, and only the reading of a whole short line
        # (at its pause, or when it is over) is given them. That is where a guess is ("Am I Thor?" is
        # 1.3 to 1.9 s), and on 75 short lines of five Who Am I sessions the hint mended twelve and
        # harmed none ("At my door." became "Am I Thor?", and all nine "and my" became "Am I"). Given
        # to the main model on his 80 longer lines it replaced two mumbled answers with words of its
        # own ("Do I?", "I don't know."), so a long line and the sentence so far are read without it
        # (2026-11-25).
        nonlocal last_decode_at, fast, read_by, read_logprob, failed
        last_decode_at = time.time()
        audio = audio[-RATE * 20 :]
        # The cap goes by how much sound there is: nobody says more than ten word-pieces a second, and a
        # short sound the model starts inventing a sentence for is stopped after a dozen.
        cap = min(96, 12 + 10 * len(audio) // RATE)

        def read(reader) -> str:
            nonlocal read_logprob
            segments, _ = reader.transcribe(
                audio,
                language="en",
                beam_size=1,
                temperature=0.0,
                max_new_tokens=cap,
                no_speech_threshold=0.6,
                condition_on_previous_text=False,
                without_timestamps=True,
                hotwords=hotwords if hinted else None,
            )
            segments = list(segments)  # the work happens as this is read
            read_logprob = min([float(getattr(segment, "avg_logprob", 0.0)) for segment in segments] or [0.0])
            return " ".join(segment.text.strip() for segment in segments).strip()

        if quickly and fast is not None:
            try:
                read_by = fast_name
                return read(fast)
            except Exception as err:
                # The small model has failed in the middle of a session (the card ran out of room): it
                # is let go, and the main model makes every reading from here on.
                fast = None
                say(no_fast=str(err)[:120] or "it stopped")
        read_by = name
        try:
            text = read(model)
        except Exception as err:
            failed += 1
            say(error=str(err)[:120] or "it stopped", by=name)
            if failed >= GIVE_UP_AFTER:
                sys.exit(3)
            return ""
        failed = 0
        return text

    # The sound still waiting counts too: the pause's reading is made with frames left behind it, and a
    # stream that ends there (a test, a replay) is owed the final reading of its last line.
    while not closed.is_set() or len(incoming) or len(pending) >= FRAME:
        with lock:
            taken = bytes(incoming)
            incoming.clear()
        if taken:
            fresh = resample(taken)
            pending = np.concatenate([pending, fresh])
            pending_band = np.concatenate([pending_band, gate.band(fresh)])
        while len(pending) >= FRAME:
            frame, pending = pending[:FRAME], pending[FRAME:]
            band, pending_band = pending_band[:FRAME], pending_band[FRAME:]
            loud = gate.hear(band)
            if not talking:
                lead = np.concatenate([lead, frame])[-FRAME * 3 :]
                loud_frames = loud_frames + 1 if loud else 0
                if loud_frames >= 2:
                    talking, quiet_frames, utterance, last_len, last_text = True, 0, lead.copy(), 0, ""
                    end_read, pause_text = False, ""
                    warm_now = time.time() - last_decode_at > 1.0
            else:
                utterance = np.concatenate([utterance, frame])
                quiet_frames = 0 if loud else quiet_frames + 1
                if loud:
                    end_read = False
                    pause_text = ""  # they went on: what was read at that pause is not the whole line
                elif quiet_frames == 2 and not end_read:
                    # Their voice has just stopped. Read what there is now, without waiting for the half
                    # second that makes it final: "Seven." was first read 0.6 to 0.8 s after it was said
                    # (a short utterance got no reading at all until it was over), which is too late to
                    # tell the voice service they have finished before it works that out by itself.
                    end_read, read_now = True, True
                    # And read it before anything else waiting is looked at. A reading that was running
                    # when they stopped leaves the rest of the quiet queued up behind it; taken in one
                    # go, that ran straight on to the final and the pause was never read (no reading at
                    # the pause with the line's words on 60% of his talk lines, 2026-11-25).
                    break
                if quiet_frames >= 5:  # half a second of quiet: they have stopped (it was 0.7, and every move waited for it)
                    began = time.time()
                    if pause_text and (pause_made["logprob"] >= SURE or pause_final) and len(utterance) - pause_len <= FRAME * 4:
                        # Nothing but quiet since the pause was read, by a model sure of it: those words are the line.
                        say(text=pause_text, final=True, reused=True, **pause_made, **timing(began, utterance))
                    else:
                        # (1.9 s here is the 1.6 s of a short line at its pause, and the quiet since.)
                        text = transcribe(utterance, False, len(utterance) <= RATE * 1.9) if len(utterance) > RATE * 0.4 else ""
                        if text:
                            say(text=text, final=True, **made(), **timing(began, utterance))
                        elif last_text:
                            # Words were said for this line (small.en wrote a sigh as "Sigh.", a laugh as
                            # "Haha") and the main model hears none in it: an empty final says so, so the
                            # session does not wait on one that never comes (2026-11-25).
                            say(text="", final=True, nothing=True, by=read_by, **timing(began, utterance))
                    talking, loud_frames, lead, read_now = False, 0, np.zeros(0, dtype=np.float32), False
                    pause_text = ""
        if warm_now and not read_now:
            began = time.time()
            transcribe(np.concatenate([utterance, np.zeros(RATE // 2, dtype=np.float32)]), True)
            say(warm=int((time.time() - began) * 1000), by=read_by)
        warm_now = False  # with a pause to read already, that reading is what wakes the card
        if read_now and talking and len(utterance) > RATE * 0.4:
            # Running behind, the sound after this pause may already be here. If it shows they went on,
            # the pause is over: a reading of it would be thrown away, and would put everything queued
            # behind it later still.
            ahead = [pending_band[at : at + FRAME] for at in range(0, min(len(pending_band), FRAME * 3) - FRAME + 1, FRAME)]
            if not any(gate.voice(frame) for frame in ahead):
                last_read_at, last_len = time.time(), len(utterance)
                began = time.time()
                # A line of 1.6 s or less is the small model's, and a longer one the main model's. A bid
                # in this reading goes on the board at once, and when its model is sure of it this is
                # the reading the line is known by.
                short = len(utterance) <= RATE * 1.6
                text = transcribe(utterance, short, short)
                if text:
                    # Sent even when it reads the same as before: what matters is that it is the end of what they said.
                    last_text = text
                    pause_text, pause_len, pause_made = text, len(utterance), made()
                    # Behind, with the quiet that ends the line already here, a main-model reading is
                    # the final one sure or not: reading it again is the same model on the same words
                    # with 0.3 s more quiet, one whole reading later (2026-11-25). The small model's
                    # unsure reading is still read again, by the other model.
                    pause_final = len(ahead) == 3 and read_by == name
                    say(text=text, final=False, pause=True, **made(), **timing(began, utterance))
        read_now = False
        # While they are still talking: read the sentence so far, about twice a second. Not in the
        # tenth of a second after their voice drops: if that is a pause, its reading must not find the
        # card busy with this one.
        if talking and quiet_frames == 0 and len(utterance) - last_len >= RATE * 0.5 and time.time() - last_read_at >= 0.45 and len(utterance) > RATE * 0.8:
            last_read_at, last_len = time.time(), len(utterance)
            began = time.time()
            text = transcribe(utterance, True)
            if text and text != last_text:
                last_text = text
                say(text=text, final=False, **made(), **timing(began, utterance))
        time.sleep(0.02)


if __name__ == "__main__":
    main()
