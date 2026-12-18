export const exportFormats = {
  mp4: { label: '成片 MP4', mime: 'video/mp4' },
  mov: { label: '透明 MOV', mime: 'video/quicktime' },
  webm: { label: '透明 WebM', mime: 'video/webm' },
  wav: { label: '独立音效 WAV', mime: 'audio/wav' },
} as const;

export type ExportFormat = keyof typeof exportFormats;
export type Mp4Encoder = 'software' | 'auto';

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && Object.hasOwn(exportFormats, value);
}
