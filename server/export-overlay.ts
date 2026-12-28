import { createHash } from 'node:crypto';
import { link, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { hasActiveCaptions } from '../src/captions';
import { hasActiveChapterBar } from '../src/chapters';
import { drawCards, type Art } from '../src/cards';
import { intervals, seconds, type Card, type Project } from '../src/model';
import { cardImageIds, usesOriginalVideo } from '../src/templates/catalog';
import { encode } from './export-encoding';
import { presenterFrames, type VideoSources } from './presenter-frames';
import { rateString } from './process';

export type OverlaySources = {
  project: Project; input: string; asset: (id: string) => string; work: string;
  videoSources: VideoSources; signal: AbortSignal;
};
type Span = { start: number; end: number };
type Run = Span & { blank: boolean };
type OverlayStats = { activeFrames: number; overlayFrames: number; renderMs: number; cacheHits: number };

export function rawOverlayInput(project: Project) {
  return ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${project.width}x${project.height}`,
    '-framerate', rateString(project.rate), '-i', 'pipe:0'];
}

function activeRanges(project: Project) {
  return intervals(hasActiveCaptions(project) ? [...project.cards, ...project.subtitles] : project.cards);
}

export function overlayPlan(project: Project) {
  if (hasActiveChapterBar(project)) {
    const end = Math.max(1, project.media.frames);
    return {
      runs: [{ start: 0, end, blank: false }],
      expression: '0',
      count: end,
      activeFrames: end,
    };
  }
  const ranges = activeRanges(project);
  const runs: Run[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (cursor < range.start) runs.push({ start: cursor, end: cursor + 1, blank: true });
    runs.push({ ...range, blank: false });
    cursor = range.end;
  }
  if (cursor < project.media.frames) runs.push({ start: cursor, end: cursor + 1, blank: true });
  let count = 0;
  const offsets = runs.map(run => {
    const point = { index: count, delta: run.start - count };
    count += run.end - run.start;
    return point;
  });
  function expression(lo: number, hi: number): string {
    if (lo === hi) return String(offsets[lo].delta);
    const mid = Math.floor((lo + hi + 1) / 2);
    return `if(lt(N,${offsets[mid].index}),${expression(lo, mid - 1)},${expression(mid, hi)})`;
  }
  return { runs, expression: expression(0, offsets.length - 1), count,
    activeFrames: ranges.reduce((sum, range) => sum + range.end - range.start, 0) };
}

export async function* overlayFrames({ project, input, asset, work, videoSources, signal }: OverlaySources,
  runs: Run[], onRender: (ms: number) => void) {
  const images = new Map<string, Art>();
  for (const id of new Set(project.cards.flatMap(card => cardImageIds(card)))) {
    signal.throwIfAborted();
    const image = await loadImage(asset(id));
    images.set(id, { source: image, width: image.width, height: image.height });
  }
  const { width, height } = project;
  const context = createCanvas(width, height).getContext('2d');
  const blank = Buffer.alloc(width * height * 4);
  const presenter = presenterFrames(project, input, videoSources, work, signal, runs.filter(run => !run.blank));
  try {
    for (const run of runs) {
      for (let frame = run.start; frame < run.end; frame++) {
        signal.throwIfAborted();
        if (run.blank) { yield blank; continue; }
        const sourceFrames = await presenter?.at(frame);
        const start = performance.now();
        drawCards(context as unknown as Parameters<typeof drawCards>[0], project, frame, images, sourceFrames);
        const bytes = context.getImageData(0, 0, width, height).data;
        onRender(performance.now() - start);
        yield Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      }
    }
  } finally { await presenter?.close(); }
}

const cacheLimit = 2 * 1024 ** 3;
const cacheVersion = 'prores4444-v1';
const segmentName = /^[0-9a-f]{64}\.mov$/;

async function rendererFingerprint() {
  const src = new URL('../src/', import.meta.url);
  const templates = new URL('templates/', src);
  const core = new URL('templates/core/', src);
  const files = (await readdir(templates)).filter(name => name.endsWith('.ts')).sort();
  const coreFiles = (await readdir(core).catch(() => [] as string[])).filter(name => name.endsWith('.ts')).sort();
  const hash = createHash('sha256');
  for (const file of [new URL('captions.ts', src), new URL('cards.ts', src), new URL('chapters.ts', src), new URL('model.ts', src), new URL('surface.ts', src), new URL('theme.ts', src),
    new URL('./presenter-frames.ts', import.meta.url), new URL('./export-overlay.ts', import.meta.url),
    new URL('../package-lock.json', import.meta.url),
    ...files.map(name => new URL(name, templates)),
    ...coreFiles.map(name => new URL(name, core))]) {
    hash.update(await readFile(file));
  }
  return hash.digest('hex');
}

async function trimCache(directory: string) {
  const names = (await readdir(directory)).filter(name => segmentName.test(name));
  const entries = (await Promise.all(names.map(async name => {
    const file = resolve(directory, name);
    const info = await stat(file).catch(() => undefined);
    return info && { file, size: info.size, used: info.mtimeMs };
  }))).filter(entry => entry !== undefined).sort((a, b) => a.used - b.used);
  let size = entries.reduce((total, entry) => total + entry.size, 0);
  for (const entry of entries) {
    if (size <= cacheLimit) break;
    await rm(entry.file, { force: true }).catch(() => undefined);
    size -= entry.size;
  }
}

export async function renderTransparent(sources: OverlaySources, output: string, format: 'mov' | 'webm',
  cache: string | undefined, onProgress: (progress: number) => void, onEncode: () => void): Promise<OverlayStats> {
  const { project, input, asset, videoSources, work, signal } = sources;
  if (cache) await mkdir(cache, { recursive: true });
  const renderer = cache ? await rendererFingerprint() : '';
  const fingerprints = new Map<string, Promise<string>>();
  function mediaFingerprint(path: string) {
    let fingerprint = fingerprints.get(path);
    if (!fingerprint) {
      fingerprint = stat(path, { bigint: true }).then(info =>
        [path, info.size, info.mtimeNs, info.ctimeNs, info.ino].join(':'));
      fingerprints.set(path, fingerprint);
    }
    return fingerprint;
  }
  const stats: OverlayStats = { activeFrames: 0, overlayFrames: 0, renderMs: 0, cacheHits: 0 };
  const movOptions = ['-video_track_timescale', String(project.rate.num)];
  const keyed = [cacheVersion, renderer, project.width, project.height, project.rate, project.theme ?? null,
    hasActiveChapterBar(project) ? project.chapters : null,
    hasActiveCaptions(project) ? project.captionStyle : null];
  let sequence = 0;
  async function segment(run: Run, cards: Card[]) {
    signal.throwIfAborted();
    const path = resolve(work, `segment-${sequence++}.mov`);
    let cached: string | undefined;
    if (cache) {
      const visuals = await Promise.all(cards.map(async ({ id: _id, sound: _sound, ...visual }) => {
        const cardImages = cardImageIds(visual);
        const images = cardImages.length ? await Promise.all(cardImages.map(id => mediaFingerprint(asset(id)))) : undefined;
        const video = usesOriginalVideo(visual.template) || visual.video
          ? await mediaFingerprint(visual.video ? videoSources[visual.video].input : input) : undefined;
        return { ...visual, images, video, ...(video && { projectFrames: project.media.frames }) };
      }));
      const cues = hasActiveCaptions(project)
        ? project.subtitles.filter(cue => cue.start < run.end && cue.end > run.start) : undefined;
      const key = createHash('sha256').update(JSON.stringify([keyed, run, visuals, cues])).digest('hex');
      cached = resolve(cache, `${key}.mov`);
      if (await link(cached, path).then(() => true, () => false)) {
        stats.cacheHits++;
        const now = new Date();
        await utimes(cached, now, now).catch(() => undefined);
        return path;
      }
    }
    await encode([...rawOverlayInput(project), '-an', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le',
      '-filter_threads', '2', '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', '-threads:v', '3',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', ...movOptions, path], signal,
    { frames: overlayFrames({ ...sources, project: { ...project, cards } }, [run], ms => { stats.renderMs += ms; }) });
    stats.overlayFrames += run.end - run.start;
    if (cached) await link(path, cached).catch(() => undefined);
    return path;
  }
  const parts: string[] = [];
  let blank: string | undefined;
  const gaps = new Map<number, string>();
  const timestamp = (frame: number) => Math.round(seconds(frame, project.rate) * 1e6);
  function add(path: string, start: number, end: number) {
    parts.push(`file ${basename(path)}\nduration ${((timestamp(end) - timestamp(start)) / 1e6).toFixed(6)}`);
  }
  const persistent = hasActiveChapterBar(project);
  async function gap(start: number, end: number) {
    if (start >= end) return;
    if (persistent) {
      add(await segment({ start, end, blank: false }, []), start, end);
      stats.activeFrames += end - start;
      return;
    }
    blank ??= await segment({ start: 0, end: 1, blank: true }, []);
    const count = end - start;
    let path = count === 1 ? blank : gaps.get(count);
    if (!path) {
      path = resolve(work, `gap-${count}.mov`);
      await encode(['-stream_loop', String(count - 1), '-i', blank, '-map', '0:v:0', '-c:v', 'copy',
        ...movOptions, path], signal);
      gaps.set(count, path);
    }
    add(path, start, end);
  }
  try {
    let cursor = 0;
    for (const range of activeRanges(project)) {
      await gap(cursor, range.start);
      const cards = project.cards.filter(card => card.start < range.end && card.end > range.start);
      add(await segment({ ...range, blank: false }, cards), range.start, range.end);
      stats.activeFrames += range.end - range.start;
      cursor = range.end;
      onProgress(.8 * cursor / project.media.frames);
    }
    await gap(cursor, project.media.frames);
    onEncode();
    onProgress(.8);
    const concat = resolve(work, 'overlay.ffconcat');
    await writeFile(concat, `ffconcat version 1.0\n${parts.join('\n')}\n`);
    const duration = seconds(project.media.frames, project.rate);
    const report = (time: number) => onProgress(Math.min(.98, .8 + .18 * time / duration));
    if (format === 'mov') {
      await encode(['-f', 'concat', '-safe', '1', '-i', concat, '-map', '0:v:0', '-c:v', 'copy',
        ...movOptions, '-movflags', '+faststart', output], signal, { onTime: report });
    } else {
      await encode(['-f', 'concat', '-safe', '1', '-i', concat, '-map', '0:v:0', '-an',
        '-vf', `fps=${rateString(project.rate)}:start_time=0,format=yuva420p`,
        '-frames:v', String(project.media.frames), '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p',
        '-lossless', '1', '-b:v', '0', '-deadline', 'good', '-cpu-used', '5', '-row-mt', '1',
        '-auto-alt-ref', '0', output], signal, { onTime: report });
    }
    return stats;
  } finally {
    if (cache) await trimCache(cache).catch(() => undefined);
  }
}
