import { useEffect, useRef, useState } from 'react';
import { request } from './api';

export const motionSite = 'https://xroll.xyz/#connect';
type Status = { connected: boolean; managedByEnvironment: boolean; persistent: boolean };
export function MotionConnection({ onRefresh, cloudError }: { onRefresh: (online: boolean) => void; cloudError?: string }) {
  const [info, setInfo] = useState<Status>();
  const input = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    request<Status>('/api/library/connection', { signal: abort.signal }).then(status => { setInfo(status); setExpanded(!status.connected); }).catch(cause => {
      if (!abort.signal.aborted) setError(cause.message);
    });
    return () => abort.abort();
  }, []);

  async function update(value: string | null) {
    setBusy(true);
    setError('');
    try {
      const next = await request<Status>('/api/library/connection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: value }),
      });
      setInfo(next); setExpanded(!next.connected);
      setKey('');
      onRefresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '更新连接失败。');
    } finally { setBusy(false); }
  }

  const editable = info?.persistent && !info.managedByEnvironment;
  async function paste() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!/^xrm_[A-Za-z0-9_-]{43}$/.test(text)) {
        setError('剪贴板里没有完整的 API Key，请回官网重新复制。');
        return;
      }
      setKey(text);
      setError('');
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
        {info?.connected ? '管理 Key' : '获取 Key'} ↗
      </a>
    </div>
    {error && <p role="alert">{error}</p>}
    {cloudError && <p role="status">{cloudError}</p>}
    {expanded && editable && <form onSubmit={event => {
      event.preventDefault();
      void update(key.trim());
    }}>
      <p>{info.connected ? '更换后将同步新账号的模板。' : '在官网购买或领取试用，复制 API Key 后回到这里粘贴。'}</p>
      <div className="motion-actions">
        <input ref={input} type="password" aria-label="API Key" placeholder="粘贴 API Key" value={key}
          onChange={event => { setKey(event.target.value); setError(''); }}
          autoComplete="off" spellCheck={false} disabled={busy} maxLength={64} required/>
        <button className="button small" type="button" disabled={busy} onClick={paste}>粘贴</button>
      </div>
      <div className="motion-actions">
        <button type="submit" className="button small primary" disabled={busy || !key.trim()}>
          {busy ? '处理中…' : info.connected ? '更换 Key' : '连接账号'}
        </button>
        {info.connected && <button type="button" className="button small" disabled={busy}
          onClick={() => { if (confirm('从本机断开连接？官网上的 Key 仍有效。')) void update(null); }}>断开连接</button>}
      </div>
    </form>}
    {expanded && info && !editable && <p>请在本机设置 XROLL_MOTION_KEY 启动变量并重启 X-Roll。</p>}
    {info?.connected && expanded && <button type="button" className="button small" disabled={busy}
      onClick={() => onRefresh(true)}>刷新已授权目录</button>}
  </section>;
}
