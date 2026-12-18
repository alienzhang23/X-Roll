import type { ProjectTheme } from './theme';

export type ChapterItem = { id: string; title: string; start: number };
export type ChapterBarStyle = 'bar' | 'pills';
export type ChapterBarPosition = 'top' | 'bottom';
export type ChapterBarConfig = {
  enabled: boolean;
  style: ChapterBarStyle;
  position: ChapterBarPosition;
  items: ChapterItem[];
};

export const defaultChapterBar = (): ChapterBarConfig => ({
  enabled: false,
  style: 'bar',
  position: 'top',
  items: [],
});

export function sortedChapters(items: readonly ChapterItem[]): ChapterItem[] {
  return [...items].sort((a, b) => a.start - b.start);
}

export function hasActiveChapterBar(project: { chapters?: ChapterBarConfig }): boolean {
  return Boolean(project.chapters?.enabled && project.chapters.items.length > 0);
}

export function isChapterBarConfig(value: unknown, maxFrames: number): value is ChapterBarConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const cfg = value as Record<string, unknown>;
  if (typeof cfg.enabled !== 'boolean') return false;
  if (cfg.style !== 'bar' && cfg.style !== 'pills') return false;
  if (cfg.position !== 'top' && cfg.position !== 'bottom') return false;
  if (!Array.isArray(cfg.items) || cfg.items.length > 12) return false;
  return cfg.items.every(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const row = item as Record<string, unknown>;
    return typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 64 &&
      typeof row.title === 'string' && row.title.trim().length > 0 && row.title.length <= 40 &&
      Number.isSafeInteger(row.start) && (row.start as number) >= 0 && (row.start as number) < maxFrames;
  });
}

export function parseChapterPatch(
  raw: unknown,
  maxFrames: number,
  current?: ChapterBarConfig,
): { chapters?: ChapterBarConfig; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '章节进度轨配置必须是 JSON 对象。' };
  }
  const input = raw as Record<string, unknown>;
  const base = current ?? defaultChapterBar();
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    return { error: 'chapters.enabled 必须是布尔值。' };
  }
  if (input.style !== undefined && input.style !== 'bar' && input.style !== 'pills') {
    return { error: `未知章节轨样式：${String(input.style)}` };
  }
  if (input.position !== undefined && input.position !== 'top' && input.position !== 'bottom') {
    return { error: `未知章节轨位置：${String(input.position)}` };
  }

  let items = base.items;
  if (input.items !== undefined) {
    if (!Array.isArray(input.items) || input.items.length > 12) {
      return { error: 'chapters.items 必须是最多 12 个章节的数组。' };
    }
    const parsed: ChapterItem[] = [];
    for (const [index, entry] of input.items.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { error: `第 ${index + 1} 个章节条目无效。` };
      }
      const row = entry as Record<string, unknown>;
      if (row.id !== undefined && (typeof row.id !== 'string' || !row.id.trim() || row.id.length > 64)) {
        return { error: `第 ${index + 1} 个章节的 id 无效。` };
      }
      if (typeof row.title !== 'string' || !row.title.trim() || row.title.trim().length > 40) {
        return { error: `第 ${index + 1} 个章节标题须为 1–40 字。` };
      }
      if (!Number.isSafeInteger(row.start) || (row.start as number) < 0 || (row.start as number) >= maxFrames) {
        return { error: `第 ${index + 1} 个章节起点帧超出原片范围。` };
      }
      const id = typeof row.id === 'string' && row.id.trim()
        ? row.id.trim()
        : globalThis.crypto.randomUUID();
      parsed.push({ id, title: row.title.trim(), start: row.start as number });
    }
    items = sortedChapters(parsed);
  }

  const enabled = input.enabled !== undefined
    ? input.enabled
    : input.items !== undefined ? items.length > 0 : base.enabled;

  return {
    chapters: {
      enabled,
      style: (input.style as ChapterBarStyle | undefined) ?? base.style,
      position: (input.position as ChapterBarPosition | undefined) ?? base.position,
      items,
    },
  };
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

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1);
  return out + '…';
}

