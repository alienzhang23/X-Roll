import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {homedir, hostname} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const sha256 = value => createHash('sha256').update(value).digest('hex');

// A transient registry failure must never send a different ID for an already bound Windows PC.
export async function readWindowsMachineId(execute = run) {
  const reg = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  const args = ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const {stdout} = await execute(reg, args, {windowsHide: true, timeout: 3000});
      const guid = stdout.match(/MachineGuid\s+REG_SZ\s+([^\s]+)/i)?.[1];
      if (guid && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(guid)) return guid;
    } catch {
      // Retry the same source once. A subsequent request can try again.
    }
  }
  throw new Error('无法读取 Windows 设备标识，已暂停连接。请检查系统权限后重试，无需解绑。');
}

async function readMachineId() {
  if (process.platform === 'win32') return readWindowsMachineId();
  if (process.platform === 'darwin') {
    const result = await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {timeout: 3000}).catch(() => null);
    return result?.stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1]?.trim();
  }
  for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    const value = await readFile(path, 'utf8').catch(() => '');
    if (value.trim()) return value.trim();
  }
}

async function readOrCreateFallbackId() {
  const dir = join(homedir(), '.x-roll');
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

export async function computeDeviceIdentity() {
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
