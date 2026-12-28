import type { Art } from '../../cards';
import { clamp01, drawSurfacePanel, easeOutCubic, easeOutQuart, luminance, rgba } from '../../surface';
import { DEFAULT_FONT_STACK, resolveTheme, type ProjectTheme, type SurfaceStyleId } from '../../theme';
import type { TemplateValues } from '../types';
import type { CoreKind } from './definitions';

export type CoreBounds = { x: number; y: number; width: number; height: number };
type Ctx = CanvasRenderingContext2D;

const STAGE_W = 1920;
const STAGE_H = 1080;

const phase = (t: number, start: number, span: number) => clamp01((t - start) / Math.max(0.05, span));

type Palette = {
  accent: string;
  secondary: string;
  surface: string;
  surfaceStyle: SurfaceStyleId;
  ink: string;
  muted: string;
  onAccent: string;
  border: string;
  softFill: string;
  shadow: string;
  radius: number;
  series: string[];
};

function pickPalette(params: TemplateValues, theme: ProjectTheme): Palette {
  const resolved = resolveTheme(theme);
  const useTheme = params.useTheme !== false;
  const fallback = ['#38bdf8', '#f59e0b', '#a855f7', '#10b981', '#f43f5e'];
  const accent = useTheme ? resolved.accent : String(params.accent || resolved.accent);
  const secondary = useTheme ? resolved.secondary : (accent === fallback[0] ? fallback[1] : fallback[0]);
  const surface = useTheme ? resolved.surface : String(params.surface || resolved.surface);
  const surfaceStyle: SurfaceStyleId = useTheme ? resolved.surfaceStyle : 'card';
  const ink = useTheme ? resolved.ink : String(params.ink || resolved.ink);
  const muted = useTheme ? resolved.muted : String(params.muted || resolved.muted);
  const lightSurface = luminance(surface) > 0.45;
  const onAccent = luminance(accent) > 0.56 ? '#12161c' : '#ffffff';
  const border = lightSurface ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.14)';
  const softFill = lightSurface ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.07)';
  const shadow = lightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.42)';
  const series = [accent, secondary === accent ? fallback[0] : secondary, ...fallback];
  return { accent, secondary, surface, surfaceStyle, ink, muted, onAccent, border, softFill, shadow,
    radius: useTheme ? resolved.radius : 14, series };
}

function drawPanel(ctx: Ctx, p: Palette, x: number, y: number, w: number, h: number, radius = p.radius) {
  drawSurfacePanel(ctx, {
    style: p.surfaceStyle,
    x,
    y,
    w,
    h,
    radius,
    unit: 1,
    surface: p.surface,
    accent: p.accent,
    glowX: w * 0.25,
    glowY: h * 0.2,
  });
}

function fitText(ctx: Ctx, text: string, maxWidth: number) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1);
  return out + '…';
}

function wrapLines(ctx: Ctx, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const para of text.trim().split(/\r?\n/)) {
    let cur = '';
    for (const ch of para) {
      if (cur && ctx.measureText(cur + ch).width > maxWidth) {
        lines.push(cur);
        cur = ch;
        if (lines.length === maxLines) break;
      } else {
        cur += ch;
      }
    }
    if (lines.length === maxLines) {
      lines[maxLines - 1] = fitText(ctx, lines[maxLines - 1], maxWidth);
      break;
    }
    if (cur) lines.push(cur);
  }
  return lines.length ? lines : [''];
}

function envelope(elapsed: number, duration: number) {
  const enterSpan = Math.min(0.42, duration * 0.35);
  const exitSpan = Math.min(0.32, duration * 0.25);
  const enter = easeOutCubic(elapsed / Math.max(0.05, enterSpan));
  const exit = elapsed > duration - exitSpan
    ? easeOutCubic((duration - elapsed) / Math.max(0.05, exitSpan))
    : 1;
  return { alpha: clamp01(Math.min(enter, exit)), enter };
}

