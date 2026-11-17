"""
Transcribe one audio file on this computer with faster-whisper and print every word with its times.

  python whisper-words.py <audio file> [model]
  python whisper-words.py --check

Prints one line of JSON: {"words": [{"text", "start", "end"}], "device": "cuda" | "cpu", "model": "..."}.
The graphics card is used when it works; if it cannot be (a missing NVIDIA library is the usual reason)
the same model runs on the processor instead, which is slower but gives the same words.

--check prints {"ok": true} if faster-whisper can be loaded at all, and nothing is transcribed.
"""
import json
import sys


def main() -> None:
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
    name = sys.argv[2] if len(sys.argv) > 2 else "medium"

    def run(device: str, compute: str):
        model = WhisperModel(name, device=device, compute_type=compute)
        segments, _ = model.transcribe(audio, language="en", word_timestamps=True, vad_filter=True, condition_on_previous_text=False)
        words = []
        for segment in segments:  # the work happens as this is read
            for word in segment.words or []:
                text = word.word.strip()
                if text:
                    words.append({"text": text, "start": round(float(word.start), 3), "end": round(float(word.end), 3)})
        return words

    try:
        words, device = run("cuda", "float16"), "cuda"
    except Exception:
        words, device = run("cpu", "int8"), "cpu"
    print(json.dumps({"words": words, "device": device, "model": name}))


if __name__ == "__main__":
    main()
