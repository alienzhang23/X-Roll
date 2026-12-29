import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderExport } from '../server/export';
import { prepareSegmentPreview } from '../server/segment-preview';
import { ffmpeg, ffprobe, run } from '../server/process';
import { newCard, newProject } from '../src/model';
import { defaultChapterBar } from '../src/chapters';
import { editSource, importTimeline, validateSegments, sourceSubtitles } from '../src/source';

const original = newProject({ name: 'talk.mp4', width: 160, height: 90, rate: { num: 30, den: 1 },
  id: 'test', audio: true, proxy: false, frames: 120, waveform: [] });
const report = { source: 'fixtures\\talk.mp4', sourceDuration: 4, fps: 60, frames: 120, speed: 1, clips: [
  { start: .5, end: 1.5, firstFrame: 0, endFrame: 60, text: '前' },
  { start: 2, end: 3, firstFrame: 60, endFrame: 120, text: '后' },
] };
const p = importTimeline(original, report);
const a = 'src-0', b = 'src-1';
test('rough timeline preserves original bounds, recovers both sides and remaps ASR', () => {
  assert.equal(p.media.frames, 60);
  assert.equal(p.originalFrames, 120);
  const withTranscript = importTimeline(original, report, [{ start: 60, end: 96, text: '字幕' }]);
  assert.deepEqual(withTranscript.subtitles, [{ id: 'cue-0', start: 30, end: 48, text: '字幕' }]);
  assert.throws(() => importTimeline(original, report, [{ start: 0, end: 130, text: '越界' }]));
  const tail = editSource(p, a, { type: 'right', delta: 6 });
  const head = editSource(tail, b, { type: 'left', delta: -60 });
  assert.deepEqual(head.subtitles.map(c => [c.start, c.end]), [[0,36],[36,75]]);
  assert.equal(head.segments![1].from, 1.7);
  assert.equal(p.segments![1].from, 2);
  assert.deepEqual(sourceSubtitles(p, [{ id: 'c', text: '后', start: 60, end: 90 }]),
    [{ id: 'c', text: '后', start: 30, end: 60 }]);
  assert.throws(() => importTimeline(original, { ...report, source: 'other.mp4' }));
  assert.throws(() => validateSegments([{ ...p.segments![0], speed: 9 }], original.media));
  assert.throws(() => validateSegments([...p.segments!, ...p.segments!], original.media));
});

test('ripple deletion trims crossing cards, removes contained captions and moves chapters', () => {
  const card = { ...newCard(p, 'headline', 5), end: 50, animationEnd: 50,
    sound: { id: 'tap', offset: 35, gain: .5, muted: false } };
  const project = { ...p, cards: [card], chapters: { ...defaultChapterBar(),
    items: [20,45].map(start => ({ id: String(start), title: '章', start })) } };
  const split = editSource(project, a, { type: 'split', frame: 15, id: 'src-c' });
  const cut = editSource(split, 'src-c', { type: 'delete' });
  assert.deepEqual(cut.chapters?.items.map(c => c.start), [15,30]);
  assert.equal(cut.cards[0].end, 35);
  assert.equal(cut.cards[0].sound?.offset, 20);
  const rest = editSource(cut, a, { type: 'delete' });
  assert.deepEqual(rest.subtitles.map(c => c.text), ['后']);
  assert.equal(rest.cards[0].start, 0);
  assert.equal(editSource(rest, b, { type: 'delete' }), rest);
  const fast = editSource(project, a, { type: 'speed', value: 2, all: true });
  assert.equal(fast.media.frames, 30);
  assert.equal(fast.cards[0].end, 25);
  assert.deepEqual(fast.subtitles.map(c => c.start), [0,15]);
});

async function makeSource(input: string) {
  await run(ffmpeg, ['-v','error','-f','lavfi','-i',
    'color=red:s=160x90:r=30:d=2[r];color=blue:s=160x90:r=30:d=2[b];[r][b]concat=n=2:v=1:a=0',
    '-f','lavfi','-i','sine=frequency=440:duration=4','-c:v','libx264','-c:a','aac',input]);
}

async function checkCutVideo(output: string) {
  const streams = JSON.parse(String(await run(ffprobe, ['-v','error','-show_streams','-of','json',output]))).streams;
  assert.equal(Number(streams[0].nb_frames), 45);
  assert.ok(Math.abs(Number(streams[1].duration) - 1.5) < .03);
  const rgb = await run(ffmpeg, ['-v','error','-i',output,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.ok(rgb[14*3] > 200 && rgb[15*3+2] > 200);
  const pcm = await run(ffmpeg, ['-v','error','-i',output,'-ar','8000','-ac','1','-f','s16le','-']);
  return pcm;
}

test('MP4 uses original ranges, speed and segment mute', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xroll-cuts-'));
  try {
    const input = join(dir, 'talk.mp4'), output = join(dir, 'out.mp4');
    await makeSource(input);
    const fast = editSource(p, a, { type: 'speed', value: 2, all: false });
    const project = editSource(fast, b, { type: 'mute' });
    await renderExport({ project, input, output, work: join(dir, 'work'), asset: () => '',
      job: { id: 'cuts', stage: 'prepare', progress: 0 }, signal: new AbortController().signal });
    const pcm = await checkCutVideo(output);
    assert.ok(pcm.subarray(2000,6000).some(n => n > 0));
    assert.ok(pcm.subarray(12000,20000).every(n => n === 0));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('continuous preview matches edited frames, preserves mute and tail audio and invalidates stale cuts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xroll-preview-'));
  try {
    const signal = new AbortController().signal;
    const input = join(dir, 'talk.mp4');
    await makeSource(input);
    const prepare = (list: NonNullable<typeof p.segments>, path = input) =>
      prepareSegmentPreview(dir, path, original.media, list, signal);
    const fast = editSource(p, a, { type: 'speed', value: 2, all: false });
    const list = editSource(fast, a, { type: 'mute' }).segments!;
    const key = await prepare(list);
    const output = join(dir, key + '.mp4');
    const pcm = await checkCutVideo(output);
    assert.ok(pcm.subarray(1200,6000).every(n => n === 0));
    assert.ok(pcm.subarray(22100,23700).some(n => n > 0));
    assert.equal(await prepare(structuredClone(list), join(dir, 'absent.mp4')), key);
    assert.notEqual(await prepare(fast.segments!), key);
    await assert.rejects(prepare([{ ...list[0], end: 999 }]), /切点/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
