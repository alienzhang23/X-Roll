import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ViteDevServer } from 'vite';
import type { MotionSource } from '../server/motion-renderer';
import type { LibraryCatalog } from '../src/animation-library';
import { motionCloud } from '../server/xroll-motion-cloud';
import { localEditorApi } from '../server/api';
import { addProposals } from '../server/proposals';
import { addTrack, newCard, newProject, templates, type Media, type Template } from '../src/model';
import type { AiEvent, AiResult, AiStatus } from '../src/ai';
import type { AgentSync } from '../src/agent';
import { ffmpeg, ffprobe, run } from '../server/process';

const media: Media = { id: '11111111-1111-4111-8111-111111111111', name: '验证.mp4', width: 1920,
  height: 1080, frames: 2000, rate: { num: 30, den: 1 }, audio: false, proxy: false, waveform: [] };
const caption = (i: number) => ({ id: String(i), start: (i - 1) * 42, end: (i - 1) * 42 + 40, text: `示例字幕 ${i}` });

async function serve(t: TestContext, handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function fixtureSource(t: TestContext, directory: unknown, route: string, bytes: Uint8Array,
  capture?: (payload: Record<string, unknown>) => void): Promise<MotionSource> {
  const root = await mkdtemp(join(tmpdir(), 'motion-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, route.slice('/media/'.length));
  await writeFile(file, bytes);
  return {
    directory: async () => directory as LibraryCatalog,
    render: async payload => { capture?.(payload); return file; },
  };
}

async function editor(t: TestContext, base?: string, library?: MotionSource) {
  const root = await mkdtemp(join(tmpdir(), 'xroll-ai-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'assets', media.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'media.json'), JSON.stringify(media));
  // Fixtures must never read a developer's saved Motion credential or live library.
  let stored: string | undefined;
  const boundKey = 'xrm_' + 'z'.repeat(43);
  const cloud = motionCloud(undefined, {
    async read() { return stored; },
    async save(value) { stored = value; },
    async clear() { stored = undefined; },
  }, async (_url, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.get('X-XRM-Device-Id')) return new Response(JSON.stringify({ code: 'DEVICE_ID_REQUIRED', error: '缺少设备标识' }), { status: 400 });
    const auth = headers.get('Authorization');
    if (auth === 'Bearer ' + boundKey) {
      return Response.json({
        code: 'KEY_BOUND_TO_OTHER_DEVICE',
        error: '此 API Key 已绑定其他电脑（Studio-Mac），每个 Key 仅限 1 台电脑使用。',
        boundDevice: { name: 'Studio-Mac', platform: 'darwin-arm64', boundAt: '2026-12-01T10:00:00.000Z' },
        manageUrl: 'https://xroll.xyz/#connect',
      }, { status: 403 });
    }
    return auth === 'Bearer xrm_' + 'x'.repeat(43)
      ? Response.json({packages: []}) : new Response(null, {status: 401});
  }, async () => ({
    id: 'a'.repeat(64),
    name: '中文剪辑主机',
    platform: 'win32-x64',
    fingerprint: 'aaaaaaaa',
    appVersion: '0.1.0',
  }));
  const api = localEditorApi({ ...(base ? {
    XROLL_AI_BASE_URL: base + '/v1', XROLL_AI_MODEL: 'fixture', XROLL_AI_API_KEY: 'fixture-key',
  } : {}) }, root, cloud, library);
  let handler!: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  const plugin = api.configureServer as (server: ViteDevServer) => void;
  plugin({ middlewares: { use(fn: typeof handler) { handler = fn; } } } as unknown as ViteDevServer);
  return serve(t, (req, res) => handler(req, res, () => { res.statusCode = 404; res.end(); }));
}

test('library catalog reaches the SRT model and agent; versioned inserts survive reopening and export', { timeout: 180000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'xroll-library-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const fixture = join(temp, 'source.mp4');
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=green:size=320x180:rate=30:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture]);
  const source = await readFile(fixture);
  const ref = { id: 'orbit-entry', version: '1.0.0' };
  const params = { title: 'X-Roll 流程验证' };
  const proposal = { cueId: '1', template: ref, startFrame: 15, endFrame: 60, title: 'Library insert', params };
  const asset = { ...ref, kind: 'template', name: '轨道入场', category: '开场', tags: ['入场'], description: '章节开场', usage: '填标题',
    source: { formats: ['landscape', 'portrait'], durationInFrames: 45, parameterSchema: { title: { type: 'string', label: '标题', default: '', maxLength: 40 } } } };
  const mapped = { ...asset, id: 'x-roll-core-metric', name: '指标数字滚动卡' };
  const migrated = { ...asset, id: 'x-roll-swiss-compare', name: '双栏擦入对比' };
  const path = '/media/' + 'f'.repeat(64) + '.mp4';
  const expected = [asset, mapped, { ...mapped, version: '2.0.0' }, migrated];
  const rendered = join(temp, 'rendered.mp4');
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:size=320x180:rate=30:duration=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rendered]);
  const library = await fixtureSource(t, { templates: expected }, path, await readFile(rendered));
  let prompt: { libraryTemplates: unknown[]; nativeTemplates: unknown[] } | undefined;
  const provider = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    prompt = JSON.parse(request.messages[1].content);
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ proposals: [proposal] }) } }] }));
  });
  const base = await editor(t, provider, library);
  async function json(path: string, body?: unknown) {
    const response = await fetch(base + path, body === undefined ? undefined : { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  const catalog = await json('/api/agent/templates');
  assert.equal(catalog.library.length, expected.length);
  assert.equal(catalog.native.length, 10);
  for (const entry of catalog.library as { id: string; nativeId?: Template; name: string; version: string }[]) {
    if (entry.nativeId) assert.equal(entry.name, templates[entry.nativeId].name);
    if (entry.version === '2.0.0') assert.equal(entry.nativeId, undefined);
    if (entry.id === 'x-roll-swiss-compare') assert.equal(entry.nativeId, undefined);
  }
  assert.ok((await json('/api/agent/template?id=orbit-entry&version=1.0.0')).source.parameterSchema.title);
  const preview = await json('/api/library/preview', { ...ref, format: 'landscape', durationInFrames: 45, params });
  const previewResponse = await fetch(base + preview.url, { headers: { Range: 'bytes=0-127' } });
  assert.ok(previewResponse.ok);
  const previewBytes = await previewResponse.arrayBuffer();
  assert.ok(previewBytes.byteLength >= 128);
  assert.equal(previewResponse.status, 206);

  const upload = await fetch(base + '/api/upload/video?name=source.mp4',
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: source });
  assert.ok(upload.ok, await upload.clone().text());
  const project = newProject(await upload.json());
  project.subtitles = [{ id: '1', start: 15, end: 60, text: '章节开场' }];
  const response = await post(base, project);
  const ai = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as AiEvent).at(-1)!;
  assert.ok('result' in ai);
  assert.equal(prompt?.nativeTemplates.length, 10);
  assert.equal(prompt?.libraryTemplates.length, expected.length);
  assert.deepEqual(ai.result.issues, []);
  const [suggestion] = ai.result.suggestions;
  assert.deepEqual(suggestion.card.library?.params, params);

  const id = randomUUID(), revision = randomUUID();
  await json('/api/agent/sync', { id, snapshot: { project, revision } });
  const snapshot = await json('/api/agent/project?session=' + id);
  assert.equal(snapshot.libraryTemplates.length, expected.length);
  const uploadAsset = async (type: string, name: string) => {
    const res = await fetch(base + '/api/upload/' + type + '?name=' + name, {
      method: 'POST', body: await readFile(join(temp, name)),
    });
    assert.ok(res.ok, await res.clone().text());
    return (await res.json()).id as string;
  };
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=320x180', '-frames:v', '1', join(temp, 'still.png')]);
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:size=320x180:rate=30:duration=1',
    '-vf', 'drawbox=color=yellow:t=fill:enable=gte(t\\,0.5)', '-c:v', 'libx264', join(temp, 'insert.mp4')]);
  const image = await uploadAsset('image', 'still.png');
  const video = await uploadAsset('video', 'insert.mp4');
  const still = { template: 'media-clip', image, title: '外部图片', track: 1, startFrame: 0, endFrame: 10 };
  const clip = { template: 'media-clip', video, title: '独立动画', track: 1, startFrame: 54, endFrame: 84 };
  const queued = await json('/api/agent/command?session=' + id, { revision, kind: 'draft',
    proposals: [proposal, still, clip, { ...still, image: video }, { ...clip, video: '../bad' }, { ...still, video }] });
  assert.equal(queued.valid, 3);
  assert.equal(queued.issues.length, 3);
  const sync = await json('/api/agent/sync', { id });
  const mixed = sync.command.result.suggestions.map((item: AiResult['suggestions'][number]) => item.card);
  assert.equal(mixed[0].image, image);
  assert.equal(mixed[1].library.id, ref.id);
  assert.equal(mixed[2].video, video);
  assert.equal(mixed[2].origin, 54);
  assert.equal((await json('/api/agent/project?session=' + id)).cards.length, 0);
  await json('/api/agent/sync', { id, ack: { id: queued.id } });
  const manual = await json('/api/library/insert', { template: ref, mediaId: project.media.id, start: 15, end: 60, track: 0, params });
  assert.equal(manual.library.version, ref.version);

  const reopened = await json('/api/project', { ...project, cards: mixed });
  assert.equal(reopened.cards[0].image, image);
  assert.equal(reopened.cards[1].video, mixed[1].video);
  assert.equal(reopened.cards[2].video, video);
  const job = await json('/api/export?format=mp4&encoder=software', reopened);
  let status;
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    status = await json('/api/export/' + job.id);
    if (status.stage === 'done' || status.stage === 'error') break;
  }
  assert.equal(status?.stage, 'done', JSON.stringify(status));
  const output = join(temp, 'output.mp4');
  const downloaded = await fetch(base + '/api/download/' + job.id + '?format=mp4');
  assert.ok(downloaded.ok);
  await writeFile(output, Buffer.from(await downloaded.arrayBuffer()));
  const probe = await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', output]);
  assert.equal(Number(probe.toString().trim()), 90);
  const pixel = (time: string) => run(ffmpeg, ['-v', 'error', '-ss', time, '-i', output,
    '-vf', 'scale=1:1,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
  const [red, blue, yellow] = await Promise.all(['0.1', '2.0', '2.6'].map(pixel));
  assert.ok(red[0] > 180 && red[1] < 70 && red[2] < 70, String([...red]));
  assert.ok(blue[2] > 180 && blue[0] < 70, String([...blue]));
  assert.ok(yellow[0] > 180 && yellow[1] > 180 && yellow[2] < 70, String([...yellow]));
  const [before, during, after] = await Promise.all(['0.4', '0.9', '2.9'].map(pixel));
  assert.deepEqual(before, after);
  assert.notDeepEqual(before, during);
});

