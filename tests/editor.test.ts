import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderExport, type ExportJob } from '../server/export';
import { ffmpeg, ffprobe, run } from '../server/process';
import { inspectMedia } from '../server/media';
import { tapWave } from '../server/tap';
import { addTrack, canRemoveTopTrack, frames, intervals, move, newCard, newProject, parseSrt, removeTrack, seconds, snap, soundEvents, split, trim, type Media } from '../src/model';

const rate = { num: 30000, den: 1001 };
const media: Media = { id: 'test', name: 'test.mp4', width: 320, height: 180, frames: 90,
  rate, audio: false, proxy: false, waveform: [] };

test('SRT, snapping, split animation continuity, and audio ownership use project frames', () => {
  const project = newProject(media);
  const [cue] = parseSrt('\uFEFF1\r\n00:00:00,334 --> 00:00:01,001\r\n开场\r\n第二行\r\n\r\n2\r\n00:00:05,000 --> 00:00:06,000\r\n越界', rate, 90);
  assert.deepEqual(cue, { id: '1', start: 10, end: 30, text: '开场\n第二行' });
  assert.equal(seconds(30, rate), 1.001);
  assert.equal(frames(1.001, rate), 30);
  assert.equal(snap(29, [10, 30, 40], 2), 30);
  const card = { ...newCard(project, 'headline', 0, cue), sound: { id: 'tap', offset: 10, gain: .24, muted: false } };
  const parts = split(card, 20)!;
  assert.equal(parts[0].sound, undefined);
  assert.equal(parts[1].sound?.offset, 0);
  assert.equal(parts[1].origin, 10);
  assert.equal(parts[0].animationEnd, 30);
  assert.deepEqual(intervals(parts), [{ start: 10, end: 30 }]);
  assert.equal(soundEvents(parts)[0].frame, 20);
  assert.equal(soundEvents([move(parts[1], 40, 1, 90)])[0].frame, 40);
  assert.equal(trim(parts[1], 21, 30).sound, undefined);
  assert.equal(trim(card, 5, 34).origin, 5);
  assert.equal(trim(card, 5, 34).animationEnd, 34);
  assert.equal(split(card, 30), undefined);
});

test('dynamic tracks expand up to 4 and protect non-empty top tracks', () => {
  let project = newProject(media);
  assert.deepEqual(project.tracks, ['B-roll 1', 'B-roll 2']);
  assert.equal(canRemoveTopTrack(project), false);
  project = addTrack(project);
  assert.deepEqual(project.tracks, ['B-roll 1', 'B-roll 2', 'B-roll 3']);
  assert.equal(canRemoveTopTrack(project), true);
  project = addTrack(project);
  assert.deepEqual(project.tracks, ['B-roll 1', 'B-roll 2', 'B-roll 3', 'B-roll 4']);
  assert.equal(addTrack(project).tracks.length, 4);
  project = { ...project, cards: [newCard(project, 'headline', 0, undefined, 3)] };
  assert.equal(canRemoveTopTrack(project), false);
  assert.equal(removeTrack(project).tracks.length, 4);
  project = { ...project, cards: [] };
  assert.equal(removeTrack(project).tracks.length, 3);
  assert.equal(removeTrack(removeTrack(project)).tracks.length, 2);
});

