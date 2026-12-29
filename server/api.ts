import { existsSync } from 'node:fs';
import { fork, type ChildProcess } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Plugin } from 'vite';
import type { AiEvent, AiResult } from '../src/ai';
import { exportFormats, isExportFormat } from '../src/export-formats';
import { isSoundPreset, soundPresets } from '../src/sound-presets';
import { AgentBridgeError, agentBridge } from './agent';
import { configureAi, propose } from './ai';
import { localSpeech } from './speech';
import type { ExportJob } from './export';
import { ffprobe, run } from './process';
import { inspectMedia } from './media';
import { prepareSegmentPreview } from './segment-preview';
import type { VideoSources } from './presenter-frames';
import { addProposals, renderLibraryProposals } from './proposals';
import { isMotionCloudError, motionCloud } from './xroll-motion-cloud';
import { motionSource } from './motion-renderer';
import { animationLibrary, nativeLibraryId, nativeTemplateCatalog } from './animation-library';
import { isLibraryClip, isLibraryRef } from '../src/animation-library';
import { preparePreset } from './tap';
import { newProject, templates, type Media, type Project, type VideoImportProgress } from '../src/model';
import { defaultCaptionStyle, isCaptionBarConfig, parseCaptionStylePatch } from '../src/captions';
import { defaultChapterBar, isChapterBarConfig, parseChapterPatch } from '../src/chapters';
import { cardImageIds, isClip, isTemplate, mediaClip, renderedLibraryTemplate, validTemplateValues } from '../src/templates/catalog';
import { backdropPresets, fontPresets, isProjectTheme, parseThemePatch, resolveTheme, surfacePresets, themePresets } from '../src/theme';
import type { SubtitleEvent } from '../src/subtitles';

const idPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const assetId = (id: unknown): id is string => typeof id === 'string' && idPattern.test(id);
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const between = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

import { importTimeline, validateSegments } from '../src/source';

function validateProject(project: Project, media: Media) {
  if (project.segments !== undefined) {
    const frames = validateSegments(project.segments, media);
    project = { ...project, originalFrames: media.frames };
    media = { ...media, frames };
  } else if (project.originalFrames !== undefined) throw Error('原片缺少片段数据。');
  if (project.version !== 1 || project.width !== media.width || project.height !== media.height ||
      project.rate?.num !== media.rate.num || project.rate?.den !== media.rate.den ||
      !Array.isArray(project.cards) || project.cards.length > 1000 ||
      !Array.isArray(project.tracks) || project.tracks.length < 2 || project.tracks.length > 4 ||
      !project.tracks.every(track => typeof track === 'string' && track.length <= 100) ||
      !Array.isArray(project.subtitles) || project.subtitles.length > 10000) throw new Error('项目格式或画布参数无效。');
  if (project.sourceVolume !== undefined && !between(project.sourceVolume, 0, 1)) {
    throw new Error('原片音量无效。');
  }
  if (project.theme !== undefined && !isProjectTheme(project.theme)) {
    throw new Error('项目主题配置无效。');
  }
  if (project.chapters !== undefined && !isChapterBarConfig(project.chapters, media.frames)) {
    throw new Error('章节进度轨配置无效。');
  }
  if (project.captionStyle !== undefined && !isCaptionBarConfig(project.captionStyle)) {
    throw new Error('全局字幕样式配置无效。');
  }
  const seen = new Set<string>();
  for (const cue of project.subtitles) {
    if (!cue || typeof cue.id !== 'string' || seen.has(cue.id) || !integer(cue.start) || !integer(cue.end) ||
        cue.start < 0 || cue.end > media.frames || cue.end <= cue.start || typeof cue.text !== 'string' ||
        cue.text.length > 10000) throw new Error('字幕数据无效。');
    seen.add(cue.id);
  }
  seen.clear();
  for (const card of project.cards) {
    if (!card || !assetId(card.id) || seen.has(card.id) || !Object.hasOwn(templates, card.template) || card.version !== 1 ||
        !integer(card.track) || !between(card.track, 0, project.tracks.length - 1) ||
        ![card.start, card.end, card.origin, card.animationEnd].every(integer) ||
        card.start < 0 || card.end > media.frames || card.end <= card.start || card.animationEnd <= card.origin ||
        !between(card.x, 0, 1) || !between(card.y, 0, 1) ||
        typeof card.title !== 'string' || card.title.length > 1000 ||
        typeof card.detail !== 'string' || card.detail.length > 1000 ||
        !/^#[\da-f]{6}$/i.test(card.color) || !['slide', 'fade', 'none'].includes(card.motion) ||
        (card.image !== undefined && !assetId(card.image)) ||
        (card.video !== undefined && (!assetId(card.video) || (card.template !== 'presenter-roam' && !isClip(card.template)))) ||
        (card.template === mediaClip && (Boolean(card.image) === Boolean(card.video) || card.origin > card.start)) ||
        (card.template === renderedLibraryTemplate ? !isLibraryClip(card.library) || !card.video || card.origin > card.start : card.library !== undefined) ||
        !validTemplateValues(card.template, card.params)) throw new Error('卡片参数无效。');
    seen.add(card.id);
    const sound = card.sound;
    if (sound && (!(isSoundPreset(sound.id) || assetId(sound.id)) || !integer(sound.offset) ||
        !between(sound.offset, 0, card.end - card.start - 1) || !between(sound.gain, 0, 1) ||
        typeof sound.muted !== 'boolean')) throw new Error('音效参数无效。');
  }
  return { ...project, media };
}

