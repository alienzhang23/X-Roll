import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isLibraryRef, type LibraryRef, type LibraryKit, type LibraryTemplate } from '../src/animation-library';
import { getDeviceIdentity, type DeviceIdentity } from './device-identity';

const origin = 'https://xroll.xyz';
const maxBytes = 4 * 1024 * 1024;
const tokenPattern = /^xrm_[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const cacheMs = 24 * 60 * 60 * 1000;

export type BoundDeviceInfo = { name?: string; platform?: string | null; boundAt?: string | null };

export class MotionCloudError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly boundDevice?: BoundDeviceInfo;
  readonly manageUrl?: string;

  constructor(
    message: string,
    options?: { status?: number; code?: string; boundDevice?: BoundDeviceInfo; manageUrl?: string },
  ) {
    super(message);
    this.name = 'MotionCloudError';
    this.status = options?.status;
    this.code = options?.code;
    this.boundDevice = options?.boundDevice;
    this.manageUrl = options?.manageUrl;
  }
}

export function isMotionCloudError(error: unknown): error is MotionCloudError {
  return error instanceof MotionCloudError;
}
type Release = LibraryRef & {
  name: string; description: string; tags: string[]; category?: string;
  formats: LibraryTemplate['source']['formats'];
  durationInFrames: number;
  parameterSchema: LibraryTemplate['source']['parameterSchema'];
  sha256: string; size: number; signature: string;
};
type Snapshot = { releases: Release[]; kits: LibraryKit[]; categories: string[]; expires: number; etag?: string };
type Credentials = { read(): Promise<string | undefined>; save(key: string): Promise<void>; clear(): Promise<void> };

function protect(action: 'Protect' | 'Unprotect', input: Buffer): Promise<Buffer> {
  const script = `Add-Type -AssemblyName System.Security
try {
  $value = [Convert]::FromBase64String([Console]::ReadLine())
  $result = [Security.Cryptography.ProtectedData]::${action}($value, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::WriteLine([Convert]::ToBase64String($result))
} catch { exit 1 }`;
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', value => { output += value; });
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !output.trim()) reject(new Error('无法访问 Windows 凭据保护。'));
      else resolve(Buffer.from(output.trim(), 'base64'));
    });
    child.stdin.end(input.toString('base64') + '\n');
  });
}

