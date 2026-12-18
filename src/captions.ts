import { hasActiveChapterBar, type ChapterBarConfig } from './chapters';
import type { ProjectTheme } from './theme';

export type CaptionStylePreset = 'box' | 'clean' | 'outline';
export type CaptionBarConfig = {
  enabled: boolean;
  preset: CaptionStylePreset;
  fontSize: number;
  bottomMargin: number;
  maxLines: 1 | 2;
};

export type CaptionTone = 'normal' | 'focus' | 'warn' | 'good';
export type CaptionSpan = { text: string; tone: CaptionTone };

export const defaultCaptionStyle = (): CaptionBarConfig => ({
  enabled: false,
  preset: 'box',
  fontSize: 44,
  bottomMargin: 8,
  maxLines: 2,
});

export function hasActiveCaptions(project: {
  subtitles: readonly { start: number; end: number }[];
  captionStyle?: CaptionBarConfig;
}): boolean {
  return Boolean(project.captionStyle?.enabled && project.subtitles.length > 0);
}

export function activeCaptionAt<T extends { start: number; end: number }>(
  subtitles: readonly T[],
  frame: number,
): T | undefined {
  return subtitles.find(cue => frame >= cue.start && frame < cue.end);
}

export function isCaptionBarConfig(value: unknown): value is CaptionBarConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const cfg = value as Record<string, unknown>;
  return typeof cfg.enabled === 'boolean' &&
    (cfg.preset === 'box' || cfg.preset === 'clean' || cfg.preset === 'outline') &&
    typeof cfg.fontSize === 'number' && Number.isFinite(cfg.fontSize) && cfg.fontSize >= 28 && cfg.fontSize <= 76 &&
    typeof cfg.bottomMargin === 'number' && Number.isFinite(cfg.bottomMargin) && cfg.bottomMargin >= 4 && cfg.bottomMargin <= 28 &&
    (cfg.maxLines === 1 || cfg.maxLines === 2);
}

export function parseCaptionStylePatch(
  raw: unknown,
  current?: CaptionBarConfig,
): { captionStyle?: CaptionBarConfig; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '全局字幕样式配置必须是 JSON 对象。' };
  }
  const input = raw as Record<string, unknown>;
  const base = current ?? defaultCaptionStyle();
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    return { error: 'captionStyle.enabled 必须是布尔值。' };
  }
  if (input.preset !== undefined && input.preset !== 'box' && input.preset !== 'clean' && input.preset !== 'outline') {
    return { error: `未知字幕预设样式：${String(input.preset)}` };
  }
  if (input.fontSize !== undefined && (typeof input.fontSize !== 'number' || !Number.isFinite(input.fontSize) || input.fontSize < 28 || input.fontSize > 76)) {
    return { error: 'captionStyle.fontSize 必须是 28 到 76 的数字。' };
  }
  if (input.bottomMargin !== undefined && (typeof input.bottomMargin !== 'number' || !Number.isFinite(input.bottomMargin) || input.bottomMargin < 4 || input.bottomMargin > 28)) {
    return { error: 'captionStyle.bottomMargin 必须是 4 到 28 的数字。' };
  }
  if (input.maxLines !== undefined && input.maxLines !== 1 && input.maxLines !== 2) {
    return { error: 'captionStyle.maxLines 只能是 1 或 2。' };
  }
  const hasStyleField = input.preset !== undefined || input.fontSize !== undefined ||
    input.bottomMargin !== undefined || input.maxLines !== undefined;
  return {
    captionStyle: {
      enabled: input.enabled !== undefined ? input.enabled : hasStyleField ? true : base.enabled,
      preset: (input.preset as CaptionStylePreset | undefined) ?? base.preset,
      fontSize: input.fontSize !== undefined ? Math.round(input.fontSize) : base.fontSize,
      bottomMargin: input.bottomMargin !== undefined ? Math.round(input.bottomMargin) : base.bottomMargin,
      maxLines: (input.maxLines as 1 | 2 | undefined) ?? base.maxLines,
    },
  };
}

export function parseCaptionSegments(text: string): CaptionSpan[] {
  const clean = text.replace(/\s*\n\s*/g, ' ').trim();
  if (!clean) return [];
  const spans: CaptionSpan[] = [];
  const regex = /\{([^{}]+)\}|\[([^\[\]]+)\]|<([^<>]+)>/g;
  let last = 0;
  for (const match of clean.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > last) spans.push({ text: clean.slice(last, idx), tone: 'normal' });
    if (match[1] !== undefined) spans.push({ text: match[1], tone: 'focus' });
    else if (match[2] !== undefined) spans.push({ text: match[2], tone: 'warn' });
    else if (match[3] !== undefined) spans.push({ text: match[3], tone: 'good' });
    last = idx + match[0].length;
  }
  if (last < clean.length) spans.push({ text: clean.slice(last), tone: 'normal' });
  return spans;
}

