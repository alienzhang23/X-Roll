import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findSpeechModels, defaultSpeechModel } from '../server/speech-model';
import { parseSrt, type Media } from '../src/model';
import { formatSrt, speechCues } from '../src/subtitles';

const media: Media = { id: 'test', name: 'test.mp4', width: 320, height: 180, frames: 90,
  rate: { num: 30000, den: 1001 }, audio: true, proxy: true, waveform: [] };

test('speech timing is clamped to project frames and round-trips as UTF-8 SRT', () => {
  const cues = speechCues([
    { start: 2.001, end: 3.05, text: ' 最后一句 ' },
    { start: 0.334, end: 1.001, text: '第一句\n 跨行' },
    { start: 0.95, end: 1.4, text: '重叠的下一句' },
    { start: 5, end: 6, text: '过片尾' },
    { start: 1.6, end: 1.8, text: ' ' },
  ], media);
  assert.deepEqual(cues, [
    { id: '1', start: 10, end: 30, text: '第一句 跨行' },
    { id: '2', start: 30, end: 42, text: '重叠的下一句' },
    { id: '3', start: 60, end: 90, text: '最后一句' },
  ]);
  const srt = formatSrt(cues, media.rate);
  assert.match(srt, /00:00:00,334 --> 00:00:01,001/);
  assert.match(srt, /00:00:03,003/);
  assert.deepEqual(parseSrt(srt, media.rate, media.frames), cues);
  assert.match(formatSrt([{ id: '1', start: 108000, end: 108030, text: '跨小时' }], { num: 30, den: 1 }),
    /01:00:00,000 --> 01:00:01,000/);
});

async function fixture(path: string) {
  await mkdir(path, { recursive: true });
  await Promise.all(Object.entries({ 'config.json': '{"lang_ids":[1],"suppress_ids":[]}',
    'model.bin': 'weight', 'tokenizer.json': '{}', 'vocabulary.txt': 'text' })
    .map(([file, value]) => writeFile(join(path, file), value)));
}

test('model discovery uses explicit paths and common cache layouts and skips incomplete downloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xroll-model-test-'));
  try {
    const config = defaultSpeechModel(root);
    assert.equal(config.source, 'ModelScope 魔搭');
    assert.equal(config.bytes, 486212372);
    const cache = join(root, 'hf');
    const models = join(root, 'modelscope');
    const settings = { HF_HUB_CACHE: cache, MODELSCOPE_CACHE: models, XDG_CACHE_HOME: join(root, 'empty') };
    await fixture(config.path + '.partial');
    assert.deepEqual(await findSpeechModels(root, settings), []);
    const repo = join(cache, 'models--Systran--faster-whisper-small');
    const snapshot = join(repo, 'snapshots', 'a1234567');
    const scope = join(models, 'models', 'Systran', 'faster-whisper-medium');
    await fixture(snapshot);
    await fixture(scope);
    await mkdir(join(repo, 'refs'));
    await writeFile(join(repo, 'refs', 'main'), 'a1234567');
    assert.deepEqual((await findSpeechModels(root, settings)).map(model => model.path), [snapshot, scope]);
    assert.deepEqual((await findSpeechModels(root, settings, scope)).map(model => model.path), [scope]);
    assert.deepEqual(await findSpeechModels(root, settings, join(root, 'invalid')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

