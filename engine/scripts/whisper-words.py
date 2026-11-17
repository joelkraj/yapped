"""
Transcribe one audio file on this computer with faster-whisper and print every word with its times.

  python whisper-words.py <audio file> [model]
  python whisper-words.py --check

Prints one line of JSON: {"words": [{"text", "start", "end"}], "device": "cuda" | "cpu", "model": "..."}.

With no model named it is medium, on the graphics card when that works and on the processor when it
does not (a missing NVIDIA library is the usual reason). large-v3-turbo keeps a few more of the words,
but its word times are about twice as far from the sound as medium's (measured against a paid service
on a real session), and cuts and captions go by the times. Name it to use it anyway.

--check prints {"ok": true} if faster-whisper can be loaded at all, and nothing is transcribed.
"""
import glob
import json
import os
import site
import sys


def find_nvidia() -> None:
    """Let Windows find NVIDIA's libraries when they were installed with pip (nvidia-cublas-cu12,
    nvidia-cudnn-cu12): they sit in the packages folder, where nothing looks for them by itself."""
    folders = []
    for packages in site.getsitepackages() + [site.getusersitepackages()]:
        folders += glob.glob(os.path.join(packages, "nvidia", "*", "bin"))
    for folder in folders:
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(folder)
    if folders:
        os.environ["PATH"] = os.pathsep.join(folders) + os.pathsep + os.environ.get("PATH", "")


def main() -> None:
    find_nvidia()
    try:
        from faster_whisper import WhisperModel
    except Exception as err:  # not installed, or broken
        print(json.dumps({"ok": False, "error": str(err)[:200]}))
        sys.exit(2)
    if len(sys.argv) > 1 and sys.argv[1] == "--check":
        print(json.dumps({"ok": True}))
        return
    if len(sys.argv) < 2:
        sys.exit("usage: whisper-words.py <audio file> [model]")
    audio = sys.argv[1]
    chosen = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "auto" else None
    # large-v3-turbo writes no capitals or punctuation unless it is shown some, and captions and
    # sentence-splitting need both. A hint given to every window does it. Carrying the previous text
    # forward does it too, but now and then sends the model into repeating itself.
    hint = "All right, let's do this. Am I Thanos? No! You're wrong, and you know it."

    def run(device: str, compute: str, name: str):
        model = WhisperModel(name, device=device, compute_type=compute)
        extra = {"hotwords": hint} if "turbo" in name else {}
        segments, _ = model.transcribe(audio, language="en", word_timestamps=True, vad_filter=True, condition_on_previous_text=False, **extra)
        words = []
        for segment in segments:  # the work happens as this is read
            for word in segment.words or []:
                text = word.word.strip()
                if text:
                    words.append({"text": text, "start": round(float(word.start), 3), "end": round(float(word.end), 3)})
        return words

    name = chosen or "medium"
    try:
        words, device = run("cuda", "float16", name), "cuda"
    except Exception:
        words, device = run("cpu", "int8", name), "cpu"
    print(json.dumps({"words": words, "device": device, "model": name}))


if __name__ == "__main__":
    main()
