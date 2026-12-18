import { resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { soundEvents } from '../src/model';
import { isSoundPreset } from '../src/sound-presets';
import { renderExport } from './export';
import { preparePreset, presetPath } from './tap';

type Message = Omit<Parameters<typeof renderExport>[0], 'asset' | 'signal'> & { root: string };
const controller = new AbortController();
process.on('disconnect', () => controller.abort());
process.on('message', async (message: Message | 'cancel') => {
  if (message === 'cancel') { controller.abort(); return; }
  const { job, root, work } = message;
  const assets = new Set(message.project.cards.flatMap(card => card.image ? [card.image] : []));
  const asset = (id: string) => isSoundPreset(id) ? presetPath(root, id) :
    resolve(root, 'assets', id, assets.has(id) ? 'image.png' : 'original');
  const progress = setInterval(() => { if (process.connected) process.send?.(job); }, 200);
  try {
    if (message.format === 'wav' || message.format === 'mp4' || !message.format) {
      const presets = new Set(soundEvents(message.project.cards).map(sound => sound.id).filter(isSoundPreset));
      await Promise.all([...presets].map(id => preparePreset(root, id)));
    }
    await renderExport({ ...message, asset, signal: controller.signal });
  } catch (error) {
    job.stage = controller.signal.aborted ? 'cancelled' : 'error';
    if (!controller.signal.aborted) job.error = error instanceof Error ? error.message : String(error);
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  } finally {
    clearInterval(progress);
    if (process.connected) process.send?.(job, () => process.disconnect?.());
  }
});

