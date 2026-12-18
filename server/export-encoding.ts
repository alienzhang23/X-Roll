import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ffmpeg } from './process';

export async function encode(args: string[], signal: AbortSignal, options: {
  frames?: AsyncIterable<Uint8Array>; onTime?: (seconds: number) => void; onInputEnd?: () => void;
} = {}) {
  signal.throwIfAborted();
  const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', ...args],
    { windowsHide: true, stdio: [options.frames ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const stop = () => child.kill();
  signal.addEventListener('abort', stop, { once: true });
  let diagnostic = '', progress = '';
  child.stderr?.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-8000); });
  child.stdout?.on('data', chunk => {
    const lines = (progress + chunk).split('\n');
    progress = lines.pop() ?? '';
    for (const line of lines) {
      const match = /^out_time_us=(\d+)/.exec(line);
      if (match) options.onTime?.(Number(match[1]) / 1e6);
    }
  });
  const completed = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() :
      reject(new Error(`FFmpeg (${code}): ${diagnostic.trim()}`)));
  });
  const input = options.frames && child.stdin
    ? pipeline(Readable.from(options.frames), child.stdin, { signal }).then(options.onInputEnd) : Promise.resolve();
  try {
    await Promise.all([completed, input]);
    signal.throwIfAborted();
  } catch (error) {
    await new Promise<void>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) { resolve(); return; }
      child.once('close', () => resolve());
      // A pipe error during an encoder failure still allows FFmpeg to report its diagnostic.
      if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes((error as NodeJS.ErrnoException).code ?? '')) child.kill();
    });
    await Promise.allSettled([completed, input]);
    signal.throwIfAborted();
    if (diagnostic.trim()) throw new Error(diagnostic.trim(), { cause: error });
    throw error;
  } finally { signal.removeEventListener('abort', stop); }
}
