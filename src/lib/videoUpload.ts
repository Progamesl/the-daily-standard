/**
 * Uploading a video clip for a story.
 *
 * Vercel refuses request bodies over 4.5 MB, so only small clips can go
 * through /api/upload-image the way photos do. Anything bigger is sent
 * straight to Cloudflare R2 with a signed link from /api/upload-video, which
 * needs the bucket's one-time CORS setting (docs/VIDEO_UPLOADS.md).
 */

import { supabase } from '@/lib/supabaseClient';
import { MAX_VIDEO_SECONDS } from '@/lib/storyMedia';

export const VIDEO_EXTENSIONS: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
};
const VIDEO_TYPES = new Set(Object.values(VIDEO_EXTENSIONS));
export const MAX_VIDEO_MB = 100;
/** Above this, readers on a phone wait a while for the clip. */
const LARGE_VIDEO_MB = 30;
/** Under Vercel's 4.5 MB request limit, with room to spare. */
const SMALL_UPLOAD_BYTES = 4 * 1024 * 1024;

export class VideoUploadError extends Error {}

/** The clip's type, from the file or, failing that, its name (some systems leave it blank). */
export function videoType(file: File): string | null {
  const type = (file.type || '').toLowerCase();
  if (VIDEO_TYPES.has(type)) return type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS[ext] ?? null;
}

/** How long a clip runs, or null if this browser cannot read it. */
export function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    const done = (seconds: number | null) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    setTimeout(() => done(null), 10000);
    video.src = url;
  });
}

export interface VideoCheck {
  /** Why the clip cannot be used. */
  error?: string;
  /** Something worth knowing, but the clip can still go up. */
  warning?: string;
}

/** Whether a clip can go in a story: its type, its size and its length. */
export function checkVideo(file: File, seconds: number | null): VideoCheck {
  if (!videoType(file)) return { error: 'Choose an MP4, MOV or WEBM video.' };
  const mb = file.size / 1024 / 1024;
  if (mb > MAX_VIDEO_MB) {
    return { error: `This clip is ${Math.round(mb)} MB. Clips can be up to ${MAX_VIDEO_MB} MB: export it at 1080p to make it smaller.` };
  }
  // Half a second of grace: a clip trimmed to "10 seconds" often runs 10.03.
  if (seconds !== null && seconds > MAX_VIDEO_SECONDS + 0.5) {
    return { error: `This clip is ${Math.round(seconds)} seconds long. Clips can be up to ${MAX_VIDEO_SECONDS} seconds, so trim it first.` };
  }
  if (seconds === null) {
    return { warning: "This browser can't play this clip, so some readers' browsers may not either. MP4 plays everywhere." };
  }
  if (mb > LARGE_VIDEO_MB) {
    return { warning: `This clip is ${Math.round(mb)} MB, so readers on phones will wait for it. Exporting at 1080p makes it smaller.` };
  }
  return {};
}

/** Send a file with progress. Resolves with the status and body; status 0 means it never arrived. */
function send(
  method: string,
  url: string,
  file: Blob,
  headers: Record<string, string>,
  onProgress?: (fraction: number) => void,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    xhr.onerror = () => resolve({ status: 0, text: '' });
    xhr.send(file);
  });
}

function errorFrom(text: string, fallback: string): string {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.error === 'string' && parsed.error) return parsed.error;
  } catch { /* not JSON */ }
  return fallback;
}

/** Upload a clip and return its public address. */
export async function uploadVideo(file: File, onProgress?: (fraction: number) => void): Promise<string> {
  const type = videoType(file);
  if (!type) throw new VideoUploadError('Choose an MP4, MOV or WEBM video.');

  // A small clip goes up like a photo, which needs no setup.
  if (file.size <= SMALL_UPLOAD_BYTES) {
    const res = await send('POST', '/api/upload-image', file, { 'Content-Type': type, 'X-File-Name': file.name || 'clip' }, onProgress);
    if (res.status >= 200 && res.status < 300) {
      try {
        const url = JSON.parse(res.text)?.url;
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url;
      } catch { /* fall through to the direct upload */ }
    }
  }

  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (!session?.access_token) throw new VideoUploadError('Your session has expired. Sign in again to upload video.');

  let ticket: { uploadUrl?: string; url?: string; headers?: Record<string, string> };
  try {
    const res = await fetch('/api/upload-video', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, size: file.size }),
    });
    const text = await res.text();
    if (!res.ok) throw new VideoUploadError(errorFrom(text, `The upload could not start (error ${res.status}).`));
    ticket = JSON.parse(text);
  } catch (err) {
    if (err instanceof VideoUploadError) throw err;
    throw new VideoUploadError('The upload could not start. Check your connection and try again.');
  }
  if (!ticket.uploadUrl || !ticket.url) throw new VideoUploadError('The upload could not start. Try again.');

  onProgress?.(0);
  const put = await send('PUT', ticket.uploadUrl, file, ticket.headers ?? { 'Content-Type': type }, onProgress);
  if (put.status === 0) {
    throw new VideoUploadError(
      'The clip did not reach Cloudflare. If your connection is fine, clips over 4 MB need a one-time setting on the storage bucket (docs/VIDEO_UPLOADS.md). A YouTube link works meanwhile.',
    );
  }
  if (put.status < 200 || put.status >= 300) {
    throw new VideoUploadError(`Cloudflare refused the clip (error ${put.status}). Try again.`);
  }
  return ticket.url;
}
