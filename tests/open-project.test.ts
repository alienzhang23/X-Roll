import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';
import { localEditorApi } from '../server/api';
import { newProject } from '../src/model';

test('review tickets validate assets, isolate same-name projects and expire after use', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xroll-review-'));
  const env = { XROLL_AGENT_ENABLED: '1' };
  const server = await createServer({ root, configFile: false, plugins: [localEditorApi(env, root)],
    server: { host: '127.0.0.1', port: 0, hmr: false }, optimizeDeps: { noDiscovery: true } });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  await server.listen();
  const endpoint = new URL('/api/agent/open-project', server.resolvedUrls!.local[0]);
  const post = (data: unknown, ticket?: string) => fetch(endpoint.href + (ticket ? '?ticket=' + ticket : ''),
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const media = { id: randomUUID(), name: 'review.mp4', width: 320, height: 180, frames: 60,
    rate: { num: 60, den: 1 }, audio: true, proxy: false, waveform: [] };
  const project = newProject(media);
  const dir = join(root, 'assets', media.id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'media.json'), JSON.stringify(media));
  assert.equal((await post(project)).status, 400);
  await writeFile(join(dir, 'original'), 'fixture');
  assert.equal((await post({ ...project, width: 1 })).status, 400);
  assert.equal((await fetch(endpoint, { headers: { Origin: 'https://example.org' } })).status, 403);
  const first = await (await post(project)).json();
  const second = await (await post({ ...project, sourceVolume: 0.4 })).json();
  assert.ok(first.ticket && second.ticket && first.ticket !== second.ticket);
  assert.equal((await (await post({}, second.ticket)).json()).sourceVolume, 0.4);
  assert.equal((await post({}, second.ticket)).status, 410);
  assert.deepEqual(await (await post({}, first.ticket)).json(), JSON.parse(JSON.stringify(project)));
  env.XROLL_AGENT_ENABLED = '0';
  assert.equal((await post(project)).status, 403);
});
