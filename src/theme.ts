export type ThemePresetId =
  | 'minimal-dark'
  | 'tech'
  | 'swiss'
  | 'tutorial-blue'
  | 'finance-gold'
  | 'kinetic-clean';

export type SurfaceStyleId = 'glass' | 'paper' | 'card' | 'solid' | 'borderless';
export type FontPresetId = 'sans-modern' | 'sans-bold' | 'editorial-serif' | 'tech-mono';
export type BackdropPresetId = 'transparent' | 'dim-scrim' | 'tech-grid' | 'warm-paper' | 'studio-gradient';

export const DEFAULT_FONT_STACK = '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

export const surfacePresets: Record<SurfaceStyleId, { id: SurfaceStyleId; name: string; description: string }> = {
  glass: {
    id: 'glass',
    name: '毛玻璃质感',
    description: '烟熏透底玻璃、环境冷光晕与顶部倒角高光细线，适合科技评测与现代口播',
  },
  paper: {
    id: 'paper',
    name: '报刊纸卡',
    description: '高质感纸面、硬朗边框与偏移硬投影，适合杂志观点、复盘与瑞士排版',
  },
  card: {
    id: 'card',
    name: '现代柔卡',
    description: '洁净平面底板、柔和扩散投影与细描边，适合教程演示与科普说明',
  },
  solid: {
    id: 'solid',
    name: '极简实底',
    description: '高不透明度哑光实底配强调微光边，在画面极复杂时保持最强可读性',
  },
  borderless: {
    id: 'borderless',
    name: '无底板大字',
    description: '去掉外框与方盒，仅以局部柔暗衬托强对比文字，适合观点金句冲击',
  },
};

export const fontPresets: Record<FontPresetId, { id: FontPresetId; name: string; description: string; stack: string }> = {
  'sans-modern': {
    id: 'sans-modern',
    name: '现代黑体',
    description: '干净清晰的通用现代无衬线字体，适合科技与教程',
    stack: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
  },
  'sans-bold': {
    id: 'sans-bold',
    name: '几何粗黑',
    description: '紧凑有力的视觉冲击字体，适合金句、大字标题与热词观点',
    stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  },
  'editorial-serif': {
    id: 'editorial-serif',
    name: '人文衬线',
    description: '具有报刊编辑感与厚重度的衬线体，适合商业财经、深度观点与故事复盘',
    stack: '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif',
  },
  'tech-mono': {
    id: 'tech-mono',
    name: '等宽极客',
    description: '等宽西文与数字搭配清晰中文回退，适合硬核工程、数据参数与代码讲解',
    stack: '"Cascadia Mono", Consolas, "JetBrains Mono", "Microsoft YaHei", monospace',
  },
};

export const backdropPresets: Record<BackdropPresetId, { id: BackdropPresetId; name: string; description: string }> = {
  transparent: {
    id: 'transparent',
    name: '透明叠加（保留原片）',
    description: '仅绘制悬浮卡片与字幕，底图透明保留口播人像或录屏（支持透明导出）',
  },
  'dim-scrim': {
    id: 'dim-scrim',
    name: '暗角压暗',
    description: '卡片出现时为原片叠一层轻柔暗角遮罩，让悬浮卡片更聚焦',
  },
  'tech-grid': {
    id: 'tech-grid',
    name: '暗场科技网格',
    description: '深色径向氛围底板配合细密坐标网格，适合独立全屏数据/章节展示',
  },
  'warm-paper': {
    id: 'warm-paper',
    name: '暖白纸面',
    description: '报刊暖白纹理底板与微弱纤维点阵，适合杂志风格全屏图文切镜',
  },
  'studio-gradient': {
    id: 'studio-gradient',
    name: '质感渐变舞台',
    description: '带有主副强调色柔光晕的深色摄影棚渐变底板',
  },
};

export type ProjectTheme = {
  preset: ThemePresetId;
  surfaceStyle?: SurfaceStyleId;
  fontId?: FontPresetId;
  backdrop?: BackdropPresetId;
  accent: string;
  secondary: string;
  surface: string;
  ink: string;
  muted: string;
  fontFamily: string;
  radius: number;
};

