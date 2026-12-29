import { useEffect, useState } from 'react';
import { request } from './api';
import type { Project } from './model';
import type { Segment } from './source';

type Preview = { id: string; segments: Segment[]; url?: string };

export function useSegmentPreview(project: Project | undefined, playing: boolean) {
  const id = project?.media.id;
  const segments = project?.media.alpha ? undefined : project?.segments;
  const needed = segments?.some((clip, i) => i > 0 && clip.from !== segments[i - 1].to);
  const [prepared, setPrepared] = useState<Preview>();
  const [active, setActive] = useState<Preview>();

  useEffect(() => {
    if (!id || !segments || !needed) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Let consecutive trims settle before starting a new encode.
    const timer = window.setTimeout(async () => {
      try {
        const { url } = await request<{ url: string }>(`/api/cuts/${id}`, {
          method: 'POST', body: JSON.stringify(segments), signal,
        });
        if (!signal.aborted) setPrepared({ id, segments, url });
      } catch (error) {
        if (!signal.aborted) {
          console.warn('无法生成连续预览', error);
          setPrepared({ id, segments });
        }
      }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [id, segments, needed]);

  // A completed render must never replace the source in the middle of playback.
  useEffect(() => {
    if (!playing) setActive(prepared);
  }, [playing, prepared]);

  if (!needed || !segments || !id) return {};
  const current = prepared?.id === id && prepared.segments === segments ? prepared : undefined;
  if (!current) return { status: '正在生成连续预览，暂用原片' };
  if (!current.url) return { status: '连续预览不可用，已切回原片' };
  if (active?.url !== current.url) return { status: '连续预览已就绪，暂停后启用' };
  return { url: current.url, status: '连续预览', fallback: () => setPrepared({ id, segments }) };
}