function post(base: string, project: ReturnType<typeof newProject>, signal?: AbortSignal) {
  return fetch(base + '/api/ai', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) });
}

test('addProposals accepts tracks 2 and 3 when project has 4 tracks and rejects out-of-range tracks', () => {
  const project = addTrack(addTrack(newProject(media)));
  const cues = [caption(1), caption(2), caption(3)];
  const result: AiResult = { suggestions: [], issues: [] };
  addProposals(project, cues, [
    { cueId: '1', template: 'headline', startFrame: 0, endFrame: 30, title: '第三轨', track: 2 },
    { cueId: '2', template: 'headline', startFrame: 42, endFrame: 72, title: '第四轨', track: 3 },
    { cueId: '3', template: 'headline', startFrame: 84, endFrame: 114, title: '越界轨', track: 4 },
  ], result, { batch: 1, limit: 10, tracks: true });
  assert.deepEqual(result.suggestions.map(item => item.card.track), [2, 3]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /轨道/);
});

test('AI route sends subtitle batches and template metadata, attaches valid suggestions, and reports invalid proposals', { timeout: 10000 }, async t => {
  const captured: { model: string; messages: { role: string; content: string }[] }[] = [];
  const authorization: (string | undefined)[] = [];
  const provider = await serve(t, (req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    let content = '';
    req.on('data', chunk => { content += chunk; });
    req.on('end', () => {
      authorization.push(req.headers.authorization);
      const request = JSON.parse(content);
      captured.push(request);
      const { subtitles } = JSON.parse(request.messages[1].content);
      const cards = subtitles.slice(0, 5).map((cue: { id: string; startFrame: number; endFrame: number }) => ({
        cueId: cue.id, template: 'highlight', startFrame: cue.startFrame, endFrame: cue.endFrame, title: '重点内容',
      }));
      if (captured.length === 1) {
        cards[1].template = 'mistake';
        cards[2].endFrame += 1;
        cards[3].title = '';
        cards[4].cueId = 'unknown';
      }
      const output = JSON.stringify({ proposals: captured.length === 1 ?
        [{ ...cards[0], sound: 'tap', path: 'C:/fake.png' }, ...cards.slice(1)] : [cards[0]] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '\x60\x60\x60json\n' + output + '\n\x60\x60\x60' } }] }));
    });
  });
  const base = await editor(t, provider);
  const status: AiStatus = await (await fetch(base + '/api/ai')).json();
  assert.deepEqual(status, { configured: true, model: 'fixture', host: new URL(provider).host });
  const project = newProject(media);
  project.subtitles = Array.from({ length: 40 }, (_, i) => caption(i + 1));
  project.cards = [newCard(project, 'headline', 0, caption(1))];
  const original = structuredClone(project.cards);
  const response = await post(base, project);
  assert.equal(response.status, 200);
  const rows = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as AiEvent);
  assert.deepEqual(rows.slice(0, -1), [{ progress: { completed: 0, total: 2 } },
    { progress: { completed: 1, total: 2 } }, { progress: { completed: 2, total: 2 } }]);
  const final = rows.at(-1)!;
  assert.ok('result' in final);
  assert.deepEqual(final.result.suggestions.map(item => item.cueId), ['2', '38']);
  assert.deepEqual(final.result.suggestions.map(item => [item.card.start, item.card.end]), [[42, 82], [1554, 1594]]);
  assert.deepEqual(final.result.suggestions[0].card.sound, { id: 'tap', offset: 0, gain: .24, muted: false });
  assert.equal(final.result.suggestions[0].card.image, undefined);
  assert.equal(final.result.libraryError, undefined);
  assert.deepEqual(final.result.issues.map(item => item.cueId), ['3', '4', '5', 'unknown']);
  assert.match(final.result.issues[0].message, /模板/);
  assert.match(final.result.issues[1].message, /起止帧/);
  assert.match(final.result.issues[2].message, /标题/);
  assert.deepEqual(project.cards, original);
  const accepted = { ...project, cards: [...project.cards, ...final.result.suggestions.map(item => ({
    ...item.card, title: '人工调整后的标题',
  }))] };
  const reopened = await fetch(base + '/api/project', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(accepted) });
  assert.equal(reopened.status, 200);
  assert.deepEqual((await reopened.json()).cards, accepted.cards);
  assert.deepEqual(authorization, ['Bearer fixture-key', 'Bearer fixture-key']);
  for (const request of captured) {
    assert.equal(request.model, 'fixture');
    assert.equal(request.messages[1].role, 'user');
    const data = JSON.parse(request.messages[1].content);
    assert.deepEqual(Object.keys(data).sort(), ['format', 'libraryTemplates', 'nativeTemplates', 'rate', 'subtitles']);
    assert.equal(data.nativeTemplates.length, 10);
    assert.ok(!data.subtitles.some((cue: { id: string }) => cue.id === '1'));
    assert.deepEqual(Object.keys(data.subtitles[0]).sort(), ['endFrame', 'id', 'startFrame', 'text']);
  }
});

