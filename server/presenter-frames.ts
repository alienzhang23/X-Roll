import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import type { Art, VideoFrames } from '../src/cards';
import { intervals, seconds, type Card, type Media, type Project, type Rate } from '../src/model';
import { isClip, usesOriginalVideo } from '../src/templates/catalog';
import { ffmpeg, rateString } from './process';

export type VideoSource = { input: string; media: Media };
export type VideoSources = Record<string, VideoSource>;
type Span = { start: number; end: number };

async function videoReader(source: VideoSource, ranges: Span[], project: Project, alternate: boolean,
  work: string, index: number, signal: AbortSignal) {
  const rate: Rate = project.rate;
  const displayScale = Math.min(1, Math.max(project.width / source.media.width, project.height / source.media.height));
  const width = Math.max(1, Math.round(source.media.width * displayScale));
  const height = Math.max(1, Math.round(source.media.height * displayScale));
  const requested = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  const filter = resolve(work, `presenter-${index}.txt`);
  const padding = alternate ? `,tpad=stop_mode=clone:stop_duration=${seconds(ranges.at(-1)!.end, rate).toFixed(8)}` : '';
  const condition = ranges.map(range => `between(n,${range.start},${range.end - 1})`).join('+');
  await writeFile(filter, `fps=${rateString(rate)}:start_time=0${padding},select='${condition}',scale=${width}:${height},format=rgba`);
  signal.throwIfAborted();
  const inputDecoder = source.media.alpha && /\.webm$/i.test(source.media.name) ? ['-c:v', 'libvpx-vp9'] : [];
  const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
    '-threads', '2', ...inputDecoder, '-i', source.input, '-map', '0:v:0', '-an', '-sn', '-filter_threads', '1',
    '-filter_script:v', filter, '-frames:v', String(requested), '-fps_mode', 'passthrough', '-threads:v', '1',
    '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostic = '';
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2500); });
  const complete = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`无法读取卡片视频帧（${code}）。${diagnostic.trim()}`)));
  });
  void complete.catch(() => undefined);
  const stream = child.stdout[Symbol.asyncIterator]();
  let available = Buffer.alloc(0);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const data = new Uint8ClampedArray(width * height * 4);
  const art: Art = { source: canvas, width, height };
  let framesRead = 0;

  return {
    async next() {
      let offset = 0;
      while (offset < data.length) {
        if (!available.length) {
          const result = await stream.next();
          if (result.done) {
            await complete;
            throw new Error('卡片视频素材在所需时间点没有视频帧。');
          }
          available = result.value;
        }
        const bytes = Math.min(data.length - offset, available.length);
        data.set(available.subarray(0, bytes), offset);
        offset += bytes;
        available = available.subarray(bytes);
      }
      ctx.putImageData(new ImageData(data, width, height), 0, 0);
      framesRead++;
      return art;
    },
    async close() {
      if (framesRead === requested) { await complete; return; }
      child.kill();
      await complete.catch(() => undefined);
    },
  };
}

export function presenterFrames(project: Project, input: string, sources: VideoSources, work: string, signal: AbortSignal,
  requested: Span[]) {
  const groups = new Map<string, Card[]>();
  for (const card of project.cards) {
    if (!usesOriginalVideo(card.template) && !(isClip(card.template) && card.video)) continue;
    const id = isClip(card.template) ? card.id : card.video ?? '';
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(card);
  }
  const tracks = [...groups.entries()].flatMap(([id, cards]) => {
    const sourceId = cards[0].video;
    const library = isClip(cards[0].template);
    const origin = library ? cards[0].origin : 0;
    const source = sourceId ? sources[sourceId] : { input, media: project.media };
    if (!source) throw new Error('项目缺少卡片关联的视频文件。');
    const ranges = intervals(cards).flatMap(span => requested.flatMap(run => {
      const start = Math.max(span.start, run.start), end = Math.min(span.end, run.end);
      return start < end ? [{ start, end }] : [];
    }));
    return ranges.length ? [{ id, library, origin, source, ranges, cursor: 0,
      reader: undefined as Awaited<ReturnType<typeof videoReader>> | undefined }] : [];
  });
  if (!tracks.length) return;

  return {
    async at(frame: number): Promise<VideoFrames> {
      let original: Art | undefined;
      const assets = new Map<string, Art>();
      const library = new Map<string, Art>();
      for (const [index, track] of tracks.entries()) {
        while (track.cursor < track.ranges.length && frame >= track.ranges[track.cursor].end) track.cursor++;
        const range = track.ranges[track.cursor];
        if (!range || frame < range.start) continue;
        track.reader ??= await videoReader(track.source,
          track.ranges.map(({ start, end }) => ({ start: start - track.origin, end: end - track.origin })),
          project, Boolean(track.id), work, index, signal);
        const art = await track.reader.next();
        if (track.library) library.set(track.id, art);
        else if (track.id) assets.set(track.id, art);
        else original = art;
        if (track.cursor === track.ranges.length - 1 && frame === range.end - 1) {
          await track.reader.close();
          track.reader = undefined;
        }
      }
      return { original, assets, library };
    },
    async close() {
      await Promise.allSettled(tracks.map(track => track.reader?.close()));
    },
  };
}