function parseHex(hex: string): [number, number, number] {
  const clean = /^#[\da-f]{6}$/i.test(hex) ? hex.slice(1) : '141820';
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function rgba(hex: string, alpha: number) {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function luminance(hex: string) {
  const [r, g, b] = parseHex(hex).map(v => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

type StyledLine = { runs: CaptionSpan[]; width: number };

function wrapCaptionSpans(
  ctx: CanvasRenderingContext2D,
  spans: CaptionSpan[],
  maxWidth: number,
  maxLines: number,
): StyledLine[] {
  const chars: { ch: string; tone: CaptionTone }[] = [];
  for (const span of spans) {
    for (const ch of span.text) chars.push({ ch, tone: span.tone });
  }
  if (!chars.length) return [];

  const lines: { ch: string; tone: CaptionTone }[][] = [[]];
  let lineW = 0;
  for (const item of chars) {
    const cw = ctx.measureText(item.ch).width;
    const current = lines[lines.length - 1];
    if (current.length > 0 && lineW + cw > maxWidth) {
      if (lines.length === maxLines) {
        while (current.length > 1) {
          const curStr = current.map(c => c.ch).join('');
          if (ctx.measureText(curStr + '…').width <= maxWidth) break;
          current.pop();
        }
        current.push({ ch: '…', tone: current.at(-1)?.tone ?? 'normal' });
        break;
      }
      lines.push([item]);
      lineW = cw;
    } else {
      current.push(item);
      lineW += cw;
    }
  }

  return lines.map(lineChars => {
    const runs: CaptionSpan[] = [];
    for (const item of lineChars) {
      const prev = runs.at(-1);
      if (prev && prev.tone === item.tone) prev.text += item.ch;
      else runs.push({ text: item.ch, tone: item.tone });
    }
    const text = runs.map(r => r.text).join('');
    return { runs, width: ctx.measureText(text).width };
  });
}

export function drawGlobalCaption(
  ctx: CanvasRenderingContext2D,
  project: {
    width: number;
    height: number;
    subtitles: readonly { start: number; end: number; text: string }[];
    captionStyle?: CaptionBarConfig;
    chapters?: ChapterBarConfig;
  },
  frame: number,
  theme: ProjectTheme,
  font: string,
) {
  if (!hasActiveCaptions(project)) return;
  const cfg = project.captionStyle!;
  const cue = activeCaptionAt(project.subtitles, frame);
  if (!cue) return;

  const spans = parseCaptionSegments(cue.text);
  if (!spans.length) return;

  const { width, height } = project;
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const fontSize = Math.max(12, Math.round(cfg.fontSize * unit));
  const weight = cfg.preset === 'outline' ? 800 : 700;
  ctx.save();
  ctx.font = `${weight} ${fontSize}px ${font}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const padX = Math.round(22 * unit);
  const padY = Math.round(10 * unit);
  const maxTextW = Math.round(width * (portrait ? 0.88 : 0.84)) - (cfg.preset === 'box' ? padX * 2 : 0);
  const lines = wrapCaptionSpans(ctx, spans, Math.max(80, maxTextW), cfg.maxLines);
  if (!lines.length) {
    ctx.restore();
    return;
  }

  const lineH = Math.round(fontSize * 1.38) + (cfg.preset === 'box' ? padY : 0);
  const lineGap = Math.round(8 * unit);
  const totalH = lines.length * lineH + (lines.length - 1) * lineGap;
  let bottomOffset = Math.round((height * cfg.bottomMargin) / 100);
  if (hasActiveChapterBar(project) && project.chapters?.position === 'bottom') {
    const chapterH = Math.max(26, Math.round((portrait ? 48 : 44) * unit));
    bottomOffset = Math.max(bottomOffset, chapterH + Math.round(height * 0.068));
  }
  const startY = Math.max(Math.round(height * 0.04), height - bottomOffset - totalH);

  const lightBox = cfg.preset === 'box' && luminance(theme.surface) > 0.45;
  const toneColor = (tone: CaptionTone) => {
    switch (tone) {
      case 'focus': return theme.accent;
      case 'warn': return lightBox ? '#e11d48' : '#fb7185';
      case 'good': return lightBox ? '#059669' : '#34d399';
      default: return cfg.preset === 'box' ? theme.ink : '#ffffff';
    }
  };

  lines.forEach((line, i) => {
    const cy = startY + i * (lineH + lineGap) + lineH / 2;
    const startX = (width - line.width) / 2;

    if (cfg.preset === 'box') {
      const boxW = line.width + padX * 2;
      const boxX = (width - boxW) / 2;
      const boxY = cy - lineH / 2;
      const r = Math.max(6, Math.min(lineH / 2, theme.radius * unit));
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 18 * unit;
      ctx.shadowOffsetY = 6 * unit;
      ctx.fillStyle = rgba(theme.surface, 0.9);
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, lineH, r);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = Math.max(1, 1.5 * unit);
      ctx.strokeStyle = lightBox ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.16)';
      ctx.stroke();
      ctx.restore();
    }

    let cursorX = startX;
    for (const run of line.runs) {
      const rw = ctx.measureText(run.text).width;
      if (cfg.preset === 'clean' || cfg.preset === 'outline') {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.strokeStyle = 'rgba(10, 12, 18, 0.92)';
        ctx.lineWidth = Math.max(2, (cfg.preset === 'outline' ? 7 : 3) * unit);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 8 * unit;
        ctx.shadowOffsetY = 2 * unit;
        ctx.strokeText(run.text, cursorX, cy);
        ctx.restore();
      }
      ctx.fillStyle = toneColor(run.tone);
      ctx.fillText(run.text, cursorX, cy);
      cursorX += rw;
    }
  });

  ctx.restore();
}
