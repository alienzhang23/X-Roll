import json
import sys


def emit(**value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def recognize(audio, directory, device, duration):
    from faster_whisper import WhisperModel

    model = WhisperModel(directory, device=device,
                         compute_type="float16" if device == "cuda" else "int8",
                         local_files_only=True)
    segments, info = model.transcribe(audio, task="transcribe", vad_filter=True, beam_size=3)
    result = []
    last_progress = 0
    for segment in segments:
        result.append(dict(start=segment.start, end=segment.end, text=segment.text))
        progress = min(99, max(0, int(segment.end / duration * 100)))
        if progress > last_progress:
            emit(progress=progress / 100)
            last_progress = progress
    emit(result=result, language=info.language)


if __name__ == "__main__":
    recognize(sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4]))

