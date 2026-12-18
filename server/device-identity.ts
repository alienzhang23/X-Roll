import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type DeviceIdentity = {
  id: string;
  name: string;
  platform: string;
  fingerprint: string;
  appVersion: string;
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function readMachineId(): Promise<string | undefined> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('reg', [
        'query',
        'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
        '/v',
        'MachineGuid',
      ], { windowsHide: true, timeout: 3000 });
      const match = stdout.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
      const guid = match?.[1]?.trim();
      if (guid) return guid;
    } else if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 3000 });
      const match = stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      const uuid = match?.[1]?.trim();
      if (uuid) return uuid;
    } else {
      for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        const value = await readFile(path, 'utf8').catch(() => '');
        if (value.trim()) return value.trim();
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function readOrCreateFallbackId(): Promise<string> {
  const dir = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'X-Roll')
    : join(homedir(), '.x-roll');
  const file = join(dir, 'device-id');
  const existing = await readFile(file, 'utf8').catch(() => '');
  const trimmed = existing.trim();
  if (/^[A-Za-z0-9_-]{16,128}$/.test(trimmed)) return trimmed;

  const generated = randomUUID();
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `device-id-${randomUUID()}`);
  await writeFile(temp, generated + '\n', { encoding: 'utf8', flag: 'wx' });
  try {
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return generated;
}

async function computeDeviceIdentity(): Promise<DeviceIdentity> {
  const machineId = await readMachineId();
  const id = machineId
    ? sha256(`xroll-device-v1:${process.platform}:${machineId.trim().toLowerCase()}`)
    : sha256(`xroll-device-v1:fallback:${await readOrCreateFallbackId()}`);
  const name = (hostname() || 'Unknown-PC').trim().slice(0, 64) || 'Unknown-PC';
  const platform = `${process.platform}-${process.arch}`.slice(0, 40);
  return {
    id,
    name,
    platform,
    fingerprint: id.slice(0, 8),
    appVersion: '0.1.0',
  };
}

let cachedIdentity: Promise<DeviceIdentity> | undefined;

export function getDeviceIdentity(): Promise<DeviceIdentity> {
  return cachedIdentity ??= computeDeviceIdentity().catch(error => {
    cachedIdentity = undefined;
    throw error;
  });
}