test('AI stays unavailable without a configured model', { timeout: 10000 }, async t => {
  const base = await editor(t);
  const status: AiStatus = await (await fetch(base + '/api/ai')).json();
  assert.equal(status.configured, false);
  const result = await post(base, newProject(media));
  assert.equal(result.status, 503);
  assert.match((await result.json()).error, /XROLL_AI_MODEL/);
});

test('cancelling the local AI stream closes an in-flight request to the provider', { timeout: 10000 }, async t => {
  let started!: () => void;
  let closed!: () => void;
  const start = new Promise<void>(resolve => { started = resolve; });
  const close = new Promise<void>(resolve => { closed = resolve; });
  const provider = await serve(t, (req, res) => {
    req.resume();
    req.once('end', started);
    res.once('close', closed);
  });
  const base = await editor(t, provider);
  const project = newProject(media);
  project.subtitles = [caption(1)];
  const controller = new AbortController();
  const request = await post(base, project, controller.signal);
  const reader = request.body!.getReader();
  assert.equal(request.status, 200);
  await start;
  controller.abort();
  await close;
  await reader.cancel().catch(() => undefined);
});

test('the portable skill CLI exchanges project data, validates drafts and reports editor receipts', { timeout: 10000 }, async t => {
  const base = await editor(t);
  const id = randomUUID(), revision = randomUUID();
  const script = resolve('skills/x-roll-studio/scripts/xroll.mjs');
  const post = (path: string, value: unknown) => fetch(base + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const cli = (args: string[]) => new Promise<{ code: number; data?: Record<string, unknown>; error: string }>((resolve, reject) => {
    execFile(process.execPath, [script, ...args], { env: { ...process.env, XROLL_URL: base }, windowsHide: true },
      (failure, stdout, stderr) => {
        try { resolve({ code: typeof failure?.code === 'number' ? failure.code : Number(Boolean(failure)),
          data: stdout.trim() ? JSON.parse(stdout) : undefined, error: stderr.trim() }); }
        catch (error) { reject(error); }
      });
  });
  const sync = async (value: Record<string, unknown> = {}) => {
    const response = await post('/api/agent/sync', { id, ...value });
    assert.equal(response.status, 200);
    return (await response.json()) as AgentSync;
  };
  const project = newProject(media);
  project.subtitles = [caption(1), caption(2)];
  project.cards = [newCard(project, 'headline', 0, caption(1))];
  assert.deepEqual(await sync(), { needProject: true });
  await sync({ snapshot: { project, revision } });
  const picture = await cli(['upload', 'image', resolve('public/x-roll.svg')]);
  assert.equal(picture.code, 0, picture.error);
  assert.equal((await fetch(base + '/api/image/' + picture.data?.id)).status, 200);
  const sessions = await cli(['sessions']);
  assert.equal(sessions.code, 0, sessions.error);
  assert.deepEqual(sessions.data?.sessions, [{ id, project: media.name, revision, subtitleCount: 2, cardCount: 1 }]);
  const context = await cli(['project', '--session', id, '--from', '42', '--to', '82']);
  assert.deepEqual(context.data?.subtitles, [{ id: '2', startFrame: 42, endFrame: 82, text: '示例字幕 2' }]);
  assert.deepEqual(context.data?.cards, []);
  assert.equal((context.data?.templates as unknown[]).length, 10);
  const checklist = await cli(['template', 'core-checklist']);
  assert.equal(checklist.data?.primary, 'title');
  const template = await cli(['template', 'core-media-compare']);
  assert.equal(template.data?.primary, 'title');
  const work = await mkdtemp(join(tmpdir(), 'xroll-agent-test-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const path = join(work, 'draft.json');
  await writeFile(path, JSON.stringify({ proposals: [
    { cueId: '2', template: 'core-media-compare', startFrame: 42, endFrame: 82, title: '公平比较', track: 1,
      params: { leftLabel: '方案一', rightLabel: '第二种方案' } },
    { cueId: 'wrong', template: 'headline', startFrame: 0, endFrame: 40, title: '无效' },
  ] }));
  const submit = cli(['submit', path, '--session', id, '--revision', revision]);
  let pending;
  for (let attempt = 0; attempt < 50 && !pending; attempt++) {
    const response = await sync();
    pending = response.command;
    if (!pending) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(pending?.kind === 'draft');
  assert.equal(pending.result.suggestions[0].card.track, 1);
  assert.equal(pending.result.suggestions[0].card.title, '公平比较');
  assert.deepEqual(pending.result.suggestions[0].card.params, { leftLabel: '方案一', rightLabel: '第二种方案' });
  assert.equal(pending.result.issues[0].cueId, 'wrong');
  await sync({ ack: { id: pending.id } });
  const delivered = await submit;
  assert.equal(delivered.code, 0, delivered.error);
  assert.equal(delivered.data?.status, 'delivered');
  assert.equal(delivered.data?.valid, 1);
  assert.equal(((await cli(['project'])).data?.cards as unknown[])?.length, 1);

  const query = '/api/agent/command?session=' + id;
  const seek = await post(query, { revision, kind: 'seek', frame: 42 });
  assert.equal(seek.status, 202);
  const seekCommand = (await sync()).command;
  assert.ok(seekCommand?.kind === 'seek');
  assert.equal(seekCommand.frame, 42);
  const next = randomUUID();
  await sync({ snapshot: { project, revision: next } });
  assert.equal((await (await fetch(base + '/api/agent/receipt?id=' + seekCommand.id)).json()).status, 'failed');
  const stale = await cli(['seek', '42', '--session', id, '--revision', revision]);
  assert.equal(stale.code, 1);
  assert.match(stale.error, /项目已经更新/);

  const exportRequested = await post(query, { revision: next, kind: 'export' });
  assert.equal(exportRequested.status, 202);
  const exportCommand = (await sync()).command;
  assert.ok(exportCommand?.kind === 'export');
  const exportId = randomUUID();
  await sync({ ack: { id: exportCommand.id, exportId } });
  assert.equal((await cli(['receipt', exportCommand.id])).data?.exportId, exportId);
});

test('agent project exposes 4-layer designLayers and submit delivers theme, chapters, and captionStyle recommendations', { timeout: 10000 }, async t => {
  const base = await editor(t);
  const id = randomUUID(), revision = randomUUID();
  const script = resolve('skills/x-roll-studio/scripts/xroll.mjs');
  const postJson = (path: string, value: unknown) => fetch(base + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const cli = (args: string[]) => new Promise<{ code: number; data?: Record<string, unknown>; error: string }>((resolve, reject) => {
    execFile(process.execPath, [script, ...args], { env: { ...process.env, XROLL_URL: base }, windowsHide: true },
      (failure, stdout, stderr) => {
        try { resolve({ code: typeof failure?.code === 'number' ? failure.code : Number(Boolean(failure)),
          data: stdout.trim() ? JSON.parse(stdout) : undefined, error: stderr.trim() }); }
        catch (error) { reject(error); }
      });
  });
  const sync = async (value: Record<string, unknown> = {}) => {
    const response = await postJson('/api/agent/sync', { id, ...value });
    assert.equal(response.status, 200);
    return (await response.json()) as AgentSync;
  };
  const project = newProject(media);
  project.subtitles = [caption(1)];
  await sync({ snapshot: { project, revision } });

  const info = await cli(['project', '--session', id]);
  assert.equal(info.code, 0, info.error);
  const layers = info.data?.designLayers as Record<string, unknown[]> | undefined;
  assert.ok(layers && layers.presets.length >= 6 && layers.surfaces.length >= 5 && layers.fonts.length >= 4 &&
    layers.backdrops.length >= 5 && layers.chapterStyles.length === 2 && layers.chapterPositions.length === 2 &&
    layers.captionPresets.length === 3);
  assert.equal((info.data?.theme as { preset?: string })?.preset, 'minimal-dark');
  assert.equal((info.data?.chapters as { enabled?: boolean })?.enabled, false);
  assert.equal((info.data?.captionStyle as { enabled?: boolean })?.enabled, false);

  const work = await mkdtemp(join(tmpdir(), 'xroll-4layer-agent-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const path = join(work, 'theme-draft.json');
  await writeFile(path, JSON.stringify({
    theme: { preset: 'finance-gold', surfaceStyle: 'glass', fontId: 'editorial-serif', backdrop: 'studio-gradient' },
    themeReason: '财经复盘主题，匹配黑金玻璃与人文衬线',
    chapters: { style: 'pills', position: 'top', items: [{ title: '开篇背景', start: 0 }, { title: '核心数据', start: 600 }] },
    captionStyle: { preset: 'clean', fontSize: 48, bottomMargin: 10, maxLines: 2 },
    proposals: [{ cueId: '1', template: 'core-metric', startFrame: 0, endFrame: 40, title: '营收增长' }],
  }));
  const submit = cli(['submit', path, '--session', id, '--revision', revision]);
  let pending;
  for (let attempt = 0; attempt < 50 && !pending; attempt++) {
    pending = (await sync()).command;
    if (!pending) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(pending?.kind === 'draft');
  assert.equal(pending.result.theme?.preset, 'finance-gold');
  assert.equal(pending.result.theme?.fontId, 'editorial-serif');
  assert.equal(pending.result.theme?.backdrop, 'studio-gradient');
  assert.equal(pending.result.themeReason, '财经复盘主题，匹配黑金玻璃与人文衬线');
  assert.equal(pending.result.chapters?.enabled, true);
  assert.equal(pending.result.chapters?.style, 'pills');
  assert.equal(pending.result.chapters?.items.length, 2);
  assert.equal(pending.result.captionStyle?.enabled, true);
  assert.equal(pending.result.captionStyle?.preset, 'clean');
  assert.equal(pending.result.captionStyle?.fontSize, 48);
  await sync({ ack: { id: pending.id } });
  const delivered = await submit;
  assert.equal(delivered.code, 0, delivered.error);
  assert.equal(delivered.data?.status, 'delivered');
});

test('transparent library ProRes 4444 inserts, 60fps, themeOverrides, and loopback media URLs composite over source video', { timeout: 180000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'xroll-alpha-lib-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const sourcePath = join(temp, 'green60.mp4');
  const overlayPath = join(temp, 'half-red.mov');
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=#00ff00:size=320x180:rate=60:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sourcePath]);
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0:size=320x180:rate=60:duration=1,format=rgba',
    '-vf', "geq=r='if(gte(X,W/2),255,0)':g='0':b='0':a='if(gte(X,W/2),255,0)',format=yuva444p10le",
    '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', overlayPath]);
  const [sourceBytes, overlayBytes] = await Promise.all([readFile(sourcePath), readFile(overlayPath)]);

  let capturedPreviewBody: Record<string, unknown> | undefined;
  const mediaRoute = '/media/' + 'a'.repeat(64) + '.mov';
  const ref = { id: 'orbit-entry', version: '1.0.0' };
  const asset = {
    ...ref, kind: 'template', name: '轨道入场', category: '开场', tags: ['入场'], description: '章节开场', usage: '填标题',
    source: {
      formats: ['landscape', 'portrait'], durationInFrames: 60,
      parameterSchema: {
        title: { type: 'string', label: '标题', default: '', maxLength: 40 },
        mediaUrl: { type: 'string', label: '图片', default: '', maxLength: 200 },
      },
    },
  };
  const library = await fixtureSource(t, { templates: [asset] }, mediaRoute, overlayBytes,
    payload => { capturedPreviewBody = payload; });
  const base = await editor(t, undefined, library);
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=', 'base64');
  const imgUpload = await fetch(base + '/api/upload/image?name=dot.png', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: png1x1,
  });
  assert.ok(imgUpload.ok);
  const { id: imgId } = await imgUpload.json() as { id: string };

  const corsCheck = await fetch(base + `/api/image/${imgId}`, { headers: { Origin: 'http://127.0.0.1:4786' } });
  assert.equal(corsCheck.status, 200);
  assert.equal(corsCheck.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4786');

  const upload = await fetch(base + '/api/upload/video?name=green60.mp4', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: sourceBytes,
  });
  assert.ok(upload.ok);
  const project = newProject(await upload.json());
  project.theme = {
    preset: 'tech', surfaceStyle: 'glass', fontId: 'sans-modern', backdrop: 'transparent',
    accent: '#123456', secondary: '#818cf8', surface: '#0f172a', ink: '#f8fafc', muted: '#94a3b8',
    fontFamily: '', radius: 20,
  };

  const insertRes = await fetch(base + '/api/library/insert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      template: ref,
      mediaId: project.media.id,
      start: 30,
      end: 90,
      track: 0,
      transparent: true,
      useProjectTheme: true,
      theme: project.theme,
      params: { title: '透明叠字', mediaUrl: `/api/image/${imgId}` },
    }),
  });
  assert.ok(insertRes.ok, await insertRes.clone().text());
  const card = await insertRes.json();
  assert.equal(card.library.transparent, true);
  assert.equal(card.library.useProjectTheme, true);
  assert.equal(capturedPreviewBody?.fps, 60);
  assert.equal(capturedPreviewBody?.durationInFrames, 60);
  assert.equal(capturedPreviewBody?.transparent, true);
  assert.equal((capturedPreviewBody?.themeOverrides as { accent?: string })?.accent, '#123456');
  assert.equal((capturedPreviewBody?.params as { mediaUrl?: string })?.mediaUrl, `${base}/api/image/${imgId}`);

  const previewStream = await fetch(base + `/api/video/${card.video}`);
  assert.equal(previewStream.status, 200);
  assert.equal(previewStream.headers.get('content-type'), 'video/webm');

  const externalUpload = await fetch(base + '/api/upload/video?name=half-red.mov', { method: 'POST', body: overlayBytes });
  assert.ok(externalUpload.ok);
  const external = await externalUpload.json();
  assert.ok(external.alpha);
  const overlay = { ...newCard(project, 'media-clip', 0), video: external.id, end: 30 };
  const exportRes = await fetch(base + '/api/export?format=mp4&encoder=software', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...project, cards: [overlay, card] }),
  });
  assert.ok(exportRes.ok);
  const job = await exportRes.json() as { id: string };
  let status: { stage: string; error?: string } | undefined;
  for (let attempt = 0; attempt < 80; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    status = await (await fetch(base + `/api/export/${job.id}`)).json() as { stage: string; error?: string };
    if (status.stage === 'done' || status.stage === 'error') break;
  }
  assert.equal(status?.stage, 'done', JSON.stringify(status));
  const outPath = join(temp, 'composited.mp4');
  const dl = await fetch(base + `/api/download/${job.id}?format=mp4`);
  assert.ok(dl.ok);
  await writeFile(outPath, Buffer.from(await dl.arrayBuffer()));
  const samplePixel = (x: number, y: number, time: string) => run(ffmpeg, ['-v', 'error', '-ss', time, '-i', outPath,
    '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
  for (const time of ['0.25', '1.0']) {
    const [left, right] = await Promise.all([samplePixel(20, 90, time), samplePixel(280, 90, time)]);
    assert.ok(left[1] > 180 && left[0] < 60, 'Expected green transparent side, got ' + [...left]);
    assert.ok(right[0] > 180 && right[1] < 60, 'Expected red opaque overlay side, got ' + [...right]);
  }
});

test('agent bridge supports kit defaults, independent style and font selection, and standalone motion backgrounds', { timeout: 60000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'xroll-kits-bg-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const videoPath = join(temp, 'sample.mp4');
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=#14131a:size=320x180:rate=30:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath]);
  const videoBytes = await readFile(videoPath);

  const tplAsset = {
    id: 'motion-path-text',
    version: '1.0.0',
    kind: 'template',
    name: '双曲线路径流动文字',
    category: '观点与文字',
    tags: ['路径文字'],
    description: '曲线文字',
    usage: '填标语',
    source: {
      binding: 'stage/v1',
      formats: ['landscape', 'portrait'],
      durationInFrames: 90,
      parameterSchema: {
        line1: { type: 'string', label: '上曲线标语', default: 'FLOW', maxLength: 60 },
      },
    },
  };
  const bgAsset = {
    id: 'bg-word-wall-diagonal',
    version: '1.0.0',
    kind: 'background',
    name: '斜向英文字母墙',
    category: '动态背景',
    tags: ['动态背景', '斜向', '字母墙'],
    description: '斜向（-16°）低对比度英文字母墙',
    usage: '可独立渲染或叠加',
    source: {
      type: 'motion',
      durationInFrames: 360,
      parameterSchema: {
        text: { type: 'string', label: '实心文字', default: 'MOTION', maxLength: 28 },
        outlineText: { type: 'string', label: '描边文字', default: 'DESIGN', maxLength: 28 },
      },
    },
  };
  const font = { id: 'technical-mono', version: '1.0.0' };
  const style = { id: 'ambient-cobalt-glass', version: '1.0.0' };
  const fontAsset = { ...font, kind: 'font', name: '等宽', source: { family: 'monospace' } };
  const styleAsset = { ...style, kind: 'style', name: '钴蓝', source: { bindings: ['stage/v1'], font, background: { id: bgAsset.id, version: bgAsset.version } } };
  const kitAsset = {
    schemaVersion: 1,
    id: 'blue-3d-stage',
    version: '1.0.0',
    name: '蓝白透视 · 立体展示舞台',
    tone: '浅底立体 · 产品展示',
    summary: '带透视倾角的蓝白立体舞台',
    bestFor: ['产品发布'],
    energy: 'medium',
    style: { id: 'x-roll-stage-style', version: '1.0.0' },
    styleName: '蓝白立体舞台',
    font: { id: 'ambient-display-sans', version: '1.0.0' },
    fontName: '质感角标无衬线',
    background: { id: 'bg-word-wall-diagonal', version: '1.0.0' },
    backgroundName: '斜向英文字母墙',
    altStyles: [{ id: 'ambient-cobalt-glass', version: '1.0.0' }],
    altStyleNames: ['钴蓝玻璃 · 质感衬底'],
    recommendedBackgrounds: [{ id: 'bg-word-wall-diagonal', version: '1.0.0' }],
    recommendedBackgroundNames: ['斜向英文字母墙'],
    templates: [{ id: 'motion-path-text', version: '1.0.0' }],
    allowBorrowing: true,
    adaptBorrowedStyle: true,
  };

  const capturedPreviews: Record<string, unknown>[] = [];
  const mediaRoute = '/media/' + 'b'.repeat(64) + '.mp4';
  const library = await fixtureSource(t, {
    templates: [tplAsset], backgrounds: [bgAsset], fonts: [fontAsset], styles: [styleAsset], kits: [kitAsset],
  }, mediaRoute, videoBytes, payload => capturedPreviews.push(payload));
  const base = await editor(t, undefined, library);
  const templatesCatalog = await (await fetch(base + '/api/agent/templates')).json() as {
    library: unknown[];
    libraryBackgrounds: { id: string }[];
    libraryFonts: typeof fontAsset[]; libraryStyles: typeof styleAsset[];
    libraryKits: { id: string; recommendedBackgroundNames?: string[] }[];
  };
  assert.equal(templatesCatalog.library.length, 1);
  assert.equal(templatesCatalog.libraryBackgrounds.length, 1);
  assert.equal(templatesCatalog.libraryBackgrounds[0].id, 'bg-word-wall-diagonal');
  assert.equal(templatesCatalog.libraryFonts[0].id, font.id);
  assert.deepEqual(templatesCatalog.libraryStyles[0].source.bindings, ['stage/v1']);
  assert.equal(templatesCatalog.libraryKits.length, 1);
  assert.equal(templatesCatalog.libraryKits[0].id, 'blue-3d-stage');
  const preview = (options: object) => fetch(base + '/api/library/preview?full=1', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'landscape', template: kitAsset.templates[0], durationInFrames: 60, ...options }),
  });
  assert.equal((await preview({ font: font.id })).ok, false);
  assert.equal((await preview({ kit: { id: kitAsset.id, version: kitAsset.version } })).status, 200);
  const inherited = capturedPreviews.shift()!;
  assert.equal((inherited.kit as { id: string }).id, kitAsset.id);
  assert.equal(inherited.style, undefined);
  assert.equal(inherited.font, undefined);
  assert.equal(inherited.background, undefined);

  const bgSchema = await (await fetch(base + '/api/agent/template?id=bg-word-wall-diagonal&version=1.0.0')).json() as {
    kind?: string;
    source: { parameterSchema?: Record<string, unknown> };
  };
  assert.equal(bgSchema.kind, 'background');
  assert.ok(bgSchema.source.parameterSchema?.text);

  const upload = await fetch(base + '/api/upload/video?name=sample.mp4', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: videoBytes,
  });
  assert.ok(upload.ok);
  const project = newProject(await upload.json());
  project.subtitles = [
    { id: '1', start: 0, end: 30, text: '第一段' },
    { id: '2', start: 30, end: 60, text: '第二段' },
  ];
  project.theme = {
    preset: 'swiss', surfaceStyle: 'paper', fontId: 'editorial-serif', backdrop: 'warm-paper',
    accent: '#ff5a00', secondary: '#111111', surface: '#fbfaf6', ink: '#141413', muted: '#6e6d68',
    fontFamily: '', radius: 4,
  };

  const sessionId = randomUUID();
  const revision = randomUUID();
  await fetch(base + '/api/agent/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: sessionId, snapshot: { project, revision } }),
  });
  const snapshot = await (await fetch(base + '/api/agent/project?session=' + sessionId)).json() as {
    libraryKits: { id: string }[];
    libraryBackgrounds: { id: string }[];
  };
  assert.equal(snapshot.libraryKits[0].id, 'blue-3d-stage');
  assert.equal(snapshot.libraryBackgrounds[0].id, 'bg-word-wall-diagonal');

  const cmdRes = await fetch(base + '/api/agent/command?session=' + sessionId, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision,
      kind: 'draft',
      proposals: [
        {
          cueId: '1',
          style, font,
          template: { id: 'motion-path-text', version: '1.0.0' },
          background: { id: 'bg-word-wall-diagonal', version: '1.0.0' },
          backgroundParams: { text: 'HELLO', outlineText: 'WORLD' },
          startFrame: 0,
          endFrame: 30,
          title: '套装叠加斜向字母墙',
          params: { line1: 'TEST' },
          useProjectTheme: true,
          track: 0,
        },
        {
          cueId: '2',
          background: { id: 'bg-word-wall-diagonal', version: '1.0.0' },
          backgroundParams: { text: 'ALPHA', outlineText: 'BETA' },
          startFrame: 30,
          endFrame: 60,
          title: '独立斜向字母墙',
          useProjectTheme: true,
          track: 1,
        },
      ],
    }),
  });
  const queued = await cmdRes.json() as { id?: string; valid?: number; issues?: unknown[] };
  assert.equal(cmdRes.status, 202, JSON.stringify(queued));
  assert.equal(queued.valid, 2);
  assert.deepEqual(queued.issues, []);

  assert.equal(capturedPreviews.length, 2);
  assert.deepEqual(capturedPreviews[0].font, font);
  assert.deepEqual(capturedPreviews[0].style, style);
  assert.equal(capturedPreviews[0].kit, undefined);
  assert.deepEqual(capturedPreviews[0].template, { id: 'motion-path-text', version: '1.0.0' });
  assert.deepEqual(capturedPreviews[0].background, { id: 'bg-word-wall-diagonal', version: '1.0.0' });
  assert.deepEqual(capturedPreviews[0].backgroundParams, { text: 'HELLO', outlineText: 'WORLD' });
  assert.equal((capturedPreviews[0].themeOverrides as { backdrop?: string }).backdrop, '#F7F3EA');

  assert.equal(capturedPreviews[1].template, undefined);
  assert.deepEqual(capturedPreviews[1].background, { id: 'bg-word-wall-diagonal', version: '1.0.0' });
  assert.deepEqual(capturedPreviews[1].backgroundParams, { text: 'ALPHA', outlineText: 'BETA' });
  assert.equal((capturedPreviews[1].themeOverrides as { backdrop?: string }).backdrop, '#F7F3EA');

  const syncData = await (await fetch(base + '/api/agent/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: sessionId }),
  })).json() as { command: { result: { suggestions: { card: unknown }[] } } };
  const cards = syncData.command.result.suggestions.map(item => item.card);
  assert.equal(cards.length, 2);

  const reopened = await fetch(base + '/api/project', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...project, cards }),
  });
  assert.equal(reopened.status, 200, await reopened.clone().text());
  const savedProject = await reopened.json() as { cards: { library?: { assetKind?: string; font?: typeof font; kit?: { id: string } } }[] };
  assert.deepEqual(savedProject.cards[0].library?.font, font);
  assert.equal(savedProject.cards[0].library?.kit, undefined);
  assert.equal(savedProject.cards[1].library?.assetKind, 'background');
});


