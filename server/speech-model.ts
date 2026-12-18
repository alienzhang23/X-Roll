import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SubtitleModel, SubtitleProgress } from '../src/subtitles';

const files = [
  { name: 'model.bin', size: 483546902, hash: '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671' },
  { name: 'config.json', size: 2370, hash: 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828' },
  { name: 'tokenizer.json', size: 2203239, hash: 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab' },
  { name: 'vocabulary.txt', size: 459861, hash: '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913' },
];
const sources = [
  { label: 'ModelScope 魔搭', base: 'https://modelscope.cn/models/Systran/faster-whisper-small/resolve/master/' },
  { label: 'HF-Mirror', base: 'https://hf-mirror.com/Systran/faster-whisper-small/resolve/main/' },
  { label: 'Hugging Face', base: 'https://huggingface.co/Systran/faster-whisper-small/resolve/main/' },
];
const bytes = files.reduce((sum, file) => sum + file.size, 0);
const modelName = 'faster-whisper-small';
type Env = Record<string, string | undefined>;
const dirs = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => []))
  .filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name);
const sizeOf = async (path: string) => (await stat(path).catch(() => undefined))?.size ?? 0;

export function defaultSpeechModel(root: string) {
  return { name: modelName, bytes, path: resolve(root, 'models', modelName), source: sources[0].label };
}

async function compatible(path: string) {
  if (!isAbsolute(path)) return false;
  try {
    const contents = await Promise.all(['model.bin', 'config.json', 'tokenizer.json'].map(name => stat(resolve(path, name))));
    if (!contents.every(file => file.isFile() && file.size > 0) || contents[1].size > 1024 * 1024) return false;
    if (!await sizeOf(resolve(path, 'vocabulary.txt')) && !await sizeOf(resolve(path, 'vocabulary.json'))) return false;
    const config = JSON.parse(await readFile(resolve(path, 'config.json'), 'utf8'));
    return Array.isArray(config.lang_ids) && Array.isArray(config.suppress_ids);
  } catch { return false; }
}

export async function findSpeechModels(root: string, env: Env, explicit?: string): Promise<SubtitleModel[]> {
  if (explicit) return await compatible(explicit) ? [{ name: basename(explicit), path: resolve(explicit) }] : [];
  const cached = defaultSpeechModel(root);
  const found: SubtitleModel[] = [];
  const picked = new Set<string>();
  const put = async (name: string, path: string) => {
    const full = resolve(path);
    const identifier = process.platform === 'win32' ? full.toLowerCase() : full;
    if (!picked.has(identifier) && await compatible(full)) {
      picked.add(identifier);
      found.push({ name, path: full });
    }
  };
  const modelDir = env.XROLL_ASR_MODEL_DIR ?? env.CUEROLL_ASR_MODEL_DIR;
  if (modelDir) await put(basename(modelDir), modelDir);
  await put(cached.name, cached.path);

  const homeCache = env.XDG_CACHE_HOME || resolve(homedir(), '.cache');
  const hfRoots = new Set([env.HF_HUB_CACHE, env.HUGGINGFACE_HUB_CACHE,
    resolve(env.HF_HOME || resolve(homeCache, 'huggingface'), 'hub')].filter((path): path is string => Boolean(path)));
  for (const folder of hfRoots) {
    const repos = (await dirs(folder)).filter(name => /^models--.+--.*whisper/i.test(name) && !/\.en$/i.test(name))
      .sort((a, b) => Number(!a.endsWith(modelName)) - Number(!b.endsWith(modelName)));
    for (const repo of repos) {
      const base = resolve(folder, repo);
      const ref = (await readFile(resolve(base, 'refs', 'main'), 'utf8').catch(() => '')).trim();
      const snapshots = resolve(base, 'snapshots');
      const ordered = new Set([...( /^[a-f0-9]{7,64}$/i.test(ref) ? [ref] : []), ...(await dirs(snapshots)).sort()]);
      for (const revision of ordered) {
        const previous = found.length;
        await put(repo.split('--').at(-1)!, resolve(snapshots, revision));
        if (found.length > previous) break;
      }
      await put(repo.split('--').at(-1)!, base);
    }
  }
  const modelScope = env.MODELSCOPE_CACHE || resolve(homeCache, 'modelscope');
  const hub = resolve(modelScope, 'hub');
  for (const folder of new Set([modelScope, resolve(modelScope, 'models'), hub, resolve(hub, 'models')])) {
    for (const owner of await dirs(folder)) {
      for (const name of (await dirs(resolve(folder, owner))).filter(name => /whisper/i.test(name) && !/\.en$/i.test(name))) {
        await put(name, resolve(folder, owner, name));
      }
    }
  }
  return found;
}

