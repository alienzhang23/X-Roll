import { Check, Captions, ListOrdered, Palette, X } from 'lucide-react';
import type { AiResult } from './ai';
import { seconds, templates, timeLabel, type Project } from './model';
import { backdropPresets, fontPresets, resolveTheme, surfacePresets, themePresets } from './theme';

const captionPresetLabels = { box: '胶囊底板', clean: '电影柔影', outline: '粗描边大字' } as const;

export function AiPanel({ project, result, activeId, error, busy, select, accept, dismiss, applySetting, dismissSetting }: {
  project?: Project; result: AiResult;
  activeId?: string; error?: string; busy: boolean;
  select: (id: string) => void; accept: (id?: string) => void; dismiss: (id: string) => void;
  applySetting: (kind: 'theme' | 'chapters' | 'captionStyle') => void;
  dismissSetting: (kind: 'theme' | 'chapters' | 'captionStyle') => void;
}) {
  const recommended = result.theme ? resolveTheme(result.theme) : undefined;
  const hasGlobal = Boolean(recommended || result.chapters || result.captionStyle);
  return <section className="ai-panel" aria-label="审核编排建议">
    <div className="library-tools ai-tools">
      <span>{result.suggestions.length} 张待审核{hasGlobal ? ' · 含全局方案' : ''}</span>
      <button className="button small primary" disabled={(!result.suggestions.length && !hasGlobal) || busy}
        onClick={() => accept()}>{result.suggestions.length ? '整批接受' : '应用方案'}</button>
    </div>
    <div className="ai-items">
      {result.suggestions.length > 0 && <p className="ai-message">可在时间轴一起预览。只有已接受的片段会导出。</p>}
      {error && <p className="ai-message ai-error" role="alert">{error}</p>}
      {result.libraryError && <p className="ai-message ai-error" role="status">{result.libraryError}</p>}
      {recommended && <div className="ai-theme-card">
        <div className="ai-theme-head">
          <Palette size={14}/>
          <strong>AI 推荐视觉风格：{themePresets[recommended.preset].name}</strong>
          <span className="ai-theme-swatch" style={{ background: recommended.accent }} title={recommended.accent}/>
        </div>
        <div className="ai-theme-tags">
          <span>{surfacePresets[recommended.surfaceStyle].name}</span>
          <span>{fontPresets[recommended.fontId].name}</span>
          <span>{backdropPresets[recommended.backdrop].name.replace(/（.*）/, '')}</span>
        </div>
        {result.themeReason && <p className="ai-theme-reason">{result.themeReason}</p>}
        <div className="ai-theme-actions">
          <button type="button" className="button small" disabled={busy} onClick={() => applySetting('theme')}><Check size={13}/>仅应用风格</button>
          <button type="button" className="icon" title="忽略风格推荐" aria-label="忽略风格推荐"
            disabled={busy} onClick={() => dismissSetting('theme')}><X size={13}/></button>
        </div>
      </div>}
      {result.chapters && <div className="ai-theme-card">
        <div className="ai-theme-head">
          <ListOrdered size={14}/>
          <strong>AI 推荐章节进度轨（{result.chapters.items.length} 节）</strong>
        </div>
        <div className="ai-theme-tags">
          <span>{result.chapters.style === 'bar' ? '通栏进度条' : '悬浮胶囊'}</span>
          <span>{result.chapters.position === 'top' ? '画幅顶部' : '画幅底部'}</span>
          {result.chapters.items.slice(0, 4).map(item => <span key={item.id}>{item.title}</span>)}
          {result.chapters.items.length > 4 && <span>+{result.chapters.items.length - 4}</span>}
        </div>
        <div className="ai-theme-actions">
          <button type="button" className="button small" disabled={busy} onClick={() => applySetting('chapters')}><Check size={13}/>仅应用章节轨</button>
          <button type="button" className="icon" title="忽略章节轨推荐" aria-label="忽略章节轨推荐"
            disabled={busy} onClick={() => dismissSetting('chapters')}><X size={13}/></button>
        </div>
      </div>}
      {result.captionStyle && <div className="ai-theme-card">
        <div className="ai-theme-head">
          <Captions size={14}/>
          <strong>AI 推荐全局字幕：{captionPresetLabels[result.captionStyle.preset]}</strong>
        </div>
        <div className="ai-theme-tags">
          <span>{result.captionStyle.enabled ? '开启压制' : '关闭压制'}</span>
          <span>字号 {result.captionStyle.fontSize}</span>
          <span>底距 {result.captionStyle.bottomMargin}%</span>
          <span>{result.captionStyle.maxLines === 1 ? '单行' : '最多 2 行'}</span>
        </div>
        <div className="ai-theme-actions">
          <button type="button" className="button small" disabled={busy} onClick={() => applySetting('captionStyle')}><Check size={13}/>仅应用字幕样式</button>
          <button type="button" className="icon" title="忽略字幕样式推荐" aria-label="忽略字幕样式推荐"
            disabled={busy} onClick={() => dismissSetting('captionStyle')}><X size={13}/></button>
        </div>
      </div>}
      {result.suggestions.map(({ card, cueId }) => {
        const cue = project?.subtitles.find(item => item.id === cueId);
        const range = project && `${timeLabel(seconds(card.start, project.rate))}–${timeLabel(seconds(card.end, project.rate))}`;
        return <div className={`ai-cue ${card.id === activeId ? 'picked' : ''}`} key={card.id}>
          <button className="cue-body" aria-pressed={card.id === activeId} onClick={() => select(card.id)}>
            <time>{range} · {card.library?.name ?? templates[card.template].name}</time>
            <strong>{card.title}</strong>{cue && <span className="ai-source">{cue.text}</span>}
          </button>
          <div className="ai-actions">
            <button className="icon" title="接受这张卡片" aria-label="接受这张卡片"
              disabled={busy} onClick={() => accept(card.id)}><Check size={15}/></button>
            <button className="icon" title="丢弃这张建议" aria-label="丢弃这张建议"
              disabled={busy} onClick={() => dismiss(card.id)}><X size={14}/></button>
          </div>
        </div>;
      })}
      {result.issues.length > 0 && <details className="ai-issues" open={!result.suggestions.length}>
        <summary>{result.issues.length} 项建议未采用</summary>
        <ul>{result.issues.map((issue, index) => <li key={index}>
          第 {issue.batch} 批{issue.item ? ` · 建议 ${issue.item}` : ''}{issue.cueId ? ` · 字幕 ${issue.cueId}` : ''}
          <span>{issue.message}</span>
        </li>)}</ul>
      </details>}
    </div>
  </section>;
}