test('Motion connection verifies new credentials, submits device headers, surfaces bind errors and preserves working connections', async t => {
  const origin = await editor(t);
  const url = origin + '/api/library/connection';
  const change = (key: string | null, from = origin) => fetch(url, {
    method: 'POST', headers: {origin: from, 'Content-Type':'application/json'}, body: JSON.stringify({key}),
  });
  const key = 'xrm_' + 'x'.repeat(43);
  const boundKey = 'xrm_' + 'z'.repeat(43);
  const initial = await (await fetch(url)).json();
  assert.equal(initial.connected, false);
  assert.equal(initial.device.fingerprint, 'aaaaaaaa');
  assert.equal(initial.device.name, '中文剪辑主机');
  assert.equal((await change(key, 'https://xroll.xyz')).status, 403);
  const ok = await change(key);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const response = await ok.text();
  assert.ok(!response.includes(key));
  assert.equal(JSON.parse(response).connected, true);
  const catalog = await (await fetch(origin + '/api/library/templates?refresh=1')).json();
  assert.deepEqual(catalog.templates, []);
  assert.equal(catalog.error, undefined);
  assert.equal(catalog.cloudError, undefined);
  const bindConflict = await change(boundKey);
  assert.equal(bindConflict.status, 403);
  const bindBody = await bindConflict.json();
  assert.equal(bindBody.code, 'KEY_BOUND_TO_OTHER_DEVICE');
  assert.equal(bindBody.boundDevice.name, 'Studio-Mac');
  assert.equal(bindBody.manageUrl, 'https://xroll.xyz/#connect');
  assert.ok(!(await change('xrm_' + 'y'.repeat(43))).ok);
  assert.equal((await (await fetch(url)).json()).connected, true);
  assert.equal((await (await change(null)).json()).connected, false);
});

test('Motion directory exposes online refresh failures and preserves device guidance', async t => {
  const { MotionCloudError } = await import('../server/xroll-motion-cloud');
  const base = await editor(t, undefined, {
    async directory(refresh) {
      if (refresh) throw new MotionCloudError('设备冲突', {
        code: 'KEY_BOUND_TO_OTHER_DEVICE', boundDevice: { name: 'Studio' },
      });
      return { templates: [], categories: ['线上分类'] };
    },
    async render() { throw new Error('unexpected render'); },
  });
  const endpoint = base + '/api/library/templates';
  const initial = await (await fetch(endpoint)).json();
  assert.deepEqual(initial.categories, ['线上分类']);
  assert.equal(initial.error, undefined);
  const failure = await (await fetch(endpoint + '?refresh=1')).json();
  assert.equal(failure.cloudError, '设备冲突');
  assert.equal(failure.cloudErrorCode, 'KEY_BOUND_TO_OTHER_DEVICE');
  assert.equal(failure.cloudBoundDevice.name, 'Studio');
});