function windowsCredentials(): Credentials {
  const dir = join(homedir(), 'AppData', 'Local', 'X-Roll', 'Credentials');
  const file = join(dir, 'xroll-motion.dpapi');
  const check = () => {
    if (process.platform !== 'win32') throw new Error('当前系统请通过 XROLL_MOTION_KEY 环境变量连接。');
  };
  const clear = async () => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return {
    async read() {
      if (process.platform !== 'win32') return undefined;
      const bytes = await readFile(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      return bytes === undefined ? undefined : (await protect('Unprotect', bytes)).toString('utf8');
    },
    async save(key) {
      check();
      const bytes = await protect('Protect', Buffer.from(key));
      await mkdir(dir, { recursive: true });
      const temp = join(dir, 'credential-' + randomUUID());
      await writeFile(temp, bytes, { flag: 'wx' });
      try { await rename(temp, file); }
      finally { await unlink(temp).catch(() => {}); }
    },
    async clear() { check(); await clear(); },
  };
}

function isRelease(raw: unknown): raw is Release {
  if (!isLibraryRef(raw)) return false;
  const r = raw as Release;
  return typeof r.name === 'string' && typeof r.description === 'string' &&
    Array.isArray(r.tags) && r.tags.every(tag => typeof tag === 'string') &&
    Array.isArray(r.formats) && r.formats.length > 0 &&
    r.formats.every(format => format === 'portrait' || format === 'landscape') &&
    Number.isSafeInteger(r.durationInFrames) && r.durationInFrames > 0 &&
    r.parameterSchema != null && typeof r.parameterSchema === 'object' && !Array.isArray(r.parameterSchema) &&
    Number.isSafeInteger(r.size) && r.size > 0 && r.size <= maxBytes && digestPattern.test(r.sha256) &&
    typeof r.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(r.signature);
}

export function motionCloud(
  envKey?: string,
  storage = windowsCredentials(),
  fetcher = fetch,
  deviceProvider: () => Promise<DeviceIdentity> = getDeviceIdentity,
) {
  let current: Promise<string | undefined> | undefined;
  let snapshot: Snapshot | undefined;
  let syncing: Promise<Snapshot> | undefined;
  const read = () => current ??= envKey ? Promise.resolve(envKey) : storage.read().catch(error => {
    current = undefined;
    throw error;
  });
  let mutations: Promise<unknown> = Promise.resolve();

  async function request(path: string, key: string, method?: string, etag?: string) {
    const device = await deviceProvider().catch(() => {
      throw new MotionCloudError('无法生成本机设备标识，请检查系统权限后重试。', { status: 500, code: 'DEVICE_IDENTITY_ERROR' });
    });
    const response = await fetcher(origin + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + key,
        'X-XRM-Device-Id': device.id,
        'X-XRM-Device-Name': encodeURIComponent(device.name),
        'X-XRM-Device-Platform': device.platform,
        'X-XRM-App-Version': device.appVersion,
        ...(etag ? { 'If-None-Match': etag } : {}),
      },
    }).catch(() => { throw new Error('无法连接 xroll.xyz，请检查网络后刷新。'); });
    if (response.status === 304) return response;
    if (!response.ok) {
      const body = await response.json().catch(() => null) as {
        error?: string;
        code?: string;
        boundDevice?: BoundDeviceInfo;
        manageUrl?: string;
      } | null;
      const code = typeof body?.code === 'string' ? body.code : undefined;
      if (code === 'KEY_BOUND_TO_OTHER_DEVICE' || code === 'ACCOUNT_DEVICE_LIMIT' ||
          code === 'DEVICE_ALREADY_BOUND_OTHER_KEY' || code === 'DEVICE_ID_REQUIRED') {
        throw new MotionCloudError(body?.error || '设备绑定校验未通过，请前往官网管理设备。', {
          status: response.status,
          code,
          boundDevice: body?.boundDevice,
          manageUrl: body?.manageUrl || origin + '/#connect',
        });
      }
      if (response.status === 401) {
        throw new MotionCloudError(body?.error || 'X-Roll Motion Key 无效或已撤销，请重新连接。', { status: 401, code });
      }
      if (response.status === 403) {
        throw new MotionCloudError(body?.error || '当前账号无此模板版本的下载权限。', { status: 403, code });
      }
      throw new MotionCloudError(body?.error || 'X-Roll Motion 暂时不可用。', { status: response.status, code });
    }
    return response;
  }

  async function load(key: string, previous?: Snapshot): Promise<Snapshot> {
    const response = await request('/v1/me/catalog', key, 'GET', previous?.etag);
    const expires = Date.now() + cacheMs;
    if (response.status === 304 && previous) return { ...previous, expires };
    const body = await response.json() as { packages?: unknown; kits?: LibraryKit[]; categories?: string[] };
    if (!Array.isArray(body.packages) || !body.packages.every(isRelease)) throw new Error('线上模板目录格式无效。');
    const kits = body.kits ?? [];
    const categories = body.categories ?? [];
    if (!Array.isArray(kits) || !kits.every(k => isLibraryRef(k) && isLibraryRef(k.style) &&
      typeof k.name === 'string' && Array.isArray(k.templates) && k.templates.every(isLibraryRef)) ||
      !Array.isArray(categories) || !categories.every(c => typeof c === 'string')) throw new Error('线上套装目录格式无效。');
    return { releases: body.packages, kits, categories, expires, etag: response.headers.get('ETag') ?? undefined };
  }

  async function catalog(force = false) {
    const connection = read();
    const key = await connection;
    if (!key) return { releases: [], kits: [], categories: [] };
    if (!force && snapshot && snapshot.expires > Date.now()) return snapshot;
    if (syncing) return syncing;
    const refresh = load(key, snapshot).then(result => {
      if (connection === current) snapshot = result;
      return result;
    });
    syncing = refresh;
    try { return await refresh; }
    finally { if (syncing === refresh) syncing = undefined; }
  }

  function change(key: unknown) {
    const task = mutations.then(async () => {
      if (envKey) throw new Error('当前使用环境变量连接，请在启动配置中更改。');
      if (key === null) {
        await storage.clear();
        current = Promise.resolve(undefined);
        snapshot = undefined;
        syncing = undefined;
        return;
      }
      if (typeof key !== 'string' || !tokenPattern.test(key.trim())) throw new Error('请输入有效的 X-Roll Motion API Key。');
      const clean = key.trim();
      const result = await load(clean);
      await storage.save(clean);
      current = Promise.resolve(clean);
      snapshot = result;
      syncing = undefined;
    });
    mutations = task.catch(() => {});
    return task;
  }

  async function download(ref: LibraryRef) {
    const key = await read();
    if (!key) throw new Error('请先连接 X-Roll Motion。');
    const entry = (await catalog()).releases.find(item => item.id === ref.id && item.version === ref.version);
    if (!entry) throw new Error('已授权目录没有此模板版本，请刷新目录或检查权益。');
    const result = await request('/v1/packages/' + ref.id + '/versions/' + ref.version + '/download', key, 'POST');
    const link = await result.json() as { url: string; size: number; sha256: string; signature: string };
    const url = new URL(link.url);
    if (url.origin !== origin || url.username || url.password || !/^\/files\/[a-f0-9]{64}$/.test(url.pathname) ||
        link.size !== entry.size || link.sha256 !== entry.sha256 || link.signature !== entry.signature) {
      throw new Error('下载信息与已授权目录不一致。');
    }
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok || !response.body) throw new Error('模板下载失败，请重试。');
    let size = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > entry.size) throw new Error('模板包大小超出声明。');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (size !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
      throw new Error('模板包完整性校验失败。');
    }
    const signed = JSON.parse(bytes.toString('utf8'));
    const { manifest } = JSON.parse(signed.payload);
    if (signed.signature !== entry.signature || manifest.id !== ref.id || manifest.version !== ref.version) {
      throw new Error('下载的模板版本与签名不一致。');
    }
    // 最终 Ed25519 验签由固定了可信公钥的素材库运行时执行。
    return bytes;
  }

  return {
    status: async () => {
      const device = await deviceProvider().catch(() => undefined);
      return {
        connected: !!await read(),
        managedByEnvironment: !!envKey,
        persistent: process.platform === 'win32',
        ...(device ? { device: { name: device.name, platform: device.platform, fingerprint: device.fingerprint } } : {}),
      };
    },
    change, download,
    directory: async (force = false) => {
      const { releases, kits, categories } = await catalog(force);
      const templates: LibraryTemplate[] = releases.map(release => ({
        id: release.id, version: release.version, name: release.name, category: release.category || 'X-Roll Motion', tags: release.tags,
        description: release.description, usage: '',
        source: { formats: release.formats, durationInFrames: release.durationInFrames, parameterSchema: release.parameterSchema },
      }));
      return { templates, kits, categories };
    },
  };
}
