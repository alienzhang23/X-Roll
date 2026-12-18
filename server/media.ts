import { resolve } from 'node:path';
import { ffmpeg, ffprobe, rateString, run } from './process';
import { clamp, frames, seconds, type Media, type Rate, type VideoImportProgress } from '../src/model';

type Stream = {
  codec_type: string; codec_name: string; pix_fmt?: string; width: number; height: number; time_base: string;
  avg_frame_rate: string; r_frame_rate: string; nb_frames?: string; duration?: string;
  side_data_list?: { rotation?: number }[];
};

const localInput = ['-protocol_whitelist', 'file,pipe'];

async function inspect(path: string, format?: 'mov' | 'matroska') {
  return JSON.parse((await run(ffprobe, ['-v', 'error', ...localInput,
    ...(format ? ['-f', format] : []), '-show_streams', '-of', 'json', path])).toString()) as { streams: Stream[] };
}

async function decodedTimestamps(path: string) {
  const output = await run(ffprobe, ['-v', 'error', ...localInput, '-select_streams', 'v:0', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', path]);
  return output.toString().split(/\r?\n/).flatMap(line => /^-?\d+\.\d+/.test(line) ? [Number(line.split(',')[0])] : []);
}

async function sourceTimestamps(path: string, video: Stream, tick: number, mp4: boolean) {
  const expected = Number(video.nb_frames);
  // For AVC / HEVC in MP4, a timed sample is an access unit. Sort PTS because B-frames are read in decode order.
  if (mp4 && (video.codec_name === 'h264' || video.codec_name === 'hevc') &&
      expected > 0 && Number.isSafeInteger(expected) && Number.isFinite(tick) && tick > 0) {
    const packets = await run(ffprobe, ['-v', 'error', ...localInput, '-f', 'mov', '-select_streams', 'v:0',
      '-show_packets', '-show_entries', 'packet=pts,flags', '-of', 'compact=p=0:nk=1', path]);
    const lines = packets.toString().trim().split(/\r?\n/);
    if (lines.length === expected) {
      const pts = lines.map(line => {
        const match = /^(-?\d+)\|([A-Z_]+)$/.exec(line.trim());
        return match && !/[DC]/.test(match[2]) ? Number(match[1]) : NaN;
      }).sort((a, b) => a - b);
      if (pts.every((time, i) => Number.isSafeInteger(time) && (i === 0 || time > pts[i - 1]))) {
        return pts.map(time => time * tick);
      }
    }
  }
  return decodedTimestamps(path);
}

async function normalize(input: string, output: string, rate: Rate, duration: number,
  report: (update: VideoImportProgress) => void, alpha = false) {
  const settings: [string, string[]][] = alpha
    ? [['libvpx-vp9', ['-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-crf', '32', '-b:v', '0',
        '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0']]]
    : [
        ['h264_nvenc', ['-preset', 'p4', '-rc', 'vbr', '-cq', '18', '-b:v', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']],
        ['libx264', ['-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']],
      ];
  for (const [encoder, options] of settings) {
    report({ stage: 'normalize', progress: 0 });
    let pending = '';
    let last = 0;
    try {
      await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
        ...localInput, '-i', input, '-map', '0:v:0', ...(alpha ? ['-an'] : ['-map', '0:a:0?']),
        '-vf', `fps=${rateString(rate)}:start_time=0`, '-c:v', encoder, ...options, output], chunk => {
        const lines = (pending + chunk.toString()).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const match = /^out_time_us=(\d+)/.exec(line);
          if (!match || duration <= 0) continue;
          const progress = Math.floor(clamp(Number(match[1]) / 1e6 / duration, 0, .99) * 100) / 100;
          if (progress > last) { last = progress; report({ stage: 'normalize', progress }); }
        }
      });
      return;
    } catch (error) {
      if (encoder === 'libx264' || alpha) throw error;
    }
  }
}

export async function inspectMedia(directory: string, path: string, id: string, name: string,
  format?: 'mov' | 'matroska', report: (update: VideoImportProgress) => void = () => {}): Promise<Media> {
  report({ stage: 'inspect' });
  const metadata = await inspect(path, format);
  const video = metadata.streams.find(stream => stream.codec_type === 'video');
  if (!video || !video.width || !video.height) throw new Error('文件中没有可读取的视频轨。');
  const audioStream = metadata.streams.find(stream => stream.codec_type === 'audio');
  const audio = Boolean(audioStream);
  const [num, den] = (video.r_frame_rate === '0/0' ? video.avg_frame_rate : video.r_frame_rate).split('/').map(Number);
  if (!num || !den || num / den > 240) throw new Error('原片帧率超出支持范围。');
  const rate = { num, den };
  const [tickNum, tickDen] = video.time_base.split('/').map(Number);
  const tick = tickNum / tickDen;
  const pts = await sourceTimestamps(path, video, tick, format === 'mov' || (!format && /\.(mp4|mov)$/i.test(name)));
  if (!pts.length) throw new Error('无法读取视频帧时间戳。');
  const tolerance = Math.min(seconds(1, rate) * .2, Math.max(.00001, tick * 1.2));
  const variable = pts.some((time, index) => Math.abs(time - pts[0] - seconds(index, rate)) > tolerance);
  const rotation = video.side_data_list?.find(item => item.rotation)?.rotation ?? 0;
  const rotated = Math.abs(rotation) % 180 === 90;
  const width = rotated ? video.height : video.width;
  const height = rotated ? video.width : video.height;
  const alpha = /^(?:yuva|rgba|argb|bgra|abgr|gbrap)/i.test(video.pix_fmt ?? '');
  const proxy = variable || Math.abs(pts[0]) > tolerance || rotation !== 0 || (alpha
    ? !['vp8', 'vp9'].includes(video.codec_name) || !/\.webm$/i.test(name) ||
      (audioStream !== undefined && !['opus', 'vorbis'].includes(audioStream.codec_name))
    : video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' || !/\.mp4$/i.test(name) ||
      (audioStream !== undefined && audioStream.codec_name !== 'aac'));
  let count = pts.length;
  if (proxy) {
    const destination = resolve(directory, alpha ? 'preview.webm' : 'preview.mp4');
    const duration = Math.max(Number(video.duration) || 0, pts.at(-1)! + seconds(1, rate));
    await normalize(path, destination, rate, duration, report, alpha);
    const normalized = (await inspect(destination, alpha ? 'matroska' : 'mov')).streams.find(stream => stream.codec_type === 'video');
    count = Number(normalized?.nb_frames);
    if (!Number.isSafeInteger(count) || count <= 0) count = (await decodedTimestamps(destination)).length;
    path = destination;
  }
  if (!count) throw new Error('原片没有可播放的视频帧。');
  const waveform: number[] = [];
  if (audio) {
    report({ stage: 'waveform' });
    const pcm = await run(ffmpeg, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', path, '-map', '0:a:0', '-ac', '1', '-af',
      'aresample=8000:async=1:first_pts=0', '-f', 's16le', '-']);
    const bins = Math.min(4000, Math.max(100, frames(seconds(count, rate), { num: 24, den: 1 })));
    const samples = seconds(count, rate) * 8000 / bins;
    for (let bin = 0; bin < bins; bin++) {
      let peak = 0;
      for (let i = Math.floor(bin * samples); i < Math.floor((bin + 1) * samples) && i * 2 + 1 < pcm.length; i++) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
      }
      waveform.push(Math.round(peak / 327.68) / 100);
    }
  }
  return { id, name, width, height, frames: count, rate, audio, proxy, ...(alpha ? { alpha: true } : {}), waveform };
}