async function matches(path: string, file: typeof files[number], signal: AbortSignal) {
  if (await sizeOf(path) !== file.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex') === file.hash;
}

async function downloadFile(path: string, file: typeof files[number], base: string, signal: AbortSignal,
  report: (size: number) => void) {
  let start = await sizeOf(path);
  if (start >= file.size) { await rm(path, { force: true }); start = 0; }
  let received = start;
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  let timer: ReturnType<typeof setTimeout>;
  const keepAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('连接长时间没有收到模型数据。')), 25000);
  };
  keepAlive();
  try {
    const response = await fetch(base + file.name, { signal: combined,
      headers: { 'Accept-Encoding': 'identity', ...(start ? { Range: `bytes=${start}-` } : {}) } });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
    const resume = response.status === 206 && range && Number(range[1]) === start &&
      Number(range[2]) === file.size - 1 && Number(range[3]) === file.size;
    if (!resume && response.status !== 200) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('镜像返回了无效的断点范围。');
    }
    if (!resume) received = 0;
    const meter = new Transform({ transform(chunk: Buffer, _, callback) {
      keepAlive();
      received += chunk.length;
      if (received > file.size) callback(new Error('模型文件大小超出预期。'));
      else { report(received); callback(null, chunk); }
    } });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), meter,
      createWriteStream(path, { flags: resume ? 'a' : 'w' }), { signal: combined });
    if (!await matches(path, file, signal)) {
      await rm(path, { force: true });
      throw new Error('文件 SHA-256 校验失败。');
    }
  } finally { clearTimeout(timer!); }
}

export async function prepareSpeechModel(root: string, signal: AbortSignal, report: (event: SubtitleProgress) => void) {
  const target = defaultSpeechModel(root);
  const path = target.path + '.partial';
  await mkdir(path, { recursive: true });
  let completed = 0;
  for (const file of files) {
    signal.throwIfAborted();
    const destination = resolve(path, file.name);
    if (!await matches(destination, file, signal)) {
      let currentError = '';
      let valid = false;
      for (const source of sources) {
        signal.throwIfAborted();
        let last = -1;
        const update = (received: number) => {
          const percent = Math.min(99, Math.floor((completed + received) * 100 / bytes));
          if (percent !== last) {
            last = percent;
            report({ stage: 'download', source: source.label, progress: percent / 100 });
          }
        };
        update(await sizeOf(destination));
        try { await downloadFile(destination, file, source.base, signal, update); valid = true; break; }
        catch (error) {
          signal.throwIfAborted();
          currentError = error instanceof Error ? error.message : '连接失败';
        }
      }
      if (!valid) throw new Error(`无法下载 ${file.name}。${currentError} 可再次点击识别继续下载。`);
    }
    completed += file.size;
  }
  signal.throwIfAborted();
  if (!await compatible(target.path)) {
    try { await rename(path, target.path); }
    catch (error) { if (!await compatible(target.path)) throw error; }
  }
  report({ stage: 'download', progress: 1 });
  return { name: target.name, path: target.path };
}

