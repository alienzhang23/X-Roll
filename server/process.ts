import { spawn } from 'node:child_process';

export const ffmpeg = process.env.XROLL_FFMPEG || process.env.CUEROLL_FFMPEG || 'ffmpeg';
export const ffprobe = process.env.XROLL_FFPROBE || process.env.CUEROLL_FFPROBE || 'ffprobe';

export function run(command: string, args: string[], onOutput?: (chunk: Buffer) => void) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', data => {
      chunks.push(data);
      onOutput?.(data);
    });
    child.stderr.on('data', data => { errors = (errors + data).slice(-8000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) :
      reject(new Error(`${command} (${code}): ${errors.trim()}`)));
  });
}

export function rateString(rate: { num: number; den: number }) { return `${rate.num}/${rate.den}`; }

