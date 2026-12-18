import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import {
  isLibraryClip, isLibraryRef, libraryFormat,
  type LibraryStyle, type LibraryFont, type LibraryBackground, type LibraryCatalog, type LibraryClip, type LibraryKit, type LibraryRef, type LibraryTemplate,
} from '../src/animation-library';
import { newCard, seconds, type Card, type Project, type Subtitle } from '../src/model';
import { luminance } from '../src/surface';
import { isTemplate, renderedLibraryTemplate, templateGroups, templates } from '../src/templates/catalog';
import { libraryTemplateLabels } from '../src/templates/library-labels';
import type { TemplateValues } from '../src/templates/types';
import { resolveFontStack, resolveTheme, type ProjectTheme } from '../src/theme';
import { inspectMedia } from './media';
import { isMotionCloudError, type motionCloud } from './xroll-motion-cloud';

const unavailable = '素材库服务未连接。请启动 Animation Library 后刷新目录。';
const mediaPath = /^\/media\/[a-f\d]{64}\.(?:mp4|mov|webm)$/;
const assetUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const relativeMediaRef = /^\/api\/(?:image|video)\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function themeOverridesFromProject(theme?: ProjectTheme) {
  const resolved = resolveTheme(theme);
  const fontFamily = resolveFontStack(resolved);
  const backdrop = resolved.backdrop === 'warm-paper'
    ? '#F7F3EA'
    : (resolved.backdrop === 'tech-grid' && luminance(resolved.surface) > 0.5 ? '#0F172A' : resolved.surface);
  return {
    backdrop,
    accent: resolved.accent,
    ink: resolved.ink,
    muted: resolved.muted,
    onAccent: luminance(resolved.accent) > 0.55 ? '#111827' : '#FFFFFF',
    surface: resolved.surface,
    line: resolved.muted,
    radius: Math.max(0, Math.min(100, resolved.radius)),
    ...(/^[\p{L}\p{N} "',_-]+$/u.test(fontFamily) ? { fontFamily } : {}),
  };
}

function resolveMediaParamValue(value: string, assetDirectory: (id: string) => string, xrollOrigin: string) {
  if (relativeMediaRef.test(value)) return `${xrollOrigin}${value}`;
  if (assetUuid.test(value)) {
    if (existsSync(resolve(assetDirectory(value), 'image.png'))) return `${xrollOrigin}/api/image/${value}`;
    if (existsSync(resolve(assetDirectory(value), 'media.json'))) return `${xrollOrigin}/api/video/${value}`;
  }
  return value;
}

function resolveMediaParams(params: TemplateValues, assetDirectory: (id: string) => string, xrollOrigin?: string): TemplateValues {
  if (!xrollOrigin) return params;
  const out: TemplateValues = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string') out[k] = resolveMediaParamValue(v, assetDirectory, xrollOrigin);
    else if (Array.isArray(v)) out[k] = v.map(item => typeof item === 'string' ? resolveMediaParamValue(item, assetDirectory, xrollOrigin) : item);
    else out[k] = v;
  }
  return out;
}

export function nativeLibraryId({ id, version }: LibraryRef) {
  const native = version === '1.0.0' && id.startsWith('x-roll-') ? id.slice(7) : undefined;
  return isTemplate(native) && Object.hasOwn(libraryTemplateLabels, native) ? native : undefined;
}

export function nativeTemplateCatalog() {
  return templateGroups.flatMap(group => group.templates.map(id => ({
    id, name: templates[id].name, group: group.name, description: templates[id].description,
    seconds: templates[id].seconds, primary: templates[id].primary,
  })));
}

export function animationLibrary(address: string | undefined, assetDirectory: (id: string) => string, cloud?: ReturnType<typeof motionCloud>) {
  const configured = (address?.trim() || 'http://127.0.0.1:4786').replace(/\/$/, '');
  const origin = /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(configured) ? configured : undefined;
  async function call(path: string, init?: RequestInit, timeout = 4000) {
    if (!origin) throw new Error('XROLL_ANIMATION_LIBRARY_URL 必须是本机 127.0.0.1 HTTP 地址。');
    const signal = init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
    const response = await fetch(origin + path, { ...init, redirect: 'error', signal }).catch((error: unknown) => {
      init?.signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new Error('素材库渲染超时，请缩短片段时长或重试。');
      }
      throw new Error(unavailable);
    });
    if (!response.ok) {
      const message = (await response.json().catch(() => null))?.error;
      throw new Error(typeof message === 'string' ? message : `素材库返回 HTTP ${response.status}。`);
    }
    return response;
  }

  async function localCatalog(signal?: AbortSignal): Promise<LibraryCatalog> {
    try {
      const [assetsResponse, kitsResponse] = await Promise.all([
        call('/api/assets', { signal }),
        call('/api/kits', { signal }).catch(() => null),
      ]);
      const data = await assetsResponse.json() as (
        | (LibraryTemplate & { kind: 'template' }) | (LibraryBackground & { kind: 'background' })
        | (LibraryStyle & { kind: 'style' }) | (LibraryFont & { kind: 'font' })
      )[];
      if (!Array.isArray(data)) throw new Error('素材库目录格式无效。');
      const fonts = data.filter((entry): entry is LibraryFont & { kind: 'font' } =>
        entry?.kind === 'font' && isLibraryRef(entry) && typeof entry.source?.family === 'string')
        .map(({ id, version, name, description, source }) => ({ id, version, name, description, source: { family: source.family } }));
      const styles = data.filter((entry): entry is LibraryStyle & { kind: 'style' } =>
        entry?.kind === 'style' && isLibraryRef(entry) && Array.isArray(entry.source?.bindings))
        .map(({ id, version, name, description, source: { bindings, font, background } }) =>
          ({ id, version, name, description, source: { bindings, font, background } }));
      const templates = data.filter((entry): entry is LibraryTemplate & { kind: 'template' } =>
        entry?.kind === 'template' && isLibraryRef(entry)).map(entry => {
        const { id, version, name, category, tags, description, usage, source } = entry;
        const { formats, durationInFrames, parameterSchema } = source;
        return { id, version, name, category, tags, description, usage, source: { binding: source.binding, formats, durationInFrames, parameterSchema } };
      });
      const backgrounds = data.filter((entry): entry is LibraryBackground & { kind: 'background' } =>
        entry?.kind === 'background' && isLibraryRef(entry)).map(entry => {
        const { id, version, name, category, tags, description, usage, source } = entry;
        return {
          id, version, name, category, tags, description, usage,
          source: {
            type: source.type,
            ...(source.durationInFrames !== undefined ? { durationInFrames: source.durationInFrames } : {}),
            ...(source.parameterSchema ? { parameterSchema: source.parameterSchema } : {}),
          },
        };
      });
      let kits: LibraryKit[] = [];
      if (kitsResponse) {
        const rawKits = await kitsResponse.json().catch(() => null);
        if (Array.isArray(rawKits)) {
          kits = rawKits
            .filter(entry => entry && typeof entry === 'object' && isLibraryRef(entry) && isLibraryRef((entry as { style?: unknown }).style))
            .map(raw => {
              const entry = raw as LibraryKit & {
                styleAsset?: { name?: string };
                fontAsset?: { name?: string };
                backgroundAsset?: { name?: string };
                altStyleAssets?: { name?: string }[];
                recommendedBackgroundAssets?: { name?: string }[];
              };
              const altStyleNames = entry.altStyleNames ?? entry.altStyleAssets?.map(item => item.name).filter((v): v is string => Boolean(v));
              const recommendedBackgroundNames = entry.recommendedBackgroundNames ??
                entry.recommendedBackgroundAssets?.map(item => item.name).filter((v): v is string => Boolean(v));
              return {
                id: entry.id,
                version: entry.version,
                name: entry.name,
                tone: entry.tone,
                summary: entry.summary,
                bestFor: Array.isArray(entry.bestFor) ? entry.bestFor : [],
                energy: entry.energy,
                style: entry.style,
                ...(entry.styleName ?? entry.styleAsset?.name ? { styleName: entry.styleName ?? entry.styleAsset?.name } : {}),
                ...(entry.font ? { font: entry.font } : {}),
                ...(entry.fontName ?? entry.fontAsset?.name ? { fontName: entry.fontName ?? entry.fontAsset?.name } : {}),
                ...(entry.background ? { background: entry.background } : {}),
                ...(entry.backgroundName ?? entry.backgroundAsset?.name ? { backgroundName: entry.backgroundName ?? entry.backgroundAsset?.name } : {}),
                ...(entry.altStyles?.length ? { altStyles: entry.altStyles } : {}),
                ...(altStyleNames?.length ? { altStyleNames } : {}),
                ...(entry.recommendedBackgrounds?.length ? { recommendedBackgrounds: entry.recommendedBackgrounds } : {}),
                ...(recommendedBackgroundNames?.length ? { recommendedBackgroundNames } : {}),
                templates: Array.isArray(entry.templates) ? entry.templates.filter(isLibraryRef) : [],
                allowBorrowing: entry.allowBorrowing !== false,
                adaptBorrowedStyle: entry.adaptBorrowedStyle !== false,
              };
            });
        }
      }
      return { templates, backgrounds, kits, styles, fonts };
    } catch (error) {
      signal?.throwIfAborted();
      return { templates: [], backgrounds: [], kits: [], error: error instanceof Error ? error.message : unavailable };
    }
  }

  async function catalog(signal?: AbortSignal, refresh = false): Promise<LibraryCatalog> {
    const local = await localCatalog(signal);
    if (!cloud) return local;
    try {
      const online = await cloud.directory(refresh);
      signal?.throwIfAborted();
      const key = (r: LibraryRef) => r.id + '@' + r.version;
      const templates = new Map(online.templates.map(t => [key(t), t]));
      for (const item of [...local.templates].reverse()) templates.set(key(item), item);
      const kits = new Map(online.kits.map(k => [key(k), k]));
      for (const kit of [...local.kits ?? []].reverse()) {
        const members = [...kits.get(key(kit))?.templates ?? [], ...kit.templates];
        kits.set(key(kit), { ...kit, templates: [...new Map(members.map(t => [key(t), t])).values()] });
      }
      return { ...local, templates: [...templates.values()], kits: [...kits.values()], categories: online.categories };
    } catch (error) {
      signal?.throwIfAborted();
      if (isMotionCloudError(error)) {
        return {
          ...local,
          cloudError: error.message,
          ...(error.code ? { cloudErrorCode: error.code } : {}),
          ...(error.boundDevice ? { cloudBoundDevice: error.boundDevice } : {}),
          ...(error.manageUrl ? { cloudManageUrl: error.manageUrl } : {}),
        };
      }
      return { ...local, cloudError: error instanceof Error ? error.message : '无法同步线上目录。' };
    }
  }

  const pendingInstalls = new Map<string, Promise<void>>();
  async function ensureInstalled(ref: LibraryRef, signal?: AbortSignal) {
    if (!cloud || !(await cloud.status().catch(() => null))?.connected) return;
    const local = await localCatalog(signal);
    if (local.error || local.templates.some(item => item.id === ref.id && item.version === ref.version)) return;
    const key = ref.id + '@' + ref.version;
    let install = pendingInstalls.get(key);
    if (!install) {
      install = (async () => {
        const { enabled } = await (await call('/api/packages')).json();
        if (!enabled) throw new Error('请启动配置了可信公钥的 X-Roll Motion 本地运行时。');
        const bytes = await cloud.download(ref);
        await call('/api/packages/install', {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Uint8Array.from(bytes),
        }, 240000);
      })().finally(() => pendingInstalls.delete(key));
      pendingInstalls.set(key, install);
    }
    if (!signal) return install;
    signal.throwIfAborted();
    let abort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    try { await Promise.race([install, aborted]); }
    finally { signal.removeEventListener('abort', abort!); }
  }

  async function render(input: unknown, full: boolean, signal?: AbortSignal) {
    const options = input as {
      id?: unknown; version?: unknown;
      assetKind?: unknown;
      template?: unknown;
      kit?: unknown;
      style?: unknown;
      font?: unknown;
      background?: unknown;
      backgroundParams?: unknown;
      format?: unknown; params?: unknown; durationInFrames?: unknown;
      fps?: unknown; transparent?: unknown; themeOverrides?: unknown;
    } | null;
    const isBackgroundOnly = options?.assetKind === 'background' ||
      (!isLibraryRef(options?.template) && !isLibraryRef(input) && isLibraryRef(options?.background));
    if (options?.format !== 'landscape' && options?.format !== 'portrait') {
      throw new Error('请选择有效的素材库模板版本与画幅。');
    }
    const format = options.format;
    const { params = {}, durationInFrames, fps, transparent, themeOverrides } = options;
    const kitRef = isLibraryRef(options.kit) ? options.kit : undefined;
    if (options.font !== undefined && (isBackgroundOnly || !isLibraryRef(options.font))) {
      throw new Error('字体需要搭配模板并指定有效版本。');
    }
    const styleRef = isLibraryRef(options.style) ? options.style : undefined;
    const backgroundRef = isLibraryRef(options.background) ? options.background : undefined;
    const payload: Record<string, unknown> = {
      schemaVersion: 1,
      format,
      variant: 'original',
      durationInFrames,
    };

    if (isBackgroundOnly) {
      const targetBg = backgroundRef ?? (isLibraryRef(input) ? { id: input.id, version: input.version } : undefined);
      if (!targetBg) throw new Error('请选择有效的素材库背景版本与画幅。');
      if (!isLibraryClip({
        id: targetBg.id,
        version: targetBg.version,
        name: '背景',
        format,
        assetKind: 'background',
        params: {},
        kit: kitRef,
        style: styleRef,
        background: targetBg,
        backgroundParams: options.backgroundParams as TemplateValues | undefined,
      })) {
        throw new Error('素材库背景参数格式无效。');
      }
      payload.background = targetBg;
      if (options.backgroundParams && typeof options.backgroundParams === 'object') {
        payload.backgroundParams = options.backgroundParams;
      }
      if (styleRef) payload.style = styleRef;
      if (kitRef) payload.kit = kitRef;
    } else {
      const targetTpl = isLibraryRef(options.template)
        ? options.template
        : (isLibraryRef(input) ? { id: input.id, version: input.version } : undefined);
      if (!targetTpl) throw new Error('请选择有效的素材库模板版本与画幅。');
      if (!isLibraryClip({
        id: targetTpl.id,
        version: targetTpl.version,
        name: '模板',
        format,
        params: params as TemplateValues,
        kit: kitRef,
        style: styleRef,
        background: backgroundRef,
        backgroundParams: options.backgroundParams as TemplateValues | undefined,
      })) {
        throw new Error('素材库模板参数格式无效。');
      }
      await ensureInstalled(targetTpl, signal);
      payload.template = targetTpl;
      if (options.font) payload.font = options.font;
      payload.params = params;
      if (kitRef) payload.kit = kitRef;
      if (styleRef) payload.style = styleRef;
      if (backgroundRef) payload.background = backgroundRef;
      if (options.backgroundParams && typeof options.backgroundParams === 'object') {
        payload.backgroundParams = options.backgroundParams;
      }
    }

    if (typeof fps === 'number' && Number.isInteger(fps) && fps >= 1 && fps <= 120) payload.fps = fps;
    if (typeof transparent === 'boolean') payload.transparent = transparent;
    if (themeOverrides && typeof themeOverrides === 'object') payload.themeOverrides = themeOverrides;
    const response = await call(full ? '/api/preview?full=1' : '/api/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify(payload),
    }, 240000);
    const { url } = await response.json() as { url: string };
    if (typeof url !== 'string' || !mediaPath.test(url)) throw new Error('素材库返回的视频地址无效。');
    return url;
  }

  async function makeCard(project: Project, entry: LibraryTemplate | LibraryBackground, start: number, end: number, track: number,
    params: unknown, signal?: AbortSignal,
    options?: {
      transparent?: boolean;
      useProjectTheme?: boolean;
      xrollOrigin?: string;
      assetKind?: 'template' | 'background';
      kit?: LibraryRef;
      style?: LibraryRef;
      font?: LibraryRef;
      background?: LibraryRef;
      backgroundParams?: TemplateValues;
    }): Promise<Card> {
    const format = libraryFormat(project.width, project.height);
    const assetKind = options?.assetKind ?? ('type' in entry.source ? 'background' : 'template');
    const resolvedBgParams = options?.backgroundParams
      ? resolveMediaParams(options.backgroundParams, assetDirectory, options?.xrollOrigin)
      : undefined;
    const rawParams = assetKind === 'background' ? {} : ((params ?? {}) as TemplateValues);
    const library: LibraryClip = {
      id: entry.id,
      version: entry.version,
      name: entry.name,
      format,
      params: rawParams,
      ...(assetKind === 'background' ? { assetKind: 'background' } : {}),
      ...(options?.kit ? { kit: options.kit } : {}),
      ...(options?.style ? { style: options.style } : {}),
      ...(options?.font ? { font: options.font } : {}),
      ...(options?.background ? { background: options.background } : assetKind === 'background' ? { background: { id: entry.id, version: entry.version } } : {}),
      ...(options?.backgroundParams ? { backgroundParams: options.backgroundParams } : {}),
      ...(options?.transparent !== undefined ? { transparent: options.transparent } : {}),
      ...(options?.useProjectTheme !== undefined ? { useProjectTheme: options.useProjectTheme } : {}),
    };
    if (!isLibraryClip(library)) throw new Error('素材库模板参数格式无效。');
    const renderFps = Math.max(1, Math.min(120, Math.round(project.rate.num / project.rate.den)));
    const durationInFrames = Math.max(30, Math.min(3600, Math.round(seconds(end - start, project.rate) * renderFps)));
    const resolvedParams = assetKind === 'background' ? {} : resolveMediaParams(library.params, assetDirectory, options?.xrollOrigin);
    const themeOverrides = options?.useProjectTheme ? themeOverridesFromProject(project.theme) : undefined;
    const path = await render({
      id: entry.id,
      version: entry.version,
      assetKind,
      format,
      params: resolvedParams,
      ...(options?.kit ? { kit: options.kit } : {}),
      ...(options?.style ? { style: options.style } : {}),
      ...(options?.font ? { font: options.font } : {}),
      ...(library.background ? { background: library.background } : {}),
      ...(resolvedBgParams ? { backgroundParams: resolvedBgParams } : {}),
      durationInFrames,
      fps: renderFps,
      ...(options?.transparent !== undefined ? { transparent: options.transparent } : {}),
      ...(themeOverrides ? { themeOverrides } : {}),
    }, true, signal);
    const ext = path.endsWith('.mov') ? 'mov' : path.endsWith('.webm') ? 'webm' : 'mp4';
    const container = ext === 'webm' ? 'matroska' : 'mov';
    const id = randomUUID();
    const folder = assetDirectory(id);
    const original = resolve(folder, 'original');
    await mkdir(folder, { recursive: true });
    try {
      const response = await call(path, { signal }, 60000);
      if (!response.body) throw new Error('素材库没有返回视频文件。');
      await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream), createWriteStream(original), { signal });
      const media = await inspectMedia(folder, original, id, `${entry.name}.${ext}`, container);
      signal?.throwIfAborted();
      await writeFile(resolve(folder, 'media.json'), JSON.stringify(media));
      const interval: Subtitle = { id: '', start, end, text: entry.name };
      return { ...newCard(project, renderedLibraryTemplate, start, interval, track), video: id, library };
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  return { catalog, render, media: (path: string, signal: AbortSignal, range?: string) =>
    call(path, { signal, headers: range ? { Range: range } : undefined }, 60000), makeCard };
}

export type AnimationLibrary = ReturnType<typeof animationLibrary>;