export const themePresets: Record<ThemePresetId, ProjectTheme & { name: string; description: string }> = {
  'minimal-dark': {
    name: '极简暗色',
    description: '百搭深色毛玻璃 + 青柠亮色点缀，适配大多数口播画面',
    preset: 'minimal-dark',
    surfaceStyle: 'glass',
    fontId: 'sans-modern',
    backdrop: 'transparent',
    accent: '#c0f36d',
    secondary: '#a6a5ff',
    surface: '#141820',
    ink: '#f6f6f3',
    muted: '#9ca3af',
    fontFamily: '',
    radius: 18,
  },
  tech: {
    name: '科技评测',
    description: '深灰蓝毛玻璃 + 科技青蓝高亮，适合数码评测、AI 工具与硬核对比',
    preset: 'tech',
    surfaceStyle: 'glass',
    fontId: 'sans-modern',
    backdrop: 'transparent',
    accent: '#38bdf8',
    secondary: '#818cf8',
    surface: '#0f172a',
    ink: '#f8fafc',
    muted: '#94a3b8',
    fontFamily: '',
    radius: 20,
  },
  swiss: {
    name: '瑞士报刊',
    description: '暖白纸卡 + 墨黑硬投影 + 信号橙，适合商业分析、行业趋势与杂志风',
    preset: 'swiss',
    surfaceStyle: 'paper',
    fontId: 'editorial-serif',
    backdrop: 'transparent',
    accent: '#ff5a00',
    secondary: '#111111',
    surface: '#fbfaf6',
    ink: '#141413',
    muted: '#6e6d68',
    fontFamily: '',
    radius: 4,
  },
  'tutorial-blue': {
    name: '蓝白教程',
    description: '洁净白底柔卡 + 专业蓝绿，适合软件教程、录屏讲解与清晰步骤拆解',
    preset: 'tutorial-blue',
    surfaceStyle: 'card',
    fontId: 'sans-modern',
    backdrop: 'transparent',
    accent: '#2563eb',
    secondary: '#10b981',
    surface: '#ffffff',
    ink: '#0f172a',
    muted: '#64748b',
    fontFamily: '',
    radius: 16,
  },
  'finance-gold': {
    name: '黑金财经',
    description: '深炭玻璃 + 琥珀金 + 人文衬线，适合商业深度、投资复盘与宏观叙事',
    preset: 'finance-gold',
    surfaceStyle: 'glass',
    fontId: 'editorial-serif',
    backdrop: 'transparent',
    accent: '#f59e0b',
    secondary: '#38bdf8',
    surface: '#111318',
    ink: '#fefce8',
    muted: '#a1a1aa',
    fontFamily: '',
    radius: 16,
  },
  'kinetic-clean': {
    name: '观点大字',
    description: '无底板高反差大字 + 几何粗黑，适合犀利观点、金句快切与短平快科普',
    preset: 'kinetic-clean',
    surfaceStyle: 'borderless',
    fontId: 'sans-bold',
    backdrop: 'transparent',
    accent: '#fb7185',
    secondary: '#facc15',
    surface: '#0f172a',
    ink: '#ffffff',
    muted: '#cbd5e1',
    fontFamily: '',
    radius: 14,
  },
};

const hexColor = /^#[\da-f]{6}$/i;

export const isSurfaceStyleId = (value: unknown): value is SurfaceStyleId =>
  typeof value === 'string' && Object.hasOwn(surfacePresets, value);

export const isFontPresetId = (value: unknown): value is FontPresetId =>
  typeof value === 'string' && Object.hasOwn(fontPresets, value);

export const isBackdropPresetId = (value: unknown): value is BackdropPresetId =>
  typeof value === 'string' && Object.hasOwn(backdropPresets, value);

export function themeFromPreset(preset: ThemePresetId): ProjectTheme {
  const { name: _name, description: _description, ...theme } = themePresets[preset];
  return { ...theme };
}

export const defaultTheme: ProjectTheme = themeFromPreset('minimal-dark');

export function resolveFontStack(theme: ProjectTheme): string {
  const custom = theme.fontFamily.trim();
  if (custom) return `"${custom}", ${DEFAULT_FONT_STACK}`;
  const preset = theme.fontId && isFontPresetId(theme.fontId) ? fontPresets[theme.fontId] : fontPresets['sans-modern'];
  return preset.stack;
}

