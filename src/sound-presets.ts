const xrollPresets = {
  tap: { name: '轻提示', gain: .24 },
  pop: { name: '轻弹出', gain: .34 },
  click: { name: '短点击', gain: .36 },
  slide: { name: '柔滑入', gain: .32 },
  switch: { name: '轻切换', gain: .32 },
  accent: { name: '低音强调', gain: .42 },
  chime: { name: '清脆提示', gain: .27 },
  double: { name: '柔和双音', gain: .29 },
  resolve: { name: '收束音', gain: .34 },
} as const;

const earshotPresets = {
  'pop-cluster': { name: '连环弹出', gain: .30 },
  whoosh: { name: '大转场嗖声', gain: .38 },
  'whoosh-soft': { name: '轻转场嗖声', gain: .28 },
  type: { name: '打字连敲', gain: .27 },
  shutter: { name: '相机快门', gain: .30 },
  ding: { name: '达成铃', gain: .28 },
  impact: { name: '重击', gain: .40 },
  glitch: { name: '电子故障', gain: .26 },
  sparkle: { name: '魔法闪光', gain: .26 },
  rise: { name: '数字上升', gain: .31 },
} as const;

export const soundPresets = { ...xrollPresets, ...earshotPresets };
export type XRollSoundPreset = keyof typeof xrollPresets;
export type SoundPreset = keyof typeof soundPresets;

export function isSoundPreset(value: unknown): value is SoundPreset {
  return typeof value === 'string' && Object.hasOwn(soundPresets, value);
}

export function isEarshotSoundPreset(id: SoundPreset): id is keyof typeof earshotPresets {
  return Object.hasOwn(earshotPresets, id);
}
