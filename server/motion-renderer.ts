import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isLibraryRef, type LibraryCatalog } from '../src/animation-library';
import type { motionCloud } from './xroll-motion-cloud';

export type MotionSource = {
  directory(refresh: boolean): Promise<LibraryCatalog>;
  render(payload: Record<string, unknown>, full: boolean, signal?: AbortSignal): Promise<string>;
};

// Pin the distribution key in the editor, never in the downloaded package.
const publicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAu5nVyEEHo5p8wxyaZ1wWcMEVQQXhpg2o7m+/B3i6CMs=
-----END PUBLIC KEY-----`;

async function loadRenderer(directory?: string) {
  if (!directory || !isAbsolute(directory)) throw new Error('缺少 Motion 渲染组件，请配置 XROLL_MOTION_RENDERER_DIR。');
  // Only the editor's trusted startup configuration can select executable modules.
  const load = (name: string) => import(/* @vite-ignore */ pathToFileURL(resolve(directory, name)).href);
  const [packages, renderer, kits] = await Promise.all([
    load('distribution/package.mjs'), load('library/render.mjs'), load('distribution/kit-runtime.mjs'),
  ]);
  return { unpack: packages.unpack, renderer, defaults: await kits.kitRuntime() };
}

export function motionSource(cloud: ReturnType<typeof motionCloud>, directory?: string): MotionSource {
  let runtime: ReturnType<typeof loadRenderer> | undefined;
  return {
    directory: cloud.directory,
    async render(payload, full, signal) {
      const ref = payload.template ?? payload.background;
      if (!isLibraryRef(ref)) throw new Error('缺少有效的 Motion 素材版本。');
      signal?.throwIfAborted();
      const { unpack, renderer, defaults } = await (runtime ??= loadRenderer(directory));
      signal?.throwIfAborted();
      const bytes = await cloud.download(ref);
      signal?.throwIfAborted();
      // unpack verifies Ed25519, manifest, dependency versions and parameter schema.
      const pack = unpack(bytes, publicKey);
      const assets = defaults.assets(pack.assets);
      const kits = defaults.kits([], assets);
      const recipe = renderer.recipe(assets, payload, kits);
      const output = await renderer.ensurePreview(recipe, false, full ? 1 : .5);
      signal?.throwIfAborted();
      return output;
    },
  };
}
