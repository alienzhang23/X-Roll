import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import { localEditorApi } from '../server/api';
import { ffmpeg, run } from '../server/process';
import { editSource } from '../src/source';

test('Skill review opens an editable original with native-rate captions and recoverable gaps', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xroll-skill-'));
  const server = await createServer({ root, configFile: false, plugins: [localEditorApi({}, root)],
    server: { host: '127.0.0.1', port: 0, hmr: false }, optimizeDeps: { noDiscovery: true } });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  await server.listen();
  const url = server.resolvedUrls!.local[0];
  const cli = resolve(process.env.XROLL_TEST_SKILL ?? 'skills/x-roll-studio', 'scripts/xroll.mjs');
  const env = { ...process.env, XROLL_URL: url };
  if (!process.env.XROLL_ASR_PYTHON && process.platform === 'win32') {
    const config = join(homedir(), '.agents/skills/x-roll-studio/local.json');
    const local = await readFile(config, 'utf8').catch(() => '{}');
    const python = JSON.parse(local.replace(/^\uFEFF/, '')).XROLL_ASR_PYTHON;
    if (python) Object.assign(env, { XROLL_ASR_PYTHON: python });
  }
  const review = (...flags: string[]) => promisify(execFile)(process.execPath, [cli, 'review', root, '--no-browser', ...flags],
    { windowsHide: true, env });
  const source = join(root, '完整 原片.mp4'), output = join(root, 'rough-cut.mp4');
  await run(ffmpeg, ['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=30:duration=4',
    '-f','lavfi','-i','sine=duration=4','-c:v','libx264','-c:a','aac',source]);
  await run(ffmpeg, ['-v','error','-i',source,'-t','2','-r','60',output]);
  const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
  const report = { source, sourceDuration: 4, sha256: await hash(source), outputSha256: await hash(output),
    fps: 60, speed: 1, frames: 120, audioOK: true, clips: [
      { start: .5, end: 1.5, firstFrame: 0, endFrame: 60 },
      { start: 2, end: 3, firstFrame: 60, endFrame: 120 },
    ] };
  await writeFile(join(root, 'timeline.json'), JSON.stringify(report));
  await writeFile(join(root, 'transcript.json'), JSON.stringify([{ start: 60, end: 110, text: 'AI 粗剪' }]));
  const { stdout } = await review();
  const ticket = JSON.parse(stdout);
  assert.equal(ticket.status, 'pending');
  const response = await fetch(new URL('/api/agent/open-project?ticket=' + ticket.session, url), { method: 'POST' });
  const p = await response.json();
  assert.deepEqual(p, JSON.parse(await readFile(join(root, 'rough-cut.xroll.json'), 'utf8')));
  assert.equal(p.media.name, '完整 原片.mp4');
  assert.equal(p.originalFrames, 120);
  assert.equal(p.media.frames, 60);
  assert.equal(p.segments.length, 2);
  assert.deepEqual(p.subtitles[0], { id: 'cue-0', start: 30, end: 55, text: '{AI} 粗剪' });
  const restored = editSource(p, p.segments[0].id, { type: 'right', delta: 9 });
  assert.equal(restored.segments![0].to, 1.8);
  assert.equal(restored.subtitles[0].start, 39);
  await rm(join(root, 'rough-cut.xroll.json'));
  await review('--no-captions');
  assert.equal(JSON.parse(await readFile(join(root, 'rough-cut.xroll.json'), 'utf8')).captionStyle.enabled, false);
  await rm(join(root, 'rough-cut.xroll.json'));
  await writeFile(source, 'changed');
  await assert.rejects(review(), /完整原片缺失或已改变/);
});
