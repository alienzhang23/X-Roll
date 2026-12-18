import { useEffect, useRef, useState } from 'react';
import { request } from './api';

export const motionSite = 'https://xroll.xyz/#connect';
type BoundDevice = { name?: string; platform?: string | null; boundAt?: string | null };
type Status = {
  connected: boolean;
  managedByEnvironment: boolean;
  persistent: boolean;
  device?: { name: string; platform: string; fingerprint: string };
};
type BindFailure = {
  message: string;
  code?: string;
  boundDevice?: BoundDevice;
  manageUrl?: string;
};

const bindErrorCodes = new Set([
  'KEY_BOUND_TO_OTHER_DEVICE',
  'ACCOUNT_DEVICE_LIMIT',
  'DEVICE_ALREADY_BOUND_OTHER_KEY',
  'DEVICE_ID_REQUIRED',
]);

export function MotionConnection({
  onRefresh,
  cloudError,
  cloudErrorCode,
  cloudBoundDevice,
  cloudManageUrl,
}: {
  onRefresh: (online: boolean) => void;
  cloudError?: string;
  cloudErrorCode?: string;
  cloudBoundDevice?: BoundDevice;
  cloudManageUrl?: string;
}) {
  const [info, setInfo] = useState<Status>();
  const input = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [bindFailure, setBindFailure] = useState<BindFailure | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    request<Status>('/api/library/connection', { signal: abort.signal }).then(status => {
      setInfo(status);
      setExpanded(!status.connected);
    }).catch(cause => {
      if (!abort.signal.aborted) setError(cause.message);
    });
    return () => abort.abort();
  }, []);

  useEffect(() => {
    if (cloudErrorCode && bindErrorCodes.has(cloudErrorCode)) {
      setExpanded(true);
    }
  }, [cloudErrorCode]);

  async function update(value: string | null) {
    setBusy(true);
    setError('');
    setBindFailure(null);
    setNotice('');
    try {
      const next = await request<Status>('/api/library/connection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: value }),
      });
      setInfo(next); setExpanded(!next.connected);
      setKey('');
      if (value) setNotice('已连接并自动绑定当前设备。');
      onRefresh(false);
    } catch (cause) {
      const err = cause as Error & { code?: string; boundDevice?: BoundDevice; manageUrl?: string };
      if (err?.code && bindErrorCodes.has(err.code)) {
        setBindFailure({
          message: err.message,
          code: err.code,
          boundDevice: err.boundDevice,
          manageUrl: err.manageUrl || motionSite,
        });
        setExpanded(true);
      } else {
        setError(cause instanceof Error ? cause.message : '更新连接失败。');
      }
    } finally { setBusy(false); }
  }

  const editable = info?.persistent && !info.managedByEnvironment;
  const activeBindFailure: BindFailure | null = bindFailure ?? (
    cloudError && cloudErrorCode && bindErrorCodes.has(cloudErrorCode)
      ? { message: cloudError, code: cloudErrorCode, boundDevice: cloudBoundDevice, manageUrl: cloudManageUrl || motionSite }
      : null
  );
  async function paste() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!/^xrm_[A-Za-z0-9_-]{43}$/.test(text)) {
        setError('剪贴板里没有完整的 API Key，请回官网重新复制。');
        return;
      }
      setKey(text);
      setError('');
      setBindFailure(null);
    } catch {
      setError('无法读取剪贴板，请在输入框中按 Ctrl+V 粘贴。');
    } finally { input.current?.focus(); }
  }

  return <section className="motion-connect template-status" aria-label="X-Roll Motion">
    <div className="motion-actions">
      <button type="button" className="motion-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {info?.connected ? 'X-Roll Motion 已连接' : '连接 X-Roll Motion'} {expanded ? '▴' : '▾'}
      </button>
      <a href={motionSite} target="_blank" rel="noopener noreferrer" onClick={() => setExpanded(true)}>
        {info?.connected ? '管理 Key / 设备' : '获取 Key'} ↗
      </a>
    </div>
    {error && <p role="alert">{error}</p>}
    {!activeBindFailure && cloudError && <p role="status">{cloudError}</p>}
    {notice && !error && !activeBindFailure && <p role="status" className="motion-notice">{notice}</p>}
    {activeBindFailure && <div className="motion-bind-alert" role="alert">
      <strong>设备绑定失败</strong>
      <p>{activeBindFailure.message}</p>
      {activeBindFailure.boundDevice?.name && <p className="motion-bind-meta">
        已绑定设备：{activeBindFailure.boundDevice.name}
        {activeBindFailure.boundDevice.platform ? ` (${activeBindFailure.boundDevice.platform})` : ''}
        {activeBindFailure.boundDevice.boundAt ? ` · 绑定于 ${new Date(activeBindFailure.boundDevice.boundAt).toLocaleString('zh-CN', { hour12: false })}` : ''}
      </p>}
      <p className="motion-bind-rule">每个 Key 仅限绑定 1 台电脑，每个账号最多 2 台电脑，每月可在官网主动换绑 2 次。在官网解绑或换绑后，回到此处重新连接或刷新目录即可。</p>
      <div className="motion-actions">
        <a className="button small primary" href={activeBindFailure.manageUrl || motionSite} target="_blank" rel="noopener noreferrer">
          前往官网解绑 / 换绑设备 ↗
        </a>
      </div>
    </div>}
    {expanded && info?.device && <p className="motion-device-id">
      本机设备：{info.device.name}（{info.device.platform} · #{info.device.fingerprint}）
    </p>}
    {expanded && editable && <form onSubmit={event => {
      event.preventDefault();
      void update(key.trim());
    }}>
      <p>{info.connected ? '更换后将同步新账号的模板（首次连接的新 Key 将自动绑定本机）。' : '在官网购买或领取试用，复制 API Key 后回到这里粘贴。首次连接将自动绑定本机电脑。'}</p>
      <div className="motion-actions">
        <input ref={input} type="password" aria-label="API Key" placeholder="粘贴 API Key" value={key}
          onChange={event => { setKey(event.target.value); setError(''); setBindFailure(null); }}
          autoComplete="off" spellCheck={false} disabled={busy} maxLength={64} required/>
        <button className="button small" type="button" disabled={busy} onClick={paste}>粘贴</button>
      </div>
      <div className="motion-actions">
        <button type="submit" className="button small primary" disabled={busy || !key.trim()}>
          {busy ? '处理中…' : info.connected ? '更换 Key' : '连接账号'}
        </button>
        {info.connected && <button type="button" className="button small" disabled={busy}
          onClick={() => { if (confirm('从本机断开连接？官网上的 Key 与设备绑定状态仍保留。')) void update(null); }}>断开连接</button>}
      </div>
    </form>}
    {expanded && info && !editable && <p>请在本机设置 XROLL_MOTION_KEY 启动变量并重启 X-Roll。</p>}
    {info?.connected && expanded && <button type="button" className="button small" disabled={busy}
      onClick={() => onRefresh(true)}>刷新已授权目录</button>}
  </section>;
}
