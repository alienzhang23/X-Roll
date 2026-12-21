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


def audio_dbfs(path):
    """Extract 16kHz mono float32 samples and 10ms RMS dBFS curve."""
    import numpy as np
    raw = run("ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0",
              "-ac", "1", "-ar", "16000", "-f", "f32le", "-")
    samples = np.frombuffer(raw, dtype="<f4")
    windows = samples[:len(samples)//160*160].reshape(-1, 160)
    rms = np.sqrt(np.mean(windows ** 2, axis=1))
    dbfs = 20.0 * np.log10(np.maximum(rms, 1e-9))
    return samples, dbfs


def adaptive_threshold(dbfs):
    """Compute adaptive pause threshold from 15th/90th dBFS percentiles."""
    import numpy as np
    if len(dbfs) == 0:
        return dict(noiseFloorDb=-60.0, speechDb=-20.0, pauseThresholdDb=-40.0)
    noise_p15 = float(np.percentile(dbfs, 15))
    speech_p90 = float(np.percentile(dbfs, 90))
    if speech_p90 - noise_p15 >= 8.0:
        thresh = min(speech_p90 - 8.0, max(-40.0, noise_p15 + 8.0))
    else:
        thresh = min(-12.0, max(-40.0, speech_p90 - 6.0))
    return dict(noiseFloorDb=round(noise_p15, 2), speechDb=round(speech_p90, 2),
                pauseThresholdDb=round(thresh, 2))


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
    samples, dbfs = audio_dbfs(source)
    audio_stats = adaptive_threshold(dbfs)
    thresh = audio_stats["pauseThresholdDb"]
    # 10 ms windows locate quiet cuts using adaptive noise floor.
    quiet = dbfs < thresh
    edges = np.flatnonzero(np.diff(np.r_[False, quiet, False])).reshape(-1, 2)
    pauses = [
        dict(start=round(int(a)/100, 2), end=round(int(b)/100, 2), duration=round(int(b-a)/100, 2))
        for a, b in edges if b - a >= 20
    ]
    options = dict(language=args.language, condition_on_previous_text=False, word_timestamps=True)
    segments, _ = model.transcribe(samples, vad_filter=True, **options)
    words, cues = [], []
    for s in segments:
        cues.append(dict(start=s.start, end=s.end, text=s.text))
        for w in s.words or []:
            words.append(dict(start=w.start, end=w.end, text=w.word, probability=w.probability))
    # Recheck isolated takes without a prompt so a restart is less easily swallowed.
    checks = []
    start = 0.0
    prev_gap = 0.12
    total_dur = len(samples) / 16000.0
    for gap in pauses + [dict(start=total_dur, end=total_dur, duration=0.0)]:
        end = gap["start"]
        gap_after = gap["duration"]
        if end - start >= .10 and pauses:
            pad_l = min(0.06, prev_gap / 2.0)
            pad_r = min(0.06, gap_after / 2.0) if gap_after > 0 else 0.06
            clip_s = max(0.0, start - pad_l)
            clip_e = min(total_dur, end + pad_r)
            clip = samples[round(clip_s * 16000):round(clip_e * 16000)]
            parts, _ = model.transcribe(clip, vad_filter=False, **options)
            parts = list(parts)
            local_words = [dict(start=round(clip_s+w.start, 2), end=round(clip_s+w.end, 2), text=w.word)
                           for part in parts for w in part.words or []]
            seg_db = dbfs[int(round(start * 100)):int(round(end * 100))]
            max_db = round(float(np.max(seg_db)), 1) if len(seg_db) else -99.0
            mean_db = round(float(np.mean(seg_db)), 1) if len(seg_db) else -99.0
            checks.append(dict(start=round(start, 2), end=round(end, 2),
                               text="".join(s.text for s in parts), words=local_words,
                               maxDb=max_db, meanDb=mean_db,
                               gapBefore=round(prev_gap, 2), gapAfter=round(gap_after, 2)))
        start = gap["end"]
        prev_gap = gap_after

    # Detect Whisper swallowing/stutter suspects for agent review.
    suspects = []
    for w in words:
        dur = w["end"] - w["start"]
        if (len(w["text"].strip()) <= 2 and dur >= 0.45) or dur >= 0.65:
            wa = max(0, int(round(w["start"] * 100)))
            wb = min(len(dbfs), int(round(w["end"] * 100)))
            seg = dbfs[wa:wb]
            act = round(float(np.mean(seg > thresh)), 2) if len(seg) else 0.0
            dip_edges = np.flatnonzero(np.diff(np.r_[False, seg < thresh, False])).reshape(-1, 2) if len(seg) else []
            dips = [(int(x), int(y)) for x, y in dip_edges if y - x >= 12]
            entry = dict(type="long_word", start=round(w["start"], 2), end=round(w["end"], 2),
                         duration=round(dur, 2), text=w["text"], activeRatio=act)
            if dips:
                dx, dy = max(dips, key=lambda p: p[1] - p[0])
                entry["dip"] = [round((wa + dx) / 100, 2), round((wa + dy) / 100, 2)]
            suspects.append(entry)

    hallucination_kws = ("字幕", "索兰娅", "请不吝点赞", "谢谢观看", "订阅", "Amara")
    for ck_idx, ck in enumerate(checks):
        ca = max(0, int(round(ck["start"] * 100)))
        cb = min(len(dbfs), int(round(ck["end"] * 100)))
        seg = dbfs[ca:cb]
        if len(seg):
            dip_edges = np.flatnonzero(np.diff(np.r_[False, seg < thresh, False])).reshape(-1, 2)
            for dx, dy in dip_edges:
                if dx < 5 or dy > len(seg) - 5:
                    continue
                if 12 <= dy - dx < 20:
                    ds, de = round((ca + int(dx)) / 100, 2), round((ca + int(dy)) / 100, 2)
                    entry = dict(type="internal_dip", checkIndex=ck_idx,
                                 start=ds, end=de, duration=round((int(dy) - int(dx)) / 100, 2))
                    if ds - ck["start"] >= 0.25 and ck["end"] - de >= 0.25:
                        l_clip = samples[round(max(0.0, ck["start"] - 0.04) * 16000):round(ds * 16000)]
                        r_clip = samples[round(de * 16000):round(min(total_dur, ck["end"] + 0.04) * 16000)]
                        l_parts, _ = model.transcribe(l_clip, vad_filter=False, **options)
                        r_parts, _ = model.transcribe(r_clip, vad_filter=False, **options)
                        entry["leftText"] = "".join(s.text for s in l_parts).strip()
                        entry["rightText"] = "".join(s.text for s in r_parts).strip()
                    suspects.append(entry)
        if ck["maxDb"] < audio_stats["speechDb"] - 8.0 or any(kw in ck["text"] for kw in hallucination_kws):
            suspects.append(dict(type="possible_hallucination", checkIndex=ck_idx,
                                 start=ck["start"], end=ck["end"], maxDb=ck["maxDb"], text=ck["text"].strip()))

    wmask = np.zeros(len(dbfs), dtype=bool)
    for w in words:
        wmask[max(0, int(round((w["start"] - 0.10) * 100))):min(len(dbfs), int(round((w["end"] + 0.10) * 100)))] = True
    gap_mask = (~wmask) & (dbfs > thresh + 4.0)
    gap_edges = np.flatnonzero(np.diff(np.r_[False, gap_mask, False])).reshape(-1, 2)
    for a, b in gap_edges:
        if b - a >= 12:
            suspects.append(dict(type="high_energy_gap", start=round(int(a)/100, 2), end=round(int(b)/100, 2),
                                 duration=round(int(b-a)/100, 2), maxDb=round(float(np.max(dbfs[a:b])), 1)))

    args.work.mkdir(parents=True)
    evidence = dict(source=str(source), sha256=digest(source), duration=duration,
                    audioStats=audio_stats, words=words, cues=cues,
                    pauses=pauses, checks=checks, suspects=suspects)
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
        import numpy as np
        _, out_dbfs = audio_dbfs(output)
        out_stats = adaptive_threshold(out_dbfs)
        out_thresh = out_stats["pauseThresholdDb"]
        seams = []
        for i in range(1, len(cuts)):
            t_seam = cuts[i]["firstFrame"] / FPS
            idx = int(round(t_seam * 100))
            s_peak = round(float(np.max(out_dbfs[max(0, idx-3):min(len(out_dbfs), idx+3)])), 1) if len(out_dbfs) else -99.0
            l_idx = idx
            while l_idx > 0 and out_dbfs[l_idx - 1] < out_thresh:
                l_idx -= 1
            r_idx = idx
            while r_idx < len(out_dbfs) and out_dbfs[r_idx] < out_thresh:
                r_idx += 1
            q_gap = round((r_idx - l_idx) / 100.0, 2)
            seams.append(dict(index=i, time=round(t_seam, 2), seamPeakDb=s_peak,
                              quietGap=q_gap, ok=(s_peak <= out_thresh + 3.0 and 0.14 <= q_gap <= 0.65)))
        bad_seams = sum(1 for sm in seams if not sm["ok"])
        report = dict(source=str(source), sha256=data["sha256"], sourceDuration=data["duration"],
                      speed=plan["speed"], fps=FPS, frames=frames, clips=cuts, removed=removed,
                      review=plan.get("review", []), outputSha256=digest(output),
                      duration=float(info["format"]["duration"]), width=v["width"], height=v["height"],
                      bitrate=int(info["format"]["bit_rate"]), lufs=loudness, truePeak=peak,
                      audioOK=abs(loudness+16)<=1 and peak<=-1, seams=seams)
        save(args.out / "timeline.json", report)
        save(args.out / "transcript.json", cues)
        output.rename(args.out / output.name)
        warn = f" | {bad_seams} seams flagged" if bad_seams else ""
        print(f"{args.out} | {frames} frames | {loudness} LUFS-I | {peak} dBTP{warn}")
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

    source = Path(report["source"])
    if not source.is_file() or digest(source) != report["sha256"]:
        raise ValueError("完整原片缺失或已改变，请恢复原片后重试。")
    # Only send the source name and timing fields. The editor maps the 60fps
    # report and captions to the uploaded original's native frame rate.
    timeline = {key: report[key] for key in ("sourceDuration", "speed", "fps", "frames")}
    timeline["source"] = source.name
    timeline["clips"] = [{k: c[k] for k in ("start", "end", "firstFrame", "endFrame")}
                         for c in report["clips"]]
    with source.open("rb") as f:
        media = post("upload/video?name="+quote(source.name), f, source.stat().st_size, "application/octet-stream")
    payload = dict(mediaId=media["id"], timeline=timeline, transcript=cues,
                   captionStyle=dict(enabled=not args.no_captions, preset="box", fontSize=44, bottomMargin=8, maxLines=2))
    body = json.dumps(payload, ensure_ascii=False).encode()
    checked = post("project/rough-cut", body, len(body), "application/json")
    if (checked["media"]["id"] != media["id"] or checked.get("originalFrames") != media["frames"]
            or len(checked.get("segments", [])) != len(timeline["clips"])
            or [c["text"] for c in checked["subtitles"]] != [c["text"] for c in cues]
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
