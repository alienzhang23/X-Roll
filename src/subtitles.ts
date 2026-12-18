import { clamp, frames, seconds, type Media, type Rate, type Subtitle } from './model';

export type SubtitleModel = { name: string; path: string };
export type SubtitleStatus = {
  python: boolean; runtime: boolean; models: SubtitleModel[]; invalidPath: boolean;
  download: { name: string; bytes: number; path: string; source: string };
};
export type SubtitleProgress = {
  stage: 'check' | 'install' | 'download' | 'audio' | 'recognize';
  progress?: number; source?: string; device?: 'cuda' | 'cpu';
};
export type SubtitleResult = { cues: Subtitle[]; srt: string; device: 'cuda' | 'cpu'; language?: string };
export type SubtitleEvent = { progress: SubtitleProgress } | { result: SubtitleResult } | { error: string };
export type SpeechSegment = { start: number; end: number; text: string };

export function speechCues(input: SpeechSegment[], media: Media) {
  const cues: Subtitle[] = [];
  for (const segment of input.toSorted((a, b) => a.start - b.start)) {
    if (!Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.end <= segment.start) continue;
    const text = segment.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = Math.max(cues.at(-1)?.end ?? 0, clamp(frames(segment.start, media.rate), 0, media.frames));
    const end = Math.min(media.frames, frames(segment.end, media.rate));
    if (end <= start) continue;
    cues.push({ id: String(cues.length + 1), start, end, text });
  }
  return cues;
}

export function formatSrt(cues: Subtitle[], rate: Rate) {
  const stamp = (frame: number) => {
    const ms = Math.round(seconds(frame, rate) * 1000);
    const whole = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
    return whole.map(part => String(part).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
  };
  return cues.map((cue, i) => `${i + 1}\r\n${stamp(cue.start)} --> ${stamp(cue.end)}\r\n${cue.text}\r\n`).join('\r\n');
}