function drawMetric(ctx: Ctx, params: TemplateValues, p: Palette, t: number, duration: number, font: string): CoreBounds {
  const corner = String(params.align) === 'corner';
  const w = corner ? 540 : 880;
  const h = corner ? 290 : 430;
  const x = corner ? STAGE_W - w - 88 : (STAGE_W - w) / 2;
  const y = corner ? 84 : (STAGE_H - h) / 2;
  const { alpha, enter } = envelope(t, duration);
  const rise = (1 - enter) * 28;

  const rawVal = String(params.value ?? '0').replace(/,/g, '').trim();
  const targetNum = Number.parseFloat(rawVal);
  const isNum = Number.isFinite(targetNum);
  const decimals = Math.max(0, Math.min(2, Math.round(Number(params.decimals ?? 0))));
  const countProgress = easeOutQuart(phase(t, 0.08, Math.min(1.15, duration * 0.45)));
  const currentNum = isNum ? targetNum * countProgress : 0;
  const formatted = isNum
    ? currentNum.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : rawVal;
  const display = `${String(params.prefix ?? '')}${formatted}${String(params.unit ?? '')}`;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(0, rise);
  drawPanel(ctx, p, x, y, w, h, Math.max(12, p.radius));

  const padX = corner ? 42 : 64;
  const padY = corner ? 36 : 52;
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.roundRect(x + padX, y + padY, corner ? 54 : 84, 7, 4);
  ctx.fill();

  const titleSize = corner ? 28 : 38;
  ctx.fillStyle = p.ink;
  ctx.font = `700 ${titleSize}px ${font}`;
  ctx.textBaseline = 'top';
  ctx.fillText(fitText(ctx, String(params.title ?? ''), w - padX * 2), x + padX, y + padY + 24);

  const numSize = corner ? 96 : 148;
  ctx.fillStyle = p.accent;
  ctx.font = `800 ${numSize}px ${font}`;
  const numText = fitText(ctx, display, w - padX * 2);
  ctx.fillText(numText, x + padX, y + padY + (corner ? 74 : 96));

  const caption = String(params.caption ?? '').trim();
  if (caption) {
    const footY = y + h - (corner ? 52 : 68);
    ctx.fillStyle = p.border;
    ctx.fillRect(x + padX, footY - 18, w - padX * 2, 1.5);
    ctx.fillStyle = p.muted;
    ctx.font = `500 ${corner ? 21 : 25}px ${font}`;
    ctx.fillText(fitText(ctx, caption, w - padX * 2), x + padX, footY);
  }
  ctx.restore();
  return { x, y, width: w, height: h };
}

type RankRow = { label: string; value: number; badge: string };
function parseRows(raw: string, maxRows: number): RankRow[] {
  const rows = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, maxRows).map(line => {
    const parts = line.split('|').map(part => part.trim());
    const label = parts[0] || '项目';
    const num = Number.parseFloat((parts[1] ?? '').replace(/,/g, ''));
    const value = Number.isFinite(num) ? Math.max(0, num) : 50;
    const badge = parts[2] || (parts[1] ?? String(value));
    return { label, value, badge };
  });
  return rows.length ? rows : [{ label: '示例项', value: 80, badge: '80' }];
}

