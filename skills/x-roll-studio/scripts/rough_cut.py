"""Local rough cut. AI selects source ranges. The renderer owns all output times."""
import argparse
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import quote, urlsplit

FPS = 60


def run(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE).stdout


def probe(path):
    return json.loads(run("ffprobe", "-v", "error", "-show_streams", "-show_format",
                          "-of", "json", path))


def stream(info, kind):
    for s in info["streams"]:
        if s["codec_type"] == kind:
            return s
    raise ValueError(f"缺少 {kind} 流")


def save(path, data):
    with path.open("x", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2, allow_nan=False)


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def analyze(args):
    import numpy as np
    from faster_whisper import WhisperModel
    source = args.video.resolve(strict=True)
    info = probe(source)
    video, audio = stream(info, "video"), stream(info, "audio")
    duration = float(video.get("duration", info["format"]["duration"]))
    if abs(float(video.get("start_time", 0)) - float(audio.get("start_time", 0))) > .05:
        raise ValueError("音视频起点相差超过 50ms，请先校准同步")
    if args.work.exists():
        raise ValueError("请选择新工作目录")
    if not args.model or not Path(args.model).is_dir():
        raise ValueError("用 --model 指定本地多语言 faster-whisper 模型目录")
    model = WhisperModel(args.model, device="cpu", compute_type="int8", local_files_only=True)
    samples = np.frombuffer(run("ffmpeg", "-v", "error", "-i", source, "-map", "0:a:0",
                                "-ac", "1", "-ar", "16000", "-f", "f32le", "-"), dtype="<f4")
    # 10 ms windows locate quiet cuts independently of ASR punctuation.
    windows = samples[:len(samples)//160*160].reshape(-1, 160)
    quiet = np.sqrt(np.mean(windows ** 2, axis=1)) < 10 ** (-40 / 20)
    edges = np.flatnonzero(np.diff(np.r_[False, quiet, False])).reshape(-1, 2)
    pauses = [{"start": a/100, "end": b/100} for a, b in edges if b-a > 35]
    options = dict(language=args.language, condition_on_previous_text=False, word_timestamps=True)
    segments, _ = model.transcribe(samples, vad_filter=True, **options)
    words, cues = [], []
    for s in segments:
        cues.append(dict(start=s.start, end=s.end, text=s.text))
        for w in s.words or []:
            words.append(dict(start=w.start, end=w.end, text=w.word, probability=w.probability))
    # Recheck isolated takes without a prompt so a restart is less easily swallowed.
    checks = []
    start = 0
    for gap in pauses + [{"start": len(samples)/16000, "end": len(samples)/16000}]:
        end = gap["start"]
        if end - start >= .12 and pauses:
            clip = samples[max(0, round((start-.1)*16000)):round((end+.1)*16000)]
            parts, _ = model.transcribe(clip, vad_filter=False, **options)
            parts = list(parts)
            offset = max(0, start-.1)
            local_words = [dict(start=offset+w.start, end=offset+w.end, text=w.word)
                           for part in parts for w in part.words or []]
            checks.append(dict(start=start, end=end, text="".join(s.text for s in parts),
                               words=local_words))
        start = gap["end"]
    args.work.mkdir(parents=True)
    evidence = dict(source=str(source), sha256=digest(source), duration=duration,
                    words=words, cues=cues, pauses=pauses, checks=checks)
    save(args.work / "analysis.json", evidence)
    save(args.work / "plan.json", dict(speed=1.2, review=[], clips=[
        dict(start=0, end=duration, reason="待复核：整段保留")]))
    print(args.work / "plan.json")


def number(value):
    if type(value) not in (float, int) or not math.isfinite(value):
        raise ValueError(f"无效数值 {value!r}")
    return value


def timeline(plan, data):
    speed = number(plan["speed"])
    if not .5 <= speed <= 2 or not plan["clips"]:
        raise ValueError("速度需在 0.5～2 倍之间，至少保留一个片段")
    cuts, transcript, removed = [], [], []
    cursor, previous = 0, 0
    for item in plan["clips"]:
        start, end = number(item["start"]), number(item["end"])
        frames = round((end-start)*FPS/speed)
        if not previous <= start < end <= data["duration"] or frames < 2:
            raise ValueError(f"切点越界、重叠、乱序或过短 {item}")
        if not item.get("reason") or item["reason"].startswith("待复核"):
            raise ValueError("请先审核 plan.json 并填写每段保留理由")
        if start > previous:
            removed.append([previous, start])
        cuts.append(dict(item, firstFrame=cursor, endFrame=cursor+frames))
        def frame(t):
            return cursor + min(frames, max(0, round((t-start)*FPS/speed)))
        if "text" in item:
            groups = [item]
        else:
            groups = []
            for cue in data["cues"]:
                if cue["end"] <= start or cue["start"] >= end:
                    continue
                words = [w for w in data["words"] if max(start, cue["start"]) <=
                         (w["start"]+w["end"])/2 < min(end, cue["end"])]
                if words:
                    groups.append(dict(start=words[0]["start"], end=words[-1]["end"],
                                       text="".join(w["text"] for w in words)))
            for check in data["checks"]:
                if any(g["start"] < check["end"] and g["end"] > check["start"] for g in groups):
                    continue
                words = [w for w in check.get("words", []) if start <= (w["start"]+w["end"])/2 < end]
                if words:
                    groups.append(dict(start=words[0]["start"], end=words[-1]["end"],
                                       text="".join(w["text"] for w in words)))
            groups.sort(key=lambda g: g["start"])
        for group in groups:
            a, b = frame(group["start"]), frame(group["end"])
            if a < b and group["text"].strip():
                transcript.append(dict(start=a, end=b, text=group["text"].strip()))
        previous, cursor = end, cursor+frames
    if previous < data["duration"]:
        removed.append([previous, data["duration"]])
    return cuts, transcript, removed


def measure(path):
    result = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-vn",
                             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
                             "-f", "null", "-"], stderr=subprocess.PIPE)
    log = result.stderr.decode(errors="replace")
    if result.returncode:
        raise ValueError(log[-1500:])
    stats = json.loads(log[log.rindex("{"):])
    if not all(math.isfinite(float(stats[k])) for k in
               ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")):
        raise ValueError("音频过短或静音，无法可靠测量响度")
    return stats


def encode_clip(source, cut, speed, target):
    count = cut["endFrame"]-cut["firstFrame"]
    vf = (f"settb=AVTB,setpts=(PTS-STARTPTS)/{speed},fps={FPS},"
          f"tpad=stop_mode=clone:stop_duration=1,trim=end_frame={count},"
          "pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p")
    af = (f"asetpts=PTS-STARTPTS,aresample=48000,atempo={speed},"
          f"apad,atrim=end_sample={count*800}")
    run("ffmpeg", "-v", "error", "-xerror", "-ss", str(cut["start"]),
        "-t", str(cut["end"]-cut["start"]), "-i", source, "-map", "0:v:0", "-map", "0:a:0",
        "-vf", vf, "-af", af, "-c:v", "libx264", "-bf", "0", "-crf", "17",
        "-preset", "fast", "-c:a", "pcm_s16le", target)


def render(args):
    plan, data = load(args.plan), load(args.plan.parent / "analysis.json")
    source = Path(data["source"])
    cuts, cues, removed = timeline(plan, data)
    if digest(source) != data["sha256"]:
        raise ValueError("源文件已改变，请重新分析")
    args.out.mkdir(parents=True)
    with tempfile.TemporaryDirectory(dir=args.out) as folder:
        tmp = Path(folder)
        manifest = tmp / "clips.txt"
        with manifest.open("w", encoding="ascii") as f:
            for i, cut in enumerate(cuts):
                encode_clip(source, cut, plan["speed"], tmp / f"{i}.mov")
                f.write(f"file '{i}.mov'\nduration {(cut['endFrame']-cut['firstFrame'])/FPS:.9f}\n")
        joined = tmp / "joined.mov"
        run("ffmpeg", "-v", "error", "-xerror", "-f", "concat", "-i", manifest, "-c", "copy", joined)
        m = measure(joined)
        norm = ("loudnorm=I=-16:TP=-1.5:LRA=11:linear=true"
                f":measured_I={m['input_i']}:measured_TP={m['input_tp']}"
                f":measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}")
        output = tmp / "rough-cut.mp4"
        run("ffmpeg", "-v", "error", "-xerror", "-i", joined, "-c:v", "copy",
            "-af", norm, "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output)
        run("ffmpeg", "-v", "error", "-xerror", "-i", output, "-f", "null", "-")
        info = probe(output)
        v, a = stream(info, "video"), stream(info, "audio")
        frames = cuts[-1]["endFrame"]
        if (len(info["streams"]) != 2 or v["avg_frame_rate"] != "60/1" or int(v["nb_frames"]) != frames
                or abs(float(a["duration"])-frames/FPS) > .05):
            raise ValueError("输出轨道、帧数或音画时长不匹配")
        stats = measure(output)
        loudness, peak = float(stats["input_i"]), float(stats["input_tp"])
        report = dict(source=str(source), sha256=data["sha256"], sourceDuration=data["duration"],
                      speed=plan["speed"], fps=FPS, frames=frames, clips=cuts, removed=removed,
                      review=plan.get("review", []), outputSha256=digest(output),
                      duration=float(info["format"]["duration"]), width=v["width"], height=v["height"],
                      bitrate=int(info["format"]["bit_rate"]), lufs=loudness, truePeak=peak,
                      audioOK=abs(loudness+16)<=1 and peak<=-1)
        save(args.out / "timeline.json", report)
        save(args.out / "transcript.json", cues)
        output.rename(args.out / output.name)
        print(f"{args.out} | {frames} frames | {loudness} LUFS-I | {peak} dBTP")
        if not report["audioOK"]:
            raise ValueError("响度或峰值未达标，保留输出供复查")


def highlighted_cues(cues, path):
    # Agent picks exact phrases by cue index. Direct CLI use also recognizes names and figures.
    choices = load(path) if path.exists() else {}
    valid = {str(i) for i in range(len(cues))}
    if not isinstance(choices, dict) or not choices.keys() <= valid:
        raise ValueError("keywords.json 需要用转写序号作为键，从 0 开始")
    result = []
    for i, cue in enumerate(cues):
        text = cue["text"]
        phrase = choices.get(str(i))
        if phrase is not None and (not isinstance(phrase, str) or not phrase.strip()
                                   or phrase not in text or re.search(r"[{}<>\[\]]", phrase)):
            raise ValueError(f"第 {i} 条关键词必须是原文中的连续短语")
        if not re.search(r"\{[^{}]+\}|\[[^\[\]]+\]|<[^<>]+>", text):
            if str(i) not in choices:
                match = re.search(r"\d+(?:\.\d+)?(?:%|％|倍|元|秒|分钟|万|亿)?|"
                                  r"(?<![A-Za-z])[A-Z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)+|"
                                  r"(?<![A-Za-z])[A-Z]{2,}[a-zA-Z0-9]*", text)
                phrase = match.group() if match else None
            if phrase:
                text = text.replace(phrase, "{"+phrase+"}", 1)
        result.append(dict(cue, text=text))
    return result


def project(args):
    root = args.out
    output = root / "rough-cut.mp4"
    target = root / "rough-cut.xroll.json"
    if target.exists():
        raise ValueError("工程已存在，拒绝覆盖")
    report = load(root / "timeline.json")
    cues = load(root / "transcript.json")
    if not args.no_captions:
        if not cues:
            raise ValueError("没有可用转写，请先核对剪后口播时间码")
        cues = highlighted_cues(cues, root / "keywords.json")
        if not any(re.search(r"\{[^{}]+\}", c["text"]) for c in cues):
            raise ValueError("未找到高亮词，请根据口播在 keywords.json 中指定关键词")
    if not report["audioOK"] or digest(output) != report["outputSha256"]:
        raise ValueError("音频未达标或视频已改变")
    base = urlsplit(os.getenv("XROLL_URL") or os.getenv("CUEROLL_URL") or "http://127.0.0.1:5173")
    if base.scheme != "http" or base.hostname not in ("localhost", "127.0.0.1") or base.username:
        raise ValueError("仅支持本机 X-Roll HTTP 服务")

    def post(route, body, size, kind):
        conn = http.client.HTTPConnection(base.hostname, base.port or 80, timeout=900)
        try:
            conn.request("POST", "/api/"+route, body, {"Content-Type": kind, "Content-Length": str(size)})
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError(f"X-Roll {response.status} {response.read(400)!r}")
            return json.load(response)
        finally:
            conn.close()

    with output.open("rb") as f:
        media = post("upload/video?name="+quote(output.name), f, output.stat().st_size, "application/octet-stream")
    if media["rate"]["num"] != FPS*media["rate"]["den"] or media["frames"] != report["frames"]:
        raise ValueError("X-Roll 导入帧率或时长不匹配")
    payload = dict(version=1, media=media, width=media["width"], height=media["height"],
                   rate=media["rate"], tracks=["B-roll 1", "B-roll 2"], cards=[],
                   subtitles=[dict(cue, id=f"speech-{i}") for i, cue in enumerate(cues)],
                   captionStyle=dict(enabled=not args.no_captions, preset="box", fontSize=44, bottomMargin=8, maxLines=2))
    body = json.dumps(payload, ensure_ascii=False).encode()
    checked = post("project", body, len(body), "application/json")
    if (checked["media"]["id"] != media["id"] or checked["subtitles"] != payload["subtitles"]
            or checked["captionStyle"]["enabled"] != payload["captionStyle"]["enabled"]):
        raise ValueError("工程校验失败")
    save(target, checked)
    print(target)


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(required=True)
    analyze_cmd = sub.add_parser("analyze")
    analyze_cmd.add_argument("video", type=Path)
    analyze_cmd.add_argument("work", type=Path)
    analyze_cmd.add_argument("--model", default=os.getenv("XROLL_ASR_MODEL_DIR"))
    analyze_cmd.add_argument("--language", default="zh")
    analyze_cmd.set_defaults(func=analyze)
    render_cmd = sub.add_parser("render")
    render_cmd.add_argument("plan", type=Path)
    render_cmd.add_argument("out", type=Path)
    render_cmd.set_defaults(func=render)
    project_cmd = sub.add_parser("project")
    project_cmd.add_argument("out", type=Path)
    project_cmd.add_argument("--no-captions", action="store_true", help="仅保留内部定位文字")
    project_cmd.set_defaults(func=project)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, ImportError, subprocess.CalledProcessError) as exc:
        sys.exit(f"粗剪失败：{exc}")
