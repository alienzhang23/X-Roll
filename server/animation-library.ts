import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  isLibraryClip, isLibraryRef, libraryFormat,
  type LibraryBackground, type LibraryCatalog, type LibraryClip, type LibraryRef, type LibraryTemplate,
} from '../src/animation-library';
import { newCard, seconds, type Card, type Project, type Subtitle } from '../src/model';
import { luminance } from '../src/surface';
import { isTemplate, renderedLibraryTemplate, templateGroups, templates } from '../src/templates/catalog';
import { libraryTemplateLabels } from '../src/templates/library-labels';
import type { TemplateValues } from '../src/templates/types';
import { resolveFontStack, resolveTheme, type ProjectTheme } from '../src/theme';
import { inspectMedia } from './media';
import type { MotionSource } from './motion-renderer';
import { isMotionCloudError } from './xroll-motion-cloud';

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

export function animationLibrary(assetDirectory: (id: string) => string, source: MotionSource) {
  const previews = new Map<string, string>();
  async function catalog(signal?: AbortSignal, refresh = false): Promise<LibraryCatalog> {
    signal?.throwIfAborted();
    try {
      const online = await source.directory(refresh);
      signal?.throwIfAborted();
      return online;
    } catch (error) {
      signal?.throwIfAborted();
      if (isMotionCloudError(error)) {
        return {
          templates: [], error: error.message,
          cloudError: error.message,
          ...(error.code ? { cloudErrorCode: error.code } : {}),
          ...(error.boundDevice ? { cloudBoundDevice: error.boundDevice } : {}),
          ...(error.manageUrl ? { cloudManageUrl: error.manageUrl } : {}),
        };
      }
      const message = error instanceof Error ? error.message : '无法同步线上目录。';
      return { templates: [], error: message, cloudError: message };
    }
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
    const file = await source.render(payload, full, signal);
    const url = '/media/' + basename(file);
    if (!mediaPath.test(url)) throw new Error('Motion 渲染结果文件名无效。');
    previews.set(url, file);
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
      await pipeline(createReadStream(previews.get(path)!), createWriteStream(original), { signal });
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

  return { catalog, render, media: (path: string) => previews.get(path), makeCard };
}

export type AnimationLibrary = ReturnType<typeof animationLibrary>;