function drawRanking(ctx: Ctx, params: TemplateValues, p: Palette, t: number, duration: number, font: string): CoreBounds {
  const rows = parseRows(String(params.items ?? ''), 6);
  const rowH = 88;
  const headerH = 148;
  const padX = 60;
  const padY = 48;
  const w = 1180;
  const h = padY * 2 + headerH + rows.length * rowH - 16;
  const x = (STAGE_W - w) / 2;
  const y = (STAGE_H - h) / 2;
  const { alpha, enter } = envelope(t, duration);
  const maxVal = Math.max(1, ...rows.map(r => r.value));
  const hiIdx = Math.max(1, Math.min(rows.length, Math.round(Number(params.highlightIndex ?? 1)))) - 1;
  const showRank = params.showRank !== false;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(0, (1 - enter) * 26);
  drawPanel(ctx, p, x, y, w, h, Math.max(12, p.radius));

  ctx.textBaseline = 'top';
  ctx.fillStyle = p.ink;
  ctx.font = `700 42px ${font}`;
  ctx.fillText(fitText(ctx, String(params.title ?? ''), w - padX * 2), x + padX, y + padY);

  const sub = String(params.subtitle ?? '').trim();
  if (sub) {
    ctx.fillStyle = p.muted;
    ctx.font = `500 24px ${font}`;
    ctx.fillText(fitText(ctx, sub, w - padX * 2), x + padX, y + padY + 58);
  }

  const labelW = 240;
  const barStart = x + padX + (showRank ? 52 : 0) + labelW;
  const barMaxW = w - padX * 2 - (showRank ? 52 : 0) - labelW - 190;

  rows.forEach((row, i) => {
    const ry = y + padY + headerH + i * rowH;
    const itemP = easeOutCubic(phase(t, 0.14 + i * 0.1, 0.55));
    const isHi = i === hiIdx;

    ctx.save();
    ctx.globalAlpha = alpha * itemP;
    if (showRank) {
      ctx.fillStyle = isHi ? p.accent : p.softFill;
      ctx.beginPath();
      ctx.roundRect(x + padX, ry + 8, 36, 36, 10);
      ctx.fill();
      ctx.fillStyle = isHi ? p.onAccent : p.muted;
      ctx.font = `700 20px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), x + padX + 18, ry + 27);
      ctx.textAlign = 'left';
    }

    ctx.textBaseline = 'middle';
    ctx.fillStyle = isHi ? p.ink : p.muted;
    ctx.font = `${isHi ? 700 : 600} 27px ${font}`;
    ctx.fillText(fitText(ctx, row.label, labelW - 20), x + padX + (showRank ? 52 : 0), ry + 26);

    const trackH = 38;
    const trackY = ry + 7;
    ctx.fillStyle = p.softFill;
    ctx.beginPath();
    ctx.roundRect(barStart, trackY, barMaxW, trackH, 10);
    ctx.fill();

    const bw = Math.max(18, barMaxW * (row.value / maxVal) * itemP);
    ctx.fillStyle = isHi ? p.accent : rgba(p.secondary, 0.55);
    ctx.beginPath();
    ctx.roundRect(barStart, trackY, bw, trackH, 10);
    ctx.fill();

    const pillX = barStart + bw + 14;
    ctx.font = `700 22px ${font}`;
    const pillText = fitText(ctx, row.badge, 170);
    const pillW = Math.min(180, ctx.measureText(pillText).width + 24);
    ctx.fillStyle = isHi ? p.accent : p.softFill;
    ctx.beginPath();
    ctx.roundRect(pillX, trackY + 2, pillW, trackH - 4, 9);
    ctx.fill();
    ctx.fillStyle = isHi ? p.onAccent : p.ink;
    ctx.fillText(pillText, pillX + 12, ry + 27);
    ctx.restore();
  });

  ctx.restore();
  return { x, y, width: w, height: h };
}

function drawChecklist(ctx: Ctx, params: TemplateValues, p: Palette, t: number, duration: number, font: string): CoreBounds {
  const items = String(params.items ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 6);
  const rows = items.length ? items : ['要点 1', '要点 2'];
  const footnote = String(params.footnote ?? '').trim();
  const hiIdx = Math.round(Number(params.highlightIndex ?? 0));

  const w = 1140;
  const padX = 64;
  const padY = 48;
  const headerH = 98;
  const rowH = 78;
  const footH = footnote ? 58 : 0;
  const h = padY * 2 + headerH + rows.length * rowH + footH;
  const x = (STAGE_W - w) / 2;
  const y = (STAGE_H - h) / 2;
  const { alpha, enter } = envelope(t, duration);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(0, (1 - enter) * 26);
  drawPanel(ctx, p, x, y, w, h, Math.max(12, p.radius));

  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.roundRect(x + padX, y + padY, 84, 7, 4);
  ctx.fill();

  ctx.textBaseline = 'top';
  ctx.fillStyle = p.ink;
  ctx.font = `800 42px ${font}`;
  ctx.fillText(fitText(ctx, String(params.title ?? ''), w - padX * 2), x + padX, y + padY + 24);

  const listTop = y + padY + headerH;
  rows.forEach((item, i) => {
    const itemP = easeOutCubic(phase(t, 0.14 + i * 0.1, 0.45));
    const isHi = hiIdx === i + 1;
    const ry = listTop + i * rowH + (1 - itemP) * 16;
    const boxH = 62;

    ctx.save();
    ctx.globalAlpha = alpha * itemP;
    ctx.fillStyle = isHi ? rgba(p.accent, 0.14) : p.softFill;
    ctx.beginPath();
    ctx.roundRect(x + padX, ry, w - padX * 2, boxH, Math.max(10, Math.min(14, p.radius)));
    ctx.fill();

    if (isHi) {
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const badgeX = x + padX + 14;
    const badgeY = ry + (boxH - 36) / 2;
    ctx.fillStyle = isHi ? p.accent : rgba(p.accent, 0.16);
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, 36, 36, 10);
    ctx.fill();

    ctx.fillStyle = isHi ? p.onAccent : p.accent;
    ctx.font = `700 20px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), badgeX + 18, ry + boxH / 2 + 1);

    ctx.textAlign = 'left';
    ctx.fillStyle = p.ink;
    ctx.font = `${isHi ? 700 : 600} 28px ${font}`;
    ctx.fillText(fitText(ctx, item, w - padX * 2 - 84), badgeX + 54, ry + boxH / 2 + 1);
    ctx.restore();
  });

  if (footnote) {
    const footY = y + h - padY - 26;
    ctx.fillStyle = p.border;
    ctx.fillRect(x + padX, footY - 16, w - padX * 2, 1.5);
    ctx.fillStyle = p.muted;
    ctx.font = `500 23px ${font}`;
    ctx.textBaseline = 'top';
    ctx.fillText(fitText(ctx, footnote, w - padX * 2), x + padX, footY);
  }

  ctx.restore();
  return { x, y, width: w, height: h };
}

