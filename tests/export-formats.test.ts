import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encode } from '../server/export-encoding';
import { overlayFrames, rawOverlayInput } from '../server/export-overlay';
import { renderExport, type ExportJob } from '../server/export';
import { ffmpeg, ffprobe, run } from '../server/process';
import { preparePreset, presetWave } from '../server/tap';
import type { ExportFormat } from '../src/export-formats';
import { newCard, newProject, seconds, type Project } from '../src/model';
import { isSoundPreset, soundPresets } from '../src/sound-presets';

const rate = { num: 30000, den: 1001 };
const projectFixture = () => newProject({ id: 'fixture', name: 'fixture.mp4', width: 160, height: 96, frames: 94,
  rate, audio: true, proxy: false, waveform: [] });

function card(project: Project, start: number, end: number, track = 0) {
  return { ...newCard(project, 'headline', start, undefined, track), end, animationEnd: end,
    title: 'X-Roll', x: .1, y: .2, color: track ? '#33dd22' : '#ff3355', motion: 'fade' as const };
}

function render(directory: string, project: Project, name: string, format: ExportFormat, signal = new AbortController().signal,
  input = join(directory, 'source.mp4')) {
  const job: ExportJob = { id: name, stage: 'prepare', progress: 0 };
  const output = join(directory, `${name}.${format}`);
  const promise = renderExport({ project, format, input, output,
    work: join(directory, name), cache: join(directory, 'cache'), asset: id => join(directory, `${id}.wav`), job, signal });
  return { job, output, promise };
}

async function videoProbe(path: string) {
  return JSON.parse((await run(ffprobe, ['-v', 'error', '-show_frames', '-show_streams',
    '-show_entries', 'stream=codec_name,codec_type,pix_fmt,time_base,duration_ts:stream_tags=alpha_mode:frame=pts',
    '-of', 'json', path])).toString());
}

function comparePixels(baseline: Buffer, actual: Buffer, tolerance: number, index: number) {
  assert.equal(actual.length, baseline.length);
  for (let i = index; i < baseline.length; i += 4) {
    if (Math.abs(actual[i] - baseline[i]) > tolerance) {
      assert.fail(`channel ${index}, pixel ${Math.floor(i / 4)}: ${actual[i]} vs ${baseline[i]}`);
    }
  }
}

