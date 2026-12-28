import { seconds, templates, type Card, type Project } from '../model';
import { resolveTheme } from '../theme';
import type { Art, VideoFrames } from '../cards';
import { renderParameters } from './catalog';
import { drawCore, drawSplit } from './core/draw';
import type { CoreKind } from './core/definitions';
import { presenterGeometryAt, type PresenterParams } from './presenter';

export function drawCustomTemplate(ctx: CanvasRenderingContext2D, project: Project, card: Card,
  frame: number, family: string, images?: ReadonlyMap<string, Art>, videos?: VideoFrames) {
  const definition = templates[card.template];
  if (definition.renderer === 'basic' || definition.renderer === 'library') return;
  const params = renderParameters(card.template, card.title, card.detail, card.params);
  const theme = resolveTheme(project.theme);
  const elapsed = seconds(frame - card.origin + .5, project.rate);
  const duration = seconds(Math.max(1, card.animationEnd - card.origin), project.rate);
  const { width, height } = project;
  const offsetX = (card.x - .5) * width;
  const offsetY = (card.y - .5) * height;
  const stageW = 1920, stageH = 1080;
  const scale = Math.min(width / stageW, height / stageH);
  const X = (width - stageW * scale) / 2 + offsetX + Number(params.offsetX ?? 0) * scale;
  const Y = (height - stageH * scale) / 2 + offsetY + Number(params.offsetY ?? 0) * scale;

  ctx.save();
  try {
    if (definition.renderer === 'presenter') {
      const sx = width / stageW, sy = height / stageH;
      const presenter = { ...params, offsetX: Number(params.offsetX) + offsetX / sx,
        offsetY: Number(params.offsetY) + offsetY / sy } as unknown as PresenterParams;
      const geometry = presenterGeometryAt(presenter, elapsed, duration);
      // Percentage positions follow the viewport. A circle keeps equal pixel dimensions on portrait.
      const compact = Math.max(0, Math.min(1, (stageW - geometry.width) / (stageW - 720)));
      const w = geometry.width * (sx + (scale - sx) * compact);
      const h = geometry.height * (sy + (scale - sy) * compact);
      const x = (width - w) * (geometry.width >= stageW ? 0 : geometry.x / (stageW - geometry.width));
      const y = (height - h) * (geometry.height >= stageH ? 0 : geometry.y / (stageH - geometry.height));
      const r = Math.min(geometry.radius * scale, w / 2, h / 2);
      if (presenter.background !== 'transparent' && String(presenter.background) !== 'theme') {
        ctx.fillStyle = presenter.background === 'dark' ? '#171a24' : '#f4f4f8';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.globalAlpha = geometry.opacity;
      ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.clip();
      const video = card.video ? videos?.assets?.get(card.video) : videos?.original;
      if (video) {
        const fit = Math.max(w / video.width, h / video.height);
        const dw = video.width * fit, dh = video.height * fit;
        ctx.drawImage(video.source as CanvasImageSource, x + (w - dw) * presenter.subjectX / 100,
          y + (h - dh) * presenter.subjectY / 100, dw, dh);
      } else {
        ctx.fillStyle = '#bdc3ef'; ctx.fillRect(x, y, w, h);
      }
      if (presenter.borderWidth > 0) {
        ctx.lineWidth = presenter.borderWidth * scale * 2;
        ctx.strokeStyle = params.useTheme !== false ? theme.accent : presenter.accent;
        ctx.stroke();
      }
      if (presenter.label && geometry.width < 1200) {
        const size = Math.max(9, Math.min(28 * scale, w * .065));
        ctx.shadowColor = '#222'; ctx.shadowBlur = 6 * scale; ctx.fillStyle = '#fff';
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.font = `700 ${size}px ${family}`;
        ctx.fillText(presenter.label, x + w / 2, y + h - Math.min(20 * scale, h * .1), w * .8);
      }
      return { x, y, width: w, height: h };
    }
    if (definition.variant === 'split') {
      const x = offsetX + Number(params.offsetX) * scale, y = offsetY + Number(params.offsetY) * scale;
      ctx.translate(x, y);
      const box = drawSplit(ctx, params, theme, family, width, height, videos?.original, images?.get(String(params.picture)));
      return { ...box, x, y };
    }
    ctx.translate(X, Y);
    ctx.scale(scale, scale);
    const box = drawCore(ctx, definition.variant as Exclude<CoreKind, 'split'>, params, theme,
      elapsed, duration, String(params.fontFamily || family), images);
    return { x: X + box.x * scale, y: Y + box.y * scale, width: box.width * scale, height: box.height * scale };
  } finally {
    ctx.restore();
  }
}
