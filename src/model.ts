import type { CaptionBarConfig } from './captions';
import type { ChapterBarConfig } from './chapters';
import { templates, type Template } from './templates/catalog';
import type { TemplateValues } from './templates/types';
import type { ProjectTheme } from './theme';
import type { LibraryClip } from './animation-library';
export { templates, type Template } from './templates/catalog';

export type Rate = { num: number; den: number };
export type Subtitle = { id: string; start: number; end: number; text: string };
export type Media = {
  id: string; name: string; width: number; height: number; frames: number;
  rate: Rate; audio: boolean; proxy: boolean; alpha?: boolean; waveform: number[];
};
export type VideoImportProgress = {
  stage: 'upload' | 'inspect' | 'normalize' | 'waveform';
  progress?: number;
};
export type Card = {
  id: string; template: Template; version: 1; track: number;
  start: number; end: number; origin: number; animationEnd: number;
  title: string; detail: string; color: string; x: number; y: number;
  motion: 'slide' | 'fade' | 'none'; image?: string; video?: string; params?: TemplateValues;
  library?: LibraryClip;
  sound?: { id: string; offset: number; gain: number; muted: boolean };
};
export type Project = {
  version: 1; media: Media; width: number; height: number; rate: Rate;
  segments?: import('./source').Segment[]; originalFrames?: number;
  sourceVolume?: number; theme?: ProjectTheme; chapters?: ChapterBarConfig;
  captionStyle?: CaptionBarConfig;
  subtitles: Subtitle[]; tracks: string[]; cards: Card[];
};

export const MIN_TRACKS = 2;
export const MAX_TRACKS = 4;

export const seconds = (frame: number, rate: Rate) => frame * rate.den / rate.num;
export const frames = (time: number, rate: Rate) => Math.round(time * rate.num / rate.den);
export const playbackFrame = (time: number, rate: Rate) => Math.floor(time * rate.num / rate.den + .00001);
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const active = (card: Card, frame: number) => frame >= card.start && frame < card.end;
export const ordered = (cards: Card[]) => cards.toSorted((a, b) => a.track - b.track);

export function parseSrt(srt: string, rate: Rate, limit: number): Subtitle[] {
  const entries = srt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n[\t ]*\n+/);
  const result = entries.flatMap((block, i) => {
    const lines = block.split('\n');
    const index = lines.findIndex(line => line.includes('-->'));
    if (index < 0) return [];
    const matches = [...lines[index].matchAll(/(\d+):(\d{2}):(\d{2})[,.](\d{3})/g)];
    if (matches.length !== 2) return [];
    const [start, end] = matches.map(([, h, m, s, ms]) =>
      clamp(frames(+h * 3600 + +m * 60 + +s + +ms / 1000, rate), 0, limit));
    const text = lines.slice(index + 1).join('\n').trim();
    return start < end && text ? [{ id: String(i + 1), start, end, text }] : [];
  });
  if (!result.length) throw new Error('SRT 中没有与原片时间范围重叠的有效字幕。');
  return result.sort((a, b) => a.start - b.start);
}

export function newProject(media: Media): Project {
  return { version: 1, media, width: media.width, height: media.height, rate: media.rate,
    subtitles: [], tracks: ['B-roll 1', 'B-roll 2'], cards: [] };
}

export function canRemoveTopTrack(project?: Project): boolean {
  if (!project || project.tracks.length <= MIN_TRACKS) return false;
  const top = project.tracks.length - 1;
  return !project.cards.some(card => card.track === top);
}

export function addTrack(project: Project): Project {
  if (project.tracks.length >= MAX_TRACKS) return project;
  return { ...project, tracks: [...project.tracks, `B-roll ${project.tracks.length + 1}`] };
}

export function removeTrack(project: Project): Project {
  if (!canRemoveTopTrack(project)) return project;
  return { ...project, tracks: project.tracks.slice(0, -1) };
}

export function newCard(project: Project, template: Template, start: number, subtitle?: Subtitle, track = 0): Card {
  const info = templates[template];
  start = clamp(subtitle?.start ?? start, 0, project.media.frames - 1);
  const end = Math.min(project.media.frames, subtitle?.end ?? start + frames(info.seconds, project.rate));
  const color = project.theme && info.renderer === 'basic' ? project.theme.accent : info.color;
  return { id: globalThis.crypto.randomUUID(), template, version: 1, start, end, origin: start,
    animationEnd: end, track, title: subtitle?.text.replace(/\s*\n\s*/g, ' ') ?? info.title,
    detail: '', color, x: info.x, y: info.y, motion: info.renderer === 'basic' ? 'slide' : 'none' };
}

export function changeTemplate(card: Card, template: Template): Card {
  const previous = templates[card.template], next = templates[template];
  return { ...card, template, title: card.title === previous.title ? next.title : card.title,
    x: next.x, y: next.y, color: next.color, motion: next.renderer === 'basic' ? 'slide' : 'none',
    image: template === 'image' ? card.image : undefined, video: template === 'presenter-roam' ? card.video : undefined,
    params: undefined, library: undefined };
}

export function move(card: Card, start: number, track: number, limit: number): Card {
  start = clamp(start, 0, limit - (card.end - card.start));
  const delta = start - card.start;
  return { ...card, track, start, end: card.end + delta, origin: card.origin + delta,
    animationEnd: card.animationEnd + delta };
}

export function trim(card: Card, start: number, end: number): Card {
  const trigger = card.sound && card.start + card.sound.offset;
  const sound = card.sound && trigger !== undefined && trigger >= start && trigger < end
    ? { ...card.sound, offset: trigger - start } : undefined;
  return { ...card, start, end, origin: Math.min(card.origin, start),
    animationEnd: Math.max(card.animationEnd, end), sound };
}

export function split(card: Card, frame: number): [Card, Card] | undefined {
  if (frame <= card.start || frame >= card.end) return;
  return [trim(card, card.start, frame), { ...trim(card, frame, card.end), id: globalThis.crypto.randomUUID() }];
}

export function snap(frame: number, targets: number[], tolerance: number) {
  let result = frame;
  let distance = tolerance;
  for (const target of targets) {
    if (Math.abs(target - frame) <= distance) {
      distance = Math.abs(target - frame);
      result = target;
    }
  }
  return result;
}

export function intervals(items: readonly { start: number; end: number }[]): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const { start, end } of items.toSorted((a, b) => a.start - b.start)) {
    const last = ranges.at(-1);
    if (last && last.end >= start) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  return ranges;
}

export function timeLabel(time: number) {
  const ms = Math.round(Math.max(0, time) * 1000);
  return [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
    .map(n => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
}

export function soundEvents(cards: Card[]) {
  return cards.flatMap(card => card.sound && !card.sound.muted && card.sound.gain > 0 &&
    card.sound.offset >= 0 && card.sound.offset < card.end - card.start
    ? [{ ...card.sound, frame: card.start + card.sound.offset }] : []);
}

