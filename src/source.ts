import { clamp, frames, seconds, type Media, type Project, type Subtitle } from './model';

// Source bounds are seconds in the original file. Timeline bounds are half-open frames.
export type Segment = {
  id: string; from: number; to: number; start: number; end: number;
  speed: number; volume: number; muted: boolean;
};
export type Edit = { type: 'split'; frame: number; id: string } | { type: 'delete' }
  | { type: 'left' | 'right'; delta: number }
  | { type: 'speed'; value: number; all: boolean }
  | { type: 'volume'; value: number } | { type: 'mute' };

export function segments(p: Project): Segment[] {
  return p.segments ?? [{ id: 'src-0', from: 0, to: seconds(p.media.frames, p.rate),
    start: 0, end: p.media.frames, speed: 1, volume: 1, muted: false }];
}

export function validateSegments(list: Segment[], media: Media) {
  const ids = new Set<string>();
  let cursor = 0, previous = 0;
  if (!Array.isArray(list) || !list.length || list.length > 5000) throw Error('原片需保留 1～5000 段。');
  for (const s of list) {
    if (!s || typeof s.id !== 'string' || !/^src-[\w-]{1,64}$/.test(s.id) || ids.has(s.id) ||
        ![s.from, s.to, s.volume, s.speed].every(Number.isFinite) || s.from < previous ||
        s.to <= s.from || s.to > seconds(media.frames, media.rate) + 1e-6 ||
        s.speed < .5 || s.speed > 2 || s.volume < 0 || s.volume > 1 || typeof s.muted !== 'boolean' ||
        s.start !== cursor || !Number.isSafeInteger(s.end) || s.end <= cursor ||
        Math.abs(frames((s.to - s.from) / s.speed, media.rate) - (s.end - cursor)) > 2)
      throw Error('原片切点、速度或剪后时间码无效。');
    previous = s.to;
    cursor = s.end;
    ids.add(s.id);
  }
  return cursor;
}

type Report = { source: string; sourceDuration: number; speed: number; fps: number; frames: number;
  clips: { start: number; end: number; firstFrame: number; endFrame: number; text?: string }[] };

export function importTimeline(p: Project, report: Report, transcript?: unknown): Project {
  const originalFrames = p.originalFrames ?? p.media.frames;
  const media = { ...p.media, frames: originalFrames };
  const duration = seconds(originalFrames, p.rate);
  if (typeof report.source !== 'string' || report.source.split(/[\\/]/).pop() !== media.name ||
      !Number.isFinite(report.sourceDuration) || Math.abs(report.sourceDuration - duration) > .12 ||
      !Number.isFinite(report.fps) || report.fps <= 0 || !Array.isArray(report.clips))
    throw Error('请先导入 timeline.json 对应的完整原片，检查文件名和时长。');
  let cursor = 0;
  const list = report.clips.map((c, i) => {
    if (!Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end > report.sourceDuration + .001 ||
        c.firstFrame !== cursor || !Number.isSafeInteger(c.endFrame) || c.endFrame <= cursor)
      throw Error('粗剪片段时间码不连续或越界。');
    cursor = c.endFrame;
    return { id: 'src-' + i, from: c.start, to: Math.min(duration, c.end),
      start: frames(c.firstFrame / report.fps, p.rate), end: frames(cursor / report.fps, p.rate),
      speed: report.speed, volume: 1, muted: false };
  });
  if (cursor !== report.frames) throw Error('粗剪总帧数不匹配。');
  const total = validateSegments(list, media);
  const result = { ...p, originalFrames, media: { ...media, frames: total }, segments: list };
  if (p.segments) throw Error('请重新加载完整原片后再导入粗剪。');
  const linked = retime(result, t => {
    const time = seconds(t, p.rate);
    const clip = list.find(s => s.to > time);
    return clip ? Math.max(clip.start, timelineFrame(clip, time)) : total;
  });
  if (transcript !== undefined) {
    if (!Array.isArray(transcript)) throw Error('请选择同一粗剪目录中的 transcript.json。');
    linked.subtitles = transcript.flatMap((cue, i) => {
      if (!cue || typeof cue.text !== 'string' || !Number.isSafeInteger(cue.start) || !Number.isSafeInteger(cue.end) ||
          cue.start < 0 || cue.end <= cue.start || cue.end > cursor) throw Error('粗剪字幕与时间轴不匹配。');
      const start = frames(cue.start / report.fps, p.rate);
      const end = frames(cue.end / report.fps, p.rate);
      return end > start ? [{ id: 'cue-' + i, start, end, text: cue.text }] : [];
    });
  } else if (!p.subtitles.length) linked.subtitles = list.flatMap(({ start, end, id }, i) => {
    const text = report.clips[i].text;
    return typeof text === 'string' && text.trim() ? [{ id, start, end, text }] : [];
  });
  return linked;
}

export const sourceTime = (s: Segment, t: number) =>
  s.from + (t - s.start) / (s.end - s.start) * (s.to - s.from);
