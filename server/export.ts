import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ExportFormat, Mp4Encoder } from '../src/export-formats';
import { hasActiveCaptions } from '../src/captions';
import { hasActiveChapterBar } from '../src/chapters';
import { seconds, soundEvents, type Project } from '../src/model';
import { usesOriginalVideo } from '../src/templates/catalog';
import { encode } from './export-encoding';
import { overlayFrames, overlayPlan, rawOverlayInput, renderTransparent, type OverlaySources } from './export-overlay';
import { rateString } from './process';

export type ExportJob = {
  id: string; stage: 'prepare' | 'render' | 'encode' | 'write' | 'done' | 'cancelled' | 'error';
  progress: number; path?: string; error?: string; format?: ExportFormat;
  encoder?: 'libx264' | 'h264_nvenc';
  encoderFallback?: boolean;
  metrics?: { activeFrames: number; overlayFrames: number; renderMs: number; encodePipelineMs: number; totalMs: number; cacheHits?: number };
};

function audioMix(project: Project, firstInput: number, includeSource: boolean, asset: (id: string) => string) {
  const sounds = soundEvents(project.cards);
  const ids = [...new Set(sounds.map(event => event.id))];
  const inputs = ids.flatMap(id => ['-protocol_whitelist', 'file,pipe', '-i', asset(id)]);
  const filters: string[] = [];
  ids.forEach((id, index) => {
    const events = sounds.flatMap((event, i) => event.id === id ? [i] : []);
    const input = `[${index + firstInput}:a:0]`;
    if (events.length > 1) filters.push(`${input}asplit=${events.length}${events.map(i => `[s${i}]`).join('')}`);
    else filters.push(`${input}anull[s${events[0]}]`);
  });
  const voice = includeSource && project.media.audio;
  if (voice) {
    // Keep the first input alive until the MP4 time limit. When video and audio are
    // encoded together, padding after amix can replace buffered narration with silence.
    const mixVolume = (project.sourceVolume ?? 1) * .95;
    filters.push(`[0:a:0]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,volume=${mixVolume},apad[voice]`);
  }
  sounds.forEach((event, i) => {
    const delay = Math.round(seconds(event.frame, project.rate) * 48000);
    filters.push(`[s${i}]aresample=48000,aformat=channel_layouts=stereo,volume=${event.gain},adelay=${delay}S:all=1[a${i}]`);
  });
  if (sounds.length) {
    const mix = (voice ? '[voice]' : '') + sounds.map((_, i) => `[a${i}]`).join('');
    const duration = voice ? 'first' : 'longest';
    const pad = voice ? '' : ',apad';
    filters.push(`${mix}amix=inputs=${sounds.length + Number(voice)}:duration=${duration}:normalize=0${pad},alimiter=limit=0.96:level=0:latency=1[mix]`);
  }
  return { inputs, filters, soundCount: sounds.length };
}

async function renderWav(sources: OverlaySources, output: string, onTime: (time: number) => void) {
  const { project, asset, work, signal } = sources;
  const mix = audioMix(project, 0, false, asset);
  const samples = Math.round(seconds(project.media.frames, project.rate) * 48000);
  const length = `atrim=end_sample=${samples}`;
  const args: string[] = [];
  if (mix.soundCount) {
    const script = resolve(work, 'audio.txt');
    await writeFile(script, [...mix.filters, `[mix]${length}[audio]`].join(';\n'));
    args.push(...mix.inputs, '-filter_complex_threads', '2', '-filter_complex_script', script, '-map', '[audio]');
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-af', length);
  }
  await encode([...args, '-c:a', 'pcm_s16le', '-rf64', 'auto', output], signal, { onTime });
}

// Seek and encode one range at a time so long recordings don't buffer every
// branch of a split/concat filter graph. PCM avoids AAC priming at each seam.
export async function assembleSource({ project, work, signal, input }: Pick<OverlaySources, 'project' | 'work' | 'signal' | 'input'>,
  options: { preview?: boolean; job?: ExportJob }) {
  const manifest: string[] = [];
  const rate = rateString(project.rate);
  const preview = options.preview;
  const scale = Math.min(1, 1280 / Math.max(project.width, project.height));
  const even = (size: number) => Math.max(2, 2 * Math.round(size * scale / 2));
  const samples = (frame: number) => Math.round(seconds(frame, project.rate) * 48000);
  for (const clip of project.segments ?? []) {
    const length = clip.end - clip.start;
    const duration = seconds(length, project.rate);
    const file = 'range-' + manifest.length + '.mov';
    // Include the frame containing the in-point, even for sub-frame slow-motion cuts.
    const first = Math.floor(clip.from * project.rate.num / project.rate.den + 1e-7);
    const seek = seconds(first, project.rate);
    const audio = project.media.audio ? ['-af', [
      'aresample=48000', 'atrim=start=' + Math.max(0, clip.from - seek).toFixed(9),
      'asetpts=PTS-STARTPTS', 'atempo=' + clip.speed,
      'volume=' + (clip.muted ? 0 : clip.volume), 'apad', 'atrim=end_sample=' + (samples(clip.end) - samples(clip.start)),
    ].join(','), '-c:a', 'pcm_s16le'] : ['-an'];
    await encode(['-ss', seek.toFixed(9), '-t', (clip.to - seek).toFixed(9), '-i', input,
      '-vf', [`setpts=(PTS-STARTPTS)/${clip.speed}`, 'tpad=stop_mode=clone:stop_duration=1',
        'fps=' + rate, 'trim=end_frame=' + length,
        ...(preview ? [`scale=${even(project.width)}:${even(project.height)}:flags=fast_bilinear`, 'format=yuv420p'] : []),
      ].join(','),
      '-c:v', 'libx264', ...(preview ? ['-preset', 'ultrafast', '-crf', '22', '-g', '30', '-threads', '4']
        : ['-preset', 'veryfast', '-crf', '14']), '-bf', '0',
      ...audio, resolve(work, file)], signal);
    manifest.push('file ' + file, 'duration ' + duration.toFixed(9));
    if (options.job) options.job.progress = .4 * clip.end / project.media.frames;
  }
  const script = resolve(work, 'ranges.txt');
  const output = resolve(work, preview ? 'preview.mp4' : 'assembled.mov');
  await writeFile(script, manifest.join('\n') + '\n');
  await encode(['-f', 'concat', '-safe', '1', '-i', script, '-c', 'copy',
    ...(preview && project.media.audio ? ['-c:a', 'aac', '-b:a', '160k'] : []), output], signal);
  return output;
}

