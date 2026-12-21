import { Timeline as Editor, type TimelineState } from '@xzdarcy/react-timeline-editor';
import '@xzdarcy/react-timeline-editor/dist/react-timeline-editor.css';
import { AudioLines, ClipboardCopy, Magnet, Minus, Plus, Redo2, RotateCcw, Scissors, Trash2, Undo2 } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { clamp, frames, move, seconds, snap, timeLabel, trim, type Card, type Project, type Template } from './model';
import { isTemplate, templates } from './templates/catalog';

import { segments, type Edit } from './source';

type Controls = {
  modifySource: (id: string, edit: Edit) => void;
  project?: Project; pendingIds?: ReadonlySet<string>; frame: number; activeId?: string; activeTrack: number;
  selectTrack: (track: number) => void; draggingTemplate?: Template;
  seek: (frame: number) => void; select: (id: string, locate?: boolean) => void; change: (card: Card) => void;
  add: (template?: Template, frame?: number, track?: number) => void;
  addTrack: () => void; removeTrack: () => void; canAddTrack: boolean; canRemoveTrack: boolean;
  split: (id?: string) => void; copy: (id?: string) => void; remove: (id?: string) => void; undo: () => void; redo: () => void;
  canUndo: boolean; canRedo: boolean; canSplit: boolean; selected: boolean;
};

const Waveform = memo(function Waveform({ points }: { points: number[] }) {
  const shape = points.map((v, i) => `${i},${16 - v * 15}`)
    .concat(points.map((v, i) => `${i},${16 + v * 15}`).reverse()).join(' ');
  return <svg className="waveform" viewBox={`0 0 ${Math.max(1, points.length - 1)} 32`} preserveAspectRatio="none" aria-hidden="true">
    <polygon points={shape} /><path d={`M0 16H${points.length}`} />
  </svg>;
});

