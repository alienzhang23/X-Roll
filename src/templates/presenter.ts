import type { OverlayDefinition } from './types';

export type PresenterShape = 'circle' | 'rounded' | 'capsule';
export type PresenterPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
export interface PresenterParams {
  breath?: boolean;
  sfx?: string;
  camSrc?: string;
  route: string;
  windowSize: number;
  shape: PresenterShape;
  entrance: 'fullscreen' | 'window';
  exit: 'fullscreen' | 'window';
  background: 'theme' | 'light' | 'dark' | 'transparent';
  accent: string;
  borderWidth: number;
  label: string;
  subjectX: number;
  subjectY: number;
  offsetX: number;
  offsetY: number;
  scale?: number;
}
export interface PresenterNode {
  at: number;
  position: PresenterPosition;
  shape: PresenterShape;
}
export interface PresenterBox {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  opacity: number;
}

const positions: Record<string, PresenterPosition> = {
  '左上': 'top-left', '右上': 'top-right', '左下': 'bottom-left', '右下': 'bottom-right', '中间': 'center',
  'top-left': 'top-left', 'top-right': 'top-right', 'bottom-left': 'bottom-left', 'bottom-right': 'bottom-right', center: 'center',
};
const shapes: Record<string, PresenterShape> = {
  '圆形': 'circle', '圆角': 'rounded', '胶囊': 'capsule', circle: 'circle', rounded: 'rounded', capsule: 'capsule',
};
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const finite = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const ease = (v: number) => {
  const k = clamp(v, 0, 1);
  return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
};

/** Each row says when to START moving to a location; duplicates keep the last row. */
export function parsePresenterRoute(route: string, defaultShape: PresenterShape = 'circle'): PresenterNode[] {
  const nodes = new Map<number, PresenterNode>();
  for (const row of String(route ?? '').split(/\n/)) {
    const [time, place, shape] = row.trim().split(/[\s|,，]+/);
    const at = Number(time);
    if (!time || !Number.isFinite(at) || at < 0 || !positions[place]) continue;
    if (shape && !shapes[shape]) continue;
    nodes.set(at, { at, position: positions[place], shape: shapes[shape] ?? defaultShape });
  }
  const list = [...nodes.values()].sort((a, b) => a.at - b.at).slice(0, 12);
  if (!list.length) return [{ at: 0, position: 'bottom-right', shape: defaultShape }];
  if (list[0].at > 0) list.unshift({ ...list[0], at: 0 });
  return list;
}

function smallBox(p: PresenterParams, node: PresenterNode): PresenterBox {
  const size = clamp(finite(p.windowSize, 320) * clamp(finite(p.scale, 1), 0.35, 2), 140, 720);
  const width = node.shape === 'rounded' ? size * 0.88 : node.shape === 'capsule' ? size * 1.25 : size;
  const height = node.shape === 'rounded' ? size * 1.2 : node.shape === 'capsule' ? size * 0.78 : size;
  const margin = 56;
  let x = node.position.endsWith('left') ? margin : 1920 - margin - width;
  let y = node.position.startsWith('top') ? margin : 1080 - margin - height;
  if (node.position === 'center') {
    x = (1920 - width) / 2;
    y = (1080 - height) / 2;
  }
  x = clamp(x + finite(p.offsetX, 0), 12, 1908 - width);
  y = clamp(y + finite(p.offsetY, 0), 12, 1068 - height);
  return { x, y, width, height, radius: node.shape === 'rounded' ? 32 : Math.min(width, height) / 2, opacity: 1 };
}

function mix(a: PresenterBox, b: PresenterBox, k: number): PresenterBox {
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    width: a.width + (b.width - a.width) * k,
    height: a.height + (b.height - a.height) * k,
    radius: a.radius + (b.radius - a.radius) * k,
    opacity: a.opacity + (b.opacity - a.opacity) * k,
  };
}

const full: PresenterBox = { x: 0, y: 0, width: 1920, height: 1080, radius: 0, opacity: 1 };