export const timelineFrame = (s: Segment, time: number) =>
  Math.round(s.start + (time - s.from) / (s.to - s.from) * (s.end - s.start));

export function sourceSubtitles(p: Project, cues: Subtitle[]) {
  if (!p.segments) return cues;
  return cues.flatMap(c => {
    const parts = p.segments!.filter(s => s.from < seconds(c.end, p.rate) && s.to > seconds(c.start, p.rate));
    if (!parts.length) return [];
    const first = parts[0], last = parts[parts.length - 1];
    const start = Math.max(first.start, timelineFrame(first, seconds(c.start, p.rate)));
    const end = Math.min(last.end, timelineFrame(last, seconds(c.end, p.rate)));
    return end > start ? [{ ...c, start, end }] : [];
  });
}

type MapFrame = (frame: number, edge?: 'start' | 'end' | 'cueStart' | 'cueEnd') => number;
function retime(p: Project, map: MapFrame): Project {
  const subtitles = p.subtitles.map(c => ({ ...c, start: map(c.start, 'cueStart'), end: map(c.end, 'cueEnd') }))
    .filter(c => c.end > c.start);
  const cards = p.cards.flatMap(c => {
    const start = map(c.start, 'start'), end = map(c.end, 'end');
    if (end <= start) return [];
    const origin = map(c.origin, 'start');
    const sound = c.sound && { ...c.sound, offset: clamp(map(c.start + c.sound.offset) - start, 0, end - start - 1) };
    return [{ ...c, start, end, origin, animationEnd: Math.max(origin + 1, map(c.animationEnd, 'end')), sound }];
  });
  const items = new Map(p.chapters?.items.slice().sort((a,b) => a.start - b.start).map(item => {
    const start = map(item.start, 'cueStart');
    return [start, { ...item, start }] as const;
  }));
  const chapters = p.chapters && { ...p.chapters, items: [...items.values()].filter(c => c.start < p.media.frames) };
  return { ...p, subtitles, cards, chapters };
}

export function editSource(p: Project, id: string, edit: Edit): Project {
  const list = segments(p);
  const i = list.findIndex(s => s.id === id);
  const s = list[i];
  if (!s) return p;
  const originalFrames = p.originalFrames ?? p.media.frames;
  const next = list.slice();
  let map: MapFrame | undefined;
  if (edit.type === 'split') {
    if (edit.frame <= s.start || edit.frame >= s.end) return p;
    const at = sourceTime(s, edit.frame);
    next.splice(i, 1, { ...s, to: at, end: edit.frame }, { ...s, id: edit.id, from: at, start: edit.frame });
  } else if (edit.type === 'mute' || edit.type === 'volume') {
    next[i] = edit.type === 'mute' ? { ...s, muted: !s.muted } : { ...s, volume: edit.value };
  } else if (edit.type === 'speed') {
    let cursor = 0;
    list.forEach((clip, j) => {
      const speed = edit.all || j === i ? edit.value : clip.speed;
      const n = speed === clip.speed ? clip.end - clip.start : Math.max(1, frames((clip.to - clip.from) / speed, p.rate));
      next[j] = { ...clip, speed, start: cursor, end: cursor + n };
      cursor += n;
    });
    map = t => {
      if (t < 0) return t;
      const j = list.findIndex(c => t < c.end);
      return j < 0 ? cursor + t - p.media.frames : timelineFrame(next[j], sourceTime(list[j], t));
    };
  } else {
    const left = edit.type === 'left';
    let delta = s.start - s.end;
    if (edit.type === 'delete') {
      if (list.length === 1) return p;
      next.splice(i, 1);
    } else {
      const limit = left ? list[i-1]?.to ?? 0 : list[i+1]?.from ?? seconds(originalFrames, p.rate);
      const step = seconds(edit.delta, p.rate) * s.speed;
      const minimum = Math.min(s.to - s.from, seconds(1, p.rate) * s.speed);
      const from = left ? clamp(s.from + step, limit, s.to - minimum) : s.from;
      const to = left ? s.to : clamp(s.to + step, s.from + minimum, limit);
      const n = frames((to - from) / s.speed, p.rate);
      if (!edit.delta || n < 1 || (from === s.from && to === s.to)) return p;
      delta += n;
      next[i] = { ...s, from, to, end: s.start + n };
    }
    for (let j = edit.type === 'delete' ? i : i + 1; j < next.length; j++)
      next[j] = { ...next[j], start: next[j].start + delta, end: next[j].end + delta };
    const at = left ? s.start : s.end + Math.min(0, delta);
    // Insertions extend only the touching caption on the restored side.
    map = (t, edge) => {
      if (t < at) return t;
      if (delta <= 0) return Math.max(at, t + delta);
      if (t === at && (edge === 'end' || (left && (edge === 'cueStart' || edge === 'cueEnd')))) return t;
      return t + delta;
    };
  }
  const total = validateSegments(next, { ...p.media, frames: originalFrames });
  const result = { ...p, originalFrames, media: { ...p.media, frames: total }, segments: next };
  return map ? retime(result, map) : result;
}
