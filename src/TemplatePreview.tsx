import { Pause, Play } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { request } from './api';
import type { LibraryFormat, LibraryTemplate } from './animation-library';
import { drawCards } from './cards';
import { newCard, newProject, playbackFrame, templates, type Template } from './model';
import type { ProjectTheme } from './theme';

export function NativeTemplatePreview({ template, format, theme }: {
  template: Template; format: LibraryFormat; theme?: ProjectTheme;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState(0);
  const playhead = useRef(0);
  const [playing, setPlaying] = useState(true);
  const sample = useMemo(() => {
    const [width, height] = format === 'portrait' ? [540, 960] : [960, 540];
    const project = newProject({ id: '', name: '', width, height, frames: 900, rate: { num: 30, den: 1 },
      audio: false, proxy: false, waveform: [] });
    project.theme = theme;
    project.cards = [newCard(project, template, 0)];
    return project;
  }, [format, template, theme]);
  const length = sample.cards[0].end;
  useEffect(() => {
    if (!playing) return;
    const offset = playhead.current;
    let start: number | undefined, tick: number;
    function animate(time: number) {
      start ??= time;
      playhead.current = (offset + playbackFrame((time - start) / 1000, sample.rate)) % length;
      setFrame(playhead.current);
      tick = requestAnimationFrame(animate);
    }
    tick = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(tick);
  }, [playing, length, sample.rate]);
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) drawCards(ctx, sample, frame, new Map());
  }, [sample, frame]);
  return <>
    <canvas ref={canvas} width={sample.width} height={sample.height} className="template-preview-media" aria-label={templates[template].name}/>
    <div className="template-preview-controls">
      <button className="icon" aria-label={playing ? '暂停模板预览' : '播放模板预览'} onClick={() => setPlaying(!playing)}>
        {playing ? <Pause size={14}/> : <Play size={14}/>}
      </button>
      <input type="range" aria-label="模板预览进度" min={0} max={length - 1} value={frame}
        onChange={event => {
          playhead.current = Number(event.target.value);
          setPlaying(false);
          setFrame(playhead.current);
        }}/>
    </div>
  </>;
}

export function LibraryTemplatePreview({ template, format, kit }: { template: LibraryTemplate; format: LibraryFormat; kit?: { id: string; version: string } }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request<{ url: string }>('/api/library/preview', { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: template.id, version: template.version, format, kit }),
    }).then(result => setUrl(result.url)).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [template, format, kit]);
  return error ? <p className="template-status ai-error" role="alert">{error}</p> : url
    ? <video className="template-preview-media" src={url} autoPlay loop muted controls playsInline
        onError={() => setError('无法播放素材库预览。')}/>
    : <p className="template-status" role="status">正在生成预览…</p>;
}
