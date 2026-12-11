/**
 * A video clip for a story: drop or choose a file (MP4, MOV or WEBM, up to ten
 * seconds), or paste a link to a video file or a YouTube video.
 *
 * The clip is checked before it goes anywhere: its type, its size and its
 * length. Uploading is in src/lib/videoUpload.ts.
 */

import { useRef, useState } from 'react';
import { Film, Link2, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { isWebAddress, youTubeId, MAX_VIDEO_SECONDS } from '@/lib/storyMedia';
import { checkVideo, uploadVideo, videoDuration, MAX_VIDEO_MB } from '@/lib/videoUpload';

interface VideoUploadProps {
  value: string;
  onChange: (url: string) => void;
  /** Told when an upload starts and stops, so the story is not saved half-way through one. */
  onBusyChange?: (busy: boolean) => void;
}

export function VideoUpload({ value, onChange, onBusyChange }: VideoUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState('');
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');

  const take = async (file: File) => {
    setError('');
    setWarning('');
    const seconds = await videoDuration(file);
    const check = checkVideo(file, seconds);
    if (check.error) {
      setError(check.error);
      return;
    }
    setProgress(0);
    onBusyChange?.(true);
    try {
      const url = await uploadVideo(file, setProgress);
      onChange(url);
      setWarning(check.warning ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The upload failed. Try again.');
    } finally {
      setProgress(null);
      onBusyChange?.(false);
    }
  };

  const applyLink = () => {
    const url = link.trim();
    if (!url) return;
    if (!isWebAddress(url)) {
      setError('Paste a full link, starting with https://');
      return;
    }
    setError('');
    setWarning('');
    onChange(url);
    setLink('');
  };

  if (value) {
    const youTube = youTubeId(value);
    return (
      <div className="space-y-2">
        <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-black">
          {youTube ? (
            <div className="relative aspect-video">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${youTube}`}
                title="Video preview"
                className="absolute inset-0 h-full w-full"
                allow="encrypted-media; picture-in-picture; fullscreen"
                referrerPolicy="strict-origin-when-cross-origin"
              />
            </div>
          ) : (
            <video
              src={`${value}#t=0.001`}
              controls
              playsInline
              preload="metadata"
              className="mx-auto block max-h-72 w-auto max-w-full"
              onError={() => setWarning("This browser can't play this clip, so some readers may not be able to either.")}
            />
          )}
          <button
            type="button"
            onClick={() => { onChange(''); setWarning(''); }}
            className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80"
            title="Remove this clip"
            aria-label="Remove this clip"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        {warning && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">{warning}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={0}
        onClick={() => progress === null && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && progress === null) { e.preventDefault(); inputRef.current?.click(); }
        }}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file && progress === null) void take(file);
        }}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-400',
          progress !== null || dragging ? 'border-blue-400 bg-blue-50' : 'border-slate-300 bg-slate-50 hover:bg-slate-100',
        )}
      >
        {progress !== null ? (
          <>
            <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
            <p className="text-sm font-medium text-blue-700">Uploading… {Math.round(progress * 100)}%</p>
            <div className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-blue-100">
              <div className="h-full rounded-full bg-blue-600 transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          </>
        ) : (
          <>
            <Film className="h-6 w-6 text-slate-400" />
            <p className="text-sm text-slate-500">
              Drag a clip here, or <span className="font-medium text-blue-600">click to choose one</span>
            </p>
            <p className="text-xs text-slate-400">
              MP4, MOV or WEBM · up to {MAX_VIDEO_SECONDS} seconds · up to {MAX_VIDEO_MB} MB · plays with sound
            </p>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.m4v,.webm"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void take(file);
          }}
        />
      </div>

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <Input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } }}
            placeholder="Or paste a link to a video file or a YouTube video"
            className="pl-8 text-sm"
          />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={applyLink} disabled={!link.trim()}>
          Use link
        </Button>
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