async function renderMp4(sources: OverlaySources, output: string, encoder: Mp4Encoder, job: ExportJob,
  onTime: (time: number) => void) {
  const { project, input, work, asset, signal } = sources;
  const plan = project.cards.length || hasActiveChapterBar(project) || hasActiveCaptions(project)
    ? overlayPlan(project) : undefined;
  const rate = rateString(project.rate);
  const script = [
    `[0:v]fps=${rate}:start_time=0,setsar=1[base]`,
    ...(plan ? [
      `[1:v]setpts='PTS+${plan.expression}',format=yuva420p[art]`,
      '[base][art]overlay=alpha=straight:format=yuv420[v]',
    ] : ['[base]null[v]']),
  ];
  const mix = audioMix(project, plan ? 2 : 1, true, asset);
  if (mix.soundCount) script.push(...mix.filters);
  const filters = resolve(work, 'filters.txt');
  await writeFile(filters, script.join(';\n'));
  const args = ['-filter_complex_threads', '2', '-protocol_whitelist', 'file,pipe', '-i', input,
    ...(plan ? rawOverlayInput(project) : []), ...mix.inputs, '-filter_complex_script', filters, '-map', '[v]'];
  if (mix.soundCount || project.media.audio) {
    args.push('-map', mix.soundCount ? '[mix]' : '0:a:0', '-c:a', 'aac', '-b:a', '192k');
  }
  const sourceVolume = project.sourceVolume ?? 1;
  if (!mix.soundCount && project.media.audio && sourceVolume !== 1) args.push('-af', `volume=${sourceVolume}`);
  const odd = Boolean(project.width % 2 || project.height % 2);
  const tail = ['-t', seconds(project.media.frames, project.rate).toFixed(9), '-movflags', '+faststart', output];
  let renderMs = 0;
  const render = (options: string[]) => {
    job.stage = plan ? 'render' : 'encode';
    const frames = plan && overlayFrames(sources, plan.runs, ms => { renderMs += ms; });
    return encode([...args, ...options, ...tail], signal, { frames, onTime, onInputEnd: () => { job.stage = 'encode'; } });
  };
  let usedHardware = false;
  if (encoder === 'auto' && !odd) {
    job.encoder = 'h264_nvenc';
    try {
      await render(['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p']);
      usedHardware = true;
    } catch {
      signal.throwIfAborted();
      job.encoderFallback = true;
      job.progress = 0;
      await rm(output, { force: true });
    }
  }
  if (!usedHardware) {
    job.encoder = 'libx264';
    if (encoder === 'auto' && odd) job.encoderFallback = true;
    await render(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', odd ? 'yuv444p' : 'yuv420p']);
  }
  return { activeFrames: plan?.activeFrames ?? 0, overlayFrames: plan?.count ?? 0, renderMs };
}

export async function renderExport({
  project, input, output, work, asset, job, signal, videoSources = {}, format = 'mp4', encoder = 'software', cache,
}: Omit<OverlaySources, 'videoSources'> & {
  output: string; job: ExportJob; videoSources?: OverlaySources['videoSources'];
  format?: ExportFormat; encoder?: Mp4Encoder; cache?: string;
}) {
  const begun = performance.now();
  const duration = seconds(project.media.frames, project.rate);
  const temporary = resolve(work, `output.${format}`);
  const sources = { project, input, asset, work, videoSources, signal };
  const assemble = project.segments && (format === 'mp4' ||
    (format !== 'wav' && project.cards.some(c => usesOriginalVideo(c.template) && !c.video)));
  const onTime = (time: number) => { job.progress = Math.min(.98, assemble ? .4 + .6 * time / duration : time / duration); };
  try {
    await mkdir(work, { recursive: true });
    const encoding = performance.now();
    if (assemble) sources.input = await assembleSource(sources, { job });
    let stats: { activeFrames: number; overlayFrames: number; renderMs: number; cacheHits?: number };
    if (format === 'wav') {
      job.stage = 'encode';
      await renderWav(sources, temporary, onTime);
      stats = { activeFrames: 0, overlayFrames: 0, renderMs: 0 };
    } else if (format === 'mp4') {
      stats = await renderMp4(sources, temporary, encoder, job, onTime);
    } else {
      job.stage = 'render';
      stats = await renderTransparent(sources, temporary, format, cache,
        progress => { job.progress = progress; }, () => { job.stage = 'encode'; });
    }
    signal.throwIfAborted();
    job.stage = 'write';
    const encodePipelineMs = performance.now() - encoding;
    await rename(temporary, output);
    job.metrics = { ...stats, renderMs: Math.round(stats.renderMs),
      encodePipelineMs: Math.round(encodePipelineMs), totalMs: Math.round(performance.now() - begun) };
    job.progress = 1;
    job.stage = 'done';
    job.path = output;
  } finally { await rm(work, { recursive: true, force: true }).catch(() => undefined); }
}

