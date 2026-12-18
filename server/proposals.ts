import type { AiIssue, AiResult } from '../src/ai';
import { newCard, type Project, type Subtitle } from '../src/model';
import { isSoundPreset, soundPresets } from '../src/sound-presets';
import { isTemplate, mediaClip, renderedLibraryTemplate, validTemplateValues } from '../src/templates/catalog';
import type { TemplateValues } from '../src/templates/types';
import { isLibraryClip, isLibraryRef, libraryFormat, type LibraryCatalog } from '../src/animation-library';
import type { AnimationLibrary } from './animation-library';

export const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

export function addProposals(project: Project, cues: Subtitle[], rows: unknown[], result: AiResult,
  { batch, limit, tracks = false, library, uploads }: {
    batch: number; limit: number; tracks?: boolean; library?: LibraryCatalog; uploads?: ReadonlySet<string>;
  }) {
  const byId = new Map(cues.map(cue => [cue.id, cue]));
  for (const [i, value] of rows.slice(0, limit).entries()) {
    const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const cueId = typeof raw.cueId === 'string' ? raw.cueId : undefined;
    const issue: Omit<AiIssue, 'message'> = { batch, item: i + 1, cueId };
    const reject = (message: string) => result.issues.push({ ...issue, message });
    const media = raw.template === mediaClip;
    const image = typeof raw.image === 'string' ? raw.image : undefined;
    const video = typeof raw.video === 'string' ? raw.video : undefined;
    if (media) {
      if ((raw.image !== undefined) === (raw.video !== undefined) ||
          !uploads?.has(image ? 'image:' + image : 'video:' + video) ||
          [raw.kit, raw.style, raw.font, raw.background, raw.params, raw.backgroundParams].some(v => v !== undefined)) {
        reject('外部素材需要一个已上传的图片或视频 ID，不能混用模板参数。'); continue;
      }
    } else if (raw.image !== undefined || raw.video !== undefined) {
      reject('独立图片或视频请使用 media-clip。'); continue;
    }
    const cue = media && raw.cueId === undefined
      ? { id: '', text: '', start: 0, end: project.media.frames }
      : cueId === undefined ? undefined : byId.get(cueId);
    if (!cue) { reject('字幕编号缺失或不在可用字幕中。'); continue; }
    const native = isTemplate(raw.template) ? raw.template : undefined;
    const ref = isLibraryRef(raw.template) ? raw.template : undefined;
    const bgRef = isLibraryRef(raw.background) ? raw.background : undefined;
    const kitRef = isLibraryRef(raw.kit) ? raw.kit : undefined;
    const fontRef = isLibraryRef(raw.font) ? raw.font : undefined;
    if (raw.font !== undefined && (!ref || !fontRef)) { reject('字体需要搭配素材库模板并指定有效版本。'); continue; }
    if (fontRef && !library?.fonts?.some(f => f.id === fontRef.id && f.version === fontRef.version)) {
      reject('找不到指定的字体版本。'); continue;
    }
    const styleRef = isLibraryRef(raw.style) ? raw.style : undefined;
    if (raw.kit !== undefined && !kitRef) { reject('kit 引用格式无效。'); continue; }
    if (raw.style !== undefined && !styleRef) { reject('style 引用格式无效。'); continue; }
    if (raw.background !== undefined && !bgRef) { reject('background 引用格式无效。'); continue; }
    if (kitRef && library?.kits?.length && !library.kits.some(k => k.id === kitRef.id && k.version === kitRef.version)) {
      reject('找不到指定的套装版本。'); continue;
    }
    const bgAsset = bgRef ? library?.backgrounds?.find(entry => entry.id === bgRef.id && entry.version === bgRef.version) : undefined;
    if (bgRef && library?.backgrounds && !bgAsset) {
      reject('找不到指定的背景版本。'); continue;
    }
    const external = ref && library?.templates.find(entry => entry.id === ref.id && entry.version === ref.version);
    const pureBackground = !raw.template && bgAsset ? bgAsset : undefined;
    if (!media && !native && !external && !pureBackground) {
      reject('未知或缺失的模板。'); continue;
    }
    const start = raw.startFrame, end = raw.endFrame;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || start < cue.start || (media ? start >= cue.end : end > cue.end) || end <= start ||
        start < 0 || end > project.media.frames) {
      reject('起止帧无效或超出对应字幕的范围。'); continue;
    }
    if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 160) {
      reject('缺少有效标题，或标题超过 160 字符。'); continue;
    }
    if (raw.detail !== undefined && (typeof raw.detail !== 'string' || raw.detail.length > 320)) {
      reject('说明字段无效或超过 320 字符。'); continue;
    }
    if (raw.sound !== undefined && !isSoundPreset(raw.sound)) { reject('未知音效。'); continue; }
    if (raw.transparent !== undefined && typeof raw.transparent !== 'boolean') { reject('transparent 字段必须是布尔值。'); continue; }
    if (raw.useProjectTheme !== undefined && typeof raw.useProjectTheme !== 'boolean') { reject('useProjectTheme 字段必须是布尔值。'); continue; }
    const libraryClip = external
      ? {
          id: external.id,
          version: external.version,
          name: external.name,
          format: libraryFormat(project.width, project.height),
          params: raw.params ?? {},
          ...(fontRef ? { font: fontRef } : {}),
          ...(kitRef ? { kit: kitRef } : {}),
          ...(styleRef ? { style: styleRef } : {}),
          ...(bgRef ? { background: bgRef } : {}),
          ...(raw.backgroundParams !== undefined ? { backgroundParams: raw.backgroundParams } : {}),
          ...(raw.transparent !== undefined ? { transparent: raw.transparent } : {}),
          ...(raw.useProjectTheme !== undefined ? { useProjectTheme: raw.useProjectTheme } : {}),
        }
      : pureBackground
        ? {
            id: pureBackground.id,
            version: pureBackground.version,
            name: pureBackground.name,
            format: libraryFormat(project.width, project.height),
            assetKind: 'background' as const,
            params: {},
            ...(kitRef ? { kit: kitRef } : {}),
            ...(styleRef ? { style: styleRef } : {}),
            background: bgRef,
            ...(raw.backgroundParams !== undefined ? { backgroundParams: raw.backgroundParams } : raw.params !== undefined ? { backgroundParams: raw.params } : {}),
            ...(raw.transparent !== undefined ? { transparent: raw.transparent } : {}),
            ...(raw.useProjectTheme !== undefined ? { useProjectTheme: raw.useProjectTheme } : {}),
          }
        : undefined;
    if ((native && !validTemplateValues(native, raw.params)) ||
        (libraryClip && !isLibraryClip(libraryClip))) { reject('模板专属参数格式无效。'); continue; }
    if (tracks && raw.track !== undefined && (!Number.isSafeInteger(raw.track) ||
        (raw.track as number) < 0 || (raw.track as number) >= project.tracks.length)) {
      reject(`轨道必须是 0 到 ${project.tracks.length - 1} 的整数。`); continue;
    }
    const track = tracks && typeof raw.track === 'number' ? raw.track : 0;
    if (result.suggestions.some(({ card }) => card.track === track && overlaps({ start, end }, card))) {
      reject('与同轨另一条有效建议的时间重叠。'); continue;
    }
    const card = newCard(project, media ? mediaClip : native ?? renderedLibraryTemplate, start, { ...cue, start, end }, track);
    if (media) { card.image = image; card.video = video; }
    card.title = raw.title.trim();
    card.detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
    if (native && raw.params) card.params = raw.params as TemplateValues;
    if (isLibraryClip(libraryClip)) card.library = libraryClip;
    if (isSoundPreset(raw.sound)) card.sound = { id: raw.sound, offset: 0, gain: soundPresets[raw.sound].gain, muted: false };
    result.suggestions.push({ cueId: cue.id, card });
  }
  if (rows.length > limit) result.issues.push({ batch, message: `本批超出 ${limit} 张上限的建议已跳过。` });
}

