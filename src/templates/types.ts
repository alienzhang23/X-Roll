export type TemplateValue = string | number | boolean | string[];
export type TemplateValues = Record<string, TemplateValue>;

type Field = { key: string; label: string; help?: string };
export type TemplateControl = Field & (
  { type: 'text' | 'color' | 'toggle' | 'image' } |
  { type: 'asset-list'; maxItems?: number } |
  { type: 'textarea'; rows?: number } |
  { type: 'range'; min: number; max: number; step: number; unit?: string } |
  { type: 'select'; options: readonly { label: string; value: string }[] }
);

export type OverlayDefinition = {
  id: string; variant: string; name: string; description: string; defaultDuration: number;
  defaults: TemplateValues; controls: readonly TemplateControl[]; selfPosition?: boolean; tags?: readonly string[];
};

