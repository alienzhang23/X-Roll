import { coreDefinitions } from './core/definitions';
import { libraryTemplateLabels } from './library-labels';
import { presenterRoamDef } from './presenter';
import type { OverlayDefinition, TemplateControl, TemplateValues } from './types';

type Layout = { renderer: 'basic' } | { renderer: 'core' | 'presenter'; variant: string } | { renderer: 'library' };
type Group = 'headline' | 'data' | 'process' | 'showcase';

type TemplateDefinition = Layout & {
  name: string; title: string; seconds: number; color: string; x: number; y: number;
  group: Group; description?: string; primary?: string;
  aliases?: string[];
  controls?: readonly TemplateControl[]; defaults?: TemplateValues;
};

const basic = {
  headline: { name: '标题大字', group: 'headline' as const, seconds: 2.5, title: '写下这一段的标题', color: '#38bdf8', x: .08, y: .22 },
  highlight: { name: '重点标注', group: 'headline' as const, seconds: 2, title: '强调一句重点', color: '#60a5fa', x: .08, y: .69 },
  image: { name: '图文卡', group: 'showcase' as const, seconds: 3, title: '介绍一个概念', color: '#818cf8', x: .55, y: .24 },
};

const groupOrder: Record<string, Group> = {
  headline: 'headline',
  highlight: 'headline',
  'core-chapter': 'headline',
  'core-arrow': 'headline',
  'core-metric': 'data',
  'core-ranking': 'data',
  'core-media-compare': 'data',
  'core-checklist': 'process',
  image: 'showcase',
  'core-pop': 'showcase',
  'core-split': 'showcase',
  'core-nametag': 'showcase',
  'core-term': 'showcase',
  'presenter-roam': 'showcase',
};

export const renderedLibraryTemplate = 'library-video' as const;
export const mediaClip = 'media-clip' as const;
export const usesOriginalVideo = (template: string) => template === 'presenter-roam' || template === 'core-split';
export const isClip = (template: string) => template === renderedLibraryTemplate || template === mediaClip;
export type Template = keyof typeof basic | typeof coreDefinitions[number]['id'] |
  typeof presenterRoamDef['id'] | typeof renderedLibraryTemplate | typeof mediaClip;

function fromOverlay(source: OverlayDefinition, sourceGroup: 'core'): TemplateDefinition {
  const renderer = source.variant === 'presenter' ? 'presenter' : sourceGroup;
  const primary = renderer === 'presenter' ? 'label' :
    ['title', 'leftTitle', 'items'].find(key => Object.hasOwn(source.defaults, key))!;
  const label = libraryTemplateLabels[source.id];
  return {
    group: groupOrder[source.id] ?? 'showcase',
    renderer,
    variant: source.variant,
    primary,
    name: label?.name ?? source.name,
    aliases: [source.name, ...(label?.aliases ?? [])],
    description: source.description,
    title: String(source.defaults[primary] ?? ''),
    seconds: source.defaultDuration,
    color: String(source.defaults.accent),
    x: .5,
    y: .5,
    controls: source.controls,
    defaults: source.defaults,
  };
}

export const templates = {
  ...Object.fromEntries(Object.entries(basic).map(([id, info]) => [id, { ...info, renderer: 'basic' }])),
  ...Object.fromEntries(coreDefinitions.map(def => [def.id, fromOverlay(def, 'core')])),
  [presenterRoamDef.id]: fromOverlay(presenterRoamDef, 'core'),
  [mediaClip]: {
    renderer: 'library', group: 'showcase', name: '外部素材', seconds: 3,
    title: '外部素材', color: '#0d9488', x: .5, y: .5,
  },
  [renderedLibraryTemplate]: {
    renderer: 'library',
    group: 'showcase',
    name: '素材库片段',
    seconds: 3,
    title: '素材库片段',
    color: '#818cf8',
    x: .5,
    y: .5,
  },
} as Record<Template, TemplateDefinition>;

export const templateGroups = [
  { id: 'headline' as const, name: '观点与标题' },
  { id: 'data' as const, name: '数据与对比' },
  { id: 'process' as const, name: '步骤与流程' },
  { id: 'showcase' as const, name: '实体与演示' },
].map(group => ({
  ...group,
  templates: Object.entries(groupOrder).filter(([, g]) => g === group.id).map(([id]) => id as Template),
}));

export const isTemplate = (value: unknown): value is Template =>
  typeof value === 'string' && !isClip(value) && Object.hasOwn(templates, value);

export function renderParameters(template: Template, title: string, detail: string, values?: TemplateValues): TemplateValues {
  const { primary, defaults } = templates[template];
  if (!primary) return {};
  return { ...defaults, ...(detail && defaults && 'footer' in defaults ? { footer: detail } : {}), ...values, [primary]: title };
}

const assetIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function cardImageIds(card: { template: Template; image?: string; params?: TemplateValues }): string[] {
  const ids = new Set<string>();
  if (card.image) ids.add(card.image);
  const controls = templates[card.template]?.controls;
  if (controls && card.params) {
    for (const control of controls) {
      const value = card.params[control.key];
      if (control.type === 'image' && typeof value === 'string' && assetIdPattern.test(value)) ids.add(value);
      if (control.type === 'asset-list' && Array.isArray(value)) {
        for (const item of value) if (typeof item === 'string' && assetIdPattern.test(item)) ids.add(item);
      }
    }
  }
  return [...ids];
}

export function validTemplateValues(template: Template, values: unknown) {
  if (values === undefined) return true;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
  const controls = new Map(templates[template].controls?.map(control => [control.key, control]));
  return Object.entries(values).every(([key, value]) => {
    const control = controls.get(key);
    if (!control || key === templates[template].primary) return false;
    switch (control.type) {
      case 'toggle': return typeof value === 'boolean';
      case 'range': return typeof value === 'number' && Number.isFinite(value) && value >= control.min && value <= control.max;
      case 'select': return control.options.some(option => option.value === value);
      case 'color': return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
      case 'image': return typeof value === 'string' && (value === '' || assetIdPattern.test(value));
      case 'asset-list': return Array.isArray(value) && value.length <= (control.maxItems ?? 6) &&
        value.every(item => typeof item === 'string' && assetIdPattern.test(item));
      default: return typeof value === 'string' && value.length <= 1000;
    }
  });
}
