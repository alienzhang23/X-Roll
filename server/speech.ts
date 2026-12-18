import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { ffmpeg } from './process';
import { defaultSpeechModel, findSpeechModels, prepareSpeechModel } from './speech-model';
import { seconds, type Media } from '../src/model';
import { formatSrt, speechCues, type SpeechSegment, type SubtitleProgress, type SubtitleResult } from '../src/subtitles';

type Env = Record<string, string | undefined>;
type Python = { command: string; prefix: string[] };
type Runtime = Python & { ready: boolean; cuda: boolean };
type Options = { modelPath?: string; download: boolean; install: boolean };

const probe = `import json, sys
ready, cuda = False, False
try:
    import faster_whisper
    import ctranslate2
    ready = True
    try:
        cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        pass
except Exception:
    pass
print(json.dumps(dict(supported=sys.version_info >= (3, 9), ready=ready, cuda=cuda, executable=sys.executable)))`;

function processLines(command: string, args: string[], signal: AbortSignal, onLine?: (line: string) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONIOENCODING: 'utf-8' } });
    let stderr = '';
    let outputError: unknown;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (outputError) return;
      try { onLine?.(line); }
      catch (error) { outputError = error; child.kill(); }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
    let launchError: Error | undefined;
    child.on('error', error => { launchError = error; });
    child.on('close', code => {
      lines.close();
      if (signal.aborted) reject(signal.reason);
      else if (outputError || launchError) reject(outputError ?? launchError);
      else if (code === 0) resolve();
      else reject(new Error(stderr.trim().split(/\r?\n/).slice(-4).join('\n') || `进程退出（${code}）。`));
    });
  });
}

const python = (runtime: Python, args: string[], signal: AbortSignal, onLine?: (line: string) => void) =>
  processLines(runtime.command, [...runtime.prefix, ...args], signal, onLine);

function managedPython(root: string): Python {
  const script = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  return { command: resolve(root, 'runtime', ...script), prefix: [] };
}

async function detectRuntime(root: string, env: Env, signal: AbortSignal) {
  const options: Python[] = [managedPython(root)];
  const asrPython = env.XROLL_ASR_PYTHON ?? env.CUEROLL_ASR_PYTHON;
  if (asrPython) options.unshift({ command: asrPython, prefix: [] });
  if (process.platform === 'win32') options.push({ command: 'py', prefix: ['-3'] });
  options.push({ command: 'python3', prefix: [] }, { command: 'python', prefix: [] });
  let fallback: Runtime | undefined;
  for (const option of options) {
    signal.throwIfAborted();
    let status: { supported: boolean; ready: boolean; cuda: boolean; executable: string } | undefined;
    try {
      await python(option, ['-c', probe], AbortSignal.any([signal, AbortSignal.timeout(12000)]), line => {
        try { status = JSON.parse(line); } catch { /* Ignore interpreter startup output. */ }
      });
    } catch { continue; }
    if (!status?.supported || !status.executable) continue;
    const detected = { command: status.executable, prefix: [] };
    if (status.ready) return { ...detected, ready: true, cuda: Boolean(status.cuda) };
    fallback ??= { ...detected, ready: false, cuda: false };
  }
  return fallback;
}

export function localSpeech(storage: string, env: Env) {
  const root = resolve(storage, 'asr');
  let active = false;
  async function inspect(modelPath: string | undefined, signal: AbortSignal) {
    const [runtime, models] = await Promise.all([detectRuntime(root, env, signal), findSpeechModels(root, env, modelPath)]);
    return { runtime, models };
  }
  return {
    get active() { return active; },
    async status(modelPath: string | undefined, signal: AbortSignal) {
      const { runtime, models } = await inspect(modelPath, signal);
      return { python: Boolean(runtime), runtime: Boolean(runtime?.ready), models,
        invalidPath: Boolean(modelPath && !models.length), download: defaultSpeechModel(root) };
    },
    async recognize(media: Media, input: string, options: Options, signal: AbortSignal,
      report: (progress: SubtitleProgress) => void): Promise<SubtitleResult> {
      if (active) throw new Error('另一个字幕识别任务正在运行。');
      if (!media.audio) throw new Error('当前视频没有音轨。');
      active = true;
      let scratch: string | undefined;
      try {
        report({ stage: 'check' });
        const state = await inspect(options.modelPath, signal);
        let runtime = state.runtime;
        let model = state.models[0];
        if (!runtime) throw new Error('未找到 Python 3.9 或更新版本。安装 Python 后再试，或通过 XROLL_ASR_PYTHON 指定解释器。');
        if (options.modelPath && !model) throw new Error('指定目录中没有完整的 Faster Whisper 模型。');
        if (!runtime.ready && !options.install) throw new Error('需要确认安装 Faster Whisper 运行环境。');
        if (!model && !options.download) throw new Error('需要确认下载 Faster Whisper 模型。');
        signal.throwIfAborted();
        if (!runtime.ready) {
          report({ stage: 'install' });
          await mkdir(root, { recursive: true });
          const target = resolve(root, 'runtime');
          try {
            await python(runtime, ['-m', 'venv', target], signal);
            await python(managedPython(root), ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input',
              '--timeout', '20', '--retries', '1', 'faster-whisper==1.2.1'], signal);
          } catch (error) {
            signal.throwIfAborted();
            throw new Error(`Faster Whisper 运行环境安装失败。\n${error instanceof Error ? error.message : ''}`);
          }
          runtime = await detectRuntime(root, env, signal);
          if (!runtime?.ready) throw new Error('安装完成后仍无法加载 Faster Whisper。');
        }
        if (!model) model = await prepareSpeechModel(root, signal, report);
        report({ stage: 'audio' });
        await mkdir(root, { recursive: true });
        scratch = await mkdtemp(resolve(root, 'recognize-'));
        const audio = resolve(scratch, 'speech.wav');
        const duration = seconds(media.frames, media.rate);
        await processLines(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
          '-i', input, '-map', '0:a:0', '-vn', '-ac', '1', '-af', 'aresample=16000:async=1:first_pts=0',
          '-t', String(duration), '-c:a', 'pcm_s16le', audio], signal);
        const devices = runtime.cuda ? ['cuda', 'cpu'] as const : ['cpu'] as const;
        for (const device of devices) {
          let segments: SpeechSegment[] | undefined;
          let language: string | undefined;
          report({ stage: 'recognize', device, progress: 0 });
          try {
            await python(runtime, [resolve('scripts', 'transcribe.py'), audio, model.path, device, String(duration)], signal, line => {
              const message = JSON.parse(line) as { progress?: number; result?: SpeechSegment[]; language?: string };
              if (typeof message.progress === 'number') report({ stage: 'recognize', device, progress: message.progress });
              if (message.result) { segments = message.result; language = message.language; }
            });
          } catch (error) {
            signal.throwIfAborted();
            if (device === 'cuda') continue;
            throw new Error(`Faster Whisper 识别失败。\n${error instanceof Error ? error.message : ''}`);
          }
          if (!segments) throw new Error('Faster Whisper 未返回识别结果。');
          const cues = speechCues(segments, media);
          if (!cues.length) throw new Error('这段音频没有识别到可用的字幕。');
          if (cues.length > 10000) throw new Error('识别到的字幕超过项目的 10,000 条上限。');
          return { cues, srt: formatSrt(cues, media.rate), device, language };
        }
        throw new Error('本机没有可用的识别设备。');
      } finally {
        if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
        active = false;
      }
    },
  };
}