test('transparent exports preserve timing and alpha, and cache only affected overlay intervals', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-alpha-'));
  try {
    const project = projectFixture();
    project.cards = [card(project, 3, 18), { ...card(project, 13, 22, 1), y: .25 }, card(project, 73, 81)];
    const mov = render(directory, project, 'alpha', 'mov');
    await mov.promise;
    const probe = await videoProbe(mov.output);
    assert.deepEqual(probe.streams.map((stream: { codec_name: string }) => stream.codec_name), ['prores']);
    assert.equal(probe.streams[0].time_base, '1/30000');
    assert.equal(probe.streams[0].duration_ts, project.media.frames * 1001);
    assert.deepEqual(probe.frames.map((frame: { pts: number }) => frame.pts),
      Array.from({ length: project.media.frames }, (_, i) => i * 1001));
    assert.equal(mov.job.metrics?.overlayFrames, 28);
    const webm = render(directory, project, 'alpha-vp9', 'webm');
    await webm.promise;
    assert.equal(webm.job.metrics?.cacheHits, 3);
    assert.equal(webm.job.metrics?.overlayFrames, 0);
    const vp9 = await videoProbe(webm.output);
    assert.deepEqual(vp9.streams.map((stream: { codec_name: string }) => stream.codec_name), ['vp9']);
    assert.equal(vp9.streams[0].tags.ALPHA_MODE ?? vp9.streams[0].tags.alpha_mode, '1');
    assert.deepEqual(vp9.frames.map((frame: { pts: number }) => frame.pts),
      Array.from({ length: project.media.frames }, (_, i) => Math.floor((i * 1001 + 15) / 30)));

    const baseline = join(directory, 'baseline.mov');
    const signal = new AbortController().signal;
    await encode([...rawOverlayInput(project), '-an', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le',
      '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', '-video_track_timescale', '30000',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', baseline],
    signal, { frames: overlayFrames({ project, input: '', asset: () => '', work: directory, videoSources: {}, signal },
      [{ start: 0, end: project.media.frames, blank: false }], () => undefined) });
    const rgba = (path: string, decoder: string[] = []) => run(ffmpeg,
      ['-v', 'error', ...decoder, '-i', path, '-an', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
    const [reference, actual, vp9Pixels] = await Promise.all([rgba(baseline), rgba(mov.output), rgba(webm.output, ['-c:v', 'libvpx-vp9'])]);
    assert.deepEqual(actual, reference);
    comparePixels(actual, vp9Pixels, 2, 3);
    const alpha = (frame: number, x: number, y: number) => actual[((frame * project.height + y) * project.width + x) * 4 + 3];
    for (const frame of [0, 2, 22, 60, 81, 93]) assert.equal(alpha(frame, 40, 22), 0);
    assert.ok(alpha(3, 40, 22) > 0 && alpha(3, 40, 22) < 170);
    assert.ok(alpha(10, 40, 22) > 220 && alpha(10, 40, 22) < 255);

    project.cards[1] = { ...project.cards[1], color: '#1cafea' };
    const changed = render(directory, project, 'changed', 'mov');
    await changed.promise;
    assert.equal(changed.job.metrics?.cacheHits, 2);
    assert.equal(changed.job.metrics?.overlayFrames, 19);

    const emptyProject = { ...project, cards: [], width: 159, height: 95,
      media: { ...project.media, width: 159, height: 95, frames: 2 } };
    const empty = render(directory, emptyProject, 'empty', 'webm');
    await empty.promise;
    assert.equal((await videoProbe(empty.output)).frames.length, 2);
    const transparent = await rgba(empty.output, ['-c:v', 'libvpx-vp9']);
    assert.equal(transparent.length, 159 * 95 * 4 * 2);
    assert.equal(transparent.some((value, i) => i % 4 === 3 && value > 0), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('preferred hardware encoding falls back to software for an odd-sized MP4', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-encoder-'));
  try {
    const input = join(directory, 'source.mp4');
    const output = join(directory, 'export.mp4');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=159x95:r=30:d=0.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv444p', input]);
    const project = newProject({ ...projectFixture().media, width: 159, height: 95, frames: 6,
      audio: false, rate: { num: 30, den: 1 } });
    const job: ExportJob = { id: 'fallback', stage: 'prepare', progress: 0 };
    await renderExport({ project, input, output, encoder: 'auto', work: join(directory, 'work'),
      asset: () => '', job, signal: new AbortController().signal });
    assert.equal(job.encoder, 'libx264');
    assert.equal(job.encoderFallback, true);
    const probe = await videoProbe(output);
    assert.equal(probe.streams[0].pix_fmt, 'yuv444p');
    assert.equal(probe.frames.length, 6);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MP4 keeps narration through the final frames after short sound effects end', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-voice-tail-'));
  try {
    const project = newProject({ ...projectFixture().media, frames: 120, rate: { num: 30, den: 1 } });
    const input = join(directory, 'source.mov');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x96:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=f=670:r=48000:d=4', '-ac', '2',
      '-c:v', 'libx264', '-bf', '0', '-c:a', 'pcm_s16le', input]);
    await writeFile(join(directory, 'pop.wav'), presetWave('pop'));
    await writeFile(join(directory, 'tap.wav'), presetWave('tap'));
    project.cards = ['pop', 'tap'].map((id, i) => ({
      ...card(project, 20 + 20 * i, 35 + 20 * i), sound: { id, offset: 0, gain: .4, muted: false },
    }));
    const mixed = render(directory, project, 'mixed', 'mp4', undefined, input);
    await mixed.promise;
    const pcm = await run(ffmpeg, ['-v', 'error', '-i', mixed.output, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
    // Inspect the timeline, excluding any AAC padding after the project end.
    const end = 4 * 48000;
    assert.ok(pcm.length >= end * 2);
    for (let start = end - 24000; start < end; start += 2400) {
      let energy = 0;
      for (let i = start; i < start + 2400; i++) energy += pcm.readInt16LE(i * 2) ** 2;
      assert.ok(Math.sqrt(energy / 2400) > 500, `missing narration at ${start / 48000}s`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('sound presets produce distinct WAVs and the effects stem has sample-accurate silence and length', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-stem-'));
  try {
    const waves = await Promise.all(Object.keys(soundPresets).filter(isSoundPreset).map(async id =>
      [id, await readFile(await preparePreset(directory, id))] as const));
    assert.equal(waves.length, 19);
    assert.equal(new Set(waves.map(([, wave]) => wave.toString('base64'))).size, 19);
    await Promise.all(waves.map(([id, wave]) => writeFile(join(directory, `${id}.wav`), wave)));
    await writeFile(join(directory, 'custom.wav'), presetWave('pop'));
    const project = projectFixture();
    const sound = (id: string, offset = 0, muted = false) => ({ id, offset, gain: .8, muted });
    project.cards = [
      { ...card(project, 3, 16), sound: sound('accent', 0, true) },
      { ...card(project, 14, 27), sound: sound('shutter', 2) },
      { ...card(project, 40, 55, 1), sound: sound('custom') },
      { ...card(project, 93, 94), sound: sound('chime') },
    ];
    const stem = render(directory, project, 'stem', 'wav');
    await stem.promise;
    const info = JSON.parse((await run(ffprobe, ['-v', 'error', '-show_entries',
      'stream=codec_name,time_base,duration_ts,channels', '-of', 'json', stem.output])).toString());
    const samples = Math.round(seconds(project.media.frames, rate) * 48000);
    assert.deepEqual(info.streams, [{ codec_name: 'pcm_s16le', channels: 2, time_base: '1/48000', duration_ts: samples }]);
    const decode = (file: string) => run(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-']);
    const pcm = await decode(stem.output);
    assert.equal(pcm.length, samples * 4);
    for (const [frame, previous] of [[16, 0], [40, 35], [93, 60]]) {
      const start = Math.round(seconds(frame, rate) * 48000);
      const silent = Math.round(seconds(previous, rate) * 48000);
      assert.equal(pcm.subarray(silent * 4, start * 4).some(byte => byte !== 0), false);
      assert.ok(pcm.subarray(start * 4, (start + 480) * 4).some(byte => byte !== 0));
    }
    const empty = render(directory, { ...project, cards: [] }, 'silent', 'wav');
    await empty.promise;
    const silence = await decode(empty.output);
    assert.equal(silence.length, pcm.length);
    assert.equal(silence.some(byte => byte !== 0), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
