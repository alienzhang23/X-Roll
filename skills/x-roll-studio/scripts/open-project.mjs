import { spawn } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

async function available(base) {
  let response;
  try {
    response = await fetch(new URL('/api/agent/open-project', base.origin),
      { redirect: 'error', signal: AbortSignal.timeout(1800) });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw new Error('无法确认本地端口上的服务，请检查 XROLL_URL。', { cause: error });
  }
  if (response.status === 403) throw new Error('本机智能体连接已禁用或访问被拒绝。');
  if (!response.ok || (await response.json().catch(() => null))?.openProject !== 1) {
    throw new Error(base.origin + ' 已被占用或 X-Roll 版本过旧，无法使用 open-project。');
  }
  return true;
}

export async function ensureEditor(base) {
  if (await available(base)) return;
  const home = process.env.XROLL_HOME || fileURLToPath(new URL('../../../', import.meta.url));
  const vite = join(home, 'node_modules/vite/bin/vite.js');
  const pkg = await readFile(join(home, 'package.json'), 'utf8').catch(() => null);
  if (!pkg || JSON.parse(pkg).name !== 'x-roll') throw new Error('请将 XROLL_HOME 指向 X-Roll 项目根目录。');
  await access(vite).catch(() => { throw new Error('X-Roll 缺少本地 Vite 依赖，请检查安装。'); });
  const child = spawn(process.execPath, [vite, '--host', base.hostname, '--port', base.port || '80', '--strictPort'],
    { cwd: home, detached: true, windowsHide: true, stdio: 'ignore' });
  let failure;
  child.on('error', error => { failure = error; });
  child.unref();
  for (let i = 0; i < 100; i++) {
    await sleep(300);
    if (await available(base)) return;
    if (failure || child.exitCode !== null) break;
  }
  throw failure || new Error('X-Roll 启动失败，请在 ' + home + ' 检查 npm run dev 的输出。');
}

export function launchBrowser(url, platform = process.platform, run = spawn) {
  const [command, ...args] = platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  // Some Linux launchers stay alive until the browser closes. Wait for the editor separately.
  return new Promise((resolve, reject) => {
    const child = run(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export async function openProject(base, call, project, browser) {
  const { ticket } = await call('/api/agent/open-project', {}, project, 30000);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(ticket)) throw new Error('打开凭据无效。');
  const url = base.origin + '/#open-project=' + ticket;
  if (!browser) return { status: 'pending', url, session: ticket };
  try {
    await launchBrowser(url);
  } catch (error) {
    throw new Error('无法启动系统默认浏览器。' + error.message + ' 请手动打开 ' + url);
  }
  const deadline = Date.now() + 45000;
  do {
    const { sessions } = await call('/api/agent/sessions');
    const match = sessions.find(item => item.id === ticket);
    if (match) {
      return { status: 'ready', session: ticket, revision: match.revision, project: match.project };
    }
    await sleep(500);
  } while (Date.now() < deadline);
  throw new Error('未确认工程首帧载入，请检查默认浏览器和素材，或用 open-project FILE --no-browser 获取新链接。');
}