export function drawChapterBar(
  ctx: CanvasRenderingContext2D,
  project: { width: number; height: number; media: { frames: number }; chapters?: ChapterBarConfig },
  frame: number,
  theme: ProjectTheme,
  font: string,
) {
  if (!hasActiveChapterBar(project)) return;
  const cfg = project.chapters!;
  const items = sortedChapters(cfg.items);
  const totalFrames = Math.max(1, project.media.frames);
  const { width, height } = project;
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padX = Math.round(width * (portrait ? 0.045 : 0.04));
  const areaW = width - padX * 2;
  const barH = Math.max(26, Math.round((portrait ? 48 : 44) * unit));
  const y = cfg.position === 'bottom'
    ? height - barH - Math.round(height * 0.036)
    : Math.round(height * 0.032);

  // Determine active chapter and local progress
  let activeIdx = 0;
  for (let i = 0; i < items.length; i++) {
    if (frame >= items[i].start) activeIdx = i;
  }
  const segStart = items[activeIdx].start;
  const segEnd = activeIdx + 1 < items.length ? items[activeIdx + 1].start : totalFrames;
  const localProgress = frame < segStart ? 0 : Math.min(1, Math.max(0, (frame - segStart + 1) / Math.max(1, segEnd - segStart)));

  const lightSurface = luminance(theme.surface) > 0.45;
  const onAccent = luminance(theme.accent) > 0.56 ? '#12161c' : '#ffffff';
  const border = lightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.16)';
  const softFill = lightSurface ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.10)';
  const radius = Math.max(6, Math.min(barH / 2, theme.radius * unit));
  const fontSize = Math.max(11, Math.round((portrait ? 20 : 19) * unit));

  ctx.save();
  ctx.textBaseline = 'middle';

  if (cfg.style === 'bar') {
    ctx.fillStyle = rgba(theme.surface, 0.88);
    ctx.beginPath();
    ctx.roundRect(padX, y, areaW, barH, radius);
    ctx.fill();
    ctx.lineWidth = Math.max(1, 1.5 * unit);
    ctx.strokeStyle = border;
    ctx.stroke();

    const segW = areaW / items.length;
    const gap = Math.max(2, Math.round(4 * unit));
    items.forEach((item, i) => {
      const sx = padX + i * segW;
      const isDone = i < activeIdx || (i === 0 && frame >= segStart && activeIdx > 0);
      const isCurrent = i === activeIdx && frame >= segStart;

      if (i > 0) {
        ctx.fillStyle = border;
        ctx.fillRect(sx, y + Math.round(barH * 0.22), Math.max(1, unit), Math.round(barH * 0.56));
      }

      if (isCurrent) {
        ctx.fillStyle = rgba(theme.accent, 0.18);
        ctx.beginPath();
        ctx.roundRect(sx + gap, y + gap, Math.max(4, segW - gap * 2), barH - gap * 2, Math.max(4, radius - 3));
        ctx.fill();

        const progH = Math.max(2.5, Math.round(4 * unit));
        const progW = Math.max(4, (segW - gap * 4) * localProgress);
        ctx.fillStyle = theme.accent;
        ctx.beginPath();
        ctx.roundRect(sx + gap * 2, y + barH - progH - gap, progW, progH, progH / 2);
        ctx.fill();
      } else if (isDone) {
        const progH = Math.max(2, Math.round(3 * unit));
        ctx.fillStyle = rgba(theme.accent, 0.45);
        ctx.beginPath();
        ctx.roundRect(sx + gap * 2, y + barH - progH - gap, Math.max(4, segW - gap * 4), progH, progH / 2);
        ctx.fill();
      }

      ctx.fillStyle = isCurrent ? theme.ink : theme.muted;
      ctx.font = `${isCurrent ? 700 : 500} ${fontSize}px ${font}`;
      ctx.textAlign = 'center';
      const label = items.length <= 5 ? `${i + 1}. ${item.title}` : item.title;
      ctx.fillText(fitText(ctx, label, Math.max(20, segW - 16 * unit)), sx + segW / 2, y + barH / 2 - (isCurrent ? 1.5 * unit : 0));
    });
  } else {
    const gap = Math.max(6, Math.round(10 * unit));
    const pillW = (areaW - gap * (items.length - 1)) / items.length;
    const pillRadius = Math.max(8, barH / 2);
    items.forEach((item, i) => {
      const sx = padX + i * (pillW + gap);
      const isDone = i < activeIdx;
      const isCurrent = i === activeIdx && frame >= segStart;

      ctx.fillStyle = isCurrent ? theme.accent : rgba(theme.surface, 0.88);
      ctx.beginPath();
      ctx.roundRect(sx, y, pillW, barH, pillRadius);
      ctx.fill();

      if (!isCurrent) {
        ctx.lineWidth = Math.max(1, 1.5 * unit);
        ctx.strokeStyle = isDone ? rgba(theme.accent, 0.55) : border;
        ctx.stroke();
      }

      if (isCurrent) {
        const trackPad = Math.round(10 * unit);
        const progH = Math.max(2, Math.round(3 * unit));
        const progW = Math.max(4, (pillW - trackPad * 2) * localProgress);
        ctx.fillStyle = rgba(onAccent, 0.25);
        ctx.beginPath();
        ctx.roundRect(sx + trackPad, y + barH - progH - 4 * unit, Math.max(4, pillW - trackPad * 2), progH, progH / 2);
        ctx.fill();
        ctx.fillStyle = onAccent;
        ctx.beginPath();
        ctx.roundRect(sx + trackPad, y + barH - progH - 4 * unit, progW, progH, progH / 2);
        ctx.fill();
      } else if (isDone) {
        ctx.fillStyle = softFill;
      }

      ctx.fillStyle = isCurrent ? onAccent : isDone ? theme.ink : theme.muted;
      ctx.font = `${isCurrent ? 700 : 500} ${fontSize}px ${font}`;
      ctx.textAlign = 'center';
      const label = items.length <= 5 ? `${i + 1}. ${item.title}` : item.title;
      ctx.fillText(fitText(ctx, label, Math.max(20, pillW - 14 * unit)), sx + pillW / 2, y + barH / 2 - (isCurrent ? 1.5 * unit : 0));
    });
  }

  ctx.restore();
}
