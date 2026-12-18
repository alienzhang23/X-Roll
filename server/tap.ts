import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEarshotSoundPreset, type XRollSoundPreset, type SoundPreset } from '../src/sound-presets';

const sampleRate = 48000;

function monoWave(duration: number, sample: (time: number) => number) {
  const rate = sampleRate, count = Math.round(duration * rate);
  const file = Buffer.alloc(44 + count * 2);
  file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24); file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34);
  file.write('data', 36); file.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) file.writeInt16LE(Math.round(sample(i / rate) * 18000), 44 + i * 2);
  return file;
}

export function tapWave() {
  return monoWave(.12, t => {
    const shape = Math.min(1, t / .003) * Math.exp(-t * 44) * Math.min(1, (.12 - t) / .018);
    return shape * (Math.sin(2 * Math.PI * (860 * t - 1200 * t * t)) * .7 +
      Math.sin(2 * Math.PI * 1310 * t) * .19);
  });
}

type Tone = {
  at?: number; duration: number; from: number; to?: number; level: number; decay: number; attack?: number;
};

// Original X-Roll synthesis recipes, preset library version 1.
const tones: Record<Exclude<XRollSoundPreset, 'tap'>, Tone[]> = {
  pop: [{ duration: .115, from: 520, to: 210, level: .86, decay: 24 },
    { duration: .05, from: 1080, to: 640, level: .21, decay: 55 }],
  click: [{ duration: .04, from: 1950, to: 1150, level: .72, decay: 105 },
    { duration: .034, from: 325, level: .36, decay: 95 }],
  slide: [{ duration: .175, from: 280, to: 960, level: .56, decay: 12, attack: .055 },
    { duration: .158, from: 460, to: 1470, level: .24, decay: 15, attack: .044 }],
  switch: [{ duration: .073, from: 690, to: 510, level: .54, decay: 43 },
    { at: .043, duration: .092, from: 1055, to: 860, level: .57, decay: 29 }],
  accent: [{ duration: .18, from: 205, to: 94, level: .77, decay: 20 },
    { duration: .093, from: 425, to: 210, level: .28, decay: 35 }],
  chime: [{ duration: .24, from: 1396, level: .61, decay: 15 },
    { duration: .17, from: 2093, level: .2, decay: 26 }],
  double: [{ duration: .126, from: 523, level: .61, decay: 22 },
    { at: .078, duration: .168, from: 784, level: .62, decay: 19 }],
  resolve: [{ duration: .15, from: 740, level: .45, decay: 25 },
    { at: .075, duration: .18, from: 494, level: .66, decay: 16 }],
};

export function presetWave(id: XRollSoundPreset) {
  if (id === 'tap') return tapWave();
  const recipe = tones[id];
  return monoWave(Math.max(...recipe.map(tone => (tone.at ?? 0) + tone.duration)), time => {
    const value = recipe.reduce((mix, tone) => {
      const t = time - (tone.at ?? 0);
      if (t < 0 || t >= tone.duration) return mix;
      const sweep = ((tone.to ?? tone.from) - tone.from) / tone.duration;
      const envelope = Math.min(1, t / (tone.attack ?? .003), (tone.duration - t) / .018) * Math.exp(-t * tone.decay);
      return mix + tone.level * envelope * Math.sin(2 * Math.PI * (tone.from * t + .5 * sweep * t * t));
    }, 0);
    return Math.max(-1, Math.min(1, value));
  });
}

export function presetPath(root: string, id: SoundPreset) {
  if (isEarshotSoundPreset(id)) return fileURLToPath(new URL(`./sound-assets/${id}.wav`, import.meta.url));
  return resolve(root, 'sounds-v1', `${id}.wav`);
}

export async function preparePreset(root: string, id: SoundPreset) {
  const path = presetPath(root, id);
  if (isEarshotSoundPreset(id)) return path;
  if (await stat(path).catch(() => undefined)) return path;
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, presetWave(id));
    try { await rename(temporary, path); }
    catch (error) { if (!await stat(path).catch(() => undefined)) throw error; }
  } finally { await rm(temporary, { force: true }); }
  return path;
}