function drawNametag(ctx: Ctx, params: TemplateValues, p: Palette, t: number, duration: number, font: string): CoreBounds {
  const dock = String(params.dock ?? 'bottom-left');
  const pillStyle = String(params.variantStyle) === 'pill';
  const name = String(params.title ?? '');
  const role = String(params.role ?? '').trim();
  const tag = String(params.tag ?? '').trim();
  const { alpha, enter } = envelope(t, duration);

  ctx.save();
  ctx.font = `800 42px ${font}`;
  const nameW = ctx.measureText(name).width;
  ctx.font = `500 24px ${font}`;
  const roleW = role ? ctx.measureText(role).width : 0;
  ctx.font = `700 18px ${font}`;
  const tagW = tag ? ctx.measureText(tag).width + 26 : 0;

  const contentW = Math.max(nameW + (tag ? tagW + 16 : 0), roleW);
  const w = Math.max(360, Math.min(820, Math.round(contentW + (pillStyle ? 92 : 96))));
  const h = role ? 142 : 102;
  const marginX = 88;
  const marginY = 92;
  const x = dock === 'bottom-right' ? STAGE_W - w - marginX : marginX;
  const y = dock === 'top-left' ? marginY : STAGE_H - h - marginY;

  ctx.globalAlpha = alpha;
  const slideX = (dock === 'bottom-right' ? 1 : -1) * (1 - enter) * 44;
  ctx.translate(slideX, 0);

  const radius = pillStyle ? h / 2 : Math.max(10, p.radius);
  drawPanel(ctx, p, x, y, w, h, radius);

  if (!pillStyle) {
    const barH = (h - 32) * easeOutCubic(phase(t, 0, 0.35));
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.roundRect(x + 18, y + (h - barH) / 2, 10, Math.max(8, barH), 5);
    ctx.fill();
  }

  const textX = x + (pillStyle ? 46 : 48);
  const nameY = y + (role ? 30 : (h - 44) / 2);
  ctx.textBaseline = 'top';
  ctx.fillStyle = p.ink;
  ctx.font = `800 40px ${font}`;
  const maxNameW = w - (textX - x) - 36 - (tag ? tagW + 14 : 0);
  const clippedName = fitText(ctx, name, maxNameW);
  ctx.fillText(clippedName, textX, nameY);

  if (tag) {
    const measuredName = ctx.measureText(clippedName).width;
    const tx = textX + measuredName + 16;
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.roundRect(tx, nameY + 7, tagW, 30, 15);
    ctx.fill();
    ctx.fillStyle = p.onAccent;
    ctx.font = `700 17px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, tx + tagW / 2, nameY + 22);
    ctx.textAlign = 'left';
  }

  if (role) {
    ctx.textBaseline = 'top';
    ctx.fillStyle = p.muted;
    ctx.font = `500 24px ${font}`;
    ctx.fillText(fitText(ctx, role, w - (textX - x) - 36), textX, y + 86);
  }

  ctx.restore();
  return { x, y, width: w, height: h };
}

type Span = { text: string; highlight: boolean };
function parseHighlights(text: string): Span[] {
  const spans: Span[] = [];
  const regex = /\{([^{}]+)\}/g;
  let last = 0;
  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > last) spans.push({ text: text.slice(last, idx), highlight: false });
    spans.push({ text: match[1], highlight: true });
    last = idx + match[0].length;
  }
  if (last < text.length) spans.push({ text: text.slice(last), highlight: false });
  return spans.length ? spans : [{ text, highlight: false }];
}

function drawTerm(ctx: Ctx, params: TemplateValues, p: Palette, t: number, duration: number, font: string): CoreBounds {
  const w = 1140;
  const padX = 68;
  const padY = 54;
  const category = String(params.category ?? '').trim();
  const title = String(params.title ?? '');
  const subtitle = String(params.subtitle ?? '').trim();
  const rawDef = String(params.definition ?? '');
  const spans = parseHighlights(rawDef);
  const plainDef = spans.map(s => s.text).join('');

  ctx.save();
  ctx.font = `500 34px ${font}`;
  const defLines = wrapLines(ctx, plainDef, w - padX * 2, 4);
  const lineH = 54;
  const headerH = (category ? 46 : 0) + 64 + (subtitle ? 38 : 0) + 28;
  const h = padY * 2 + headerH + defLines.length * lineH;
  const x = (STAGE_W - w) / 2;
  const y = (STAGE_H - h) / 2;
  const { alpha, enter } = envelope(t, duration);

  ctx.globalAlpha = alpha;
  ctx.translate(0, (1 - enter) * 26);
  drawPanel(ctx, p, x, y, w, h, Math.max(12, p.radius));

  let cy = y + padY;
  ctx.textBaseline = 'top';
  if (category) {
    ctx.font = `700 22px ${font}`;
    const cw = Math.min(260, ctx.measureText(category).width + 32);
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.roundRect(x + padX, cy, cw, 38, 19);
    ctx.fill();
    ctx.fillStyle = p.onAccent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fitText(ctx, category, cw - 20), x + padX + cw / 2, cy + 19);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    cy += 54;
  }

  ctx.fillStyle = p.ink;
  ctx.font = `800 54px ${font}`;
  ctx.fillText(fitText(ctx, title, w - padX * 2), x + padX, cy);
  cy += 64;

  if (subtitle) {
    ctx.fillStyle = p.muted;
    ctx.font = `500 26px ${font}`;
    ctx.fillText(fitText(ctx, subtitle, w - padX * 2), x + padX, cy);
    cy += 38;
  }

  ctx.fillStyle = p.border;
  ctx.fillRect(x + padX, cy + 6, w - padX * 2, 2);
  cy += 28;

  // Render wrapped lines while sweeping highlight blocks on {keywords}
  const hiSweep = easeOutCubic(phase(t, 0.35, 0.55));
  ctx.font = `500 34px ${font}`;
  const highlightChars = new Set<number>();
  let cursor = 0;
  for (const span of spans) {
    if (span.highlight) {
      for (let k = 0; k < span.text.length; k++) highlightChars.add(cursor + k);
    }
    cursor += span.text.length;
  }

  let plainIdx = 0;
  defLines.forEach((line, li) => {
    const ly = cy + li * lineH;
    let lx = x + padX;
    // Match exact start index of this line in plainDef
    const cleanLine = line.endsWith('…') ? line.slice(0, -1) : line;
    const foundAt = plainDef.indexOf(cleanLine, plainIdx);
    const startOffset = foundAt >= 0 ? foundAt : plainIdx;

    let run = '';
    let runHi = highlightChars.has(startOffset);
    const flushRun = (isHi: boolean, text: string) => {
      if (!text) return;
      const rw = ctx.measureText(text).width;
      if (isHi && hiSweep > 0.02) {
        ctx.fillStyle = rgba(p.accent, 0.24);
        ctx.beginPath();
        ctx.roundRect(lx - 4, ly - 3, (rw + 8) * hiSweep, 44, 8);
        ctx.fill();
        ctx.fillStyle = p.accent;
      } else if (isHi) {
        ctx.fillStyle = p.accent;
      } else {
        ctx.fillStyle = p.ink;
      }
      ctx.fillText(text, lx, ly);
      lx += rw;
    };

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const isHi = i < cleanLine.length && highlightChars.has(startOffset + i);
      if (isHi !== runHi && run) {
        flushRun(runHi, run);
        run = ch;
        runHi = isHi;
      } else {
        run += ch;
      }
    }
    flushRun(runHi, run);
    plainIdx = startOffset + cleanLine.length;
  });

  ctx.restore();
  return { x, y, width: w, height: h };
}

function drawArt(
  ctx: Ctx,
  art: Art,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fit: 'cover' | 'contain',
  focusX = .5,
) {
  const scale = fit === 'cover'
    ? Math.max(w / art.width, h / art.height)
    : Math.min(w / art.width, h / art.height);
  const dw = art.width * scale;
  const dh = art.height * scale;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  ctx.drawImage(art.source as CanvasImageSource, x + (w - dw) * focusX, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}

function drawMediaCompare(
  ctx: Ctx,
  params: TemplateValues,
  p: Palette,
  t: number,
  duration: number,
  font: string,
  images?: ReadonlyMap<string, Art>,
): CoreBounds {
  const w = 1240;
  const h = 650;
  const x = (STAGE_W - w) / 2;
  const y = (STAGE_H - h) / 2;
  const padX = 60;
  const padY = 46;
  const { alpha, enter } = envelope(t, duration);
  const fit = params.fit === 'contain' ? 'contain' : 'cover';

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(0, (1 - enter) * 26);
  drawPanel(ctx, p, x, y, w, h, Math.max(12, p.radius));

  ctx.textBaseline = 'top';
  ctx.fillStyle = p.ink;
  ctx.font = `700 42px ${font}`;
  ctx.fillText(fitText(ctx, String(params.title ?? ''), w - padX * 2), x + padX, y + padY);

  const paneGap = 48;
  const paneW = (w - padX * 2 - paneGap) / 2;
  const paneH = 356;
  const paneY = y + 122;
  const panes = [
    { key: 'leftImage', label: String(params.leftLabel ?? '优化前'), highlight: false, px: x + padX },
    { key: 'rightImage', label: String(params.rightLabel ?? '优化后'), highlight: true, px: x + padX + paneW + paneGap },
  ] as const;

  panes.forEach((pane, idx) => {
    const paneP = easeOutCubic(phase(t, 0.14 + idx * 0.14, 0.45));
    const id = typeof params[pane.key] === 'string' ? String(params[pane.key]) : '';
    const art = id ? images?.get(id) : undefined;

    ctx.save();
    ctx.globalAlpha = alpha * paneP;
    ctx.fillStyle = p.softFill;
    ctx.beginPath();
    ctx.roundRect(pane.px, paneY, paneW, paneH, Math.max(10, p.radius));
    ctx.fill();

    if (art) {
      drawArt(ctx, art, pane.px, paneY, paneW, paneH, Math.max(10, p.radius), fit);
    } else {
      ctx.save();
      ctx.setLineDash([10, 8]);
      ctx.strokeStyle = p.border;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(pane.px + 18, paneY + 18, paneW - 36, paneH - 36, 10);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = p.muted;
      ctx.font = `600 24px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('待上传对比图片', pane.px + paneW / 2, paneY + paneH / 2);
      ctx.textAlign = 'left';
    }

    ctx.lineWidth = pane.highlight ? 4 : 2;
    ctx.strokeStyle = pane.highlight ? p.accent : p.border;
    ctx.beginPath();
    ctx.roundRect(pane.px, paneY, paneW, paneH, Math.max(10, p.radius));
    ctx.stroke();

    ctx.font = `700 26px ${font}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = pane.highlight ? p.accent : p.ink;
    ctx.fillText(fitText(ctx, pane.label, paneW - 20), pane.px + paneW / 2, paneY + paneH + 18);
    ctx.textAlign = 'left';
    ctx.restore();
  });

  // Center VS badge
  const vsP = easeOutCubic(phase(t, 0.34, 0.32));
  ctx.save();
  ctx.globalAlpha = alpha * vsP;
  const vcx = x + w / 2;
  const vcy = paneY + paneH / 2;
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.arc(vcx, vcy, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = p.surface;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = p.onAccent;
  ctx.font = `800 24px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('VS', vcx, vcy + 1);
  ctx.restore();

  const verdict = String(params.verdict ?? '').trim();
  if (verdict) {
    const footY = y + h - 68;
    ctx.fillStyle = p.border;
    ctx.fillRect(x + padX, footY - 16, w - padX * 2, 1.5);
    ctx.fillStyle = p.muted;
    ctx.font = `600 24px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(fitText(ctx, verdict, w - padX * 2), x + w / 2, footY);
    ctx.textAlign = 'left';
  }

  ctx.restore();
  return { x, y, width: w, height: h };
}

function drawChapter(ctx: Ctx, params: TemplateValues, p: Palette, enter: number, font: string): CoreBounds {
  const x = 280 - 100 * (1 - enter), y = 400;
  drawPanel(ctx, p, x, y, 1360, 280);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = `900 110px ${font}`;
  ctx.fillStyle = p.accent;
  ctx.fillText(String(params.chapter), x + 175, 540, 250);
  ctx.fillRect(x + 340, 540 - 75 * enter, 6, 150 * enter);
  ctx.textAlign = 'left';
  ctx.font = `800 84px ${font}`;
  ctx.fillStyle = p.ink;
  ctx.globalAlpha *= enter;
  ctx.fillText(fitText(ctx, String(params.title), 890), x + 405 + 45 * (1 - enter), 540);
  return { x, y, width: 1360, height: 280 };
}

function drawArrow(ctx: Ctx, params: TemplateValues, p: Palette, enter: number, font: string): CoreBounds {
  const angle = Number(params.angle) * Math.PI / 180;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const length = Number(params.length);
  const title = String(params.title).trim();
  ctx.font = `700 54px ${font}`;
  const label = fitText(ctx, title, 480);
  const w = title ? ctx.measureText(label).width + 68 : 0;
  const h = title ? 106 : 0;
  const inset = title ? Math.min(w / (2 * Math.abs(dx)), h / (2 * Math.abs(dy))) : 0;
  const cx = 960 - dx * (length / 2 + inset), cy = 540 - dy * (length / 2 + inset);
  const tipX = 960 + dx * length / 2, tipY = 540 + dy * length / 2;
  ctx.save();
  const travel = length * (1 - enter);
  ctx.translate(tipX - dx * travel, tipY - dy * travel);
  ctx.rotate(angle);
  ctx.scale(enter, enter);
  ctx.beginPath();
  ctx.moveTo(-length, 0); ctx.lineTo(0, 0);
  ctx.moveTo(-48, -38); ctx.lineTo(0, 0); ctx.lineTo(-48, 38);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = p.surface; ctx.lineWidth = 28; ctx.stroke();
  ctx.strokeStyle = p.accent; ctx.lineWidth = 17; ctx.stroke();
  ctx.restore();
  if (title) {
    drawPanel(ctx, p, cx - w / 2, cy - h / 2, w, h, 24);
    ctx.fillStyle = p.ink;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy);
  }
  const x = Math.min(cx - w / 2, tipX) - 55, y = Math.min(cy - h / 2, tipY) - 55;
  return { x, y, width: Math.max(cx + w / 2, tipX) + 55 - x, height: Math.max(cy + h / 2, tipY) + 55 - y };
}

function drawPop(ctx: Ctx, params: TemplateValues, p: Palette, progress: number, font: string, art?: Art): CoreBounds {
  const ratio = art ? art.width / art.height : 16 / 9;
  const title = String(params.title).trim();
  const size = Number(params.size) / 100;
  const h = Math.min(title ? 840 : 960, 1720 / ratio) * size, w = h * ratio;
  const width = Math.max(title ? 480 : 0, w + 32), height = h + (title ? 124 : 32);
  const back = progress - 1;
  const scale = 1 + .4 * back * back * (2.7 * back + 1.7);
  ctx.translate(960, 540);
  ctx.scale(scale, scale);
  drawPanel(ctx, p, -width / 2, -height / 2, width, height);
  const top = -height / 2 + 16;
  if (art) drawArt(ctx, art, -w / 2, top, w, h, p.radius / 2, 'contain');
  else {
    ctx.fillStyle = p.softFill;
    ctx.fillRect(-w / 2, top, w, h);
    ctx.fillStyle = p.accent;
    ctx.font = `600 48px ${font}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('选择图片', 0, top + h / 2);
  }
  if (title) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 52px ${font}`;
    ctx.fillStyle = p.ink;
    ctx.fillText(fitText(ctx, title, width - 60), 0, height / 2 - 54);
  }
  return { x: 960 - width * scale / 2, y: 540 - height * scale / 2, width: width * scale, height: height * scale };
}

export function drawSplit(ctx: Ctx, params: TemplateValues, theme: ProjectTheme, font: string,
  width: number, height: number, original?: Art, art?: Art): CoreBounds {
  const p = pickPalette(params, theme);
  const half = width / 2, videoX = params.reverse ? half : 0, center = width - videoX - half / 2;
  ctx.fillStyle = p.surface;
  ctx.fillRect(0, 0, width, height);
  if (original) drawArt(ctx, original, videoX, 0, half, height, 0, 'cover', Number(params.subjectX) / 100);
  const title = String(params.title).trim();
  const size = Math.min(half * .085, height * .09);
  ctx.font = `800 ${size}px ${font}`;
  const lines = title ? wrapLines(ctx, title, half * .86, 3) : [];
  const textHeight = lines.length * size * 1.3;
  const imageHeight = height * .88 - textHeight;
  if (art) drawArt(ctx, art, center - half * .44, height * .05, half * .88, imageHeight, 0, 'contain');
  const top = art ? height * .95 - textHeight : (height - textHeight) / 2;
  ctx.fillStyle = p.accent;
  ctx.fillRect(half - size * .04, 0, size * .08, height);
  if (!art) ctx.fillRect(center - size, top - size * .6, size * 2, size * .1);
  ctx.fillStyle = p.ink;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((line, i) => ctx.fillText(line, center, top + (i + .5) * size * 1.3));
  return { x: 0, y: 0, width, height };
}

export function drawCore(
  ctx: Ctx,
  kind: Exclude<CoreKind, 'split'>,
  params: TemplateValues,
  theme: ProjectTheme,
  elapsed: number,
  duration: number,
  font: string,
  images: ReadonlyMap<string, Art> | undefined,
): CoreBounds {
  const palette = pickPalette(params, theme);
  const activeFont = params.useTheme === false && !params.fontFamily ? DEFAULT_FONT_STACK : font;
  switch (kind) {
    case 'chapter':
    case 'arrow':
    case 'pop': {
      const { alpha, enter } = envelope(elapsed, duration);
      ctx.globalAlpha *= alpha;
      if (kind === 'chapter') return drawChapter(ctx, params, palette, enter, activeFont);
      if (kind === 'arrow') return drawArrow(ctx, params, palette, enter, activeFont);
      return drawPop(ctx, params, palette, phase(elapsed, 0, Math.min(.45, duration * .4)), activeFont,
        images?.get(String(params.picture)));
    }
    case 'metric': return drawMetric(ctx, params, palette, elapsed, duration, activeFont);
    case 'ranking': return drawRanking(ctx, params, palette, elapsed, duration, activeFont);
    case 'checklist': return drawChecklist(ctx, params, palette, elapsed, duration, activeFont);
    case 'nametag': return drawNametag(ctx, params, palette, elapsed, duration, activeFont);
    case 'term': return drawTerm(ctx, params, palette, elapsed, duration, activeFont);
    case 'media-compare': return drawMediaCompare(ctx, params, palette, elapsed, duration, activeFont, images);
  }
}
