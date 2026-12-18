import {execFile} from 'node:child_process';
import {createHash, randomUUID, verify} from 'node:crypto';
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {homedir, hostname} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const origin = 'https://xroll.xyz';
const publicKey = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAu5nVyEEHo5p8wxyaZ1wWcMEVQQXhpg2o7m+/B3i6CMs=\n-----END PUBLIC KEY-----';
const maxBytes = 4 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function getCliDeviceHeaders() {
  let machineId;
  try {
    if (process.platform === 'win32') {
      const {stdout} = await execFileAsync('reg', [
        'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid',
      ], {windowsHide: true, timeout: 3000});
      machineId = stdout.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i)?.[1]?.trim();
    } else if (process.platform === 'darwin') {
      const {stdout} = await execFileAsync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {timeout: 3000});
      machineId = stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1]?.trim();
    } else {
      for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        const value = await readFile(path, 'utf8').catch(() => '');
        if (value.trim()) { machineId = value.trim(); break; }
      }
    }
  } catch {}
  let id;
  if (machineId) {
    id = sha256(`xroll-device-v1:${process.platform}:${machineId.toLowerCase()}`);
  } else {
    const dir = process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'X-Roll')
      : join(homedir(), '.x-roll');
    const file = join(dir, 'device-id');
    let fallback = (await readFile(file, 'utf8').catch(() => '')).trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(fallback)) {
      fallback = randomUUID();
      await mkdir(dir, {recursive: true});
      const temp = join(dir, `device-id-${randomUUID()}`);
      await writeFile(temp, fallback + '\n', {encoding: 'utf8', flag: 'wx'});
      try { await rename(temp, file); } finally { await unlink(temp).catch(() => {}); }
    }
    id = sha256(`xroll-device-v1:fallback:${fallback}`);
  }
  const name = (hostname() || 'Unknown-PC').trim().slice(0, 64) || 'Unknown-PC';
  return {
    'X-XRM-Device-Id': id,
    'X-XRM-Device-Name': encodeURIComponent(name),
    'X-XRM-Device-Platform': `${process.platform}-${process.arch}`.slice(0, 40),
    'X-XRM-App-Version': '0.1.0',
  };
}

export async function queryMotion(command, args) {
  const token = process.env.XROLL_MOTION_KEY;
  if (!token) throw new Error('请通过环境变量 XROLL_MOTION_KEY 提供分发密钥。');
  const deviceHeaders = await getCliDeviceHeaders();
  async function request(path, method = 'GET') {
    const response = await fetch(origin + path, {
      method, headers: {Authorization: 'Bearer ' + token, ...deviceHeaders}, redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401) throw new Error('X-Roll Motion Key 无效或已撤销。');
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (body?.error) {
        const extra = body.manageUrl ? `（前往官网解绑/换绑：${body.manageUrl}）` : '';
        throw new Error(body.error + extra);
      }
      if (response.status === 403) throw new Error('账号没有该版本的下载权益。');
      throw new Error('X-Roll Motion 返回 HTTP ' + response.status);
    }
    return response.json();
  }
  const {packages = [], assets = [], kits = [], categories = []} = await request('/v1/me/catalog');
  if (command === 'motion-catalog' && !args.length) {
    return {
      categories,
      kits,
      packages: packages.map(({id, version, name, category, tags, formats, parameterSchema, binding, defaultStyle}) => ({
        id, version, name, category, tags, formats, parameterSchema,
        ...(binding ? {binding} : {}),
        ...(defaultStyle ? {defaultStyle} : {}),
      })),
      styles: assets.filter(a => a.kind === 'style').map(({id, version, name, category, tags, source}) => ({
        id, version, name, category, tags,
        bindings: source?.bindings, font: source?.font, background: source?.background, tokens: source?.tokens,
      })),
      fonts: assets.filter(a => a.kind === 'font').map(({id, version, name, category, tags, source}) => ({
        id, version, name, category, tags, family: source?.family, sample: source?.sample,
      })),
      backgrounds: assets.filter(a => a.kind === 'background').map(({id, version, name, category, tags, source}) => ({
        id, version, name, category, tags, type: source?.type,
        ...(source?.type === 'motion' ? {durationInFrames: source.durationInFrames, parameterSchema: source.parameterSchema} : {}),
      })),
    };
  }
  const [id, version] = args;
  if (command !== 'motion-test' || args.length !== 2 ||
      !/^[a-z][a-z0-9-]{1,63}$/.test(id) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) {
    throw new Error('用法为 motion-catalog 或 motion-test <资产 ID> <版本>。');
  }
  const item = [...packages, ...assets].find(entry => entry.id === id && entry.version === version);
  if (!item) throw new Error('已授权目录中没有该版本。');
  const link = await request('/v1/packages/' + id + '/versions/' + version + '/download', 'POST');
  const url = new URL(link.url);
  if (url.origin !== origin || url.username || url.password || !/^\/files\/[a-f0-9]{64}$/.test(url.pathname) ||
      !Number.isSafeInteger(link.size) || link.size <= 0 || link.size > maxBytes ||
      link.size !== item.size || link.sha256 !== item.sha256 || link.signature !== item.signature) {
    throw new Error('模板下载凭据与已授权目录不一致。');
  }
  const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(30000)});
  if (!response.ok || !response.body) throw new Error('模板下载失败。');
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > link.size) throw new Error('模板包超过声明大小。');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (size !== link.size || sha256(bytes) !== link.sha256) throw new Error('模板包完整性校验失败。');
  const {payload, signature} = JSON.parse(bytes);
  if (typeof payload !== 'string' || signature !== link.signature ||
      !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('模板包的 Ed25519 签名无效。');
  }
  const {manifest} = JSON.parse(payload);
  if (manifest.id !== id || manifest.version !== version) throw new Error('模板包版本不匹配。');
  return {kind: manifest.kind || 'template', id, version, name: item.name, bytes: size, sha256: link.sha256, signatureVerified: true};
}
