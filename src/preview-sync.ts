import type { Art } from './cards';

export type SeekTarget = { frame: number; time: number; queued: boolean };

// Never interrupt an in-flight decode. Only the most recent drag position matters.
export function requestSeek(video: HTMLVideoElement, frame: number, time: number): SeekTarget | undefined {
  if (video.seeking) return { frame, time, queued: true };
  if (Math.abs(video.currentTime - time) <= .001) return;
  video.currentTime = time;
  return { frame, time, queued: false };
}

export function syncClip(video: HTMLVideoElement, target: number, playing: boolean, frameDuration: number) {
  const desired = Math.max(0, Math.min(target, video.duration - .001));
  const drift = desired - video.currentTime;
  const run = playing && desired === target;
  const tolerance = run ? .12 : frameDuration / 2;
  if (!run && !video.paused) video.pause();
  if (!video.seeking && Math.abs(drift) > tolerance) video.currentTime = desired;
  if (run && !video.seeking && video.paused) void video.play().catch(() => undefined);
}

// A reference to a video is live and cannot hold pixels across a seek.
export function snapshot(video: HTMLVideoElement, previous?: HTMLCanvasElement) {
  if (video.seeking || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return previous;
  const canvas = previous ?? document.createElement('canvas');
  const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return previous;
  // Replace transparent pixels too, so moving alpha clips leave no trails.
  context.globalCompositeOperation = 'copy';
  context.drawImage(video, 0, 0, width, height);
  return canvas;
}

export function asArt(source: HTMLCanvasElement): Art {
  return { source, width: source.width, height: source.height };
}
