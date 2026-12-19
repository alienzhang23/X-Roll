import { createReadStream } from 'node:fs';
import { basename, join } from 'node:path';
import { ensureEditor, openProject } from './open-project.mjs';
import { readFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { queryMotion } from './xroll-motion.mjs';

const help = `X-Roll editor agent CLI
  rough-cut analyze VIDEO WORKDIR [--model DIR] [--language zh]
  rough-cut render PLAN OUTDIR
  rough-cut project OUTDIR [--no-captions]
  review OUTDIR [--no-captions] [--no-browser]
  open-project FILE [--no-browser]
  sessions
  upload image|video FILE
  render-library FILE
  motion-catalog
  motion-test TEMPLATE_ID VERSION
  project [--session ID] [--from FRAME] [--to FRAME]
  templates
  template TEMPLATE_ID [--version VERSION]
  submit FILE --revision ID [--session ID]
  seek FRAME --revision ID [--session ID]
  export --revision ID [--session ID]
  receipt COMMAND_ID
  export-status EXPORT_ID
Use XROLL_URL (or CUEROLL_URL) to set a local editor address. FILE can be - for stdin.`;

function argumentsFor(input) {
  const command = input[0];
  const flags = {};
  const args = [];
  for (let i = 1; i < input.length; i++) {
    const entry = input[i];
    if (!entry.startsWith('--')) { args.push(entry); continue; }
    const flag = entry.slice(2);
    if (!['session', 'revision', 'from', 'to', 'version'].includes(flag) || flags[flag] !== undefined ||
        !input[i + 1] || input[i + 1].startsWith('--')) throw new Error(`参数无效。 ${entry}`);
    flags[flag] = input[++i];
  }
  return { command, args, flags };
}

async function contents(path) {
  if (path !== '-') return readFile(path, 'utf8');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function roughCut(args, quiet = false) {
  const python = process.env.XROLL_ASR_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = fileURLToPath(new URL('./rough_cut.py', import.meta.url));
  const child = spawnSync(python, ['-X', 'utf8', script, ...args],
    { stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit' });
  if (child.error) throw new Error(`请设置 XROLL_ASR_PYTHON 指向 Python 解释器。 ${child.error.message}`);
  return child.status ?? 1;
}

async function main() {
  if (['rough-cut', 'review', 'open-project'].includes(process.argv[2])) {
    const config = new URL('../local.json', import.meta.url);
    const raw = await readFile(config, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    const local = JSON.parse(raw.replace(/^\uFEFF/, ''));
    for (const key of ['XROLL_HOME', 'XROLL_ASR_PYTHON', 'XROLL_ASR_MODEL_DIR']) {
      if (local[key]) process.env[key] ??= local[key];
    }
  }
  if (process.argv[2] === 'rough-cut') {
    process.exitCode = roughCut(process.argv.slice(3));
    return;
  }
  const input = process.argv.slice(2);
  const opening = ['review', 'open-project'].includes(input[0]);
  const browser = !input.includes('--no-browser');
  const captions = !input.includes('--no-captions');
  const { command, args, flags } = argumentsFor(opening ? input.filter(arg =>
    arg !== '--no-browser' && !(input[0] === 'review' && arg === '--no-captions')) : input);
  if (!command || command === '--help' || command === 'help') { console.log(help); return; }
  if (command === 'motion-catalog' || command === 'motion-test') return queryMotion(command, args);
  const base = new URL(process.env.XROLL_URL || process.env.CUEROLL_URL || 'http://127.0.0.1:5173');
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) ||
      base.username || base.password) throw new Error('X-Roll 地址必须是本机 HTTP 服务。');

  if (command === 'upload') {
    const [kind, file] = args;
    if (args.length !== 2 || !['image', 'video'].includes(kind)) throw new Error('用法为 upload image|video FILE');
    const info = await stat(file);
    const limit = kind === 'video' ? 8 * 1024 ** 3 : 32 * 1024 ** 2;
    if (!info.isFile() || !info.size || info.size > limit) throw new Error('素材为空、过大或不是普通文件。');
    const url = new URL('/api/upload/' + kind, base.origin);
    url.searchParams.set('name', basename(file));
    const stream = createReadStream(file);
    try {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', duplex: 'half', body: stream,
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(info.size) },
        signal: AbortSignal.timeout(1800000),
      });
      const data = await response.json();
      if (!response.ok || !data.id) throw new Error(data.error || '素材上传失败。');
      const { id, name, width, height, frames, rate, alpha } = data;
      return { id, name, width, height, frames, rate, alpha };
    } finally { stream.destroy(); }
  }

  async function call(path, query = {}, body, timeout = 8000) {
    const url = new URL(path, base.origin);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await fetch(url, body === undefined ? { signal: AbortSignal.timeout(timeout), redirect: 'error' } :
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeout), redirect: 'error' });
    } catch (error) { throw new Error(`无法连接 X-Roll 本地服务 ${base.origin}。 ${error.message}`); }
    const data = await response.json().catch(() => { throw new Error('本机端口未返回 X-Roll 接口响应。'); });
    if (!response.ok) {
      if (data.issues?.length) return data;
      throw new Error(data.error || `X-Roll 返回 HTTP ${response.status}。`);
    }
    return data;
  }

  if (opening) {
    if (args.length !== 1 || Object.keys(flags).length) throw new Error(help);
    const review = command === 'review';
    const file = review ? join(args[0], 'rough-cut.xroll.json') : args[0];
    if (review) {
      await stat(join(args[0], 'rough-cut.mp4'));
      await ensureEditor(base);
      if (roughCut(['project', args[0], ...(captions ? [] : ['--no-captions'])], true)) {
        throw new Error('工程生成失败。已有工程请用 open-project。');
      }
    }
    const project = JSON.parse((await contents(file)).replace(/^\uFEFF/, ''));
    if (!review) await ensureEditor(base);
    return { file, ...await openProject(base, call, project, browser) };
  }
  if (command === 'render-library' && args.length === 1) {
    const input = JSON.parse((await contents(args[0])).replace(/^\uFEFF/, ''));
    const result = await call('/api/library/preview', { full: 1 }, input, 550000);
    return { url: new URL(result.url, base.origin).href };
  }
  if (command === 'sessions' && !args.length) return call('/api/agent/sessions');
  if (command === 'project' && !args.length) return call('/api/agent/project',
    { session: flags.session, from: flags.from, to: flags.to });
  if (command === 'templates' && !args.length) return call('/api/agent/templates');
  if (command === 'template' && args.length === 1) return call('/api/agent/template', { id: args[0], version: flags.version });
  if (command === 'receipt' && args.length === 1) return call('/api/agent/receipt', { id: args[0] });
  if (command === 'export-status' && args.length === 1 && /^[\da-f-]{36}$/i.test(args[0])) {
    return call('/api/export/' + args[0]);
  }
  if (!['submit', 'seek', 'export'].includes(command) || args.length !== Number(command !== 'export')) {
    throw new Error(help);
  }
  if (!flags.revision) throw new Error('先读取当前项目，并通过 --revision 提供版本。');
  const kind = command === 'submit' ? 'draft' : command;
  const payload = { kind, revision: flags.revision };
  if (kind === 'draft') {
    const input = JSON.parse((await contents(args[0])).replace(/^\uFEFF/, ''));
    const hasProposals = Array.isArray(input?.proposals) && input.proposals.length > 0;
    const hasTheme = input?.theme !== undefined;
    const hasChapters = input?.chapters !== undefined;
    const hasCaptionStyle = input?.captionStyle !== undefined;
    if (!hasProposals && !hasTheme && !hasChapters && !hasCaptionStyle) {
      throw new Error('提案文件需要包含 proposals、theme、chapters 或 captionStyle。');
    }
    if (hasProposals) payload.proposals = input.proposals;
    if (hasTheme) payload.theme = input.theme;
    if (typeof input?.themeReason === 'string') payload.themeReason = input.themeReason;
    if (hasChapters) payload.chapters = input.chapters;
    if (hasCaptionStyle) payload.captionStyle = input.captionStyle;
    else if (hasProposals) payload.captionStyle = {enabled:true};
  }
  if (kind === 'seek') {
    if (!/^\d+$/.test(args[0]) || !Number.isSafeInteger(Number(args[0]))) throw new Error('播放头位置必须是非负整数帧。');
    payload.frame = Number(args[0]);
  }
  const externalCount = payload.proposals?.slice(0, 100).filter(row =>
    (row?.template?.id && row?.template?.version) || (row?.background?.id && row?.background?.version)).length ?? 0;
  const queued = await call('/api/agent/command', { session: flags.session }, payload, 8000 + externalCount * 310000);
  if (!queued.id) return queued;
  for (let attempt = 0; attempt < 24; attempt++) {
    await sleep(500);
    let receipt;
    try { receipt = await call('/api/agent/receipt', { id: queued.id }); }
    catch (error) { return { ...queued, receiptError: error.message }; }
    if (receipt.status !== 'queued') return { ...queued, ...receipt };
  }
  return queued;
}

try {
  const result = await main();
  if (result !== undefined) {
    console.log(JSON.stringify(result, null, 2));
    if (['failed', 'rejected'].includes(result.status) || ['error', 'cancelled'].includes(result.stage)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