export function resolveTheme(theme?: ProjectTheme): Required<ProjectTheme> {
  if (!theme) return { ...defaultTheme } as Required<ProjectTheme>;
  const base = themePresets[theme.preset] ?? themePresets['minimal-dark'];
  return {
    preset: base.preset,
    surfaceStyle: isSurfaceStyleId(theme.surfaceStyle) ? theme.surfaceStyle : base.surfaceStyle!,
    fontId: isFontPresetId(theme.fontId) ? theme.fontId : base.fontId!,
    backdrop: isBackdropPresetId(theme.backdrop) ? theme.backdrop : base.backdrop!,
    accent: hexColor.test(theme.accent) ? theme.accent : base.accent,
    secondary: hexColor.test(theme.secondary) ? theme.secondary : base.secondary,
    surface: hexColor.test(theme.surface) ? theme.surface : base.surface,
    ink: hexColor.test(theme.ink) ? theme.ink : base.ink,
    muted: hexColor.test(theme.muted) ? theme.muted : base.muted,
    fontFamily: typeof theme.fontFamily === 'string' ? theme.fontFamily : base.fontFamily,
    radius: Number.isFinite(theme.radius) ? Math.min(32, Math.max(0, theme.radius)) : base.radius,
  };
}

export function isProjectTheme(value: unknown): value is ProjectTheme {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const theme = value as Record<string, unknown>;
  return typeof theme.preset === 'string' && Object.hasOwn(themePresets, theme.preset) &&
    (theme.surfaceStyle === undefined || isSurfaceStyleId(theme.surfaceStyle)) &&
    (theme.fontId === undefined || isFontPresetId(theme.fontId)) &&
    (theme.backdrop === undefined || isBackdropPresetId(theme.backdrop)) &&
    typeof theme.accent === 'string' && hexColor.test(theme.accent) &&
    typeof theme.secondary === 'string' && hexColor.test(theme.secondary) &&
    typeof theme.surface === 'string' && hexColor.test(theme.surface) &&
    typeof theme.ink === 'string' && hexColor.test(theme.ink) &&
    typeof theme.muted === 'string' && hexColor.test(theme.muted) &&
    typeof theme.fontFamily === 'string' && theme.fontFamily.length <= 120 &&
    typeof theme.radius === 'number' && Number.isFinite(theme.radius) &&
    theme.radius >= 0 && theme.radius <= 32;
}

export function parseThemePatch(raw: unknown, current?: ProjectTheme): { theme?: ProjectTheme; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '主题推荐必须是 JSON 对象。' };
  }
  const input = raw as Record<string, unknown>;
  if (input.preset !== undefined && (typeof input.preset !== 'string' || !Object.hasOwn(themePresets, input.preset))) {
    return { error: `未知主题预设：${String(input.preset)}` };
  }
  const base = input.preset
    ? themeFromPreset(input.preset as ThemePresetId)
    : resolveTheme(current);

  if (input.surfaceStyle !== undefined && !isSurfaceStyleId(input.surfaceStyle)) {
    return { error: `未知卡片材质：${String(input.surfaceStyle)}` };
  }
  if (input.fontId !== undefined && !isFontPresetId(input.fontId)) {
    return { error: `未知字体风格：${String(input.fontId)}` };
  }
  if (input.backdrop !== undefined && !isBackdropPresetId(input.backdrop)) {
    return { error: `未知背景层：${String(input.backdrop)}` };
  }
  for (const key of ['accent', 'secondary', 'surface', 'ink', 'muted'] as const) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !hexColor.test(input[key] as string))) {
      return { error: `主题颜色 ${key} 必须是 #RRGGBB 格式。` };
    }
  }
  if (input.radius !== undefined && (typeof input.radius !== 'number' || !Number.isFinite(input.radius) || input.radius < 0 || input.radius > 32)) {
    return { error: '圆角 radius 必须是 0 到 32 的数字。' };
  }
  if (input.fontFamily !== undefined && (typeof input.fontFamily !== 'string' || input.fontFamily.length > 120)) {
    return { error: 'fontFamily 必须是长度不超过 120 的字符串。' };
  }

  return {
    theme: {
      ...base,
      ...(input.surfaceStyle !== undefined ? { surfaceStyle: input.surfaceStyle } : {}),
      ...(input.fontId !== undefined ? { fontId: input.fontId } : {}),
      ...(input.backdrop !== undefined ? { backdrop: input.backdrop } : {}),
      ...(input.accent !== undefined ? { accent: input.accent as string } : {}),
      ...(input.secondary !== undefined ? { secondary: input.secondary as string } : {}),
      ...(input.surface !== undefined ? { surface: input.surface as string } : {}),
      ...(input.ink !== undefined ? { ink: input.ink as string } : {}),
      ...(input.muted !== undefined ? { muted: input.muted as string } : {}),
      ...(input.radius !== undefined ? { radius: Math.round(input.radius as number) } : {}),
      ...(input.fontFamily !== undefined ? { fontFamily: input.fontFamily as string } : {}),
    },
  };
}