async function signature(file: string) {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(16);
    await handle.read(bytes, 0, bytes.length, 0);
    return bytes;
  } finally { await handle.close(); }
}

async function body(req: IncomingMessage, limit: number, destination?: string) {
  let length = 0;
  const cap = new Transform({ transform(chunk, _, callback) {
    length += chunk.length;
    callback(length > limit ? new Error('文件超出大小限制。') : null, chunk);
  }});
  if (destination) {
    await pipeline(req, cap, createWriteStream(destination));
    if (!length) throw new Error('文件为空。');
    return Buffer.alloc(0);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error('项目文件超出大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function jsonStream<T>(res: ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  res.flushHeaders();
  return {
    update(value: T) {
      if (!res.destroyed) res.write(JSON.stringify(value) + '\n');
    },
    finish(value: T) {
      if (!res.destroyed) res.end(JSON.stringify(value) + '\n');
    },
  };
}

async function stream(req: IncomingMessage, res: ServerResponse, file: string, type: string, download?: string) {
  const { size } = await stat(file);
  const headers: Record<string, string | number> = { 'Content-Type': type, 'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${download}"`;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0, end = size - 1;
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(end, Number(range[2])) : end;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const reader = createReadStream(file, { start, end });
  res.on('close', () => reader.destroy());
  reader.on('error', () => res.destroy());
  reader.pipe(res);
}

function defaultStorageRoot() {
  const preferred = resolve('.x-roll');
  const legacy = resolve('.cueroll');
  return existsSync(preferred) || !existsSync(legacy) ? preferred : legacy;
}

export function localEditorApi(env: Record<string, string | undefined> = process.env, root = defaultStorageRoot(),
  cloud = motionCloud(env.XROLL_MOTION_KEY ?? process.env.XROLL_MOTION_KEY),
  source = motionSource(cloud, env.XROLL_MOTION_RENDERER_DIR)): Plugin {
  const ai = configureAi(env);
  const agent = agentBridge();
  const openings = new Map<string, Project>();
  const speech = localSpeech(root, { ...process.env, ...env });
  const jobs = new Map<string, { job: ExportJob; child: ChildProcess; cancelled: boolean }>();
  const directory = (id: string) => resolve(root, 'assets', id);
  const library = animationLibrary(directory, source);
  const libraryCatalog = async (refresh = false) => {
    const result = await library.catalog(undefined, refresh);
    return { ...result, templates: result.templates.map(entry => ({ ...entry, nativeId: nativeLibraryId(entry) })) };
  };
  const mediaFor = async (id: string) => JSON.parse(await readFile(resolve(directory(id), 'media.json'), 'utf8')) as Media;
  const exportInputFor = (media: Media) => resolve(directory(media.id), media.alpha ? 'original' : media.proxy ? 'preview.mp4' : 'original');
  const previewInputFor = (media: Media) => media.alpha
    ? { file: resolve(directory(media.id), media.proxy ? 'preview.webm' : 'original'), type: 'video/webm' }
    : { file: resolve(directory(media.id), media.proxy ? 'preview.mp4' : 'original'), type: 'video/mp4' };
  const videoSourcesFor = async (project: Project): Promise<VideoSources> => Object.fromEntries(await Promise.all(
    [...new Set(project.cards.flatMap(card => card.video ? [card.video] : []))].map(async id => {
      try {
        const media = await mediaFor(id);
        const input = exportInputFor(media);
        await stat(input);
        return [id, { media, input }] as const;
      } catch { throw new Error('此工作区缺少卡片关联的视频素材。'); }
    })));
  const handle = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith('/api/')) return next();
    const [, , route, key, extra] = url.pathname.split('/');
    const host = req.headers.host ?? '';
    const originHeader = req.headers.origin;
    const isMediaRead = (req.method === 'GET' || req.method === 'HEAD') &&
      (route === 'image' || route === 'video') && assetId(key) && extra === undefined;
    const isLoopbackOrigin = typeof originHeader === 'string' && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(originHeader);
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) ||
        (originHeader && originHeader !== `http://${host}` && !(isMediaRead && isLoopbackOrigin)) ||
        (req.headers['sec-fetch-site'] === 'cross-site' && !isMediaRead)) return json(res, { error: '只允许本地编辑器调用。' }, 403);
    if (isMediaRead && isLoopbackOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
    }
    try {
      if (route === 'library' && extra === undefined) {
        if (key === 'connection' && req.method === 'GET') {
          res.setHeader('Cache-Control', 'no-store');
          return json(res, await cloud.status());
        }
        if (key === 'connection' && req.method === 'POST') {
          if (originHeader !== `http://${host}`) return json(res, { error: '请从本机编辑器连接账号。' }, 403);
          res.setHeader('Cache-Control', 'no-store');
          let data: { key: unknown };
          try { data = JSON.parse((await body(req, 1024)).toString()); }
          catch { return json(res, { error: '连接数据格式无效。' }, 400); }
          await cloud.change(data?.key);
          return json(res, await cloud.status());
        }
        if (key === 'templates' && req.method === 'GET') {
          res.setHeader('Cache-Control', 'no-store');
          return json(res, await libraryCatalog(url.searchParams.get('refresh') === '1'));
        }
        if (key === 'preview' && req.method === 'POST') {
          const data = JSON.parse((await body(req, 64 * 1024)).toString());
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          const path = await library.render(data, url.searchParams.get('full') === '1', controller.signal);
          return json(res, { url: '/api/library/' + path.slice('/media/'.length) });
        }
        if (key && /^[a-f\d]{64}\.(?:mp4|mov|webm|png)$/.test(key) && req.method === 'GET') {
          const file = library.media('/media/' + key);
          if (!file) return json(res, { error: '预览已过期，请重新生成。' }, 404);
          const type = key.endsWith('.mov') ? 'video/quicktime' : key.endsWith('.webm') ? 'video/webm' : 'video/mp4';
          return await stream(req, res, file, type);
        }
        if (key === 'insert' && req.method === 'POST') {
          const data = JSON.parse((await body(req, 64 * 1024)).toString());
          const hasTpl = isLibraryRef(data?.template);
          const hasBg = isLibraryRef(data?.background);
          if ((!hasTpl && !hasBg) || !assetId(data.mediaId)) throw new Error('素材库模板、背景或原片引用无效。');
          if (data.kit !== undefined && !isLibraryRef(data.kit)) throw new Error('套装引用无效。');
          if (data.font !== undefined && (!hasTpl || !isLibraryRef(data.font))) throw new Error('字体需要搭配模板并指定有效版本。');
          if (data.style !== undefined && !isLibraryRef(data.style)) throw new Error('风格引用无效。');
          if (data.background !== undefined && !isLibraryRef(data.background)) throw new Error('背景引用无效。');
          if (data.transparent !== undefined && typeof data.transparent !== 'boolean') throw new Error('透明叠加参数无效。');
          if (data.useProjectTheme !== undefined && typeof data.useProjectTheme !== 'boolean') throw new Error('主题跟随参数无效。');
          if (data.theme !== undefined && !isProjectTheme(data.theme)) throw new Error('项目主题配置无效。');
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          const media = await mediaFor(data.mediaId);
          const { start, end, track } = data;
          if (!integer(start) || !integer(end) || start < 0 || end <= start || end > media.frames ||
              !integer(track) || !between(track, 0, 3)) throw new Error('素材库片段的时间范围或轨道无效。');
          const catalog = await library.catalog(controller.signal);
          const baseProject = data.theme ? { ...newProject(media), theme: data.theme } : newProject(media);
          const xrollOrigin = `http://${host}`;
          if (hasTpl) {
            const template = catalog.templates.find(item => item.id === data.template.id && item.version === data.template.version);
            if (!template) throw new Error(catalog.error ?? '找不到指定的模板版本。');
            return json(res, await library.makeCard(baseProject, template, start, end, track, data.params, controller.signal, {
              assetKind: 'template',
              font: data.font,
              kit: data.kit,
              style: data.style,
              background: data.background,
              backgroundParams: data.backgroundParams,
              transparent: data.transparent,
              useProjectTheme: data.useProjectTheme,
              xrollOrigin,
            }));
          }
          const background = catalog.backgrounds?.find(item => item.id === data.background.id && item.version === data.background.version);
          if (!background) throw new Error(catalog.error ?? '找不到指定的背景版本。');
          return json(res, await library.makeCard(baseProject, background, start, end, track, {}, controller.signal, {
            assetKind: 'background',
            kit: data.kit,
            style: data.style,
            background: data.background,
            backgroundParams: data.backgroundParams ?? data.params,
            transparent: data.transparent,
            useProjectTheme: data.useProjectTheme,
            xrollOrigin,
          }));
        }
      }
      if (route === 'agent' && (env.XROLL_AGENT_ENABLED ?? env.CUEROLL_AGENT_ENABLED) === '0') {
        return json(res, { error: '本机智能体连接已禁用。' }, 403);
      }
      if (route === 'agent' && extra === undefined) {
        if (key === 'open-project') {
          res.setHeader('Cache-Control', 'no-store');
          if (req.method === 'GET') return json(res, { openProject: 1 });
          if (req.method === 'POST' && url.searchParams.has('ticket')) {
            const ticket = url.searchParams.get('ticket')!;
            const project = openings.get(ticket);
            if (!project) return json(res, { error: '打开链接已使用或过期，请重新执行 open-project。' }, 410);
            openings.delete(ticket);
            return json(res, project);
          }
        }
        const sessionId = url.searchParams.get('session') ?? undefined;
        if (key === 'sessions' && req.method === 'GET') return json(res, { sessions: agent.list() });
        if (key === 'templates' && req.method === 'GET') {
          const catalog = await libraryCatalog();
          return json(res, {
            native: nativeTemplateCatalog(),
            library: catalog.templates,
            libraryBackgrounds: catalog.backgrounds ?? [],
            libraryKits: catalog.kits ?? [],
            libraryStyles: catalog.styles ?? [],
            libraryFonts: catalog.fonts ?? [],
            libraryError: catalog.error,
          });
        }
        if (key === 'project' && req.method === 'GET') {
          const { session, project } = agent.current(sessionId);
          const from = Number(url.searchParams.get('from') ?? 0);
          const to = Number(url.searchParams.get('to') ?? project.media.frames);
          if (!integer(from) || !integer(to) || from < 0 || to > project.media.frames || from >= to) {
            throw new Error('读取范围必须是项目内的有效整数帧。');
          }
          const catalog = await libraryCatalog();
          return json(res, { session: session.id, revision: session.revision, name: project.media.name,
            width: project.width, height: project.height, rate: project.rate, frames: project.media.frames, tracks: project.tracks,
            theme: resolveTheme(project.theme),
            chapters: project.chapters ?? defaultChapterBar(),
            captionStyle: project.captionStyle ?? defaultCaptionStyle(),
            designLayers: {
              presets: Object.values(themePresets).map(({ preset, name, description, surfaceStyle, fontId, backdrop, accent, surface }) =>
                ({ preset, name, description, surfaceStyle, fontId, backdrop, accent, surface })),
              surfaces: Object.values(surfacePresets),
              fonts: Object.values(fontPresets).map(({ id, name, description }) => ({ id, name, description })),
              backdrops: Object.values(backdropPresets),
              chapterStyles: [
                { id: 'bar', name: '通栏进度条' },
                { id: 'pills', name: '悬浮胶囊' },
              ],
              chapterPositions: [
                { id: 'top', name: '画幅顶部' },
                { id: 'bottom', name: '画幅底部' },
              ],
              captionPresets: [
                { id: 'box', name: '胶囊底板' },
                { id: 'clean', name: '电影柔影' },
                { id: 'outline', name: '粗描边大字' },
              ],
            },
            templates: nativeTemplateCatalog(),
            libraryTemplates: catalog.templates,
            libraryBackgrounds: catalog.backgrounds ?? [],
            libraryKits: catalog.kits ?? [],
            libraryStyles: catalog.styles ?? [],
            libraryFonts: catalog.fonts ?? [],
            libraryError: catalog.error,
            sounds: Object.entries(soundPresets).map(([id, sound]) => ({ id, name: sound.name })),
            subtitles: project.subtitles.filter(cue => cue.end > from && cue.start < to)
              .map(cue => ({ id: cue.id, startFrame: cue.start, endFrame: cue.end, text: cue.text })),
            cards: project.cards.filter(card => card.end > from && card.start < to)
              .map(({ id, track, template, start, end, title, detail, params, library, image, video }) =>
                ({ id, track, template, startFrame: start, endFrame: end, title, detail, params, library, image, video })),
          });
        }
        if (key === 'template' && req.method === 'GET') {
          const id = url.searchParams.get('id');
          const version = url.searchParams.get('version');
          if (isTemplate(id) && !version) return json(res, templates[id]);
          const catalog = await libraryCatalog();
          const matches = catalog.templates.filter(item => item.id === id && (!version || item.version === version));
          if (matches.length === 1) return json(res, matches[0]);
          if (matches.length > 1) throw new Error('请指定模板版本。');
          const bgMatches = (catalog.backgrounds ?? []).filter(item => item.id === id && (!version || item.version === version));
          if (bgMatches.length === 1) return json(res, { ...bgMatches[0], kind: 'background' });
          throw new Error(catalog.error ?? (bgMatches.length ? '请指定背景版本。' : '未知模板。'));
        }
        if (key === 'receipt' && req.method === 'GET') {
          const id = url.searchParams.get('id');
          if (!assetId(id)) throw new Error('指令 ID 无效。');
          return json(res, agent.receipt(id));
        }
        if (key === 'sync' && req.method === 'POST') {
          const data = JSON.parse((await body(req, 8 * 1024 ** 2)).toString()) as {
            id?: string; snapshot?: { project: Project | null; revision: string };
            ack?: { id: string; error?: string; exportId?: string };
          };
          if (!assetId(data?.id)) throw new Error('编辑器会话 ID 无效。');
          let snapshot;
          if (data.snapshot !== undefined) {
            const revision = data.snapshot?.revision;
            if (!assetId(revision)) throw new Error('项目版本无效。');
            const received = data.snapshot.project;
            let project: Project | null = null;
            if (received !== null) {
              if (!assetId(received?.media?.id)) throw new Error('原片引用无效。');
              project = validateProject(received, await mediaFor(received.media.id));
            }
            snapshot = { project, revision };
          }
          const ack = data.ack;
          if (ack && (!assetId(ack.id) || ack.error !== undefined && (typeof ack.error !== 'string' || ack.error.length > 8000) ||
              ack.exportId !== undefined && !assetId(ack.exportId))) throw new Error('指令回执无效。');
          return json(res, agent.sync(data.id, snapshot, ack));
        }
        if (key === 'command' && req.method === 'POST') {
          const data = JSON.parse((await body(req, 512 * 1024)).toString()) as {
            revision?: string; kind?: string; proposals?: unknown[]; frame?: number;
            theme?: unknown; themeReason?: unknown; chapters?: unknown; captionStyle?: unknown;
          };
          if (!assetId(data?.revision)) throw new Error('请读取当前项目后再提交指令。');
          const result: AiResult = { suggestions: [], issues: [] };
          const uploads = new Set<string>();
          if (data.kind === 'draft' && Array.isArray(data.proposals)) {
            await Promise.all(data.proposals.slice(0, 100).map(async row => {
              if (!row || typeof row !== 'object' || !('template' in row) || row.template !== mediaClip) return;
              const { image, video } = row as { image?: unknown; video?: unknown };
              const id = image ?? video;
              if (!assetId(id)) return;
              const file = resolve(directory(id), image ? 'image.png' : 'media.json');
              // Keep missing or mismatched uploads local to their own proposal.
              if (await stat(file).then(entry => entry.isFile(), () => false)) {
                uploads.add((image ? 'image:' : 'video:') + id);
              }
            }));
          }
          const prepare: Parameters<typeof agent.enqueue>[2] = project => {
            if (data.kind === 'draft') {
              const hasProposals = Array.isArray(data.proposals) && data.proposals.length > 0;
              const hasTheme = data.theme !== undefined;
              const hasChapters = data.chapters !== undefined;
              const hasCaptionStyle = data.captionStyle !== undefined;
              if (!hasProposals && !hasTheme && !hasChapters && !hasCaptionStyle) {
                throw new Error('请提供 proposals 列表、theme、chapters 或 captionStyle。');
              }
              if (hasTheme) {
                const checked = parseThemePatch(data.theme, project.theme);
                if (checked.error) throw new Error(checked.error);
                result.theme = checked.theme;
                if (typeof data.themeReason === 'string' && data.themeReason.trim()) {
                  result.themeReason = data.themeReason.trim().slice(0, 160);
                }
              }
              if (hasChapters) {
                const checked = parseChapterPatch(data.chapters, project.media.frames, project.chapters);
                if (checked.error) throw new Error(checked.error);
                result.chapters = checked.chapters;
              }
              if (hasCaptionStyle) {
                const checked = parseCaptionStylePatch(data.captionStyle, project.captionStyle);
                if (checked.error) throw new Error(checked.error);
                result.captionStyle = checked.captionStyle;
              }
              if (hasProposals) {
                addProposals(project, project.subtitles, data.proposals!, result, { batch: 1, limit: 100, tracks: true, library: draftCatalog, uploads });
                result.suggestions.sort((a, b) => a.card.start - b.card.start);
              }
              if (!result.suggestions.length && !result.theme && !result.chapters && !result.captionStyle) return;
              return { kind: 'draft', result };
            }
            if (data.kind === 'seek') {
              if (!integer(data.frame) || data.frame < 0 || data.frame >= project.media.frames) {
                throw new Error('播放头位置必须是项目内的整数帧。');
              }
              return { kind: 'seek', frame: data.frame };
            }
            if (data.kind === 'export') return { kind: 'export' };
            throw new Error('X-Roll 不支持这条指令。');
          };
          const external = data.kind === 'draft' && Array.isArray(data.proposals) && data.proposals.some(row =>
            row && typeof row === 'object' && (
              isLibraryRef((row as { template?: unknown }).template) ||
              isLibraryRef((row as { background?: unknown }).background)
            ));
          const controller = new AbortController();
          if (external) res.once('close', () => controller.abort());
          const draftCatalog = external ? await library.catalog(controller.signal) : undefined;
          let id: string | undefined;
          if (draftCatalog) {
            const { session, project } = agent.current(sessionId);
            if (session.revision !== data.revision) throw new AgentBridgeError('项目已经更新，请重新读取项目后再提交。', 409);
            if (draftCatalog.error) result.issues.push({ batch: 1, message: draftCatalog.error });
            const action = prepare(project);
            await renderLibraryProposals(project, result, draftCatalog, library, 1, controller.signal, `http://${host}`);
            if (action && (result.suggestions.length || result.theme || result.chapters || result.captionStyle)) {
              id = agent.enqueue(session.id, data.revision, () => action);
            }
          } else id = agent.enqueue(sessionId, data.revision, prepare);
          return json(res, { id, status: id ? 'queued' : 'rejected',
            ...(data.kind === 'draft' ? { valid: result.suggestions.length, issues: result.issues } : {}) }, id ? 202 : 422);
        }
      }
      if (route === 'asr' && extra === undefined && req.method === 'POST' && (key === 'check' || key === 'start')) {
        const data = JSON.parse((await body(req, 16 * 1024)).toString()) as {
          mediaId?: string; modelPath?: string; download?: boolean; install?: boolean };
        if (!assetId(data?.mediaId)) throw new Error('原片引用无效。');
        const modelPath = data.modelPath;
        if (modelPath !== undefined && (typeof modelPath !== 'string' || modelPath.length > 4096 || /[\x00-\x1f]/.test(modelPath))) {
          throw new Error('请输入有效的本地模型路径。');
        }
        const media = await mediaFor(data.mediaId);
        if (!media.audio) throw new Error('当前视频没有音轨。');
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        if (key === 'check') return json(res, await speech.status(modelPath?.trim(), controller.signal));
        if (speech.active) return json(res, { error: '另一个字幕识别任务正在运行。' }, 409);
        const stream = jsonStream<SubtitleEvent>(res);
        try {
          const result = await speech.recognize(media, exportInputFor(media), {
            modelPath: modelPath?.trim(), download: data.download === true, install: data.install === true,
          }, controller.signal, progress => stream.update({ progress }));
          stream.finish({ result });
        } catch (error) {
          stream.finish({ error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (route === 'ai' && !key && req.method === 'GET') return json(res, ai.status);
      if (route === 'ai' && !key && req.method === 'POST') {
        if (!ai.config) return json(res, { error: ai.status.error }, 503);
        const received = JSON.parse((await body(req, 8 * 1024 ** 2)).toString()) as Project;
        if (!assetId(received?.media?.id)) throw new Error('原片引用无效。');
        const project = validateProject(received, await mediaFor(received.media.id));
        if (!project.subtitles.length) throw new Error('请导入 SRT 后再生成建议。');
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const stream = jsonStream<AiEvent>(res);
        try {
          const result = await propose(project, ai.config, controller.signal, progress => stream.update({ progress }), library, `http://${host}`);
          stream.finish({ result });
        } catch (error) {
          stream.finish({ error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (req.method === 'POST' && extra === undefined && route === 'upload' && ['video', 'image', 'sound'].includes(key)) {
        const id = randomUUID();
        const folder = directory(id);
        const name = basename(url.searchParams.get('name') || '未命名');
        const file = resolve(folder, 'original');
        let progress: ReturnType<typeof jsonStream<{ update: VideoImportProgress } | { media: Media } | { error: string }>> | undefined;
        await mkdir(folder, { recursive: true });
        try {
          await body(req, key === 'video' ? 8 * 1024 ** 3 : 32 * 1024 ** 2, file);
          const head = await signature(file);
          const atom = head.toString('ascii', 4, 8);
          if (key === 'video') {
            if (!['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(atom) && head.readUInt32BE(0) !== 0x1a45dfa3) {
              throw new Error('请选择 MP4、MOV 或 WebM 视频。');
            }
            if (req.headers.accept === 'application/x-ndjson') progress = jsonStream(res);
            const media = await inspectMedia(folder, file, id, name,
              head.readUInt32BE(0) === 0x1a45dfa3 ? 'matroska' : 'mov', progress ? update => progress?.update({ update }) : undefined);
            await writeFile(resolve(folder, 'media.json'), JSON.stringify(media));
            return progress ? progress.finish({ media }) : json(res, media);
          }
          if (key === 'image') {
            const raw = await readFile(file);
            const isRaster = head.readUInt32BE(0) === 0x89504e47 || (head[0] === 255 && head[1] === 216) ||
              (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP');
            const isSvg = !isRaster && raw.length <= 2 * 1024 * 1024 &&
              /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(raw.subarray(0, 512).toString('utf8'));
            if (!isRaster && !isSvg) {
              throw new Error('请选择 PNG、JPEG、WebP 或 SVG 图片。');
            }
            const image = await loadImage(raw);
            if (!image.width || !image.height || image.width * image.height > 24000000) throw new Error('图片尺寸无效或像素过大。');
            const maxDim = Math.max(image.width, image.height);
            const scale = isSvg && maxDim < 512 ? 512 / maxDim : isSvg && maxDim > 2048 ? 2048 / maxDim : 1;
            const outW = Math.max(1, Math.round(image.width * scale));
            const outH = Math.max(1, Math.round(image.height * scale));
            const canvas = createCanvas(outW, outH);
            canvas.getContext('2d').drawImage(image, 0, 0, outW, outH);
            await writeFile(resolve(folder, 'image.png'), await canvas.encode('png'));
          } else {
            if (!/\.(wav|mp3)$/i.test(name)) throw new Error('请选择 WAV 或 MP3。');
            const format = /\.wav$/i.test(name) ? 'wav' : 'mp3';
            const info = JSON.parse((await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', format, '-select_streams', 'a:0',
              '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', file])).toString());
            if (!info.streams?.length || !between(Number(info.format?.duration), .01, 30)) {
              throw new Error('请选择时长在 0.01 至 30 秒之间的音效。');
            }
            const type = info.streams[0].codec_name === 'mp3' ? 'audio/mpeg' : 'audio/wav';
            if (type === 'audio/wav' && !info.streams[0].codec_name.startsWith('pcm_')) throw new Error('请选择 PCM WAV 或 MP3。');
            await writeFile(resolve(folder, 'sound.json'), JSON.stringify({ type }));
          }
          return json(res, { id, name });
        } catch (error) {
          await rm(folder, { recursive: true, force: true }).catch(() => undefined);
          if (progress) return progress.finish({ error: error instanceof Error ? error.message : String(error) });
          throw error;
        }
      }
      if (url.pathname === '/api/project/rough-cut' && req.method === 'POST') {
        const data = JSON.parse((await body(req, 8 * 1024 ** 2)).toString());
        if (!assetId(data?.mediaId) || !Array.isArray(data.transcript) || !Array.isArray(data.timeline?.clips) ||
            data.timeline.clips.length > 5000 || data.transcript.length > 10000)
          throw Error('粗剪工程数据无效或片段数量过多。');
        const media = await mediaFor(data.mediaId);
        const project = importTimeline(newProject(media), data.timeline, data.transcript);
        project.captionStyle = data.captionStyle;
        return json(res, validateProject(project, media));
      }
      if (route === 'cuts' && assetId(key)) {
        const dir = resolve(directory(key), 'cuts');
        if (req.method === 'POST' && extra === undefined) {
          const segments = JSON.parse((await body(req, 2 * 1024 ** 2)).toString());
          const media = await mediaFor(key);
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          const hash = await prepareSegmentPreview(dir, previewInputFor(media).file, media, segments, controller.signal);
          return json(res, { url: `/api/cuts/${key}/${hash}` });
        }
        if ((req.method === 'GET' || req.method === 'HEAD') && /^[a-f0-9]{64}$/.test(extra)) {
          return await stream(req, res, resolve(dir, extra + '.mp4'), 'video/mp4');
        }
      }
      const opening = url.pathname === '/api/agent/open-project';
      if ((opening || (route === 'project' && !key)) && req.method === 'POST') {
        const input = JSON.parse((await body(req, 8 * 1024 ** 2)).toString()) as Project;
        if (!assetId(input?.media?.id)) throw new Error('原片引用无效。');
        let media: Media;
        try { media = await mediaFor(input.media.id); }
        catch { throw new Error('此工作区缺少项目关联的原片。'); }
        const project = validateProject(input, media);
        await videoSourcesFor(project);
        for (const card of project.cards) {
          for (const imageId of cardImageIds(card)) await stat(resolve(directory(imageId), 'image.png'));
          if (card.sound && !isSoundPreset(card.sound.id)) await stat(resolve(directory(card.sound.id), 'sound.json'));
        }
        if (opening) {
          await stat(previewInputFor(media).file);
          if (openings.size >= 8) throw new AgentBridgeError('待打开工程过多，请稍后重试。', 429);
          const ticket = randomUUID();
          openings.set(ticket, project);
          setTimeout(() => openings.delete(ticket), 120000).unref();
          return json(res, { ticket });
        }
        return json(res, project);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && extra === undefined) {
        if (route === 'sound' && isSoundPreset(key)) {
          return await stream(req, res, await preparePreset(root, key), 'audio/wav');
        }
        if (assetId(key)) {
          if (route === 'video') {
            const preview = previewInputFor(await mediaFor(key));
            return await stream(req, res, preview.file, preview.type);
          }
          if (route === 'source') return json(res, await mediaFor(key));
          if (route === 'image') return await stream(req, res, resolve(directory(key), 'image.png'), 'image/png');
          if (route === 'sound') {
            const { type } = JSON.parse(await readFile(resolve(directory(key), 'sound.json'), 'utf8'));
            return await stream(req, res, resolve(directory(key), 'original'), type);
          }
          if (route === 'download') {
            const format = url.searchParams.get('format') ?? jobs.get(key)?.job.format ?? 'mp4';
            if (!isExportFormat(format)) throw new Error('导出格式无效。');
            const filename = `X-Roll-${key}.${format}`;
            return await stream(req, res, resolve(root, 'exports', filename), exportFormats[format].mime, filename);
          }
          if (route === 'export') return json(res, jobs.get(key)?.job ?? { error: '导出任务不存在。' }, jobs.has(key) ? 200 : 404);
        }
      }
      if (route === 'export' && !key && req.method === 'POST') {
        if ([...jobs.values()].some(({ job }) => !['done', 'error', 'cancelled'].includes(job.stage))) {
          return json(res, { error: '已有导出任务正在运行。' }, 409);
        }
        const format = url.searchParams.get('format') ?? 'mp4';
        if (!isExportFormat(format)) throw new Error('导出格式无效。');
        const encoder = url.searchParams.get('encoder') ?? 'software';
        if (encoder !== 'software' && encoder !== 'auto') throw new Error('MP4 编码模式无效。');
        const received = JSON.parse((await body(req, 8 * 1024 ** 2)).toString()) as Project;
        if (!assetId(received.media?.id)) throw new Error('原片引用无效。');
        const project = validateProject(received, await mediaFor(received.media.id));
        const videoSources = format === 'wav' ? {} : await videoSourcesFor(project);
        const id = randomUUID();
        const output = resolve(root, 'exports', `X-Roll-${id}.${format}`);
        const work = resolve(root, 'exports', `work-${id}`);
        await mkdir(resolve(root, 'exports'), { recursive: true });
        if ([...jobs.values()].some(({ job }) => !['done', 'error', 'cancelled'].includes(job.stage))) {
          return json(res, { error: '已有导出任务正在运行。' }, 409);
        }
        const child = fork(resolve('server/worker.ts'), [], { execArgv: ['--import', 'tsx'], windowsHide: true, stdio: 'ignore' });
        const entry = { job: { id, format, stage: 'prepare', progress: 0 } as ExportJob, child, cancelled: false };
        jobs.set(id, entry);
        child.on('message', message => { entry.job = message as ExportJob; });
        child.on('error', error => { entry.job = { ...entry.job, stage: 'error', error: error.message }; });
        child.on('exit', () => {
          if (!['done', 'error', 'cancelled'].includes(entry.job.stage)) {
            entry.job = { ...entry.job, stage: entry.cancelled ? 'cancelled' : 'error', error: entry.cancelled ? undefined : '导出进程提前退出。' };
            void rm(work, { recursive: true, force: true }).catch(() => undefined);
          }
        });
        child.send({ project, job: entry.job, input: exportInputFor(project.media), output, work, root, videoSources,
          format, encoder, cache: resolve(root, 'cache', 'overlay') });
        return json(res, entry.job, 202);
      }
      if (route === 'export' && assetId(key) && req.method === 'DELETE') {
        const entry = jobs.get(key);
        if (!entry) return json(res, { error: '导出任务不存在。' }, 404);
        if (entry.child.connected && !['done', 'error', 'cancelled', 'write'].includes(entry.job.stage)) {
          entry.cancelled = true;
          entry.child.send('cancel', () => undefined);
        }
        return json(res, entry.job);
      }
      return json(res, { error: '没有找到请求的资源。' }, 404);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        if (isMotionCloudError(error)) {
          json(res, {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.boundDevice ? { boundDevice: error.boundDevice } : {}),
            ...(error.manageUrl ? { manageUrl: error.manageUrl } : {}),
          }, error.status || 400);
        } else {
          json(res, { error: error instanceof Error ? error.message : String(error) },
            error instanceof AgentBridgeError ? error.status : 400);
        }
      }
    }
  };
  return {
    name: 'x-roll-local-api',
    configureServer(server) { server.middlewares.use(handle); },
    configurePreviewServer(server) { server.middlewares.use(handle); },
  };
}

