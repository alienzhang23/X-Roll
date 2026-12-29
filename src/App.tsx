import { ArrowUpRight, AudioLines, BarChart2, BookOpen, Clapperboard, Columns2, Download, FileText, FolderOpen, Hash, Image, Layers3, ListChecks, Pencil, Plus, Save, Type, Upload, UserCheck, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { importLabel, jobStages, request, upload, uploadVideo } from './api';
import { AiPanel } from './AiPanel';
import type { AiResult } from './ai';
import { exportFormats, isExportFormat, type ExportFormat, type Mp4Encoder } from './export-formats';
import { Inspector } from './Inspector';
import { requestSeek, type SeekTarget } from './preview-sync';
import { useSegmentPreview } from './useSegmentPreview';
import { Preview } from './Preview';
import { SubtitleRecognition } from './SubtitleRecognition';
import { editSource, segments, sourceTime, sourceSubtitles, type Segment, type Edit, importTimeline } from './source';
import { Timeline } from './Timeline';
import { templateGroups } from './templates/catalog';
import { MotionConnection, motionSite } from './MotionConnection';
import { libraryFormat, type LibraryCatalog, type LibraryClip, type LibraryTemplate } from './animation-library';
import { LibraryTemplatePreview, NativeTemplatePreview } from './TemplatePreview';
import { useAgentBridge } from './useAgentBridge';
import { active, addTrack, canRemoveTopTrack, clamp, MAX_TRACKS, move, newCard, newProject, parseSrt, playbackFrame,
  frames, removeTrack, seconds, soundEvents, split, templates, timeLabel, type Card, type Project, type Subtitle, type Template,
  type VideoImportProgress } from './model';
import type { CaptionBarConfig } from './captions';
import type { ChapterBarConfig } from './chapters';
import type { ProjectTheme } from './theme';
import type { ExportJob } from '../server/export';

const storageKey = 'xroll.project.v1';
const legacyStorageKey = 'cueroll.project.v1';
type History = { previous: Project[]; current?: Project; next: Project[] };
const blank: History = { previous: [], next: [] };
const templateIcons = {
  headline: Type, highlight: AudioLines, image: Image,
  'core-metric': Hash, 'core-ranking': BarChart2, 'core-checklist': ListChecks,
  'core-nametag': UserCheck, 'core-term': BookOpen, 'core-media-compare': Columns2,
  'presenter-roam': Layers3,
  'core-chapter': FileText, 'core-arrow': ArrowUpRight, 'core-pop': Image, 'core-split': Columns2,
};
const done = (job?: ExportJob) => !job || ['done', 'cancelled', 'error'].includes(job.stage);

function restored(review: boolean): History {
  try {
    const saved = review ? sessionStorage.getItem(storageKey) :
      localStorage.getItem(storageKey) ?? localStorage.getItem(legacyStorageKey);
    return saved ? { ...blank, current: JSON.parse(saved) } : blank;
  } catch { return blank; }
}

export function App({ review = false, initialProject, session }: {
  review?: boolean; initialProject?: Project; session?: string;
}) {
  const [history, setHistory] = useState<History>(() =>
    initialProject ? { ...blank, current: initialProject } : restored(review));
  const project = history.current;
  const [frame, setFrame] = useState(0);
  const [captionId, setCaptionId] = useState<string>();
  const [editingCueId, setEditingCueId] = useState<string>();
  const [activeId, setActiveId] = useState<string>();
  const [activeTrack, setActiveTrack] = useState(0);
  const [draggingTemplate, setDraggingTemplate] = useState<Template>();
  const [activeTab, setTab] = useState<'subtitles' | 'templates' | 'review'>('subtitles');
  const [aiResult, setAiResult] = useState<AiResult>();
  const [aiError, setAiError] = useState<string>();
  const [draftId, setDraftId] = useState<string>();
  const hasReview = Boolean(aiResult?.suggestions.length || aiResult?.theme || aiResult?.chapters || aiResult?.captionStyle);
  const tab = activeTab === 'review' && !hasReview ? 'subtitles' : activeTab;
  const [selectedTemplate, setTemplate] = useState<Template>('headline');
  const [templateSource, setTemplateSource] = useState<'native' | 'library'>('native');
  const [templateSearch, setTemplateSearch] = useState('');
  const [libraryCatalog, setLibraryCatalog] = useState<Omit<LibraryCatalog, 'templates'> & { templates: (LibraryTemplate & { nativeId?: Template })[] }>();
  const [libraryRefresh, refreshLibrary] = useState(0);
  const forceLibrarySync = useRef(false);
  const [sample, setSample] = useState<{ native: Template } | { library: LibraryTemplate }>();
  const [kitFilter, setKitFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [libraryTransparent, setLibraryTransparent] = useState(false);
  const [libraryUseTheme, setLibraryUseTheme] = useState(false);
  const [insertingLibrary, setInsertingLibrary] = useState(false);
  const [loop, setLoop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<VideoImportProgress>();
  const importStatus = importProgress ? importLabel(importProgress) : undefined;
  const [job, setJob] = useState<ExportJob>();
  const [exportFormat, setExportFormat] = useState<ExportFormat>('mp4');
  const [preferHardware, setPreferHardware] = useState(true);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(true);
  const video = useRef<HTMLVideoElement>(null);
  const mediaPicker = useRef<HTMLInputElement>(null);
  const subtitlePicker = useRef<HTMLInputElement>(null);
  const projectPicker = useRef<HTMLInputElement>(null);
  const exportDialog = useRef<HTMLDialogElement>(null);
  const soundInstances = useRef(new Set<HTMLAudioElement>());
  const lastSoundFrame = useRef(-1);
  const seekTarget = useRef<SeekTarget>(undefined);
  const seekStarted = useRef<number | undefined>(undefined);
  const mediaId = project?.media.id;
  const preview = useSegmentPreview(project, playing);
  const [ready, setReady] = useState(!initialProject);
  useEffect(() => {
    const player = video.current;
    if (ready || !player) return;
    const loaded = () => setReady(true);
    if (player.readyState >= 2) loaded();
    else player.addEventListener('loadeddata', loaded);
    return () => player.removeEventListener('loadeddata', loaded);
  }, [mediaId, preview.url, ready]);
  const selectedKit = libraryCatalog?.kits?.find(k => k.id + '@' + k.version === kitFilter);
  const kitRef = useMemo(() => selectedKit ? { id: selectedKit.id, version: selectedKit.version } : undefined, [selectedKit]);
  const libraryItems = libraryCatalog?.templates ?? [];
  const present = new Set(libraryItems.map(t => t.category));
  const categories = [...new Set([...(libraryCatalog?.categories ?? []), ...present])].filter(c => present.has(c));
  const libraryTags = [...new Set(libraryItems.flatMap(t => t.tags))];
  const previewPanel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (sample && 'library' in sample) previewPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [sample]);
  const sampleFormat = libraryFormat(project?.width ?? 16, project?.height ?? 9);
  const searchTerms = templateSearch.toLocaleLowerCase().trim().split(/\s+/);
  const matchesTemplate = (...fields: (string | undefined)[]) => {
    const text = fields.join(' ').toLocaleLowerCase();
    return searchTerms.every(term => text.includes(term));
  };
  useEffect(() => {
    if (tab !== 'templates' || templateSource !== 'library') return;
    const controller = new AbortController();
    const force = forceLibrarySync.current;
    forceLibrarySync.current = false;
    request<NonNullable<typeof libraryCatalog>>('/api/library/templates' + (force ? '?refresh=1' : ''), { signal: controller.signal })
      .then(setLibraryCatalog).catch((error: Error) => {
        if (!controller.signal.aborted) setLibraryCatalog({ templates: [], error: error.message });
      });
    return () => controller.abort();
  }, [tab, templateSource, libraryRefresh]);
  const selected = project?.cards.find(card => card.id === activeId);
  const draft = tab === 'review' ? aiResult?.suggestions.find(item => item.card.id === draftId)?.card : undefined;
  const hasSelectedLibraryCard = Boolean((draft ?? selected)?.library);
  useEffect(() => {
    if (!hasSelectedLibraryCard || libraryCatalog) return;
    const controller = new AbortController();
    request<NonNullable<typeof libraryCatalog>>('/api/library/templates', { signal: controller.signal })
      .then(setLibraryCatalog).catch((error: Error) => {
        if (!controller.signal.aborted) setLibraryCatalog({ templates: [], error: error.message });
      });
    return () => controller.abort();
  }, [hasSelectedLibraryCard, libraryCatalog]);
  const pendingIds = useMemo(() => tab === 'review' && aiResult
    ? new Set(aiResult.suggestions.map(item => item.card.id)) : undefined, [tab, aiResult]);
  const previewProject = useMemo(() => {
    if (!project) return undefined;
    return tab === 'review' && aiResult
      ? {
          ...project,
          cards: [...project.cards, ...aiResult.suggestions.map(item => item.card)],
          ...(aiResult.theme ? { theme: aiResult.theme } : {}),
          ...(aiResult.chapters ? { chapters: aiResult.chapters } : {}),
          ...(aiResult.captionStyle ? { captionStyle: aiResult.captionStyle } : {}),
        }
      : project;
  }, [project, tab, aiResult]);
  const caption = project?.subtitles.find(cue => cue.id === captionId);

  const timelineSounds = useMemo(() => soundEvents(previewProject?.cards ?? []), [previewProject?.cards]);
  const activeCaption = project?.subtitles.find(cue => frame >= cue.start && frame < cue.end);
  const targetTrack = project ? Math.min(activeTrack, project.tracks.length - 1) : 0;
  const source = project && segments(project).find(s => s.id === activeId && !draft);
  const loopRange = draft ?? selected ?? source ?? caption ?? project?.subtitles.find(cue => frame >= cue.start && frame < cue.end);
  const currentSource = useRef<Segment | undefined>(undefined);
  function modifySource(id: string, edit: Edit) {
    if (!project) return;
    try {
      const next = editSource(project, id, edit);
      if (next === project) return;
      video.current?.pause();
      silence();
      commit(current => current === project ? next : current);
      setActiveId(edit.type === 'split' ? edit.id : edit.type === 'delete' ? undefined : id);
    } catch (e) { showError(e); }
  }
  const canSplit = source ? frame > source.start && frame < source.end : Boolean(selected && frame > selected.start && frame < selected.end);
  const showError = (error: unknown) => setMessage(error instanceof Error ? error.message : String(error));

  useEffect(() => {
    setAiResult(undefined); setDraftId(undefined); setAiError(undefined);
  }, [mediaId, project?.subtitles]);

  useEffect(() => {
    if (!project) return;
    try { (review ? sessionStorage : localStorage).setItem(storageKey, JSON.stringify(project)); setSaved(true); }
    catch { setSaved(false); }
  }, [project, review]);

  const commit = useCallback((update: (project: Project) => Project) => {
    setHistory(state => {
      if (!state.current) return state;
      const current = update(state.current);
      if (current === state.current) return state;
      return { current, previous: [...state.previous.slice(-79), state.current], next: [] };
    });
  }, []);

  function change(card: Card) {
    if (pendingIds?.has(card.id)) {
      editDraft(card.id, () => card);
      return;
    }
    commit(current => {
      const previous = current.cards.find(item => item.id === card.id);
      if (!previous || JSON.stringify(previous) === JSON.stringify(card)) return current;
      return { ...current, cards: current.cards.map(item => item.id === card.id ? card : item) };
    });
  }

  function editDraft(id: string, update: (card: Card) => Card) {
    setAiResult(result => result && { ...result, suggestions: result.suggestions.map(item =>
      item.card.id === id ? { ...item, card: update(item.card) } : item) });
  }

  function selectDraft(id: string) {
    const item = aiResult?.suggestions.find(item => item.card.id === id);
    if (!item) return;
    video.current?.pause();
    setActiveId(undefined);
    setDraftId(id);
    setCaptionId(item.cueId);
    seek(item.card.start);
  }

  function dismissDraft(id: string) {
    setAiResult(result => {
      const suggestions = result?.suggestions.filter(item => item.card.id !== id);
      return result && suggestions?.length ? { ...result, suggestions } : undefined;
    });
    if (draftId === id) setDraftId(undefined);
  }

  function hasRemainingReview(result: AiResult) {
    return Boolean(result.suggestions.length || result.theme || result.chapters || result.captionStyle);
  }

  function applyAiSetting(kind: 'theme' | 'chapters' | 'captionStyle') {
    const value = aiResult?.[kind];
    if (!project || !value) return;
    commit(current => JSON.stringify(current[kind]) === JSON.stringify(value) ? current : { ...current, [kind]: value });
    setAiResult(result => {
      if (!result) return undefined;
      const next: AiResult = { ...result, [kind]: undefined, ...(kind === 'theme' ? { themeReason: undefined } : {}) };
      return hasRemainingReview(next) ? next : undefined;
    });
  }

  function dismissAiSetting(kind: 'theme' | 'chapters' | 'captionStyle') {
    setAiResult(result => {
      if (!result) return undefined;
      const next: AiResult = { ...result, [kind]: undefined, ...(kind === 'theme' ? { themeReason: undefined } : {}) };
      return hasRemainingReview(next) ? next : undefined;
    });
  }

  function acceptAi(id?: string) {
    if (!project) return;
    const cards = aiResult?.suggestions.filter(item => !id || item.card.id === id).map(item => item.card) ?? [];
    const applyTheme = !id ? aiResult?.theme : undefined;
    const applyChapters = !id ? aiResult?.chapters : undefined;
    const applyCaptionStyle = !id ? aiResult?.captionStyle : undefined;
    if (!cards.length && !applyTheme && !applyChapters && !applyCaptionStyle) return;
    if (project.cards.length + cards.length > 1000) {
      setAiError('接受后卡片会超过项目上限，请逐张接受。');
      return;
    }
    const accepted = new Set(cards.map(card => card.id));
    commit(current => {
      const additions = cards.filter(card => !current.cards.some(existing => existing.id === card.id));
      const nextTheme = applyTheme && JSON.stringify(current.theme) !== JSON.stringify(applyTheme) ? applyTheme : current.theme;
      const nextChapters = applyChapters && JSON.stringify(current.chapters) !== JSON.stringify(applyChapters) ? applyChapters : current.chapters;
      const nextCaptionStyle = applyCaptionStyle && JSON.stringify(current.captionStyle) !== JSON.stringify(applyCaptionStyle) ? applyCaptionStyle : current.captionStyle;
      if (!additions.length && nextTheme === current.theme && nextChapters === current.chapters && nextCaptionStyle === current.captionStyle) return current;
      return {
        ...current,
        theme: nextTheme,
        chapters: nextChapters,
        captionStyle: nextCaptionStyle,
        cards: additions.length ? [...current.cards, ...additions] : current.cards,
      };
    });
    setAiResult(result => {
      if (!result) return undefined;
      const next: AiResult = {
        ...result,
        suggestions: result.suggestions.filter(item => !accepted.has(item.card.id)),
        ...(applyTheme ? { theme: undefined, themeReason: undefined } : {}),
        ...(applyChapters ? { chapters: undefined } : {}),
        ...(applyCaptionStyle ? { captionStyle: undefined } : {}),
      };
      return hasRemainingReview(next) ? next : undefined;
    });
    setAiError(undefined);
    if (cards.length && (!draftId || accepted.has(draftId))) {
      setDraftId(undefined);
      const card = cards.find(item => item.id === draftId) ?? cards[0];
      setActiveId(card.id);
      if (!active(card, frame)) seek(card.start);
    }
  }

  function undo() {
    setHistory(state => {
      const previous = state.previous.at(-1);
      return previous && state.current ? { current: previous,
        previous: state.previous.slice(0, -1), next: [state.current, ...state.next] } : state;
    });
  }
  function redo() {
    setHistory(state => {
      const next = state.next[0];
      return next && state.current ? { current: next, previous: [...state.previous, state.current], next: state.next.slice(1) } : state;
    });
  }

  const silence = useCallback(() => {
    soundInstances.current.forEach(audio => audio.pause());
    soundInstances.current.clear();
  }, []);

  const seek = useCallback((target: number) => {
    if (!project || !video.current) return;
    const element = video.current;
    const next = clamp(target, 0, project.media.frames - 1);
    // Async insertions may complete after the player has switched to the cut timeline.
    const clip = element.dataset.timeline === 'cut' ? undefined : project.segments?.find(s => s.end > next);
    currentSource.current = clip;
    element.playbackRate = clip?.speed ?? 1;
    if (clip) element.volume = clip.muted ? 0 : (project.sourceVolume ?? 1) * clip.volume;
    const time = clip ? sourceTime(clip, next) : seconds(next + .1, project.rate);
    if (!element.seeking) seekStarted.current = performance.now();
    seekTarget.current = requestSeek(element, next, time);
    lastSoundFrame.current = next - 1;
    silence();
    setFrame(next);
  }, [project?.media.frames, project?.rate, project?.segments, project?.sourceVolume, preview.url, silence]);

  useEffect(() => {
    if (!project || !video.current) return;
    video.current.pause();
    setPlaying(false);
    seek(frame);
  }, [mediaId, project?.segments, preview.url]);

  const audition = useCallback((sound: { id: string; gain: number }) => {
    const audio = new Audio(`/api/sound/${sound.id}`);
    audio.volume = sound.gain;
    soundInstances.current.add(audio);
    const remove = () => soundInstances.current.delete(audio);
    audio.addEventListener('ended', remove, { once: true });
    audio.addEventListener('error', remove, { once: true });
    void audio.play().catch(remove);
  }, []);

  useEffect(() => {
    if (!project || !video.current) return;
    const element = video.current;
    let callback = 0;
    let videoCallback = 0;
    const position = (time: number) => {
      const s = currentSource.current;
      return s ? s.start + Math.floor((time - s.from) / (s.to - s.from) * (s.end - s.start) + .00001)
        : playbackFrame(time, project.rate);
    };
    const update = (now: number) => {
      if (element.seeking || seekTarget.current?.queued) return;
      setFrame(clamp(position(now), currentSource.current?.start ?? 0, (currentSource.current?.end ?? project.media.frames) - 1));
    };
    const videoFrame: VideoFrameRequestCallback = (_, metadata) => {
      if (playing) update(metadata.mediaTime);
      videoCallback = element.requestVideoFrameCallback(videoFrame);
    };
    if ('requestVideoFrameCallback' in element) videoCallback = element.requestVideoFrameCallback(videoFrame);
    const seeked = () => {
      if (element.seeking) return;
      const target = seekTarget.current;
      if (!target) return update(element.currentTime);
      seekStarted.current = performance.now();
      seekTarget.current = target.queued ? requestSeek(element, target.frame, target.time) : undefined;
      setFrame(target.frame);
    };
    const tick = () => {
      // Some decoders never emit seeked after a cancelled range request.
      // Reopen the same local source once, preserving the latest drag position.
      const target = seekTarget.current;
      if (element.seeking && target && seekStarted.current !== undefined &&
          performance.now() - seekStarted.current > 4000) {
        seekStarted.current = undefined;
        const resume = !element.paused;
        const speed = element.playbackRate;
        element.load();
        element.playbackRate = speed;
        element.currentTime = target.time;
        target.queued = false;
        if (resume) void element.play().catch(showError);
      }
      if (!element.seeking && seekTarget.current?.queued) seeked();
      if (!element.seeking && (!element.paused || element.ended && loop && loopRange)) {
        const next = position(element.currentTime);
        const clip = currentSource.current;
        if (loop && loopRange && next >= loopRange.end) {
          seek(loopRange.start);
          if (element.paused) void element.play().catch(showError);
        } else if (clip && next >= clip.end) {
          if (clip.end < project.media.frames) {
            const following = project.segments?.find(s => s.start === clip.end);
            if (following && following.from === clip.to) {
              currentSource.current = following;
              element.playbackRate = following.speed;
              element.volume = following.muted ? 0 : (project.sourceVolume ?? 1) * following.volume;
              setFrame(following.start);
            } else seek(clip.end);
          }
          else { element.pause(); setFrame(clip.end - 1); }
        } else if (!element.paused) {
          if (typeof element.requestVideoFrameCallback !== 'function') update(element.currentTime);
          if (!muted) {
            const last = lastSoundFrame.current;
            for (const sound of timelineSounds) {
              if (sound.frame > last && sound.frame <= next) audition(sound);
            }
          }
          lastSoundFrame.current = next;
        }
      }
      callback = requestAnimationFrame(tick);
    };
    element.addEventListener('seeked', seeked);
    callback = requestAnimationFrame(tick);
    return () => {
      element.removeEventListener('seeked', seeked);
      cancelAnimationFrame(callback);
      if (videoCallback) element.cancelVideoFrameCallback(videoCallback);
    };
  }, [mediaId, project?.rate, project?.media.frames, playing, loop, loopRange, muted, timelineSounds, seek, audition]);

  function select(id: string, locate = true) {
    if (pendingIds?.has(id)) { selectDraft(id); return; }
    setDraftId(undefined);
    setActiveId(id);
    const card = project?.cards.find(card => card.id === id);
    if (locate && !playing && card && !active(card, frame)) seek(card.start);
  }
  function goTo(cue: Subtitle) { setDraftId(undefined); setCaptionId(cue.id); setActiveId(undefined); seek(cue.start); }
  function add(template = selectedTemplate, at?: number, track = targetTrack, cue = caption) {
    if (!project) return;
    const card = newCard(project, template, at ?? frame, at === undefined ? cue : undefined, track);
    commit(current => ({ ...current, cards: [...current.cards, card] }));
    setDraftId(undefined);
    setActiveId(card.id);
    seek(card.start);
  }
  async function addLibrary(template: LibraryTemplate & { nativeId?: Template }) {
    if (!project || insertingLibrary) return;
    if (!kitRef && template.nativeId) { setTemplate(template.nativeId); add(template.nativeId); return; }
    const start = caption?.start ?? frame;
    const end = caption?.end ?? Math.min(project.media.frames, start + frames(template.source.durationInFrames / 30, project.rate));
    setInsertingLibrary(true);
    try {
      const card = await request<Card>('/api/library/insert', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template: { id: template.id, version: template.version },
          kit: kitRef,
          mediaId: project.media.id,
          start,
          end,
          track: targetTrack,
          transparent: libraryTransparent,
          useProjectTheme: libraryUseTheme,
          theme: project.theme,
        }),
      });
      commit(current => current.media.id === project.media.id
        ? { ...current, cards: [...current.cards, { ...card, track: Math.min(card.track, current.tracks.length - 1) }] } : current);
      if (video.current?.dataset.mediaId === project.media.id) {
        setDraftId(undefined);
        setActiveId(card.id);
        seek(card.start);
      }
    } catch (error) { showError(error); }
    finally { setInsertingLibrary(false); }
  }
  async function rerenderLibraryCard(card: Card, nextLibrary: LibraryClip) {
    if (!project || insertingLibrary) return;
    setInsertingLibrary(true);
    try {
      const isBackgroundOnly = nextLibrary.assetKind === 'background';
      const rendered = await request<Card>('/api/library/insert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isBackgroundOnly
            ? { background: nextLibrary.background ?? { id: nextLibrary.id, version: nextLibrary.version } }
            : { template: { id: nextLibrary.id, version: nextLibrary.version }, ...(nextLibrary.background ? { background: nextLibrary.background } : {}) }),
          ...(nextLibrary.kit ? { kit: nextLibrary.kit } : {}),
          ...(nextLibrary.font ? { font: nextLibrary.font } : {}),
          ...(nextLibrary.style ? { style: nextLibrary.style } : {}),
          ...(nextLibrary.backgroundParams ? { backgroundParams: nextLibrary.backgroundParams } : {}),
          mediaId: project.media.id,
          start: card.start,
          end: card.end,
          track: card.track,
          params: nextLibrary.params,
          transparent: Boolean(nextLibrary.transparent),
          useProjectTheme: Boolean(nextLibrary.useProjectTheme),
          theme: project.theme,
        }),
      });
      if (video.current?.dataset.mediaId === project.media.id) {
        change({
          ...card,
          video: rendered.video,
          library: rendered.library,
          origin: card.start,
          animationEnd: card.end,
        });
      }
    } catch (error) { showError(error); }
    finally { setInsertingLibrary(false); }
  }
  function resolveCard(id?: string) {
    return typeof id === 'string' ? project?.cards.find(card => card.id === id) : selected;
  }
  function cut(id?: string) {
    if (!id && source) return modifySource(source.id, { type: 'split', frame, id: 'src-' + crypto.randomUUID() });
    const target = resolveCard(id);
    if (!target) return;
    const parts = split(target, frame);
    if (!parts) return;
    commit(current => ({ ...current, cards: current.cards.flatMap(card => card.id === target.id ? parts : [card]) }));
    setActiveId(parts[1].id);
  }
  function copy(id?: string) {
    const target = resolveCard(id);
    if (!target || !project) return;
    const duplicate = { ...move(target, target.end, target.track, project.media.frames), id: crypto.randomUUID() };
    commit(current => ({ ...current, cards: [...current.cards, duplicate] }));
    setActiveId(duplicate.id);
    seek(duplicate.start);
  }
  function remove(id?: string) {
    if (!id && source) return modifySource(source.id, { type: 'delete' });
    const target = resolveCard(id);
    if (!target) return;
    commit(current => ({ ...current, cards: current.cards.filter(card => card.id !== target.id) }));
    if (activeId === target.id) setActiveId(undefined);
  }
  function toggle() {
    const element = video.current;
    if (!element || !project) return;
    if (!element.paused) { element.pause(); silence(); return; }
    if (loop && loopRange && (frame < loopRange.start || frame >= loopRange.end)) seek(loopRange.start);
    else if (element.ended || (project.segments && frame === project.media.frames - 1)) seek(0);
    void element.play().catch(showError);
  }
  function toggleLoop() {
    const range = loopRange ?? project?.subtitles[0];
    if (!range) return;
    if (!loop) {
      if (!loopRange && 'text' in range) setCaptionId(range.id);
      if (frame < range.start || frame >= range.end) seek(range.start);
    }
    setLoop(!loop);
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!project || exportDialog.current?.open ||
          (event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]')) return;
      if (event.code === 'Space' && (event.target as HTMLElement | null)?.closest('button,a')) return;
      const meta = event.ctrlKey || event.metaKey;
      const char = event.key.toLowerCase();
      if (event.altKey && selected && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        change(move(selected, selected.start + (event.key === 'ArrowLeft' ? -1 : 1), selected.track, project.media.frames));
        return;
      }
      if (event.altKey && selected && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        const nextTrack = clamp(selected.track + (event.key === 'ArrowUp' ? 1 : -1), 0, project.tracks.length - 1);
        if (nextTrack !== selected.track) {
          setActiveTrack(nextTrack);
          change(move(selected, selected.start, nextTrack, project.media.frames));
        }
        return;
      }
      const action = meta && char === 'z' ? (event.shiftKey ? redo : undo) : meta && char === 'y' ? redo
        : meta && char === 'd' ? () => copy() : event.code === 'Space' ? toggle : event.key === 'ArrowLeft' ? () => seek(frame - 1)
          : event.key === 'ArrowRight' ? () => seek(frame + 1) : event.key === 'Delete' ? () => remove() : !meta && char === 's' ? () => cut() : undefined;
      if (action) { event.preventDefault(); action(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  function open(project: Project) {
    video.current?.pause();
    silence();
    seekTarget.current = undefined;
    lastSoundFrame.current = -1;
    setHistory({ ...blank, current: project });
    setFrame(0); setCaptionId(undefined); setActiveId(undefined); setLoop(false); setPlaying(false);
    if (project.media.id === mediaId && video.current) video.current.currentTime = 0;
    setTab('subtitles');
  }

  async function picked(kind: 'media' | 'subtitles' | 'project', event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    const file = files.find(f => f.name.toLowerCase() === 'timeline.json') ?? files[0];
    event.target.value = '';
    if (!file) return;
    setMessage('');
    setBusy(true);
    try {
      if (kind === 'media') {
        setImportProgress({ stage: 'upload' });
        open(newProject(await uploadVideo(file, setImportProgress)));
      }
      if (kind === 'subtitles' && project) {
        const buffer = await file.arrayBuffer();
        const raw = new Uint8Array(buffer);
        const decoder = raw[0] === 255 && raw[1] === 254 ? new TextDecoder('utf-16le') :
          raw[0] === 254 && raw[1] === 255 ? new TextDecoder('utf-16be') : new TextDecoder('utf-8', { fatal: true });
        let text: string;
        try { text = decoder.decode(buffer); } catch { text = new TextDecoder('gb18030').decode(buffer); }
        const subtitles = parseSrt(text, project.rate, project.media.frames);
        commit(current => current.media.id === project.media.id ? { ...current, subtitles } : current);
        setCaptionId(undefined); setTab('subtitles');
      }
      if (kind === 'project') {
        let imported = JSON.parse(await file.text());
        const rough = Boolean(imported?.clips && imported.source);
        const transcript = files.find(f => f.name.toLowerCase() === 'transcript.json');
        if (files.length > 1 && (!rough || !transcript || files.length !== 2))
          throw Error('请打开一个工程，或同时选择 timeline.json 和 transcript.json。');
        if (rough) {
          if (!project) throw Error('请先导入完整原片，再打开 timeline.json。');
          imported = importTimeline(project, imported, transcript ? JSON.parse(await transcript.text()) : undefined);
        }
        const checked = await request<Project>('/api/project', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(imported) });
        if (rough) {
          video.current?.pause();
          commit(current => current === project ? checked : current);
          setFrame(0);
          setActiveId(checked.segments?.[0].id);
          setCaptionId(undefined);
          setLoop(false);
          setTab('subtitles');
        } else open(checked);
      }
    } catch (error) { showError(error); }
    finally { setImportProgress(undefined); setBusy(false); }
  }

  function saveProject() {
    if (!project) return;
    const data = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(data);
    const download = document.createElement('a');
    download.href = url;
    download.download = project.media.name.replace(/\.[^.]+$/, '') + '.xroll.json';
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function uploadAsset(kind: 'image' | 'sound' | 'video', file: File, id: string) {
    const isDraft = draft?.id === id;
    try {
      const asset = await upload<{ id: string }>(kind, file);
      const apply = (card: Card): Card => {
        if (kind === 'video') return card.template === 'presenter-roam' ? { ...card, video: asset.id } : card;
        if (kind === 'image') return card.template === 'image' ? { ...card, image: asset.id } : card;
        return { ...card, sound: { id: asset.id, offset: 0, gain: .24, muted: false } };
      };
      if (isDraft) editDraft(id, apply);
      commit(current => current.cards.some(card => card.id === id) ?
        { ...current, cards: current.cards.map(card => card.id === id ? apply(card) : card) } : current);
    } catch (error) { showError(error); }
  }

  async function uploadImageFile(file: File): Promise<string | undefined> {
    try {
      const asset = await upload<{ id: string }>('image', file);
      return asset.id;
    } catch (error) {
      showError(error);
      return undefined;
    }
  }

  function applyRecognizedSubtitles(id: string, subtitles: Subtitle[]) {
    commit(current => current.media.id === id ? { ...current, subtitles: sourceSubtitles(current, subtitles) } : current);
    setCaptionId(undefined);
    setTab('subtitles');
  }

  async function beginExport(format: ExportFormat = 'mp4', encoder: Mp4Encoder = preferHardware ? 'auto' : 'software') {
    if (!project || !done(job)) return;
    setMessage('');
    setJob({ id: '', format, stage: 'prepare', progress: 0 });
    try {
      const started = await request<ExportJob>(`/api/export?format=${format}&encoder=${encoder}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) });
      setJob(started);
      return started.id;
    } catch (error) { showError(error); setJob(undefined); }
  }
  const jobId = job?.id;
  const running = !done(job);
  useEffect(() => {
    if (!running || !jobId) return;
    let mounted = true;
    const poll = setInterval(async () => {
      try {
        const current = await request<ExportJob>(`/api/export/${jobId}`);
        if (mounted) setJob(current);
      } catch (error) { if (mounted) { showError(error); setJob(undefined); } }
    }, 450);
    return () => { mounted = false; clearInterval(poll); };
  }, [jobId, running]);

  useAgentBridge(ready ? project : undefined, async command => {
    if (busy || !project) throw new Error('编辑器正在导入素材，或当前没有打开项目。');
    if (command.kind === 'draft') {
      setAiResult(previous => ({
        suggestions: [...(previous?.suggestions ?? []), ...command.result.suggestions]
          .sort((a, b) => a.card.start - b.card.start),
        issues: [...(previous?.issues ?? []), ...command.result.issues],
        theme: command.result.theme ?? previous?.theme,
        themeReason: command.result.themeReason ?? previous?.themeReason,
        chapters: command.result.chapters ?? previous?.chapters,
        captionStyle: command.result.captionStyle ?? previous?.captionStyle,
      }));
      setAiError(undefined);
      setTab('review');
      return;
    }
    if (command.kind === 'seek') {
      video.current?.pause();
      seek(command.frame);
      return;
    }
    if (!done(job)) throw new Error('正在导出，请等当前任务完成。');
    const exportId = await beginExport();
    if (!exportId) throw new Error('导出未启动，请查看编辑器提示。');
    return exportId;
  }, session);

  return <div className="app">
    <header className="top">
      <div className="brand"><img className="brand-mark" src="/x-roll.svg" alt=""/><div>X-<span>Roll</span></div></div>
      <span className="header-divider"/>
      <div className="project-title"><strong>{project?.media.name ?? '未命名项目'}</strong>
        <span><i/>{project ? saved ? review ? '仅本页暂存，关闭前请保存' : '已本地保存' : '请保存项目文件' : '本地编辑工作台'}</span></div>
      <div className="spacer"/>
      <button className="button header-secondary" disabled={busy} onClick={() => mediaPicker.current?.click()}><Upload size={15}/>导入视频</button>
      <button className="button project-action" title="打开工程，或先载入完整原片再打开粗剪 timeline.json" aria-label="打开项目" disabled={busy} onClick={() => projectPicker.current?.click()}><FolderOpen size={16} aria-hidden="true"/>打开<span>项目 / 粗剪</span></button>
      <button className="button project-action" title={project ? '将当前项目保存为文件' : '请先导入视频或打开项目'} aria-label="保存项目文件" disabled={!project} onClick={saveProject}><Save size={16} aria-hidden="true"/>保存<span>项目</span></button>
      <span className="header-divider last"/>
      <button className="button primary" disabled={!project || running} onClick={() => exportDialog.current?.showModal()}>
        <Download size={16}/>导出</button>
      <input hidden ref={mediaPicker} type="file" accept=".mp4,.mov,.webm" onChange={e => void picked('media', e)}/>
      <input hidden ref={subtitlePicker} type="file" accept=".srt" onChange={e => void picked('subtitles', e)}/>
      <input hidden ref={projectPicker} type="file" multiple accept=".json" onChange={e => void picked('project', e)}/>
    </header>
    <dialog ref={exportDialog} className="export-dialog" aria-labelledby="export-heading">
      <form onSubmit={event => {
        event.preventDefault();
        exportDialog.current?.close();
        void beginExport(exportFormat);
      }}>
        <h2 id="export-heading">导出项目</h2>
        <label className="field"><span>格式</span>
          <select value={exportFormat} onChange={event => {
            if (isExportFormat(event.target.value)) setExportFormat(event.target.value);
          }}>
            {Object.entries(exportFormats).map(([id, format]) => <option key={id} value={id}>{format.label}</option>)}
          </select>
        </label>
        {exportFormat === 'mp4' ? <label className="check">
          <input type="checkbox" checked={preferHardware} onChange={event => setPreferHardware(event.target.checked)}/>
          优先使用 NVIDIA 硬件编码
        </label> : <p>{exportFormat === 'wav' ? '仅导出卡片音效，从项目起点对齐。' : '仅导出卡片画面，保持原片画幅和时长。'}</p>}
        <div className="export-actions">
          <button type="button" className="button" onClick={() => exportDialog.current?.close()}>取消</button>
          <button type="submit" className="button primary" disabled={!project || running}>开始导出</button>
        </div>
      </form>
    </dialog>
    <main className="workspace">
      <div className="main-grid">
        <aside className="library panel">
          <div className="tabs" role="tablist" aria-label="素材来源">
            <button role="tab" aria-selected={tab === 'subtitles'} onClick={() => setTab('subtitles')}><FileText size={15}/>字幕</button>
            <button role="tab" aria-selected={tab === 'templates'} onClick={() => setTab('templates')}><Layers3 size={15}/>模板</button>
            {hasReview && <button role="tab" aria-selected={tab === 'review'} onClick={() => setTab('review')}><ListChecks size={15}/>待审核</button>}
          </div>
          <div className="library-tools subtitle-tools" style={tab === 'subtitles' ? undefined : { display: 'none' }}>
            <span>{project?.subtitles.length ?? 0} 条字幕</span>
            <SubtitleRecognition media={project?.media} hasSubtitles={Boolean(project?.subtitles.length)}
              disabled={busy} onApply={applyRecognizedSubtitles}/>
            <button className="button small" disabled={!project || busy} onClick={() => subtitlePicker.current?.click()}>
              <Plus size={14}/>导入 SRT</button>
          </div>
          {tab === 'subtitles' ? <>
            {project?.subtitles.length ? <div className="cue-list">
              {project.subtitles.map(cue => <div key={cue.id}
                className={`cue ${captionId === cue.id ? 'picked' : ''} ${activeCaption?.id === cue.id ? 'current' : ''}`}>
                {editingCueId === cue.id ? <input className="cue-edit" type="text" autoFocus defaultValue={cue.text.replace(/\s*\n\s*/g, ' ')}
                  maxLength={1000}
                  onBlur={e => {
                    const text = e.currentTarget.value.trim();
                    setEditingCueId(undefined);
                    if (text && text !== cue.text) {
                      commit(current => ({ ...current, subtitles: current.subtitles.map(item =>
                        item.id === cue.id ? { ...item, text } : item) }));
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') setEditingCueId(undefined);
                  }}/> : <>
                  <button className="cue-body" onClick={() => goTo(cue)}>
                    <time>{timeLabel(seconds(cue.start, project.rate))}</time><span>{cue.text}</span></button>
                  <button className="icon cue-edit-btn" title="编辑字幕文案（支持 {重点} [避坑] <推荐>）" aria-label="编辑字幕"
                    onClick={() => { goTo(cue); setEditingCueId(cue.id); }}><Pencil size={13}/></button>
                  <button className="icon cue-add" title={`添加到 ${project.tracks[targetTrack]}`} aria-label="为这句添加 B-roll"
                    onClick={() => { setCaptionId(cue.id); add(selectedTemplate, undefined, targetTrack, cue); }}><Plus size={15}/></button>
                </>}
              </div>)}
            </div> : <div className="library-empty"><div className="empty-icon"><FileText size={21}/></div>
              <strong>暂无字幕</strong><span>从原片识别字幕，或导入已有 SRT。</span></div>}
          </> : tab === 'templates' ? <div className={templateSource === 'library' ? 'library-browser' : 'native-browser'}>
            <div className="template-search">
              <div className="template-source">
                <button type="button" className="button small" aria-pressed={templateSource === 'native'}
                  onClick={() => { setTemplateSource('native'); setSample(undefined); }}>内置模板</button>
                <button type="button" className="button small" aria-pressed={templateSource === 'library'}
                  onClick={() => { setTemplateSource('library'); setSample(undefined); }}>素材库</button>
              </div>
              <a className="button primary motion-link" href={motionSite} target="_blank" rel="noopener noreferrer"
                title="打开 X-Roll Motion 模板库（新标签页）"
                onClick={() => { setTemplateSource('library'); setSample(undefined); setTemplateSearch(''); }}>
                获取更多模板<ArrowUpRight size={17} aria-hidden="true"/>
              </a>
              <input type="search" aria-label="搜索模板" placeholder="搜索名称、用途或标签" value={templateSearch}
                onChange={event => setTemplateSearch(event.target.value)}/>
              {templateSource === 'library' && <div className="template-source">
                <label className="check"><input type="checkbox" checked={libraryTransparent}
                  onChange={e => setLibraryTransparent(e.target.checked)}/>透明叠加</label>
                <label className="check"><input type="checkbox" checked={libraryUseTheme}
                  onChange={e => setLibraryUseTheme(e.target.checked)}/>跟随项目主题</label>
              </div>}
            </div>
            {templateSource === 'library' && <MotionConnection
              cloudError={libraryCatalog?.cloudError}
              cloudErrorCode={libraryCatalog?.cloudErrorCode}
              cloudBoundDevice={libraryCatalog?.cloudBoundDevice}
              cloudManageUrl={libraryCatalog?.cloudManageUrl}
              onRefresh={online => {
                setLibraryCatalog(undefined);
                setSample(undefined);
                setKitFilter(''); setCategoryFilter(''); setTagFilter('');
                forceLibrarySync.current = online;
                refreshLibrary(value => value + 1);
              }}/>}
            {templateSource === 'library' && libraryCatalog && <div className="library-filters">
              <select aria-label="筛选套装" value={kitFilter} onChange={e => { setKitFilter(e.target.value); setSample(undefined); }}>
                <option value="">全部套装</option>
                {libraryCatalog.kits?.map(k => <option key={k.id+k.version} value={k.id+'@'+k.version}>{k.name} · {k.templates.length}</option>)}
              </select>
              <select aria-label="筛选分类" value={categoryFilter} onChange={e => { setCategoryFilter(e.target.value); setSample(undefined); }}>
                <option value="">全部分类</option>{categories.map(c => <option key={c}>{c}</option>)}
              </select>
              <select aria-label="筛选标签" value={tagFilter} onChange={e => { setTagFilter(e.target.value); setSample(undefined); }}>
                <option value="">全部标签</option>{libraryTags.map(t => <option key={t}>{t}</option>)}
              </select>
              {selectedKit && <small title={selectedKit.summary}>{selectedKit.tone} · {selectedKit.bestFor.join(' / ')}</small>}
            </div>}
            {sample && <section ref={previewPanel} className="template-sample" aria-label="模板预览">
              <header><strong>{'native' in sample ? templates[sample.native].name : sample.library.name}</strong>
                <button type="button" className="icon" aria-label="关闭模板预览" onClick={() => setSample(undefined)}><X size={15}/></button>
              </header>
              {'native' in sample ? <NativeTemplatePreview key={sample.native + sampleFormat}
                template={sample.native} format={sampleFormat} theme={project?.theme}/> :
                <LibraryTemplatePreview key={sample.library.id + '@' + sample.library.version + sampleFormat}
                  template={sample.library} kit={kitRef} format={sampleFormat}/>}
            </section>}
            <div className="template-list">
            {templateSource === 'native' ? templateGroups.map(group => {
              const visible = group.templates.filter(id => {
                const info = templates[id];
                return matchesTemplate(id, info.name, info.description, group.name, ...(info.aliases ?? []));
              });
              return visible.length > 0 && <section className="template-group" key={group.id}>
              <h3>{group.name}</h3>
              {visible.map(template => {
                const info = templates[template];
                const Icon = templateIcons[template as keyof typeof templateIcons] ?? Layers3;
                return <div key={template} draggable={Boolean(project)}
                  className={`template-item ${info.group} ${template} ${selectedTemplate === template ? 'selected' : ''}`}
                  onDragStart={e => {
                    e.dataTransfer.setData('application/x-xroll-template', template);
                    e.dataTransfer.effectAllowed = 'copy';
                    setDraggingTemplate(template);
                  }}
                  onDragEnd={() => setDraggingTemplate(undefined)}>
                  <button type="button" className="template-main" aria-pressed={selectedTemplate === template}
                    title={`${info.name} · 点击预览`}
                    onClick={() => { setTemplate(template); setSample({ native: template }); }}
                    onDoubleClick={() => add(template)}>
                    <div className="template-art"><Icon size={23} strokeWidth={1.6}/></div>
                    <span className="template-name">{info.name}</span>
                    <span className="template-dur">{info.seconds} 秒</span>
                  </button>
                  <button type="button" className="icon template-add"
                    title={project ? `添加到 ${project.tracks[targetTrack]}` : '请先导入视频'}
                    aria-label={`添加 ${info.name} 到时间轴`} disabled={!project}
                    onClick={() => { setTemplate(template); add(template); }}><Plus size={15}/></button>
                </div>;
              })}
            </section>; }) : !libraryCatalog ? <p className="template-status" role="status">正在读取素材库…</p> :
              libraryCatalog.cloudError ? null : libraryCatalog.error ? <div className="template-status">
                <p role="alert">{libraryCatalog.error}</p>
                <button type="button" className="button small" onClick={() => { setLibraryCatalog(undefined); refreshLibrary(value => value + 1); }}>刷新目录</button>
              </div> : (() => {
                const visible = libraryCatalog.templates.filter(item =>
                  (!selectedKit || selectedKit.templates.some(t => t.id === item.id && t.version === item.version)) &&
                  (!categoryFilter || categoryFilter === item.category) && (!tagFilter || item.tags.includes(tagFilter)) &&
                  matchesTemplate(item.name, item.category, item.description, item.id, ...item.tags));
                return visible.length ? categories.map(category => {
                  const items = visible.filter(item => item.category === category);
                  if (!items.length) return null;
                  return <section key={category} className="template-group"><h3>{category} · {items.length}</h3>
                  {items.map(item => <div key={item.id + '@' + item.version} className="template-item library-item">
                  <button type="button" className="template-main" title={item.name + ' · ' + item.description}
                    aria-pressed={!!sample && 'library' in sample && sample.library === item}
                    onClick={() => setSample({ library: item })}>
                    <div className="template-art"><Clapperboard size={19}/></div>
                    <span className="template-name">{item.name}<small>{item.category} · {item.version}</small></span>
                    <span className="template-dur">{item.nativeId && !kitRef ? '原生' : '插镜'}</span>
                  </button>
                  <button type="button" className="icon template-add" disabled={!project || insertingLibrary}
                    aria-label={`添加 ${item.name} 到时间轴`} onClick={() => void addLibrary(item)}><Plus size={15}/></button>
                </div>)}</section>;
                }) : <p className="template-status">没有匹配的素材库模板。</p>;
              })()}
            </div>
            {insertingLibrary && <p className="template-status" role="status">正在准备模板、渲染并导入插镜…</p>}
          </div> : aiResult && <AiPanel project={project} result={aiResult} error={aiError}
            activeId={draftId} busy={busy} select={selectDraft} accept={acceptAi} dismiss={dismissDraft}
            applySetting={applyAiSetting} dismissSetting={dismissAiSetting}/>}
        </aside>
        <Preview project={previewProject} preview={preview} frame={frame} video={video} playing={playing} toggle={toggle} seek={seek}
          loop={loop} toggleLoop={toggleLoop} selected={draft ?? selected}
          select={id => { if (id !== draftId) select(id); }} change={change} muted={muted}
          setMuted={value => { if (value) silence(); setMuted(value); }} onPlaybackState={value => {
            if (!value) silence();
            setPlaying(value);
          }} busy={busy} busyLabel={importStatus} error={setMessage} openMedia={() => mediaPicker.current?.click()}/>
        <Inspector card={draft ?? selected} project={project} frame={frame} seek={seek} change={change} audition={audition} draft={Boolean(draft)}
          changeSourceVolume={sourceVolume => commit(current =>
            (current.sourceVolume ?? 1) === sourceVolume ? current : { ...current, sourceVolume })}
          changeTheme={(theme: ProjectTheme) => commit(current =>
            JSON.stringify(current.theme) === JSON.stringify(theme) ? current : { ...current, theme })}
          changeChapters={(chapters: ChapterBarConfig) => commit(current =>
            JSON.stringify(current.chapters) === JSON.stringify(chapters) ? current : { ...current, chapters })}
          changeCaptionStyle={(captionStyle: CaptionBarConfig) => commit(current =>
            JSON.stringify(current.captionStyle) === JSON.stringify(captionStyle) ? current : { ...current, captionStyle })}
          uploadAsset={(...args) => void uploadAsset(...args)}
          uploadImageFile={uploadImageFile}
          libraryTemplates={libraryCatalog?.templates}
          libraryBusy={insertingLibrary}
          rerenderLibraryCard={rerenderLibraryCard}/>
      </div>
      <Timeline modifySource={modifySource} project={previewProject} pendingIds={pendingIds} frame={frame} activeId={draft?.id ?? activeId} activeTrack={targetTrack} selectTrack={setActiveTrack}
        draggingTemplate={draggingTemplate} seek={seek} select={select} change={change}
        add={add}
        addTrack={() => {
          if (!project || project.tracks.length >= MAX_TRACKS) return;
          setActiveTrack(project.tracks.length);
          commit(addTrack);
        }}
        removeTrack={() => commit(removeTrack)}
        canAddTrack={Boolean(project && project.tracks.length < MAX_TRACKS)}
        canRemoveTrack={canRemoveTopTrack(previewProject)}
        split={cut} copy={copy} remove={remove} undo={undo} redo={redo} selected={Boolean(selected)}
        canUndo={history.previous.length > 0} canRedo={history.next.length > 0} canSplit={canSplit}/>
    </main>
    <footer className="status"><span><i/>{importStatus ?? (busy ? '正在处理项目文件' : '本地工作区')}</span><div className="spacer"/>
      <span>{project ? `${project.width} × ${project.height} · ${(project.rate.num / project.rate.den).toFixed(2).replace(/\.00$/, '')} fps${project.media.proxy ? ' · 已统一帧率' : ''}` : '空格 播放  ·  ← / → 逐帧  ·  F 全屏'}</span></footer>
    {job && <section className="toast export-toast" aria-live="polite">
      <div className="toast-heading"><strong>{exportFormats[job.format ?? 'mp4'].label} · {jobStages[job.stage]}</strong>{running ? <span>{Math.floor(job.progress * 100)}%</span> :
        <button className="icon" aria-label="关闭导出状态" onClick={() => setJob(undefined)}><X size={16}/></button>}</div>
      {running && <><progress max={1} value={job.progress}/>
        <button className="button small" disabled={!job.id || job.stage === 'write'} onClick={() =>
          void request(`/api/export/${job.id}`, { method: 'DELETE' }).catch(showError)}>取消导出</button></>}
      {job.stage === 'done' && <>
        <p className="export-path">{job.path}</p>
        {job.encoder && <small>{job.encoder === 'h264_nvenc' ? 'NVIDIA 硬件编码' :
          job.encoderFallback ? '已回退到软件编码' : '软件编码'}</small>}
        <a className="button primary small" href={`/api/download/${job.id}?format=${job.format ?? 'mp4'}`}>下载文件</a>
      </>}
      {job.error && <p>{job.error}</p>}
    </section>}
    {message && <div className="toast error-toast" role="alert"><span>{message}</span><button className="icon" aria-label="关闭通知" onClick={() => setMessage('')}><X size={17}/></button></div>}
  </div>;
}

