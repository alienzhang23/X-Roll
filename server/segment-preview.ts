import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { newProject, type Media } from '../src/model';
import { validateSegments, type Segment } from '../src/source';
import { assembleSource } from './export';

// Only the cut source is cached. Captions, overlay clips, effects and master gain stay live.
export async function prepareSegmentPreview(directory: string, input: string, media: Media,
  segments: Segment[], signal: AbortSignal) {
  const frames = validateSegments(segments, media);
  if (media.alpha) throw Error('透明原片使用原片预览。');
  const cuts = segments.map(({ from, to, start, end, speed, muted, volume }) =>
    [from, to, start, end, speed, muted, volume]);
  const key = createHash('sha256').update(JSON.stringify([1, media.id, media.rate, cuts])).digest('hex');
  const file = resolve(directory, key + '.mp4');
  if ((await stat(file).catch(() => undefined))?.size) return key;
  await mkdir(directory, { recursive: true });
  const work = await mkdtemp(resolve(directory, 'render-'));
  try {
    const project = { ...newProject({ ...media, frames }), segments };
    const result = await assembleSource({ project, input, work, signal }, { preview: true });
    signal.throwIfAborted();
    await rename(result, file);
    // Keep the previous edit available for undo. A playing file may be locked on Windows.
    const others = (await readdir(directory)).filter(name => /^[a-f0-9]{64}\.mp4$/.test(name) && name !== key + '.mp4');
    const entries = await Promise.all(others.map(async name => {
      const path = resolve(directory, name);
      return { path, time: (await stat(path).catch(() => undefined))?.mtimeMs ?? 0 };
    }));
    for (const old of entries.sort((a, b) => b.time - a.time).slice(1)) {
      await rm(old.path, { force: true }).catch(() => undefined);
    }
    return key;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
