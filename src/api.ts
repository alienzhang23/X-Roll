import type { ExportJob } from '../server/export';
import type { Media, VideoImportProgress } from './model';
import type { SubtitleProgress, SubtitleResult } from './subtitles';

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) {
    throw Object.assign(new Error(data.error || '本地请求失败。'), {
      status: res.status,
      ...(data.code ? { code: data.code } : {}),
      ...(data.boundDevice ? { boundDevice: data.boundDevice } : {}),
      ...(data.manageUrl ? { manageUrl: data.manageUrl } : {}),
    });
  }
  return data;
}

export function upload<T>(kind: 'video' | 'image' | 'sound', file: File) {
  return request<T>(`/api/upload/${kind}?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });
}

export function uploadVideo(file: File, onProgress: (progress: VideoImportProgress) => void) {
  return new Promise<Media>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/upload/video?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Accept', 'application/x-ndjson');
    let offset = 0;
    let media: Media | undefined;
    let error: string | undefined;
    const read = () => {
      if (!xhr.getResponseHeader('Content-Type')?.includes('application/x-ndjson')) return;
      const text = xhr.responseText;
      let end = text.indexOf('\n', offset);
      while (end !== -1) {
        const item = JSON.parse(text.slice(offset, end)) as { update?: VideoImportProgress; media?: Media; error?: string };
        offset = end + 1;
        if (item.update) onProgress(item.update);
        if (item.media) media = item.media;
        if (item.error) error = item.error;
        end = text.indexOf('\n', offset);
      }
    };
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress({ stage: 'upload', progress: Math.floor(100 * event.loaded / event.total) / 100 });
      }
    };
    xhr.upload.onload = () => onProgress({ stage: 'inspect' });
    xhr.onprogress = () => {
      try { read(); } catch { reject(new Error('导入进度响应无效。')); xhr.abort(); }
    };
    xhr.onerror = () => reject(new Error('无法连接本地导入服务，请重试。'));
    xhr.onabort = () => reject(new Error('导入已中断。'));
    xhr.onload = () => {
      try {
        read();
        if (xhr.status >= 400) error = JSON.parse(xhr.responseText).error;
        if (media) resolve(media);
        else reject(new Error(error || '导入未完成，请重试。'));
      } catch { reject(new Error('本地导入服务返回了无效响应。')); }
    };
    xhr.send(file);
  });
}

export function importLabel({ stage, progress }: VideoImportProgress) {
  const labels = { upload: '正在读取视频', inspect: '正在检测视频帧率', normalize: '正在转换为固定帧率', waveform: '正在生成音频波形' };
  return progress === undefined ? labels[stage] + '…' : `${labels[stage]} ${Math.round(progress * 100)}%`;
}

async function requestStream<R, P>(route: string, body: unknown, signal: AbortSignal, onProgress: (update: P) => void) {
  const response = await fetch(route, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error((await response.json()).error || '本地任务启动失败。');
  if (!response.body) throw new Error('本地服务没有返回任务结果。');
  let pending = '';
  let result: R | undefined;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (pending + value).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as { progress: P } | { result: R } | { error: string };
        if ('error' in event) throw new Error(event.error);
        if ('progress' in event) onProgress(event.progress);
        if ('result' in event) result = event.result;
      }
    }
    if (result === undefined) throw new Error('任务结果不完整，请重试。');
    return result;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function requestSubtitles(body: { mediaId: string; modelPath?: string; download?: boolean; install?: boolean },
  signal: AbortSignal, onProgress: (update: SubtitleProgress) => void) {
  return requestStream<SubtitleResult, SubtitleProgress>('/api/asr/start', body, signal, onProgress);
}

export const jobStages: Record<ExportJob['stage'], string> = {
  prepare: '准备素材', render: '渲染动效', encode: '合成与编码', write: '写入文件',
  done: '已导出', cancelled: '已取消导出', error: '导出失败',
};