/** Geometry is shared by preview, export and native rendering tests. */
export function presenterGeometryAt(p: PresenterParams, elapsed: number, duration = 12, speed = 1): PresenterBox {
  const d = Math.max(0.05, finite(duration, 12));
  const t = clamp(finite(elapsed, 0), 0, d);
  const rate = clamp(finite(speed, 1), 0.1, 10);
  const entry = Math.min(0.9 / rate, d * 0.22);
  const exit = Math.min(0.9 / rate, d * 0.22);
  const nodes = parsePresenterRoute(p.route, p.shape);
  const last = nodes[nodes.length - 1].at;
  const move = Math.min(0.75 / rate, Math.max(0.02, (d - entry - exit) * 0.25));
  const compress = Math.min(1, Math.max(0.001, (d - entry - exit) / (last + move)));
  let current = smallBox(p, nodes[0]);
  for (let i = 1; i < nodes.length; i++) {
    const start = entry + nodes[i].at * compress;
    if (t < start) break;
    const nextStart = i + 1 < nodes.length ? entry + nodes[i + 1].at * compress : d - exit;
    const length = Math.max(0.001, Math.min(move, nextStart - start));
    current = mix(current, smallBox(p, nodes[i]), ease((t - start) / length));
    if (t < start + length) break;
  }
  if (t < entry) {
    return p.entrance === 'fullscreen' ? mix(full, smallBox(p, nodes[0]), ease(t / entry)) : { ...current, opacity: ease(t / entry) };
  }
  if (t > d - exit) {
    return p.exit === 'fullscreen' ? mix(current, full, ease((t - d + exit) / exit)) : { ...current, opacity: 1 - ease((t - d + exit) / exit) };
  }
  return current;
}

export const presenterRoamDef = {
  id: 'presenter-roam',
  name: '人物游走小窗',
  description: '人物全屏缩入小窗，按时间在各处移动，并在圆形、圆角与胶囊之间变形',
  selfPosition: true,
  defaultDuration: 12,
  tags: ['取景重构'],
  defaults: {
    useTheme: true,
    camSrc: '',
    route: '0 右下 圆形\n3 左下 圆角\n6 左上 胶囊\n9 右上 圆形',
    windowSize: 320,
    shape: 'circle',
    entrance: 'fullscreen',
    exit: 'fullscreen',
    background: 'theme',
    accent: '#ffffff',
    borderWidth: 0,
    label: '',
    subjectX: 50,
    subjectY: 35,
    offsetX: 0,
    offsetY: 0,
    scale: 1,
    breath: false,
    sfx: 'whoosh-soft',
  },
  controls: [
    {
      key: 'route',
      label: '移动路线：秒数 位置 形状（每行一站）',
      type: 'textarea',
      rows: 6,
      help: '0 右下 圆形\n3 左下 圆角\n6 左上 胶囊\n9 右上 圆形\n位置：左上/右上/左下/右下/中间。形状可省略，省略时跟随默认形状。秒数表示开始向该站移动的时刻；小窗进场后开始计时。',
    },
    {
      key: 'shape',
      label: '未指定形状时使用',
      type: 'select',
      options: [
        { label: '圆形', value: 'circle' },
        { label: '圆角竖窗', value: 'rounded' },
        { label: '胶囊横窗', value: 'capsule' },
      ],
    },
    {
      key: 'entrance',
      label: '开场方式',
      type: 'select',
      options: [
        { label: '全屏缩入小窗', value: 'fullscreen' },
        { label: '直接出现小窗', value: 'window' },
      ],
    },
    {
      key: 'exit',
      label: '结束方式',
      type: 'select',
      options: [
        { label: '小窗恢复全屏', value: 'fullscreen' },
        { label: '小窗淡出', value: 'window' },
      ],
    },
    {
      key: 'background',
      label: '场景底色',
      type: 'select',
      options: [
        { label: '跟随项目背景', value: 'theme' },
        { label: '浅色（替换全屏口播）', value: 'light' },
        { label: '深色（替换全屏口播）', value: 'dark' },
        { label: '透明（叠到其他画面）', value: 'transparent' },
      ],
    },
    { key: 'windowSize', label: '小窗基础尺寸', type: 'range', min: 160, max: 600, step: 10, unit: 'px' },
    { key: 'scale', label: '小窗尺寸倍率（全屏不受影响）', type: 'range', min: 0.5, max: 1.5, step: 0.05, unit: '×' },
    { key: 'subjectX', label: '人物在窗内左右取景', type: 'range', min: 0, max: 100, step: 1, unit: '%' },
    { key: 'subjectY', label: '人物在窗内上下取景', type: 'range', min: 0, max: 100, step: 1, unit: '%' },
    { key: 'useTheme', label: '边框跟随项目强调色', type: 'toggle' },
    { key: 'accent', label: '自定义边框颜色', type: 'color' },
    { key: 'borderWidth', label: '边框粗细', type: 'range', min: 0, max: 12, step: 1, unit: 'px' },
    { key: 'label', label: '小窗署名（可留空）', type: 'text' },
    { key: 'offsetX', label: '所有小窗落点水平微调', type: 'range', min: -400, max: 400, step: 10, unit: 'px' },
    { key: 'offsetY', label: '所有小窗落点垂直微调', type: 'range', min: -300, max: 300, step: 10, unit: 'px' },
  ],
  variant: 'presenter',
} as const satisfies OverlayDefinition;
