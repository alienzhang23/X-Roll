import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestSeek, snapshot, syncClip } from '../src/preview-sync';

function player() {
  let time = 10;
  const mock = {
    get currentTime() { return time; },
    set currentTime(value: number) { time = value; this.seeking = true; },
    duration: 20, paused: false, seeking: false, readyState: 4,
    videoWidth: 640, videoHeight: 360,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  };
  return mock as HTMLVideoElement;
}

test('reverse scrubbing finishes the running seek and keeps only the last target', () => {
  const video = player();
  let pending = requestSeek(video, 240, 8);
  for (let frame = 239; frame >= 0; frame--) pending = requestSeek(video, frame, frame / 30);
  assert.equal(video.currentTime, 8);
  assert.deepEqual(pending, { frame: 0, time: 0, queued: true });
  Object.assign(video, { seeking: false });
  assert.equal(requestSeek(video, pending.frame, pending.time)?.queued, false);
  assert.equal(video.currentTime, 0);
});

test('overlay pauses on source seek, resumes after decode and corrects paused scrubs', () => {
  const video = player();
  syncClip(video, 10.05, true, 1 / 30);
  assert.equal(video.seeking, false);
  syncClip(video, 10.05, false, 1 / 30);
  assert.ok(video.paused && video.seeking);
  syncClip(video, 10.05, true, 1 / 30);
  assert.ok(video.paused);
  Object.assign(video, { seeking: false });
  syncClip(video, 10.05, true, 1 / 30);
  assert.equal(video.paused, false);
});

test('preview retains decoded pixels through seek and buffering, then replaces them', () => {
  const video = player();
  let draws = 0;
  const ctx = { drawImage() { draws++; }, globalCompositeOperation: '' };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  snapshot(video, canvas);
  assert.equal(ctx.globalCompositeOperation, 'copy');
  video.currentTime = 1;
  assert.equal(snapshot(video, canvas), canvas);
  assert.equal(snapshot(video), undefined);
  Object.assign(video, { seeking: false, readyState: 1 });
  assert.equal(snapshot(video, canvas), canvas);
  assert.equal(draws, 1);
  Object.assign(video, { readyState: 2 });
  snapshot(video, canvas);
  assert.equal(draws, 2);
});
