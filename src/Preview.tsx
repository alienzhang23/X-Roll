import { Film, Focus, Maximize, Minimize, Pause, Play, Repeat2, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { asArt, snapshot, syncClip } from './preview-sync';
import { drawCards, type Art } from './cards';
import { active, clamp, seconds, timeLabel, type Card, type Project } from './model';
import { cardImageIds, isClip } from './templates/catalog';

export function Preview({ project, preview, frame, video, playing, toggle, seek, loop, toggleLoop, selected,
  select, change, openMedia, muted, setMuted, onPlaybackState, error, busy, busyLabel }: {
  project?: Project; frame: number; video: RefObject<HTMLVideoElement | null>; playing: boolean;
  preview: { url?: string; status?: string; fallback?: () => void };
  toggle: () => void; seek: (frame: number) => void; loop: boolean; toggleLoop: () => void;
  selected?: Card; select: (id: string) => void; change: (card: Card) => void; openMedia: () => void;
  muted: boolean; setMuted: (muted: boolean) => void; onPlaybackState: (playing: boolean) => void;
  error: (message: string) => void; busy: boolean; busyLabel?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const held = useRef(new Map<string, { card: string; pixels: HTMLCanvasElement }>());
  const waitingSince = useRef<number | undefined>(undefined);
  const images = useRef(new Map<string, Art>());
  const clips = useRef(new Map<string, HTMLVideoElement>());
  const [artRevision, refreshArt] = useState(0);
  const [draft, setDraft] = useState<Card>();
  const drag = useRef<{ card: Card; startX: number; startY: number; draft: Card }>(null);
  const [hitRegions, setHitRegions] = useState<ReturnType<typeof drawCards>>([]);
  const [space, setSpace] = useState({ width: 600, height: 340 });
  const viewport = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLElement>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const fullscreen = nativeFullscreen || fallbackFullscreen;
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimer = useRef<number>(undefined);
  const hoveringControls = useRef(false);
  const clickTimer = useRef<number>(undefined);
  const imageIds = JSON.stringify([...new Set(project?.cards.flatMap(card => cardImageIds(card)))].sort());
  const videoIds = JSON.stringify(Object.entries(Object.fromEntries(project?.cards.flatMap(card => card.video
    ? [[isClip(card.template) ? card.id : card.video, card.video]] : []) ?? [])).sort());
  const mediaId = project?.media.id;
  const segment = preview.url ? undefined : project?.segments?.find(s => frame >= s.start && frame < s.end);
  const sourceVolume = (project?.sourceVolume ?? 1) * (segment?.muted ? 0 : segment?.volume ?? 1);

  useLayoutEffect(() => {
    if (video.current) video.current.volume = sourceVolume;
  }, [mediaId, preview.url, sourceVolume, video]);

  useLayoutEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(([entry]) => setSpace({
      width: entry.contentRect.width, height: entry.contentRect.height,
    }));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let mounted = true;
    for (const id of JSON.parse(imageIds) as string[]) {
      if (images.current.has(id)) continue;
      const image = new Image();
      image.onload = () => {
        if (!mounted) return;
        images.current.set(id, { source: image, width: image.naturalWidth, height: image.naturalHeight });
        refreshArt(value => value + 1);
      };
      image.src = `/api/image/${id}`;
    }
    return () => { mounted = false; };
  }, [imageIds]);

  useLayoutEffect(() => {
    const elements = clips.current;
    for (const [key, id] of JSON.parse(videoIds) as [string, string][]) {
      const element = document.createElement('video');
      element.preload = 'metadata'; element.muted = true; element.playsInline = true;
      const repaint = () => refreshArt(value => value + 1);
      element.addEventListener('loadedmetadata', repaint);
      element.addEventListener('loadeddata', repaint);
      element.addEventListener('canplay', repaint);
      element.addEventListener('seeked', repaint);
      element.src = `/api/video/${id}`;
      elements.set(key, element);
    }
    return () => {
      for (const element of elements.values()) {
        element.pause();
        element.removeAttribute('src');
        element.load();
      }
      elements.clear();
      held.current.clear();
      waitingSince.current = undefined;
    };
  }, [videoIds, mediaId]);

  useLayoutEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!project || !context) return;
    const live = draft ? { ...project, cards: project.cards.map(card => card.id === draft.id ? draft : card) } : project;
    const time = seconds(frame, project.rate);
    const assets = new Map<string, Art>();
    const library = new Map<string, Art>();
    const primary = video.current;
    const running = playing && primary && !primary.paused && !primary.seeking && primary.readyState >= 3;
    const inUse = new Map(live.cards.flatMap(card => card.video && active(card, frame)
      ? [[isClip(card.template) ? card.id : card.video, card] as const] : []));
    const upcoming = new Set(live.cards.flatMap(card => card.video && card.start > frame &&
      seconds(card.start - frame, project.rate) <= .6 ? [isClip(card.template) ? card.id : card.video] : []));
    let missing = false;
    for (const [id, element] of clips.current) {
      const card = inUse.get(id);
      const preload = card || upcoming.has(id) ? 'auto' : 'metadata';
      if (element.preload !== preload) element.preload = preload;
      if (!card || !Number.isFinite(element.duration)) {
        if (card && !element.error) missing = true;
        held.current.delete(id);
        if (!element.paused) element.pause();
        continue;
      }
      const isLibrary = isClip(card.template);
      const targetTime = isLibrary ? seconds(frame - card.origin, project.rate) : time;
      syncClip(element, targetTime, Boolean(running), seconds(1, project.rate));
      const last = held.current.get(id);
      const pixels = snapshot(element, last?.card === card.id ? last.pixels : undefined);
      if (pixels) {
        held.current.set(id, { card: card.id, pixels });
        (isLibrary ? library : assets).set(id, asArt(pixels));
      } else if (!element.error) missing = true;
    }
    // When scrubbing into a new clip, commit both layers together. A broken
    // asset must never block the rest of the monitor indefinitely.
    if (missing) {
      const now = performance.now();
      waitingSince.current ??= now;
      const remaining = 200 - (now - waitingSince.current);
      if (remaining > 0) {
        const timer = window.setTimeout(() => refreshArt(value => value + 1), remaining);
        return () => window.clearTimeout(timer);
      }
    } else waitingSince.current = undefined;
    // Keep the last decoded source visible while the browser replaces its video surface.
    const source = primary && base.current && snapshot(primary, base.current);
    const original = source ? asArt(source) : undefined;
    setHitRegions(drawCards(context, live, frame, images.current, { original, assets, library }));
  }, [project, frame, artRevision, draft, playing, video]);

  useEffect(() => () => document.body.classList.remove('dragging-clip'), []);

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current !== undefined) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = undefined;
    }
  }, []);

  const revealControls = useCallback((shouldAutoHide: boolean) => {
    setControlsVisible(true);
    clearHideTimer();
    if (shouldAutoHide && !hoveringControls.current) {
      hideTimer.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2500);
    }
  }, [clearHideTimer]);

  const enterFullscreen = useCallback(async () => {
    if (!project || !container.current) return;
    const target = container.current;
    if (typeof target.requestFullscreen === 'function') {
      try {
        await target.requestFullscreen();
        return;
      } catch {
        // 回退到页面内全屏浮层（如嵌入式 WebView 或权限受限环境）
      }
    }
    setFallbackFullscreen(true);
  }, [project]);

  const exitFullscreen = useCallback(async () => {
    if (document.fullscreenElement === container.current && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // 忽略退出原生全屏异常并同步清理回退状态
      }
    }
    setFallbackFullscreen(false);
  }, []);

  const toggleFullscreen = useCallback(() => {
    return fullscreen ? exitFullscreen() : enterFullscreen();
  }, [fullscreen, enterFullscreen, exitFullscreen]);

  useEffect(() => {
    const sync = () => {
      const isNative = document.fullscreenElement === container.current;
      setNativeFullscreen(isNative);
      if (isNative) setFallbackFullscreen(false);
    };
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  useEffect(() => {
    if (!project && fullscreen) void exitFullscreen();
  }, [project, fullscreen, exitFullscreen]);

  useEffect(() => {
    if (!fullscreen) hoveringControls.current = false;
    if (!fullscreen || !playing) {
      clearHideTimer();
      setControlsVisible(true);
      return;
    }
    revealControls(true);
    return clearHideTimer;
  }, [fullscreen, playing, clearHideTimer, revealControls]);

  useEffect(() => () => {
    clearHideTimer();
    if (clickTimer.current !== undefined) window.clearTimeout(clickTimer.current);
  }, [clearHideTimer]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (fallbackFullscreen && event.key === 'Escape') {
        event.preventDefault();
        setFallbackFullscreen(false);
        return;
      }
      if (!project) return;
      if ((event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]')) return;
      if (document.querySelector('dialog[open]')) return;
      if (fullscreen && (event.code === 'Space' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        revealControls(playing);
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fallbackFullscreen, fullscreen, playing, project, revealControls, toggleFullscreen]);

  function hitCard(e: MouseEvent<HTMLCanvasElement>) {
    if (!project) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) * project.width / box.width;
    const y = (e.clientY - box.top) * project.height / box.height;
    const hit = hitRegions.findLast(region => x >= region.x && x < region.x + region.width &&
      y >= region.y && y < region.y + region.height);
    return project.cards.find(card => card.id === hit?.id);
  }

  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (fullscreen || !project || e.button !== 0) return;
    const card = hitCard(e);
    if (!card) return;
    if (isClip(card.template)) { select(card.id); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging-clip');
    select(card.id);
    drag.current = { card, startX: e.clientX, startY: e.clientY, draft: card };
  }
  function dragging(e: PointerEvent<HTMLCanvasElement>) {
    if (fullscreen) {
      e.currentTarget.style.cursor = '';
      return;
    }
    if (!drag.current) {
      e.currentTarget.style.cursor = hitCard(e) ? 'grab' : '';
      return;
    }
    const { card, startX, startY } = drag.current;
    const bounds = e.currentTarget.getBoundingClientRect();
    const next = { ...card, x: clamp(card.x + (e.clientX - startX) / bounds.width, 0, 1),
      y: clamp(card.y + (e.clientY - startY) / bounds.height, 0, 1) };
    drag.current.draft = next;
    setDraft(next);
  }
  function end(cancel = false) {
    document.body.classList.remove('dragging-clip');
    const value = drag.current;
    if (!cancel && value && value.draft !== value.card) change(value.draft);
    drag.current = null;
    setDraft(undefined);
  }

  const label = project ? timeLabel(seconds(frame, project.rate)) : '00:00.000';
  const total = project ? timeLabel(seconds(project.media.frames, project.rate)) : '00:00.000';
  const ratio = project ? project.width / project.height : 16 / 9;
  const padX = fullscreen ? 0 : 24;
  const padY = fullscreen ? 0 : 22;
  const fittedWidth = Math.max(1, Math.min(space.width - padX, (space.height - padY) * ratio));
  const shape = project ? project.width > project.height ? '横屏' : project.width < project.height ? '竖屏' : '方形' : '预览';
  const overlay = selected && active(selected, frame) ? hitRegions.find(region => region.id === selected.id) : undefined;
  const maxFrame = project ? Math.max(0, project.media.frames - 1) : 0;
  const progressPercent = maxFrame > 0 ? (frame / maxFrame) * 100 : 0;

  return <section
    ref={container}
    className={`preview panel ${fullscreen ? 'is-fullscreen' : ''} ${fullscreen && !controlsVisible ? 'controls-hidden' : ''}`}
    onPointerMove={() => { if (fullscreen) revealControls(playing); }}
    onPointerDown={() => { if (fullscreen) revealControls(playing); }}
  >
    <div className="panel-heading"><h2>节目监看</h2><div className="heading-meta"><Focus size={14}/>
      {preview.status && <span>{preview.status}</span>}
      <span>{project ? `${project.width} × ${project.height}` : '适应窗口'}</span></div></div>
    <div className="viewport" ref={viewport}>
      {project ? <div
        className="monitor"
        style={{ width: fittedWidth, aspectRatio: ratio }}
        onClick={() => {
          if (!fullscreen) return;
          if (clickTimer.current !== undefined) window.clearTimeout(clickTimer.current);
          clickTimer.current = window.setTimeout(() => {
            clickTimer.current = undefined;
            toggle();
          }, 200);
        }}
        onDoubleClick={event => {
          if (clickTimer.current !== undefined) {
            window.clearTimeout(clickTimer.current);
            clickTimer.current = undefined;
          }
          if (fullscreen) {
            event.preventDefault();
            void exitFullscreen();
          }
        }}
      >
        <video key={preview.url ?? project.media.id} ref={video} data-media-id={project.media.id}
          data-timeline={preview.url ? 'cut' : 'source'} src={preview.url ?? `/api/video/${project.media.id}`} preload="auto"
          playsInline muted={muted} onPlay={() => onPlaybackState(true)} onPause={() => onPlaybackState(false)}
          onSeeking={() => refreshArt(value => value + 1)} onWaiting={() => refreshArt(value => value + 1)}
          onCanPlay={() => refreshArt(value => value + 1)} onPlaying={() => refreshArt(value => value + 1)}
          onLoadedData={() => refreshArt(value => value + 1)} onSeeked={() => refreshArt(value => value + 1)}
          onEnded={() => onPlaybackState(false)} onError={preview.fallback ?? (() => error('原片无法播放。请检查本地素材引用。'))}/>
        <canvas key={`base-${project.media.id}`} ref={base} aria-hidden="true" />
        <canvas ref={canvas} width={project.width} height={project.height} onPointerDown={begin}
          onPointerMove={dragging} onPointerUp={() => end()} onPointerCancel={() => end(true)}
          onPointerLeave={e => { if (!drag.current) e.currentTarget.style.cursor = ''; }}
          onDoubleClick={event => {
            if (!fullscreen && !hitCard(event)) void toggleFullscreen();
          }}/>
        {overlay && !fullscreen && <span className="monitor-selection" style={{ left: `${overlay.x / project.width * 100}%`,
          top: `${overlay.y / project.height * 100}%`, width: `${overlay.width / project.width * 100}%`,
          height: `${overlay.height / project.height * 100}%` }}/>}
      </div> : <div className="empty-monitor" style={{ width: fittedWidth, aspectRatio: ratio }}>
        <div className="view-corner tl"/><div className="view-corner tr"/><div className="view-corner bl"/><div className="view-corner br"/>
        <div className="empty-icon"><Film size={26} strokeWidth={1.5}/></div>
        <strong>导入粗剪，开始编排</strong>
        <span>支持 MP4、MOV 和 WebM</span>
        <button className="button monitor-button" disabled={busy} onClick={openMedia}>{busy ? busyLabel ?? '正在处理…' : '选择本地视频'}</button>
      </div>}
    </div>
    <div
      className="transport"
      onPointerEnter={() => {
        hoveringControls.current = true;
        if (fullscreen) {
          clearHideTimer();
          setControlsVisible(true);
        }
      }}
      onPointerLeave={() => {
        hoveringControls.current = false;
        if (fullscreen && playing) revealControls(true);
      }}
    >
      {fullscreen && project && <input
        type="range"
        className="fullscreen-scrubber"
        aria-label="播放进度"
        min={0}
        max={maxFrame}
        value={frame}
        style={{ '--progress': `${progressPercent}%` } as CSSProperties}
        onChange={e => seek(Number(e.target.value))}
        onPointerUp={e => e.currentTarget.blur()}
      />}
      <div className="transport-row">
        <span className="timecode">{label}<span> / {total}</span></span>
        <div className="transport-controls">
          <button className="icon" title="上一帧 · ←" aria-label="上一帧" disabled={!project} onClick={() => seek(frame - 1)}><SkipBack size={17}/></button>
          <button className="play" aria-label={playing ? '暂停' : '播放'} title="播放或暂停 · 空格" disabled={!project} onClick={toggle}>
            {playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}</button>
          <button className="icon" title="下一帧 · →" aria-label="下一帧" disabled={!project} onClick={() => seek(frame + 1)}><SkipForward size={17}/></button>
        </div>
        <div className="transport-right">
          <button className={`icon ${loop ? 'toggled' : ''}`} aria-pressed={loop} title="循环选中卡片或字幕"
            aria-label="循环选区" disabled={!project || !selected && !project.subtitles.length} onClick={toggleLoop}><Repeat2 size={16}/></button>
          <button className="icon" title={muted ? '取消静音' : '静音'} aria-label={muted ? '取消静音' : '静音'}
            disabled={!project} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={16}/> : <Volume2 size={16}/>}</button>
          <span>{shape}</span>
          <button
            className={`icon ${fullscreen ? 'toggled' : ''}`}
            aria-pressed={fullscreen}
            title={fullscreen ? '退出全屏 · F / Esc' : '全屏播放 · F'}
            aria-label={fullscreen ? '退出全屏' : '全屏播放'}
            disabled={!project}
            onClick={e => { e.currentTarget.blur(); void toggleFullscreen(); }}
          >
            {fullscreen ? <Minimize size={16}/> : <Maximize size={16}/>}
          </button>
        </div>
      </div>
    </div>
  </section>;
}

