import { ArrowLeft, Film, ImagePlus, Play, Plus, SlidersHorizontal, Volume2, X } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { LibraryClip, LibraryField, LibraryTemplate } from './animation-library';
import { defaultCaptionStyle, type CaptionBarConfig } from './captions';
import { defaultChapterBar, sortedChapters, type ChapterBarConfig } from './chapters';
import { changeTemplate, clamp, seconds, templates, timeLabel, trim, type Card, type Project } from './model';
import { isSoundPreset, soundPresets } from './sound-presets';
import { isClip, mediaClip, isTemplate, renderParameters, templateGroups } from './templates/catalog';
import type { TemplateControl, TemplateValue } from './templates/types';
import { backdropPresets, fontPresets, resolveTheme, surfacePresets, themeFromPreset, themePresets,
  type BackdropPresetId, type FontPresetId, type ProjectTheme, type SurfaceStyleId, type ThemePresetId } from './theme';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function TemplateField({ control, value, update, uploadImage }: {
  control: TemplateControl; value?: TemplateValue; update: (value: TemplateValue) => void;
  uploadImage: (file: File) => Promise<string | undefined>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const description = control.help ? <small className="field-help">{control.help}</small> : undefined;
  if (control.type === 'toggle') {
    return <label className="check"><input type="checkbox" checked={Boolean(value)}
      onChange={e => update(e.target.checked)}/>{control.label}</label>;
  }
  if (control.type === 'image') {
    const id = typeof value === 'string' ? value : '';
    const pickSingle = async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setUploading(true);
      try {
        const uploaded = await uploadImage(file);
        if (uploaded) update(uploaded);
      } finally { setUploading(false); }
    };
    return <Field label={control.label}>
      {id && <img className="asset-thumb" src={`/api/image/${id}`} alt={control.label}/>}
      <div className="asset-row">
        <button type="button" className="button small" disabled={uploading} onClick={() => picker.current?.click()}>
          <ImagePlus size={14}/>{uploading ? '上传中…' : id ? '替换图片' : '上传图片'}</button>
        {id && <button type="button" className="button small" disabled={uploading} onClick={() => update('')}>移除</button>}
      </div>
      <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp,.svg,image/svg+xml" onChange={e => void pickSingle(e)}/>
      {description}
    </Field>;
  }
  if (control.type === 'asset-list') {
    const list = Array.isArray(value) ? value : [];
    const limit = control.maxItems ?? 6;
    const pickMany = async (e: ChangeEvent<HTMLInputElement>) => {
      const files = [...(e.target.files ?? [])].slice(0, Math.max(0, limit - list.length));
      e.target.value = '';
      if (!files.length) return;
      setUploading(true);
      try {
        const next = [...list];
        for (const file of files) {
          const uploaded = await uploadImage(file);
          if (uploaded) next.push(uploaded);
        }
        if (next.length !== list.length) update(next);
      } finally { setUploading(false); }
    };
    const swapLeft = (index: number) => {
      if (index <= 0) return;
      const next = [...list];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      update(next);
    };
    return <Field label={`${control.label}（${list.length}/${limit}）`}>
      {list.length > 0 && <div className="asset-grid">
        {list.map((id, i) => <div className="asset-chip" key={`${id}:${i}`}>
          <img src={`/api/image/${id}`} alt={`素材 ${i + 1}`}/>
          <span className="asset-index">{i + 1}</span>
          <div className="asset-chip-actions">
            {i > 0 && <button type="button" className="icon" title="前移" aria-label="前移"
              onClick={() => swapLeft(i)}><ArrowLeft size={12}/></button>}
            <button type="button" className="icon" title="移除" aria-label="移除"
              onClick={() => update(list.filter((_, idx) => idx !== i))}><X size={12}/></button>
          </div>
        </div>)}
      </div>}
      <div className="asset-row">
        <button type="button" className="button small" disabled={uploading || list.length >= limit}
          onClick={() => picker.current?.click()}>
          <ImagePlus size={14}/>{uploading ? '上传中…' : list.length >= limit ? `已达上限 ${limit} 张` : '添加图片'}</button>
      </div>
      <input ref={picker} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,.svg,image/svg+xml"
        onChange={e => void pickMany(e)}/>
      {description}
    </Field>;
  }
  return <Field label={control.label}>
    {control.type === 'select' ? <select value={String(value ?? '')} onChange={e => update(e.target.value)}>
      {control.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select> : control.type === 'color' ? <input type="color" value={String(value ?? '#ffffff')}
      onChange={e => update(e.target.value)}/> : control.type === 'range' ? <input type="number"
      min={control.min} max={control.max} step={control.step} defaultValue={Number(value ?? control.min)}
      onBlur={e => {
        const next = e.currentTarget.valueAsNumber;
        const resolved = Number.isFinite(next) ? clamp(next, control.min, control.max) : Number(value ?? control.min);
        if (resolved !== value) update(resolved);
        e.currentTarget.value = String(resolved);
      }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/> :
      control.type === 'textarea' ? <textarea rows={control.rows ?? 4} maxLength={1000} defaultValue={String(value ?? '')}
        onBlur={e => { if (e.currentTarget.value !== (value ?? '')) update(e.currentTarget.value); }}/> :
        <input type="text" maxLength={1000} defaultValue={String(value ?? '')}
          onBlur={e => { if (e.currentTarget.value !== (value ?? '')) update(e.currentTarget.value); }}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>}
    {description}
  </Field>;
}

function LibraryCardEditor({ card, schema, busy, uploadImageFile, rerender }: {
  card: Card;
  schema?: Record<string, LibraryField>;
  busy: boolean;
  uploadImageFile: (file: File) => Promise<string | undefined>;
  rerender: (card: Card, nextLibrary: LibraryClip) => Promise<void> | void;
}) {
  const lib = card.library!;
  const [transparent, setTransparent] = useState(Boolean(lib.transparent));
  const [useProjectTheme, setUseProjectTheme] = useState(Boolean(lib.useProjectTheme));
  const [params, setParams] = useState(() => ({ ...lib.params }));
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const uploadTargetKey = useRef<string | null>(null);

  const pickImage = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetKey = uploadTargetKey.current;
    e.target.value = '';
    if (!file || !targetKey) return;
    setUploadingKey(targetKey);
    try {
      const id = await uploadImageFile(file);
      if (id) setParams(prev => ({ ...prev, [targetKey]: `/api/image/${id}` }));
    } finally { setUploadingKey(null); }
  };

  return <>
    <label className="check"><input type="checkbox" checked={transparent}
      onChange={e => setTransparent(e.target.checked)}/>透明叠加（保留原片）</label>
    <label className="check"><input type="checkbox" checked={useProjectTheme}
      onChange={e => setUseProjectTheme(e.target.checked)}/>跟随项目主题色</label>
    <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp,.svg,image/svg+xml"
      onChange={e => void pickImage(e)}/>
    {schema && Object.entries(schema).map(([key, field]) => {
      if (field.type === 'boolean') {
        return <label key={key} className="check"><input type="checkbox"
          checked={Boolean(params[key] ?? field.default)}
          onChange={e => setParams(prev => ({ ...prev, [key]: e.target.checked }))}/>{field.label}</label>;
      }
      if (field.type === 'number') {
        const min = field.min ?? 0;
        const max = field.max ?? 9999;
        return <Field key={key} label={field.label}><input type="number" min={min} max={max}
          value={Number(params[key] ?? field.default)}
          onChange={e => {
            const val = e.currentTarget.valueAsNumber;
            if (Number.isFinite(val)) setParams(prev => ({ ...prev, [key]: clamp(val, min, max) }));
          }}/></Field>;
      }
      if (field.type === 'strings') {
        const current = Array.isArray(params[key]) ? params[key] as string[] : (field.default as string[]);
        const count = field.count ?? current.length;
        return <Field key={key} label={`${field.label}（每行一项，共 ${count} 项）`}>
          <textarea rows={Math.min(6, Math.max(2, count))} value={current.join('\n')}
            onChange={e => {
              const lines = e.target.value.split('\n');
              const next = Array.from({ length: count }, (_, i) => (lines[i] ?? '').slice(0, field.maxLength ?? 1000));
              setParams(prev => ({ ...prev, [key]: next }));
            }}/>
        </Field>;
      }
      const isImageSlot = /(?:url|image|photo|cover|avatar|src)$/i.test(key) && !/video/i.test(key);
      return <Field key={key} label={field.label}>
        <input type="text" maxLength={field.maxLength ?? 1000} value={String(params[key] ?? field.default)}
          onChange={e => setParams(prev => ({ ...prev, [key]: e.target.value }))}/>
        {isImageSlot && <div className="asset-row">
          <button type="button" className="button small" disabled={uploadingKey === key}
            onClick={() => { uploadTargetKey.current = key; picker.current?.click(); }}>
            <ImagePlus size={14}/>{uploadingKey === key ? '上传中…' : '上传图片'}</button>
        </div>}
      </Field>;
    })}
    <div className="asset-row">
      <button type="button" className="button primary small" disabled={busy}
        onClick={() => void rerender(card, { ...lib, params, transparent, useProjectTheme })}>
        {busy ? '正在重新渲染…' : '重新渲染片段'}</button>
    </div>
  </>;
}

export function Inspector({ card, project, frame, seek, change, changeSourceVolume, changeTheme, changeChapters,
  changeCaptionStyle, uploadAsset, uploadImageFile, audition, draft,
  libraryTemplates, libraryBusy = false, rerenderLibraryCard }: {
  card?: Card; project?: Project; frame: number; seek: (frame: number) => void;
  change: (card: Card) => void; draft: boolean;
  changeSourceVolume: (volume: number) => void;
  changeTheme: (theme: ProjectTheme) => void;
  changeChapters: (chapters: ChapterBarConfig) => void;
  changeCaptionStyle: (style: CaptionBarConfig) => void;
  uploadAsset: (kind: 'image' | 'sound' | 'video', file: File, id: string) => void;
  uploadImageFile: (file: File) => Promise<string | undefined>;
  audition: (sound: NonNullable<Card['sound']>) => void;
  libraryTemplates?: LibraryTemplate[];
  libraryBusy?: boolean;
  rerenderLibraryCard?: (card: Card, nextLibrary: LibraryClip) => Promise<void> | void;
}) {
  const image = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLInputElement>(null);
  const update = (update: Partial<Card>) => { if (card) change({ ...card, ...update }); };
  const pick = (kind: 'image' | 'sound' | 'video', event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file && card) uploadAsset(kind, file, card.id);
  };
  const soundId = card?.sound?.id;
  const customSound = Boolean(soundId && !isSoundPreset(soundId));
  const template = card && templates[card.template];
  const values = card && renderParameters(card.template, card.title, card.detail, card.params);
  const sourceVolumePercent = Math.round((project?.sourceVolume ?? 1) * 100);
  const activeTheme = resolveTheme(project?.theme);
  const chapters = project?.chapters ?? defaultChapterBar();
  const chapterItems = sortedChapters(chapters.items);
  const captionStyle = project?.captionStyle ?? defaultCaptionStyle();
  const addChapter = () => {
    if (!project) return;
    const cue = project.subtitles.find(item => frame >= item.start && frame < item.end);
    const fallback = `第 ${chapters.items.length + 1} 节`;
    const rawTitle = cue?.text.replace(/\s+/g, ' ').trim().slice(0, 12) || fallback;
    const nextItem = { id: crypto.randomUUID(), title: rawTitle, start: clamp(frame, 0, project.media.frames - 1) };
    changeChapters({ ...chapters, enabled: true, items: sortedChapters([...chapters.items, nextItem]).slice(0, 12) });
  };
  return <aside className="inspector panel">
    <div className="panel-heading"><h2>属性</h2><SlidersHorizontal size={16}/></div>
    {project && <div className="project-settings">
      {project.media.audio && <div className="source-audio">
        <Field label="原片音量 %"><input key={`${project.media.id}:${sourceVolumePercent}`} type="number"
          min={0} max={100} step={1} defaultValue={sourceVolumePercent}
          onBlur={e => {
            const value = e.currentTarget.valueAsNumber;
            const percent = Number.isFinite(value) ? clamp(Math.round(value), 0, 100) : sourceVolumePercent;
            e.currentTarget.value = String(percent);
            if (percent !== sourceVolumePercent) changeSourceVolume(percent / 100);
          }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/></Field>
      </div>}
      <div className="project-theme">
        <Field label="风格预设"><select value={activeTheme.preset}
          onChange={e => changeTheme(themeFromPreset(e.target.value as ThemePresetId))}>
          {Object.values(themePresets).map(item => <option key={item.preset} value={item.preset}>{item.name}</option>)}
        </select></Field>
        <div className="fields-grid">
          <Field label="卡片材质"><select value={activeTheme.surfaceStyle}
            onChange={e => changeTheme({ ...activeTheme, surfaceStyle: e.target.value as SurfaceStyleId })}>
            {Object.values(surfacePresets).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
          <Field label="字体风格"><select value={activeTheme.fontId}
            onChange={e => changeTheme({ ...activeTheme, fontId: e.target.value as FontPresetId })}>
            {Object.values(fontPresets).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
        </div>
        <Field label="背景层"><select value={activeTheme.backdrop}
          onChange={e => changeTheme({ ...activeTheme, backdrop: e.target.value as BackdropPresetId })}>
          {Object.values(backdropPresets).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>
        <div className="fields-grid">
          <Field label="主强调色"><input type="color" value={activeTheme.accent}
            onChange={e => changeTheme({ ...activeTheme, accent: e.target.value })}/></Field>
          <Field label="卡片底色"><input type="color" value={activeTheme.surface}
            onChange={e => changeTheme({ ...activeTheme, surface: e.target.value })}/></Field>
        </div>
      </div>
      <details className="project-chapters">
        <summary>章节进度轨<span>{chapters.enabled && chapterItems.length ? `已启用 · ${chapterItems.length} 节` : '未启用'}</span></summary>
        <div className="chapters-body">
          <label className="check"><input type="checkbox" checked={chapters.enabled}
            onChange={e => changeChapters({ ...chapters, enabled: e.target.checked })}/>启用常驻章节进度轨</label>
          <div className="fields-grid">
            <Field label="样式"><select value={chapters.style}
              onChange={e => changeChapters({ ...chapters, style: e.target.value as ChapterBarConfig['style'] })}>
              <option value="bar">通栏进度条</option>
              <option value="pills">悬浮胶囊</option>
            </select></Field>
            <Field label="位置"><select value={chapters.position}
              onChange={e => changeChapters({ ...chapters, position: e.target.value as ChapterBarConfig['position'] })}>
              <option value="top">画幅顶部</option>
              <option value="bottom">画幅底部</option>
            </select></Field>
          </div>
          <button type="button" className="button small" disabled={chapters.items.length >= 12} onClick={addChapter}>
            <Plus size={14}/>在当前帧添加章节</button>
          {chapterItems.length > 0 && <div className="chapter-list">
            {chapterItems.map(item => <div className="chapter-row" key={item.id}>
              <button type="button" className="chapter-time" title="跳转到章节起点" onClick={() => seek(item.start)}>
                {timeLabel(seconds(item.start, project.rate)).slice(0, 5)}</button>
              <input type="text" maxLength={40} defaultValue={item.title}
                onBlur={e => {
                  const title = e.currentTarget.value.trim();
                  if (!title) { e.currentTarget.value = item.title; return; }
                  if (title !== item.title) {
                    changeChapters({ ...chapters, items: chapters.items.map(row => row.id === item.id ? { ...row, title } : row) });
                  }
                }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
              <button type="button" className="icon" title="删除章节" aria-label="删除章节"
                onClick={() => changeChapters({ ...chapters, items: chapters.items.filter(row => row.id !== item.id) })}>
                <X size={13}/></button>
            </div>)}
          </div>}
        </div>
      </details>
      <details className="project-captions">
        <summary>全局字幕压制<span>{captionStyle.enabled ? '已启用' : '未启用'}</span></summary>
        <div className="chapters-body">
          <label className="check"><input type="checkbox" checked={captionStyle.enabled}
            onChange={e => changeCaptionStyle({ ...captionStyle, enabled: e.target.checked })}/>启用全局字幕压制</label>
          <div className="fields-grid">
            <Field label="样式"><select value={captionStyle.preset}
              onChange={e => changeCaptionStyle({ ...captionStyle, preset: e.target.value as CaptionBarConfig['preset'] })}>
              <option value="box">胶囊底板</option>
              <option value="clean">电影柔影</option>
              <option value="outline">粗描边大字</option>
            </select></Field>
            <Field label="行数"><select value={String(captionStyle.maxLines)}
              onChange={e => changeCaptionStyle({ ...captionStyle, maxLines: Number(e.target.value) === 1 ? 1 : 2 })}>
              <option value="2">最多 2 行</option>
              <option value="1">单行</option>
            </select></Field>
          </div>
          <div className="fields-grid">
            <Field label="字号"><input key={`cap-font-${captionStyle.fontSize}`} type="number" min={28} max={76} step={2}
              defaultValue={captionStyle.fontSize}
              onBlur={e => {
                const v = e.currentTarget.valueAsNumber;
                const next = Number.isFinite(v) ? clamp(Math.round(v), 28, 76) : captionStyle.fontSize;
                e.currentTarget.value = String(next);
                if (next !== captionStyle.fontSize) changeCaptionStyle({ ...captionStyle, fontSize: next });
              }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/></Field>
            <Field label="底边距 %"><input key={`cap-margin-${captionStyle.bottomMargin}`} type="number" min={4} max={28} step={1}
              defaultValue={captionStyle.bottomMargin}
              onBlur={e => {
                const v = e.currentTarget.valueAsNumber;
                const next = Number.isFinite(v) ? clamp(Math.round(v), 4, 28) : captionStyle.bottomMargin;
                e.currentTarget.value = String(next);
                if (next !== captionStyle.bottomMargin) changeCaptionStyle({ ...captionStyle, bottomMargin: next });
              }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/></Field>
          </div>
          <small className="field-help">字幕支持 {'{重点}'}、[避坑]、&lt;推荐&gt; 语义高亮，底部章节轨开启时自动上移避让。</small>
        </div>
      </details>
    </div>}
    {!card || !project ? <div className="empty-inspector"><div className="empty-icon"><SlidersHorizontal size={21}/></div>
      <strong>选择一张卡片</strong><span>在这里编辑内容、样式和音效</span></div> :
      <div className="inspector-scroll">
        <div className="inspector-group">
          <h3>{draft ? '编辑编排草案' : card.library?.name ?? template?.name}</h3>
          {card.template === mediaClip ? <small className="field-help">{card.video ? '视频 · 静音' : '图片'} · 等比完整显示</small> :
          card.library ? <small className="field-help">{card.library.name} · v{card.library.version} · {card.library.transparent ? '透明叠加' : '全画幅插镜'}</small> :
          <Field label="模板"><select value={card.template}
            onChange={e => { if (isTemplate(e.target.value)) change(changeTemplate(card, e.target.value)); }}>
            {templateGroups.map(group => <optgroup key={group.id} label={group.name}>
              {group.templates.map(id => <option value={id} key={id}>{templates[id].name}</option>)}
            </optgroup>)}
          </select></Field>}
          {card.library ? (rerenderLibraryCard && <LibraryCardEditor
            key={`${card.id}:${card.video ?? ''}:${JSON.stringify(card.library)}`}
            card={card}
            schema={libraryTemplates?.find(item => item.id === card.library?.id && item.version === card.library?.version)?.source.parameterSchema}
            busy={libraryBusy}
            uploadImageFile={uploadImageFile}
            rerender={rerenderLibraryCard}/>) :
          template?.renderer === 'basic' ? <>
            <Field label="标题"><textarea key={card.id + '-title'} defaultValue={card.title}
            ref={node => { if (node && document.activeElement !== node) node.value = card.title; }}
            maxLength={1000} rows={2} onBlur={e => { if (e.target.value !== card.title) update({ title: e.target.value }); }}/></Field>
            <Field label="说明"><textarea key={card.id + '-detail'} defaultValue={card.detail} placeholder="可选"
            ref={node => { if (node && document.activeElement !== node) node.value = card.detail; }}
            maxLength={1000} rows={2} onBlur={e => { if (e.target.value !== card.detail) update({ detail: e.target.value }); }}/></Field>
          </> : template?.controls?.map(control => {
            const rawVal = values?.[control.key];
            const valKey = Array.isArray(rawVal) ? rawVal.join(',') : rawVal;
            return <TemplateField
              key={`${card.id}:${card.template}:${control.key}:${valKey}`} control={control} value={rawVal}
              uploadImage={uploadImageFile}
              update={value => update(control.key === template.primary ? { title: String(value) } :
                { params: { ...card.params, [control.key]: value } })}/>;
          })}
          {card.template === 'image' && <div className="asset-row">
            <button className="button small" onClick={() => image.current?.click()}><ImagePlus size={15}/>{card.image ? '替换图片' : '导入图片'}</button>
            {card.image && <button className="button small" onClick={() => update({ image: undefined })}>移除</button>}
          </div>}
          <input ref={image} type="file" hidden accept="image/png,image/jpeg,image/webp,.svg,image/svg+xml" onChange={e => pick('image', e)}/>
          {card.template === 'presenter-roam' && <>
            <small className="field-help">{card.video ? '视频源：单独素材' : '视频源：项目原片'}</small>
            <div className="asset-row">
              <button className="button small" onClick={() => video.current?.click()}><Film size={15}/>
                {card.video ? '替换小窗视频' : '选择小窗视频'}</button>
              {card.video && <button className="button small" onClick={() => update({ video: undefined })}>使用原片</button>}
            </div>
            <input ref={video} type="file" hidden accept=".mp4,.mov,.webm" onChange={e => pick('video', e)}/>
          </>}
        </div>
        <div className="inspector-group"><h3>{isClip(card.template) ? '轨道' : '样式与位置'}</h3>
          {!isClip(card.template) && <div className="fields-grid">
            {template?.renderer === 'basic' && <>
              <Field label="强调色"><input type="color" value={card.color} onChange={e => update({ color: e.target.value })}/></Field>
              <Field label="进出场"><select value={card.motion} onChange={e => update({ motion: e.target.value as Card['motion'] })}>
                <option value="slide">滑入淡出</option><option value="fade">淡入淡出</option><option value="none">无</option></select></Field>
            </>}
            <Field label="横向 %"><input type="number" min={0} max={100} value={Math.round(card.x * 100)}
              onChange={e => update({ x: Math.max(0, Math.min(100, Number(e.target.value))) / 100 })}/></Field>
            <Field label="纵向 %"><input type="number" min={0} max={100} value={Math.round(card.y * 100)}
              onChange={e => update({ y: Math.max(0, Math.min(100, Number(e.target.value))) / 100 })}/></Field>
          </div>}
          <Field label="轨道"><select value={card.track} onChange={e => update({ track: Number(e.target.value) })}>
            {project.tracks.map((name, i) => <option value={i} key={i}>{name}</option>)}</select></Field>
        </div>
        <div className="inspector-group"><h3>时间范围</h3>
          <div className="fields-grid">
            <Field label="入点帧"><input type="number" min={0} max={card.end - 1} key={card.id + '-in-' + card.start}
              defaultValue={card.start} onBlur={e => {
                const value = e.currentTarget.valueAsNumber;
                if (Number.isFinite(value)) change(trim(card, clamp(Math.round(value), 0, card.end - 1), card.end));
                e.currentTarget.value = String(Number.isFinite(value) ? clamp(Math.round(value), 0, card.end - 1) : card.start);
              }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/></Field>
            <Field label="出点帧（不含）"><input type="number" min={card.start + 1} max={project.media.frames}
              key={card.id + '-out-' + card.end} defaultValue={card.end} onBlur={e => {
                const value = e.currentTarget.valueAsNumber;
                if (Number.isFinite(value)) change(trim(card, card.start, clamp(Math.round(value), card.start + 1, project.media.frames)));
                e.currentTarget.value = String(Number.isFinite(value) ? clamp(Math.round(value), card.start + 1, project.media.frames) : card.end);
              }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/></Field>
          </div>
        </div>
        <div className="inspector-group"><h3><Volume2 size={15}/>音效</h3>
          <div className="asset-row">
            <select aria-label="卡片音效" value={customSound ? 'custom' : soundId ?? ''}
              onChange={e => {
                const id = e.target.value;
                if (id === 'custom') audio.current?.click();
                else update({ sound: isSoundPreset(id)
                  ? { id, offset: card.sound?.offset ?? 0, gain: soundPresets[id].gain, muted: false } : undefined });
              }}>
              <option value="">无</option>
              {Object.entries(soundPresets).map(([id, preset]) => <option key={id} value={id}>{preset.name}</option>)}
              <option value="custom">{customSound ? '本地音效' : '导入 WAV / MP3'}</option>
            </select>
            <button className="icon" title="试听音效" aria-label="试听音效" disabled={!card.sound}
              onClick={() => { if (card.sound) audition(card.sound); }}><Play size={14}/></button>
          </div>
          <input ref={audio} type="file" hidden accept=".wav,.mp3" onChange={e => pick('sound', e)}/>
          {card.sound && <>
            <div className="fields-grid"><Field label="偏移帧"><input type="number" min={0} max={card.end - card.start - 1}
              value={card.sound.offset} onChange={e => update({ sound: { ...card.sound!,
                offset: Math.min(card.end - card.start - 1, Math.max(0, Math.round(Number(e.target.value)))) } })}/></Field>
              <Field label="音量 %"><input type="number" min={0} max={100} value={Math.round(card.sound.gain * 100)}
                onChange={e => update({ sound: { ...card.sound!, gain: Math.max(0, Math.min(100, Number(e.target.value))) / 100 } })}/></Field></div>
            <label className="check"><input type="checkbox" checked={card.sound.muted}
              onChange={e => update({ sound: { ...card.sound!, muted: e.target.checked } })}/>将此音效静音</label>
            {customSound && <button className="button small" onClick={() => audio.current?.click()}>替换本地音效</button>}
          </>}
        </div>
      </div>}
  </aside>;
}