test('sparse H.264 export preserves exact 29.97 frame boundaries, overlap, clear gaps, and sound timing', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-test-'));
  try {
    const input = join(directory, 'source.mp4');
    const output = join(directory, 'out.mp4');
    const tap = join(directory, 'tap.wav');
    await writeFile(tap, tapWave());
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30000/1001',
      '-frames:v', '90', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);
    const source = await inspectMedia(directory, input, 'test', 'source.mp4', 'mov');
    assert.equal(source.proxy, false);
    assert.equal(source.frames, 90);
    assert.deepEqual(source.rate, rate);
    const project = newProject(media);
    const make = (start: number, end: number, track: number, color: string) => ({
      ...newCard(project, 'headline', start, undefined, track), start, end, origin: start, animationEnd: end,
      title: '', color, motion: 'none' as const,
    });
    project.cards = [{ ...make(6, 17, 0, '#ff0000'), sound: { id: 'tap', offset: 4, gain: 1, muted: false } },
      make(11, 24, 1, '#00ff00'), make(39, 43, 0, '#ff0000')];
    const job: ExportJob = { id: 'test', stage: 'prepare', progress: 0 };
    await renderExport({ project, input, output, work: join(directory, 'work'), asset: () => tap,
      job, signal: new AbortController().signal });
    assert.equal(job.stage, 'done');
    assert.equal(job.metrics?.activeFrames, 22);
    assert.equal(job.metrics?.overlayFrames, 25);
    const info = JSON.parse((await run(ffprobe, ['-v', 'error', '-show_entries',
      'stream=codec_name,nb_frames,r_frame_rate', '-of', 'json', output])).toString());
    assert.deepEqual(info.streams[0], { codec_name: 'h264', r_frame_rate: '30000/1001', nb_frames: '90' });
    assert.equal(info.streams[1].codec_name, 'aac');
    const pixels = await run(ffmpeg, ['-v', 'error', '-i', output, '-vf', 'format=rgb24,crop=1:1:35:42',
      '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.equal(pixels.length, 270);
    for (let frame = 0; frame < 90; frame++) {
      const [r, g, b] = pixels.subarray(frame * 3, frame * 3 + 3);
      const match = frame >= 11 && frame < 24 ? g > r + 70 && g > b + 70
        : frame >= 6 && frame < 11 || frame >= 39 && frame < 43 ? r > g + 70 && r > b + 70
          : r < 12 && g < 12 && b < 12;
      assert.ok(match, `unexpected pixel at frame ${frame}: ${r}, ${g}, ${b}`);
    }
    const audio = await run(ffmpeg, ['-v', 'error', '-i', output, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
    let first = -1;
    for (let i = 0; i < audio.length / 2; i++) {
      if (Math.abs(audio.readInt16LE(i * 2)) > 1200) { first = i; break; }
    }
    assert.ok(first >= 0 && Math.abs(first / 48000 - seconds(10, rate)) < seconds(1, rate), `first audible sample: ${first}`);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('actual irregular source timestamps trigger normalization to a constant-rate preview', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-vfr-'));
  try {
    const input = join(directory, 'source.mp4');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=1.6',
      '-vf', "select='not(eq(mod(n,4),0))'", '-fps_mode', 'vfr', '-c:v', 'libx264', input]);
    const stages: string[] = [];
    const result = await inspectMedia(directory, input, 'test', 'source.mp4', 'mov', update => {
      if (stages.at(-1) !== update.stage) stages.push(update.stage);
    });
    assert.equal(result.proxy, true);
    assert.deepEqual(stages, ['inspect', 'normalize']);
    const preview = await inspectMedia(directory, join(directory, 'preview.mp4'), 'preview', 'preview.mp4');
    assert.equal(preview.proxy, false);
    assert.equal(preview.frames, result.frames);
    assert.deepEqual(preview.rate, result.rate);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MP4 export changes source volume independently of card sounds', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-volume-'));
  try {
    const input = join(directory, 'source.mp4');
    const tap = join(directory, 'tap.wav');
    await writeFile(tap, tapWave());
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input]);
    const project = newProject({ ...media, frames: 30, rate: { num: 30, den: 1 }, audio: true });
    const card = { ...newCard(project, 'headline', 15), sound: { id: 'tap', offset: 0, gain: 1, muted: false } };

    async function exportAudio(id: string, sourceVolume: number | undefined, withCard: boolean) {
      const output = join(directory, `${id}.mp4`);
      await renderExport({ project: { ...project, sourceVolume, cards: withCard ? [card] : [] },
        input, output, work: join(directory, id), asset: () => tap, job: { id, stage: 'prepare', progress: 0 },
        signal: new AbortController().signal });
      return run(ffmpeg, ['-v', 'error', '-i', output, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
    }
    function peak(audio: Buffer, start: number, end: number) {
      let max = 0;
      for (let i = start * 48000; i < end * 48000; i++) max = Math.max(max, Math.abs(audio.readInt16LE(i * 2)));
      return max;
    }
    const original = await exportAudio('original', undefined, false);
    const reduced = await exportAudio('reduced', .25, false);
    const ratio = peak(reduced, .1, .3) / peak(original, .1, .3);
    assert.ok(ratio > .22 && ratio < .28, `source peak ratio: ${ratio}`);
    const mixed = await exportAudio('mixed', 0, true);
    assert.ok(peak(mixed, .1, .3) < 10, 'original audio should be silent');
    assert.ok(peak(mixed, .5, .65) > 1200, 'card sound should remain audible');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

