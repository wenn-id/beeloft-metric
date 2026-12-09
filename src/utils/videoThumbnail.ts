export interface ExtractedVideoFrame {
  dataUrl: string;
  timeSec: number;
  durationSec: number;
  width: number;
  height: number;
}

export interface ExtractedVideoFilmstrip {
  durationSec: number;
  width: number;
  height: number;
  frames: Array<{ timeSec: number; dataUrl: string }>;
}

export function computeFilmstripTimestamps(durationSec: number, count = 6): number[] {
  const safeCount = Math.max(1, Math.min(12, Math.floor(count)));
  if (!Number.isFinite(durationSec) || durationSec <= 0.2) {
    return [0];
  }
  if (safeCount === 1) {
    return [Number(Math.min(0.8, durationSec * 0.15).toFixed(2))];
  }
  const start = Math.min(0.25, durationSec * 0.05);
  const end = Math.max(start, durationSec - Math.min(0.3, durationSec * 0.08));
  const span = Math.max(0, end - start);
  const out: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const t = start + (span * i) / (safeCount - 1);
    out.push(Number(t.toFixed(2)));
  }
  return out;
}

function loadVideoElement(source: File | string, timeoutMs = 10000): Promise<{
  video: HTMLVideoElement;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Video frame extraction requires a browser DOM.'));
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    let objectUrl: string | null = null;
    if (typeof source === 'string') {
      video.crossOrigin = 'anonymous';
      video.src = source;
    } else {
      objectUrl = URL.createObjectURL(source);
      video.src = objectUrl;
    }

    let settled = false;
    const cleanup = () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Timed out loading video metadata in browser.'));
    }, timeoutMs);

    const onLoaded = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve({ video, cleanup });
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      reject(new Error('Browser cannot decode this video codec directly; wait for server H.264 thumbnail or upload a custom cover image.'));
    };

    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
}

function seekVideo(video: HTMLVideoElement, targetSec: number, timeoutMs = 6000): Promise<void> {
  return new Promise((resolve, reject) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const clamped = dur > 0 ? Math.max(0, Math.min(Math.max(0, dur - 0.05), targetSec)) : 0;
    if (Math.abs(video.currentTime - clamped) < 0.02 && video.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, timeoutMs);

    const onSeeked = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error('Failed to seek video frame.'));
    };

    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      window.clearTimeout(timer);
      resolve();
    }
  });
}

function drawFrameToDataUrl(
  video: HTMLVideoElement,
  maxDimension: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const natW = video.videoWidth || 720;
  const natH = video.videoHeight || 1280;
  const scale = Math.min(1, maxDimension / Math.max(natW, natH));
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }
  ctx.drawImage(video, 0, 0, width, height);
  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width,
    height
  };
}

export async function extractVideoFrame(
  source: File | string,
  targetTimeSec?: number,
  maxDimension = 1080,
  quality = 0.88
): Promise<ExtractedVideoFrame> {
  const { video, cleanup } = await loadVideoElement(source);
  try {
    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const desired =
      typeof targetTimeSec === 'number' && Number.isFinite(targetTimeSec)
        ? targetTimeSec
        : Math.min(0.8, durationSec * 0.15);
    await seekVideo(video, desired);
    const { dataUrl, width, height } = drawFrameToDataUrl(video, maxDimension, quality);
    return {
      dataUrl,
      timeSec: Number((video.currentTime || 0).toFixed(2)),
      durationSec: Number(durationSec.toFixed(2)),
      width,
      height
    };
  } finally {
    cleanup();
  }
}

export async function extractVideoFilmstrip(
  source: File | string,
  frameCount = 6,
  thumbMaxDimension = 320
): Promise<ExtractedVideoFilmstrip> {
  const { video, cleanup } = await loadVideoElement(source);
  try {
    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const timestamps = computeFilmstripTimestamps(durationSec, frameCount);
    const frames: Array<{ timeSec: number; dataUrl: string }> = [];
    for (const ts of timestamps) {
      await seekVideo(video, ts);
      const { dataUrl } = drawFrameToDataUrl(video, thumbMaxDimension, 0.78);
      frames.push({
        timeSec: Number((video.currentTime || ts).toFixed(2)),
        dataUrl
      });
    }
    return {
      durationSec: Number(durationSec.toFixed(2)),
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
      frames
    };
  } finally {
    cleanup();
  }
}
