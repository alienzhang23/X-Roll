import type { TemplateValues } from './templates/types';

export type LibraryFormat = 'landscape' | 'portrait';
export type LibraryField = {
  type: 'string' | 'strings' | 'number' | 'boolean';
  label: string;
  default: string | string[] | number | boolean;
  count?: number;
  maxLength?: number;
  min?: number;
  max?: number;
};
export type LibraryRef = { id: string; version: string };
export type LibraryTemplate = LibraryRef & {
  name: string; category: string; tags: string[]; description: string; usage: string;
  source: { binding?: string; formats: LibraryFormat[]; durationInFrames: number; parameterSchema: Record<string, LibraryField> };
};
export type LibraryBackground = LibraryRef & {
  name: string; category: string; tags: string[]; description: string; usage: string;
  source: {
    type: 'solid' | 'dots' | 'grid' | 'motion';
    durationInFrames?: number;
    parameterSchema?: Record<string, LibraryField>;
  };
};
export type LibraryKit = LibraryRef & {
  name: string; tone: string; summary: string; bestFor: string[]; energy: 'light' | 'medium' | 'high';
  style: LibraryRef; styleName?: string;
  font?: LibraryRef; fontName?: string;
  background?: LibraryRef; backgroundName?: string;
  altStyles?: LibraryRef[]; altStyleNames?: string[];
  recommendedBackgrounds?: LibraryRef[]; recommendedBackgroundNames?: string[];
  templates: LibraryRef[]; allowBorrowing: boolean; adaptBorrowedStyle: boolean;
};
type LibraryAppearance = LibraryRef & { name: string; description: string };
export type LibraryStyle = LibraryAppearance & { source: { bindings: string[]; font: LibraryRef; background: LibraryRef } };
export type LibraryFont = LibraryAppearance & { source: { family: string } };
export type LibraryCatalog = {
  styles?: LibraryStyle[];
  fonts?: LibraryFont[];
  templates: LibraryTemplate[];
  backgrounds?: LibraryBackground[];
  kits?: LibraryKit[];
  categories?: string[];
  error?: string;
  cloudError?: string;
  cloudErrorCode?: string;
  cloudBoundDevice?: { name?: string; platform?: string | null; boundAt?: string | null };
  cloudManageUrl?: string;
};
export type LibraryClip = LibraryRef & {
  name: string; format: LibraryFormat; params: TemplateValues;
  assetKind?: 'template' | 'background';
  kit?: LibraryRef; style?: LibraryRef; font?: LibraryRef; background?: LibraryRef; backgroundParams?: TemplateValues;
  transparent?: boolean; useProjectTheme?: boolean;
};

export const libraryFormat = (width: number, height: number): LibraryFormat => height > width ? 'portrait' : 'landscape';

export function isLibraryRef(value: unknown): value is LibraryRef {
  if (!value || typeof value !== 'object') return false;
  const { id, version } = value as LibraryRef;
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id) &&
    typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) && version.length <= 40;
}

function isTemplateValuesRecord(value: unknown): value is TemplateValues {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, item]) =>
      /^[a-z][a-zA-Z0-9]{0,39}$/.test(key) && (typeof item === 'string' && item.length <= 1000 ||
        typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item) ||
        Array.isArray(item) && item.length <= 64 && item.every(sub => typeof sub === 'string' && sub.length <= 1000)));
}

export function isLibraryClip(value: unknown): value is LibraryClip {
  if (!isLibraryRef(value)) return false;
  const { name, format, params, assetKind, kit, style, font, background, backgroundParams, transparent, useProjectTheme } = value as LibraryClip;
  return typeof name === 'string' && name.length > 0 && name.length <= 160 &&
    (format === 'landscape' || format === 'portrait') &&
    (assetKind === undefined || assetKind === 'template' || assetKind === 'background') &&
    (kit === undefined || isLibraryRef(kit)) &&
    (style === undefined || isLibraryRef(style)) &&
    (font === undefined || isLibraryRef(font)) &&
    (background === undefined || isLibraryRef(background)) &&
    (backgroundParams === undefined || isTemplateValuesRecord(backgroundParams)) &&
    (transparent === undefined || typeof transparent === 'boolean') &&
    (useProjectTheme === undefined || typeof useProjectTheme === 'boolean') &&
    isTemplateValuesRecord(params);
}