export async function renderLibraryProposals(project: Project, result: AiResult, directory: LibraryCatalog,
  library: AnimationLibrary, batch: number, signal?: AbortSignal, xrollOrigin?: string) {
  const ready: AiResult['suggestions'] = [];
  for (const entry of result.suggestions) {
    const card = entry.card;
    if (!card.library || card.video) { ready.push(entry); continue; }
    try {
      const clip = card.library;
      const isBg = clip.assetKind === 'background';
      const entryItem = isBg
        ? directory.backgrounds?.find(item => item.id === clip.id && item.version === clip.version)
        : directory.templates.find(item => item.id === clip.id && item.version === clip.version);
      if (!entryItem) throw new Error(isBg ? '找不到指定的背景版本。' : '找不到指定的模板版本。');
      const rendered = await library.makeCard(project, entryItem, card.start, card.end, card.track, clip.params, signal, {
        assetKind: clip.assetKind,
        kit: clip.kit,
        style: clip.style,
        font: clip.font,
        background: clip.background,
        backgroundParams: clip.backgroundParams,
        transparent: clip.transparent,
        useProjectTheme: clip.useProjectTheme,
        xrollOrigin,
      });
      ready.push({ ...entry, card: { ...card, video: rendered.video } });
    } catch (error) {
      signal?.throwIfAborted();
      result.issues.push({ batch, cueId: entry.cueId, message: `${card.library.name}：${error instanceof Error ? error.message : '渲染失败。'}` });
    }
  }
  result.suggestions = ready;
}

