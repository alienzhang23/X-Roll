import { drawGlobalCaption, hasActiveCaptions } from './captions';
import { drawChapterBar, hasActiveChapterBar } from './chapters';
import { active, clamp, ordered, seconds, templates, type Card, type Project } from './model';
import { clamp01, drawBackdrop, drawSurfacePanel, easeOutCubic, easeOutQuart, luminance, rgba } from './surface';
import { drawCustomTemplate } from './templates/draw';
import { isClip, mediaClip } from './templates/catalog';
import { resolveFontStack, resolveTheme } from './theme';

type Drawing = CanvasRenderingContext2D;
export type Art = { source: unknown; width: number; height: number };
export type VideoFrames = { original?: Art; assets?: ReadonlyMap<string, Art>; library?: ReadonlyMap<string, Art> };

function wrap(ctx: Drawing, text: string, width: number, max: number) {
  const lines = [''];
  for (const character of text.trim()) {
    const i = lines.length - 1;
    if (character === '\n' || (lines[i] && ctx.measureText(lines[i] + character).width > width)) {
      if (lines.length === max) {
        while (lines[i] && ctx.measureText(lines[i] + '…').width > width) lines[i] = lines[i].slice(0, -1);
        lines[i] += '…';
        break;
      }
      lines.push(character === '\n' ? '' : character);
    } else lines[i] += character;
  }
  return lines;
}

export function cardBounds(project: Project, card: Card) {
  const portrait = project.height > project.width;
  const width = Math.round(project.width * (portrait ? .82 : card.template === 'image' ? .38 : .61));
  return { x: Math.min(card.x * project.width, project.width - width),
    y: card.y * project.height, width };
}