export function Timeline({ modifySource, project, pendingIds, frame, activeId, activeTrack, selectTrack, draggingTemplate,
  seek, select, change, add, addTrack, removeTrack, canAddTrack, canRemoveTrack,
  split, copy, remove, undo, redo, canUndo, canRedo, canSplit, selected }: Controls) {
  const timelineRef = useRef<HTMLElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const editor = useRef<TimelineState>(null);
  const area = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const [visible, setVisible] = useState(900);
  const [zoom, setZoom] = useState(1);
  const [enabled, setEnabled] = useState(true);
  const [guide, setGuide] = useState<number>();
  const guideNode = useRef<HTMLDivElement>(null);
  const alt = useRef(false);
  const [revision, refresh] = useState(0);
  const [dropPreview, setDropPreview] = useState<{ track: number; start: number; end: number; template: Template }>();
  const [hoverTrack, setHoverTrack] = useState<number>();
  const hoverTrackRef = useRef<number>(undefined);
  const movingCard = useRef<{ id: string; originTrack: number } | null>(null);
  const pendingScroll = useRef<number>(undefined);
  const [contextMenu, setContextMenu] = useState<{ cardId: string; x: number; y: number }>();
  const menuRef = useRef<HTMLDivElement>(null);

  const rate = project?.rate ?? { num: 30, den: 1 };
  const duration = project ? seconds(project.media.frames, rate) : 30;
  const basePixels = clamp((visible - 35) / Math.min(duration, 36), 10, 130);
  const pixels = basePixels * zoom;
  const tick = [0.25, .5, 1, 2, 5, 10, 15, 30, 60].find(interval => interval * pixels >= 62) ?? 60;
  const count = Math.ceil(Math.max(duration + 32 / pixels, visible / pixels) / tick);
  const trackCount = project?.tracks.length ?? 2;
  const trackOrder = useMemo(() => Array.from({ length: trackCount }, (_, i) => trackCount - 1 - i), [trackCount]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pixelsRef = useRef(pixels);
  pixelsRef.current = pixels;
  const basePixelsRef = useRef(basePixels);
  basePixelsRef.current = basePixels;

  const clips = useMemo(() => new Map(project ? segments(project).map(s => [s.id, s]) : []), [project]);
  const chosen = clips.get(activeId ?? '');
  const [drag, setDrag] = useState<{ x: number; type: 'left' | 'right'; id: string }>();
  const data = useMemo<ComponentProps<typeof Editor>['editorData']>(() => [
    ...trackOrder.map(track => ({
      id: String(track), actions: (project?.cards ?? []).filter(card => card.track === track).map(card => ({
        ...(pendingIds?.has(card.id) ? { movable: false, flexible: false } : {}),
        id: card.id, effectId: card.template, start: seconds(card.start, rate), end: seconds(card.end, rate),
      })),
    })),
    { id: 'source', actions: Array.from(clips.values(), s => ({ id: s.id, effectId: 'source',
      start: seconds(s.start, rate), end: seconds(s.end, rate), movable: false, flexible: false })) },
  // A drag mutates the library's copy of a row. Rebuild it after every completed gesture.
  ], [duration, project, pendingIds, rate, revision, trackOrder]);
  const effects = useMemo(() => Object.fromEntries([...Object.keys(templates), 'source']
    .map(id => [id, { id, name: id }])), []);
  const time = seconds(frame, rate);
  const setTime = (value: number) => seek(frames(value, rate));

  const trackAtClientY = useCallback((clientY: number) => {
    if (!area.current) return;
    const box = area.current.getBoundingClientRect();
    const scrollTop = area.current.querySelector('.timeline-editor-edit-area')?.scrollTop ?? 0;
    const rowIndex = Math.floor((clientY - box.top + scrollTop - 32) / 42);
    if (rowIndex >= 0 && rowIndex < trackCount) return trackOrder[rowIndex];
  }, [trackCount, trackOrder]);

  useLayoutEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(([event]) => setVisible(event.contentRect.width));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { alt.current = event.altKey; };
    const blur = () => { alt.current = false; };
    window.addEventListener('keydown', key); window.addEventListener('keyup', key); window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); window.removeEventListener('blur', blur);
    };
  }, []);

  useLayoutEffect(() => {
    if (pendingScroll.current !== undefined) {
      const target = pendingScroll.current;
      pendingScroll.current = undefined;
      scroll.current = target;
      editor.current?.setScrollLeft(target);
      if (guideNode.current) guideNode.current.style.translate = `-${target}px 0`;
      return;
    }
    editor.current?.setTime(time);
    const x = time * pixels;
    if (x < scroll.current || x > scroll.current + visible - 25) {
      editor.current?.setScrollLeft(Math.max(0, x - visible * .24));
    }
  }, [time, pixels, visible]);

  // Intercept Ctrl+Wheel / Alt+Wheel over timeline for cursor-anchored zoom without zooming the browser page
  useEffect(() => {
    const host = timelineRef.current;
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      if (!project || !(event.ctrlKey || event.metaKey || event.altKey)) return;
      event.preventDefault();
      event.stopPropagation();
      const nextZoom = clamp(zoomRef.current * Math.exp(-event.deltaY * 0.0022), 0.3, 14);
      if (Math.abs(nextZoom - zoomRef.current) < 0.001) return;
      const rect = area.current?.getBoundingClientRect();
      const pointerX = rect ? clamp(event.clientX - rect.left, 0, rect.width) : 0;
      const anchorTime = Math.max(0, (scroll.current + pointerX - 16) / pixelsRef.current);
      const nextPixels = basePixelsRef.current * nextZoom;
      pendingScroll.current = Math.max(0, anchorTime * nextPixels - pointerX + 16);
      setZoom(nextZoom);
    };
    host.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => host.removeEventListener('wheel', onWheel, { capture: true });
  }, [project]);

  // Keyboard zoom shortcuts (Ctrl + +, Ctrl + -, Ctrl + 0)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!project || !(event.ctrlKey || event.metaKey) ||
          (event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]')) return;
      if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        setZoom(value => clamp(value * 1.35, 0.3, 14));
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        setZoom(value => clamp(value / 1.35, 0.3, 14));
      } else if (event.key === '0') {
        event.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [project]);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setContextMenu(undefined);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(undefined);
    };
    const closeMenu = () => setContextMenu(undefined);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
    };
  }, [contextMenu]);

  useEffect(() => {
    document.body.classList.toggle('dragging-clip', hoverTrack !== undefined);
    return () => document.body.classList.remove('dragging-clip');
  }, [hoverTrack]);

  // Track pointer vertical movement while dragging an existing clip to support cross-track drops
  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      if (!movingCard.current) return;
      const nextTrack = trackAtClientY(event.clientY);
      if (nextTrack !== undefined && nextTrack !== hoverTrackRef.current) {
        hoverTrackRef.current = nextTrack;
        setHoverTrack(nextTrack);
      }
    };
    const clearMove = () => {
      if (!movingCard.current) return;
      // Leave hoverTrackRef until onActionMoveEnd fires right after pointerup
      setTimeout(() => {
        movingCard.current = null;
        hoverTrackRef.current = undefined;
        setHoverTrack(undefined);
      }, 0);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', clearMove);
    window.addEventListener('pointercancel', clearMove);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', clearMove);
      window.removeEventListener('pointercancel', clearMove);
    };
  }, [trackAtClientY]);

  const snapTargets = useCallback((excludeCardId?: string) => {
    if (!project || !enabled || alt.current) return [];
    const limit = project.media.frames;
    return [
      frame, 0, limit,
      ...(project.segments?.map(s => s.start) ?? []),
      ...project.subtitles.flatMap(s => [s.start, s.end]),
      ...project.cards.filter(other => other.id !== excludeCardId).flatMap(other => [other.start, other.end]),
    ];
  }, [enabled, frame, project]);

  function snapped(id: string, start: number, end: number, direction?: 'left' | 'right', targetTrack?: number) {
    const card = project?.cards.find(card => card.id === id);
    if (!project || !card) return;
    const limit = project.media.frames;
    const rawStart = frames(start, rate), rawEnd = frames(end, rate);
    const targets = snapTargets(id);
    const tolerance = Math.max(1, frames(8 / pixels, rate));
    if (direction === 'left') {
      const target = clamp(snap(rawStart, targets, tolerance), 0, card.end - 1);
      return { card: trim(card, target, card.end), guide: targets.includes(target) ? target : undefined };
    }
    if (direction === 'right') {
      const target = clamp(snap(rawEnd, targets, tolerance), card.start + 1, limit);
      return { card: trim(card, card.start, target), guide: targets.includes(target) ? target : undefined };
    }
    const gap = card.end - card.start;
    const left = snap(rawStart, targets.filter(target => target <= limit - gap), tolerance);
    const right = snap(rawStart + gap, targets.filter(target => target >= gap), tolerance);
    const leftHit = targets.includes(left) && left <= limit - gap;
    const rightHit = targets.includes(right) && right >= gap;
    const useRight = rightHit && (!leftHit || Math.abs(right - rawStart - gap) < Math.abs(left - rawStart));
    const track = targetTrack ?? card.track;
    return { card: move(card, useRight ? right - gap : left, track, limit),
      guide: useRight ? right : leftHit ? left : undefined };
  }

  function finish(id: string, start: number, end: number, direction?: 'left' | 'right', targetTrack?: number) {
    const result = snapped(id, start, end, direction, targetTrack);
    movingCard.current = null;
    hoverTrackRef.current = undefined;
    setHoverTrack(undefined);
    setGuide(undefined);
    refresh(value => value + 1);
    if (result) {
      if (targetTrack !== undefined) selectTrack(targetTrack);
      change(result.card);
    }
  }

  function dropStartAt(clientX: number) {
    if (!project || !area.current) return 0;
    const box = area.current.getBoundingClientRect();
    const raw = clamp(frames((clientX - box.left + scroll.current - 16) / pixels, rate), 0, Math.max(0, project.media.frames - 1));
    const targets = snapTargets();
    const tolerance = Math.max(1, frames(8 / pixels, rate));
    return clamp(snap(raw, targets, tolerance), 0, Math.max(0, project.media.frames - 1));
  }

  const button = (label: string, Icon: typeof Plus, action: () => void, disabled = false) =>
    <button className="icon" type="button" title={label} aria-label={label} disabled={disabled} onClick={action}><Icon size={16}/></button>;

  const previewRowIndex = dropPreview ? trackOrder.indexOf(dropPreview.track) : -1;
  const menuCard = contextMenu ? project?.cards.find(card => card.id === contextMenu.cardId) : undefined;
  const canSplitMenuCard = Boolean(menuCard && frame > menuCard.start && frame < menuCard.end);

  return <section ref={timelineRef} className="timeline panel" aria-label="时间轴">
    <div className="timeline-tools">
      <h2>时间轴</h2><span className="toolbar-divider"/>
      <button className="button small" type="button" title="新增 B-roll 轨道（最多 4 条）" disabled={!canAddTrack} onClick={addTrack}>+ 轨道</button>
      <button className="button small" type="button" title="移除顶部空轨道" disabled={!canRemoveTrack} onClick={removeTrack}>- 轨道</button>
      {button('拆分 · S', Scissors, () => split(), !canSplit)}
      {button('复制 · Ctrl+D', ClipboardCopy, () => copy(), !selected)}
      {button('删除 · Delete', Trash2, () => remove(), chosen ? clips.size === 1 : !selected)}
      <span className="toolbar-divider"/>
      {button('撤销 · Ctrl+Z', Undo2, undo, !canUndo)}
      {button('重做 · Ctrl+Shift+Z', Redo2, redo, !canRedo)}
      {chosen && <div className="source-settings">
        <label>片段<select aria-label="片段速度" value={chosen.speed}
          onChange={e => modifySource(chosen.id, { type: 'speed', value: Number(e.target.value), all: false })}>
          {Array.from(new Set([.5,.75,1,1.1,1.2,1.25,1.5,1.75,2,chosen.speed])).sort((a,b) => a-b)
            .map(n => <option key={n} value={n}>{n}×</option>)}
        </select></label>
        <button className="button small" title="将当前倍速应用到全部原片片段"
          onClick={() => modifySource(chosen.id, { type: 'speed', value: chosen.speed, all: true })}>全片同速</button>
        <label>音量<input aria-label="片段音量百分比" type="number" min={0} max={100}
          key={chosen.id + ':' + chosen.volume} defaultValue={Math.round(chosen.volume * 100)}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={e => {
            const n = clamp(Math.round(Number(e.target.value)), 0, 100);
            e.target.value = String(n);
            if (n !== Math.round(chosen.volume * 100)) modifySource(chosen.id, { type: 'volume', value: n / 100 });
          }}/> %</label>
        <button className="button small" aria-pressed={chosen.muted}
          onClick={() => modifySource(chosen.id, { type: 'mute' })}>{chosen.muted ? '取消静音' : '静音'}</button>
      </div>}
      <div className="spacer"/>
      <button className={`icon ${enabled ? 'toggled' : ''}`} title="吸附 · 按住 Alt 暂时关闭"
        aria-label="时间轴吸附" aria-pressed={enabled} onClick={() => setEnabled(!enabled)}><Magnet size={16}/></button>
      <span className="toolbar-divider"/>
      {button('缩小时间轴 · Ctrl+- 或 Ctrl+滚轮', Minus, () => setZoom(clamp(zoom / 1.45, 0.3, 14)), zoom <= .32)}
      <input className="zoom" aria-label="时间轴缩放" title="Ctrl+滚轮缩放时间轴" type="range" min={-3.2} max={7.1} step={.2}
        value={Math.log(zoom) / Math.log(1.45)} onChange={e => setZoom(clamp(1.45 ** Number(e.target.value), 0.3, 14))}/>
      {button('放大时间轴 · Ctrl++ 或 Ctrl+滚轮', Plus, () => setZoom(clamp(zoom * 1.45, 0.3, 14)), zoom >= 13.5)}
      {button('重置缩放 · Ctrl+0', RotateCcw, () => setZoom(1), Math.abs(zoom - 1) < 0.02)}
    </div>
    <div className="timeline-body">
      <div ref={labelsRef} className="track-labels"><span>轨道</span>
        {trackOrder.map(track => {
          const isActive = track === activeTrack;
          const isDrop = dropPreview?.track === track || hoverTrack === track;
          return <button key={track} type="button"
            className={`track-label ${isActive ? 'active' : ''} ${isDrop ? 'drop-target' : ''}`}
            title={`点击设为默认插入轨道：${project?.tracks[track] ?? `B-roll ${track + 1}`}`}
            onClick={() => selectTrack(track)}>
            <i/>{project?.tracks[track] ?? `B-roll ${track + 1}`}
          </button>;
        })}
        <span><AudioLines size={13}/>原片</span></div>
      <div ref={area} className="editor-area"
        onDragOver={e => {
          if (!project) return;
          if (!draggingTemplate && !e.dataTransfer.types.includes('application/x-xroll-template')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          const track = trackAtClientY(e.clientY);
          if (track === undefined || !draggingTemplate) { setDropPreview(undefined); return; }
          const start = dropStartAt(e.clientX);
          const end = Math.min(project.media.frames, start + frames(templates[draggingTemplate].seconds, rate));
          setDropPreview({ track, start, end, template: draggingTemplate });
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropPreview(undefined);
        }}
        onDrop={e => {
          e.preventDefault();
          const rawTemplate = e.dataTransfer.getData('application/x-xroll-template') || draggingTemplate;
          setDropPreview(undefined);
          if (!project || !isTemplate(rawTemplate)) return;
          const track = trackAtClientY(e.clientY);
          if (track === undefined) return;
          const start = dropStartAt(e.clientX);
          selectTrack(track);
          add(rawTemplate, start, track);
        }}>
        <Editor ref={editor} editorData={data} effects={effects} scale={tick} scaleWidth={tick * pixels}
          scaleSplitCount={4} startLeft={16} minScaleCount={count} maxScaleCount={count + 1} rowHeight={42}
          autoScroll autoReRender={false} onChange={() => false}
          onScroll={({ scrollLeft, scrollTop }) => {
            scroll.current = scrollLeft;
            if (guideNode.current) guideNode.current.style.translate = `-${scrollLeft}px 0`;
            if (labelsRef.current) labelsRef.current.scrollTop = scrollTop;
            setContextMenu(undefined);
          }}
          onClickTimeArea={value => { setTime(value); return false; }}
          onCursorDrag={setTime} onCursorDragEnd={setTime}
          onClickRow={(_, data) => setTime(data.time)}
          onClickAction={event => event.stopPropagation()}
          onClickActionOnly={(_, { action, time }) => {
            select(action.id, false);
            setTime(time);
          }}
          onContextMenuAction={(event, { action }) => {
            if (clips.has(action.id)) {
              setContextMenu(undefined);
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            select(action.id, false);
            if (pendingIds?.has(action.id)) { setContextMenu(undefined); return; }
            setContextMenu({
              cardId: action.id,
              x: clamp(event.clientX, 8, Math.max(8, window.innerWidth - 208)),
              y: clamp(event.clientY, 8, Math.max(8, window.innerHeight - 164)),
            });
          }}
          onActionMoveStart={({ action }) => {
            select(action.id, false);
            const card = project?.cards.find(item => item.id === action.id);
            if (card) {
              movingCard.current = { id: card.id, originTrack: card.track };
              hoverTrackRef.current = card.track;
              setHoverTrack(card.track);
            }
          }}
          onActionResizeStart={({ action }) => select(action.id, false)}
          onActionMoving={({ action, start, end }) => setGuide(snapped(action.id, start, end, undefined, hoverTrackRef.current)?.guide)}
          onActionResizing={({ action, start, end, dir }) => setGuide(snapped(action.id, start, end, dir)?.guide)}
          onActionMoveEnd={({ action, start, end }) => finish(action.id, start, end, undefined, hoverTrackRef.current)}
          onActionResizeEnd={({ action, start, end, dir }) => finish(action.id, start, end, dir)}
          getScaleRender={value => <span>{tick < 1 ? timeLabel(value).slice(0, -1) : timeLabel(value).slice(0, 5)}</span>}
          getActionRender={action => {
            const s = clips.get(action.id);
            if (s && project) {
              const wave = project.media.waveform;
              const scale = wave.length / seconds(project.originalFrames ?? project.media.frames, rate);
              return <div className={'source-clip' + (chosen === s ? ' selected' : '')}
                title={`${project.media.name} · ${s.from.toFixed(3)}–${s.to.toFixed(3)} 秒 · 拖动两端调整切点`}>
                <Waveform points={wave.slice(Math.floor(s.from * scale), Math.ceil(s.to * scale))}/>
                <span>{s.speed}× · {s.muted ? '静音' : project.media.name}</span>
                {(['left','right'] as const).map(type => <i key={type} className={'source-edge ' + type}
                  onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
                  onPointerDown={e => {
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    select(s.id, false);
                    setDrag({ x: e.clientX, type, id: s.id });
                  }}
                  onPointerMove={e => {
                    if (drag?.id === s.id && drag.type === type)
                      setGuide(clamp((type === 'left' ? s.start : s.end) + frames((e.clientX - drag.x) / pixels, rate), 0, project.media.frames));
                  }}
                  onPointerCancel={() => { setDrag(undefined); setGuide(undefined); }}
                  onPointerUp={e => {
                    if (drag?.id !== s.id || drag.type !== type) return;
                    modifySource(s.id, { type, delta: frames((e.clientX - drag.x) / pixels, rate) });
                    setDrag(undefined); setGuide(undefined);
                  }}/>)}
              </div>;
            }
            const card = project?.cards.find(card => card.id === action.id);
            const group = card && templates[card.template].group;
            return <div className={`clip clip-${action.effectId} clip-group-${group ?? 'basic'} ${activeId === action.id ? 'selected' : ''}`}>
              {pendingIds?.has(action.id) && '待审核 · '}{card && (card.title || templates[card.template].name)}
            </div>;
          }}/>
        {dropPreview && previewRowIndex >= 0 && <div className="drop-preview" style={{
          top: 32 + previewRowIndex * 42 + 5,
          left: 16 + seconds(dropPreview.start, rate) * pixels - scroll.current,
          width: Math.max(28, seconds(dropPreview.end - dropPreview.start, rate) * pixels),
        }}><span>{templates[dropPreview.template].name.split(' · ').at(-1)}</span></div>}
        {guide !== undefined && <div ref={guideNode} className="snap-guide"
          style={{ left: 16 + seconds(guide, rate) * pixels, translate: `-${scroll.current}px 0` }}>
          <span>{timeLabel(seconds(guide, rate))}</span></div>}
      </div>
    </div>
    {contextMenu && menuCard && createPortal(
      <div ref={menuRef} className="timeline-context-menu" role="menu" aria-label="卡片操作菜单"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        onContextMenu={event => event.preventDefault()}>
        <div className="timeline-context-menu-title">{menuCard.title || templates[menuCard.template].name}</div>
        <button type="button" role="menuitem" onClick={() => { copy(menuCard.id); setContextMenu(undefined); }}>
          <ClipboardCopy size={14}/><span>复制卡片</span><kbd>Ctrl+D</kbd>
        </button>
        <button type="button" role="menuitem" disabled={!canSplitMenuCard}
          onClick={() => { split(menuCard.id); setContextMenu(undefined); }}>
          <Scissors size={14}/><span>在播放头拆分</span><kbd>S</kbd>
        </button>
        <div className="timeline-context-menu-sep" role="separator"/>
        <button type="button" role="menuitem" className="danger"
          onClick={() => { remove(menuCard.id); setContextMenu(undefined); }}>
          <Trash2 size={14}/><span>删除卡片</span><kbd>Del</kbd>
        </button>
      </div>,
      document.body,
    )}
  </section>;
}
