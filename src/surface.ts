import type { ProjectTheme, SurfaceStyleId } from './theme';

type Ctx = CanvasRenderingContext2D;

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const easeOutCubic = (t: number) => 1 - (1 - clamp01(t)) ** 3;
export const easeOutQuart = (t: number) => 1 - (1 - clamp01(t)) ** 4;

export function parseHex(hex: string): [number, number, number] {
  const clean = /^#[\da-f]{6}$/i.test(hex) ? hex.slice(1) : '141820';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function rgba(hex: string, alpha: number) {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function luminance(hex: string) {
  const [r, g, b] = parseHex(hex).map(v => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number, alpha: number) {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgba(${r}, ${g}, ${bl}, ${alpha})`;
}

export type SurfacePanelOptions = {
  style: SurfaceStyleId;
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  unit: number;
  surface: string;
  accent: string;
  glowX?: number;
  glowY?: number;
  sheenProgress?: number;
};

/**
 * Render one of the decoupled visual surface materials onto any card template
 * using pure Canvas2D primitives so preview and Node exports stay identical.
 */
export function drawSurfacePanel(ctx: Ctx, opts: SurfacePanelOptions) {
  const {
    style, x, y, w, h, radius, unit, surface, accent,
    glowX = w * 0.22, glowY = h * 0.25, sheenProgress,
  } = opts;
  const light = luminance(surface) > 0.45;
  const r = Math.min(radius, w / 2, h / 2);

  if (style === 'borderless') {
    if (w <= 0 || h <= 0) return;
    ctx.save();
    ctx.translate(x + w * 0.5, y + h * 0.5);
    const rx = Math.max(1, w * 0.56);
    const ry = Math.max(1, h * 0.62);
    ctx.scale(1, ry / rx);
    const scrim = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    if (light) {
      scrim.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
      scrim.addColorStop(0.55, 'rgba(255, 255, 255, 0.34)');
      scrim.addColorStop(1, 'rgba(255, 255, 255, 0)');
    } else {
      scrim.addColorStop(0, 'rgba(8, 12, 22, 0.58)');
      scrim.addColorStop(0.55, 'rgba(8, 12, 22, 0.24)');
      scrim.addColorStop(1, 'rgba(8, 12, 22, 0)');
    }
    ctx.fillStyle = scrim;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(x, y);

  if (style === 'paper') {
    const paperRadius = Math.min(r, 8 * unit);
    // Hard architectural offset shadow
    ctx.fillStyle = light ? 'rgba(17, 17, 17, 0.88)' : rgba(accent, 0.35);
    ctx.beginPath();
    ctx.roundRect(6 * unit, 6 * unit, w, h, paperRadius);
    ctx.fill();

    // Crisp paper sheet
    ctx.fillStyle = rgba(surface, 0.96);
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, paperRadius);
    ctx.fill();

    // Top accent rule
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, paperRadius);
    ctx.clip();
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, w, Math.max(2, 4 * unit));
    ctx.restore();

    ctx.lineWidth = Math.max(1.5, 2.2 * unit);
    ctx.strokeStyle = light ? '#141413' : 'rgba(255, 255, 255, 0.28)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, paperRadius);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (style === 'solid') {
    ctx.save();
    ctx.shadowColor = light ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 24 * unit;
    ctx.shadowOffsetY = 10 * unit;
    ctx.fillStyle = rgba(surface, 0.96);
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, r);
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = Math.max(1, 1.5 * unit);
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.14)' : rgba(accent, 0.28);
    ctx.beginPath();
    ctx.roundRect(0.5 * unit, 0.5 * unit, Math.max(1, w - unit), Math.max(1, h - unit), r);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (style === 'card') {
    ctx.save();
    ctx.shadowColor = light ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 32 * unit;
    ctx.shadowOffsetY = 14 * unit;
    ctx.fillStyle = rgba(surface, 0.96);
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, r);
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = Math.max(1, 1.8 * unit);
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, r);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 'glass' — Smoked tech glassmorphism (browser + @napi-rs/canvas consistent)
  const surfRgb = parseHex(surface);
  ctx.save();
  ctx.shadowColor = light ? 'rgba(15, 23, 42, 0.18)' : 'rgba(2, 6, 16, 0.54)';
  ctx.shadowBlur = 32 * unit;
  ctx.shadowOffsetY = 14 * unit;
  const baseGrad = ctx.createLinearGradient(0, 0, w, h);
  if (light) {
    baseGrad.addColorStop(0, mixRgb(surfRgb, [255, 255, 255], 0.35, 0.9));
    baseGrad.addColorStop(0.52, mixRgb(surfRgb, [238, 244, 255], 0.2, 0.88));
    baseGrad.addColorStop(1, mixRgb(surfRgb, [224, 232, 246], 0.25, 0.91));
  } else {
    baseGrad.addColorStop(0, mixRgb(surfRgb, [30, 41, 59], 0.32, 0.89));
    baseGrad.addColorStop(0.52, mixRgb(surfRgb, [13, 18, 30], 0.45, 0.88));
    baseGrad.addColorStop(1, mixRgb(surfRgb, [6, 10, 18], 0.65, 0.91));
  }
  ctx.fillStyle = baseGrad;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.clip();
  ctx.globalCompositeOperation = 'source-atop';

  const glowRadius = Math.max(w, h) * 0.62;
  const glow = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, glowRadius);
  glow.addColorStop(0, rgba(accent, light ? 0.16 : 0.24));
  glow.addColorStop(0.45, rgba(accent, light ? 0.05 : 0.07));
  glow.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const sheen = ctx.createLinearGradient(0, 0, w * 0.68, h * 0.82);
  sheen.addColorStop(0, light ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.11)');
  sheen.addColorStop(0.45, light ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.03)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h);

  if (unit >= 0.35 && !light) {
    const step = 24 * unit;
    const dotR = 1.1 * unit;
    const startX = w * 0.52;
    const endX = w - 18 * unit;
    const startY = 18 * unit;
    const endY = h - 18 * unit;
    for (let gx = startX; gx <= endX; gx += step) {
      const fadeX = clamp01((gx - startX) / Math.max(1, endX - startX));
      for (let gy = startY; gy <= endY; gy += step) {
        const fadeY = 1 - clamp01(Math.abs(gy - h * 0.45) / Math.max(1, h * 0.65));
        const dotAlpha = 0.05 * (0.35 + 0.65 * fadeX) * fadeY;
        if (dotAlpha <= 0.005) continue;
        ctx.fillStyle = `rgba(255, 255, 255, ${dotAlpha.toFixed(4)})`;
        ctx.beginPath();
        ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (sheenProgress !== undefined && sheenProgress > 0 && sheenProgress < 1) {
    const sweepCenter = -0.25 * w + sheenProgress * (w * 1.5);
    const sweepW = Math.max(80 * unit, w * 0.24);
    const sweep = ctx.createLinearGradient(sweepCenter - sweepW, 0, sweepCenter + sweepW, h * 0.6);
    sweep.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sweep.addColorStop(0.5, 'rgba(255, 255, 255, 0.08)');
    sweep.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(0, 0, w, h);
  }

  // Top bevel specular highlight
  const topHighlight = ctx.createLinearGradient(0, 0, w, 0);
  topHighlight.addColorStop(0, 'rgba(255, 255, 255, 0)');
  topHighlight.addColorStop(0.18, light ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.44)');
  topHighlight.addColorStop(0.52, rgba(accent, 0.32));
  topHighlight.addColorStop(0.84, light ? 'rgba(255, 255, 255, 0.4)' : 'rgba(255, 255, 255, 0.14)');
  topHighlight.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = topHighlight;
  ctx.fillRect(r * 0.35, 1.2 * unit, Math.max(0, w - r * 0.7), Math.max(1, 1.5 * unit));

  // Subtle bottom inner reflection
  const bottomEdge = ctx.createLinearGradient(0, 0, w, 0);
  bottomEdge.addColorStop(0, 'rgba(255, 255, 255, 0)');
  bottomEdge.addColorStop(0.5, light ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.06)');
  bottomEdge.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = bottomEdge;
  ctx.fillRect(r * 0.4, h - 2 * unit, Math.max(0, w - r * 0.8), Math.max(1, 1.1 * unit));

  // Inner thickness rim
  const inset = 1.4 * unit;
  ctx.strokeStyle = light ? 'rgba(255, 255, 255, 0.55)' : 'rgba(0, 0, 0, 0.36)';
  ctx.lineWidth = Math.max(1, 1.4 * unit);
  ctx.beginPath();
  ctx.roundRect(inset, inset, Math.max(1, w - inset * 2), Math.max(1, h - inset * 2), Math.max(1, r - inset));
  ctx.stroke();

  ctx.restore();

  // Outer glass border
  ctx.save();
  const borderGrad = ctx.createLinearGradient(0, 0, w, h);
  borderGrad.addColorStop(0, light ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.28)');
  borderGrad.addColorStop(0.45, light ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.11)');
  borderGrad.addColorStop(0.75, rgba(accent, 0.24));
  borderGrad.addColorStop(1, light ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.08)');
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = Math.max(1, 1.5 * unit);
  ctx.beginPath();
  ctx.roundRect(0.5 * unit, 0.5 * unit, Math.max(1, w - unit), Math.max(1, h - unit), r);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

export function drawBackdrop(ctx: Ctx, width: number, height: number, theme: Required<ProjectTheme>) {
  const mode = theme.backdrop;
  if (mode === 'transparent') return;

  ctx.save();
  if (mode === 'dim-scrim') {
    const scrim = ctx.createRadialGradient(
      width * 0.5, height * 0.5, Math.min(width, height) * 0.15,
      width * 0.5, height * 0.5, Math.max(width, height) * 0.78,
    );
    scrim.addColorStop(0, 'rgba(7, 10, 18, 0.36)');
    scrim.addColorStop(1, 'rgba(4, 6, 12, 0.72)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    return;
  }

  if (mode === 'warm-paper') {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#fcfaf4');
    grad.addColorStop(1, '#f1ede3');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const step = Math.max(24, Math.round(Math.min(width, height) / 28));
    ctx.strokeStyle = 'rgba(20, 20, 19, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (mode === 'tech-grid') {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#0b1120');
    grad.addColorStop(1, '#050811');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const glow = ctx.createRadialGradient(width * 0.5, height * 0.45, 0, width * 0.5, height * 0.45, Math.max(width, height) * 0.65);
    glow.addColorStop(0, rgba(theme.accent, 0.18));
    glow.addColorStop(0.5, rgba(theme.secondary, 0.08));
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    const step = Math.max(28, Math.round(Math.min(width, height) / 22));
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 'studio-gradient'
  const base = ctx.createLinearGradient(0, 0, width, height);
  base.addColorStop(0, '#0d111a');
  base.addColorStop(1, '#161b28');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  const g1 = ctx.createRadialGradient(width * 0.22, height * 0.25, 0, width * 0.22, height * 0.25, Math.max(width, height) * 0.6);
  g1.addColorStop(0, rgba(theme.accent, 0.22));
  g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, width, height);

  const g2 = ctx.createRadialGradient(width * 0.82, height * 0.78, 0, width * 0.82, height * 0.78, Math.max(width, height) * 0.55);
  g2.addColorStop(0, rgba(theme.secondary, 0.18));
  g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}