function drawAccentGlowRect(ctx: Drawing, color: string, x: number, y: number, w: number, h: number, radius: number, unit: number, glow = true) {
  ctx.save();
  if (glow) {
    ctx.shadowColor = rgba(color, 0.72);
    ctx.shadowBlur = 16 * unit;
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
  ctx.restore();
}

export function drawCards(ctx: Drawing, project: Project, frame: number, images: Map<string, Art>, videos?: VideoFrames) {
  const { width, height, rate } = project;
  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = 'top';
  const theme = resolveTheme(project.theme);
  const activeFamily = resolveFontStack(theme);
  const unit = Math.min(width, height) / 1080;
  const activeCards = ordered(project.cards).filter(card => active(card, frame));
  if (theme.backdrop !== 'transparent' && activeCards.length > 0) {
    drawBackdrop(ctx, width, height, theme);
  }
  const lightSurface = theme.surfaceStyle === 'borderless'
    ? luminance(theme.ink) < 0.45
    : luminance(theme.surface) > 0.45;
  const inkColor = theme.ink;
  const mutedColor = theme.muted;
  const dividerColor = lightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.14)';
  const regions: { id: string; x: number; y: number; width: number; height: number }[] = [];
  for (const card of activeCards) {
    if (isClip(card.template)) {
      const art = card.template === mediaClip && card.image ? images.get(card.image) : videos?.library?.get(card.id);
      if (art) {
        const fit = card.template === mediaClip ? Math.min : Math.max;
        const scale = fit(width / art.width, height / art.height);
        const w = art.width * scale, h = art.height * scale;
        ctx.drawImage(art.source as CanvasImageSource, (width - w) / 2, (height - h) / 2, w, h);
        regions.push({ id: card.id, x: 0, y: 0, width, height });
      }
      continue;
    }
    if (templates[card.template].renderer !== 'basic') {
      const region = drawCustomTemplate(ctx, project, card, frame, activeFamily, images, videos);
      if (region) regions.push({ id: card.id, ...region });
      continue;
    }

    const { x, y, width: w } = cardBounds(project, card);
    const elapsed = seconds(frame - card.origin + 1, rate);
    const duration = seconds(Math.max(1, card.animationEnd - card.origin), rate);
    const ramp = Math.min(.22, duration / 3);
    const inAmount = clamp(elapsed / ramp, 0, 1);
    const outAmount = clamp(seconds(card.animationEnd - frame, rate) / ramp, 0, 1);
    const progress = 1 - (1 - Math.min(inAmount, outAmount)) ** 3;
    const enterEase = card.motion === 'none' ? 1 : easeOutQuart(inAmount);
    const barReveal = card.motion === 'slide' ? easeOutCubic(clamp01((elapsed - 0.03) / Math.max(0.08, ramp * 1.15))) : 1;
    const sheenProgress = card.motion === 'none' ? undefined : clamp01((elapsed - 0.12) / 0.76);

    const isHighlight = card.template === 'highlight';
    const isImage = card.template === 'image';
    const padX = Math.round((isImage ? 28 : 34) * unit);
    const padY = Math.round((isHighlight ? 28 : isImage ? 28 : 34) * unit);
    const leftGutter = isHighlight ? 24 * unit : 0;
    const textMaxW = w - padX * 2 - leftGutter;

    const font = (card.template === 'headline' ? 72 : isHighlight ? 48 : 42) * unit;
    const detailFont = (card.template === 'headline' ? 27 : 25) * unit;
    const detailStep = (card.template === 'headline' ? 36 : 33) * unit;
    const detailGap = 18 * unit;
    const lineHeight = Math.ceil(font * 1.22);

    ctx.font = `700 ${font}px ${activeFamily}`;
    const lines = wrap(ctx, card.title, textMaxW, card.template === 'headline' ? 3 : 2);
    const art = isImage && card.image ? images.get(card.image) : undefined;
    const artHeight = art ? Math.min(w * .54, height * .25) : 0;
    const artGap = artHeight ? 20 * unit : 0;
    const headerBarSpace = card.template === 'headline' ? 14 * unit : isImage ? 18 * unit : 0;

    ctx.font = `500 ${detailFont}px ${activeFamily}`;
    const detail = card.detail.trim() ? wrap(ctx, card.detail, textMaxW, 2) : [];
    const h = padY * 2 + artHeight + artGap + headerBarSpace + lineHeight * lines.length +
      (detail.length ? detailGap + detailStep * detail.length : 0);

    const clampedY = Math.min(y, height - h);
    const slideX = card.motion === 'slide' && isHighlight ? -(1 - progress) * 28 * unit : 0;
    const slideY = card.motion === 'slide' && !isHighlight ? (1 - progress) * 30 * unit : 0;
    const cardScale = card.motion === 'slide' ? 0.968 + 0.032 * progress : 1;
    const alpha = card.motion === 'none' ? 1 : progress;

    if (alpha > 0) regions.push({ id: card.id, x: x + slideX, y: clampedY + slideY, width: w, height: h });

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x + slideX + w / 2, clampedY + slideY + h / 2);
    ctx.scale(cardScale, cardScale);
    ctx.translate(-w / 2, -h / 2);

    const radius = isHighlight ? Math.min(theme.radius, 18) * unit : Math.max(4, theme.radius + 4) * unit;
    const glowX = isHighlight ? 28 * unit : isImage ? w * 0.5 : padX + 56 * unit;
    const glowY = isHighlight ? h * 0.5 : isImage ? padY + 24 * unit : padY * 0.45;
    drawSurfacePanel(ctx, {
      style: theme.surfaceStyle,
      x: 0,
      y: 0,
      w,
      h,
      radius,
      unit,
      surface: theme.surface,
      accent: card.color,
      glowX,
      glowY,
      sheenProgress,
    });
    const useGlow = theme.surfaceStyle !== 'paper';

    if (card.template === 'headline') {
      const barY = padY * 0.4;
      const barW = Math.max(4 * unit, 78 * unit * barReveal);
      const barH = Math.max(1.5, 6 * unit);
      drawAccentGlowRect(ctx, card.color, padX, barY, barW, barH, 3 * unit, unit, useGlow);
      if (unit >= 0.35) {
        const ruleX = padX + barW + 14 * unit;
        const ruleW = Math.max(0, w - padX - ruleX);
        if (ruleW > 8 * unit) {
          ctx.fillStyle = dividerColor;
          ctx.fillRect(ruleX, barY + barH / 2 - 0.6 * unit, ruleW, Math.max(1, 1.2 * unit));
        }
      }
    }

    if (isHighlight) {
      const barFullH = Math.max(6 * unit, h - 36 * unit);
      const barH = barFullH * (0.25 + 0.75 * barReveal);
      const barY = (h - barH) / 2;
      drawAccentGlowRect(ctx, card.color, 16 * unit, barY, Math.max(2, 6 * unit), barH, 3 * unit, unit, useGlow);
      if (unit >= 0.35 && theme.surfaceStyle !== 'borderless') {
        ctx.save();
        ctx.strokeStyle = dividerColor;
        ctx.lineWidth = Math.max(1, 1.4 * unit);
        const corner = 10 * unit;
        ctx.beginPath();
        ctx.moveTo(w - 22 * unit - corner, 16 * unit);
        ctx.lineTo(w - 22 * unit, 16 * unit);
        ctx.lineTo(w - 22 * unit, 16 * unit + corner);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (isImage) {
      if (art && artHeight) {
        const artW = w - padX * 2;
        const artR = Math.min(12, Math.max(2, theme.radius)) * unit;
        const zoom = card.motion === 'slide' ? 1.045 - 0.045 * enterEase : 1;
        const cover = Math.max(artW / art.width, artHeight / art.height) * zoom;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(padX, padY, artW, artHeight, artR);
        ctx.clip();
        ctx.drawImage(art.source as never, padX + (artW - art.width * cover) / 2,
          padY + (artHeight - art.height * cover) / 2, art.width * cover, art.height * cover);
        const shade = ctx.createLinearGradient(0, padY + artHeight * 0.55, 0, padY + artHeight);
        shade.addColorStop(0, 'rgba(9, 13, 23, 0)');
        shade.addColorStop(1, 'rgba(9, 13, 23, 0.36)');
        ctx.fillStyle = shade;
        ctx.fillRect(padX, padY, artW, artHeight);
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = lightSurface ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.20)';
        ctx.lineWidth = Math.max(1, 1.2 * unit);
        ctx.beginPath();
        ctx.roundRect(padX, padY, artW, artHeight, artR);
        ctx.stroke();
        ctx.restore();
      }
      const indicatorY = padY + artHeight + artGap;
      drawAccentGlowRect(ctx, card.color, padX, indicatorY, Math.max(2, 8 * unit), Math.max(2, 8 * unit), 4 * unit, unit, useGlow);
      drawAccentGlowRect(ctx, card.color, padX + 14 * unit, indicatorY + 1.5 * unit, Math.max(4 * unit, 44 * unit * barReveal), Math.max(1.2, 5 * unit), 2.5 * unit, unit, useGlow);
    }

    const contentX = padX + leftGutter;
    const titleY = padY + artHeight + artGap + headerBarSpace;

    ctx.save();
    if (unit >= 0.35 && (!lightSurface || theme.surfaceStyle === 'borderless')) {
      ctx.shadowColor = lightSurface ? 'rgba(255, 255, 255, 0.45)' : 'rgba(0, 0, 0, 0.44)';
      ctx.shadowBlur = 10 * unit;
      ctx.shadowOffsetY = 2 * unit;
    }
    ctx.fillStyle = inkColor;
    ctx.font = `700 ${font}px ${activeFamily}`;
    lines.forEach((line, i) => ctx.fillText(line, contentX, titleY + i * lineHeight));
    ctx.restore();

    if (detail.length) {
      const dividerY = titleY + lines.length * lineHeight + detailGap * 0.48;
      if (unit >= 0.35 && theme.surfaceStyle !== 'borderless') {
        ctx.fillStyle = dividerColor;
        ctx.fillRect(contentX, dividerY, textMaxW, Math.max(1, 1 * unit));
      }
      ctx.font = `500 ${detailFont}px ${activeFamily}`;
      ctx.fillStyle = mutedColor;
      detail.forEach((line, i) => ctx.fillText(line, contentX,
        titleY + lines.length * lineHeight + detailGap + i * detailStep));
    }
    ctx.restore();
  }
  if (hasActiveChapterBar(project)) drawChapterBar(ctx, project, frame, theme, activeFamily);
  if (hasActiveCaptions(project)) drawGlobalCaption(ctx, project, frame, theme, activeFamily);
  return regions;
}

