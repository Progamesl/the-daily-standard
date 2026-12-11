/**
 * Photos, carousels and video clips inside a story, in the story editor.
 *
 * As many photos as the story needs, carousels of up to three photos readers
 * click through, and up to two short video clips, each with a caption and
 * placed after a paragraph the editor picks. They are kept apart from the
 * body (see src/lib/storyMedia.ts), so they can be added, moved or removed
 * here without touching the story's HTML.
 *
 * Changes are passed up as functions of the current list, never as a list
 * built from what this component last saw: an upload can finish while someone
 * is editing another block, and must not undo that edit.
 */

import { useMemo, useRef } from 'react';
import { ArrowDown, ArrowUp, Film, GalleryHorizontal, ImageIcon, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ImageUpload } from '@/components/admin/ImageUpload';
import { VideoUpload } from '@/components/admin/VideoUpload';
import {
  MAX_CAROUSEL_PICTURES,
  MAX_VIDEOS,
  mediaSlot,
  newMediaBlock,
  newMediaItem,
  paragraphTexts,
  type MediaItem,
  type StoryMedia,
  type StoryMediaKind,
} from '@/lib/storyMedia';

type MediaChange = (change: (media: StoryMedia[]) => StoryMedia[]) => void;

interface StoryMediaEditorProps {
  media: StoryMedia[];
  onChange: MediaChange;
  /** The story's body, so "Where it goes" can name its paragraphs. */
  bodyHtml: string;
  /** How many clips are uploading right now. */
  onUploadsChange?: (uploading: number) => void;
}


const LABELS: Record<StoryMediaKind, string> = { image: 'Photo', carousel: 'Carousel', video: 'Video clip' };
const ICONS: Record<StoryMediaKind, typeof ImageIcon> = { image: ImageIcon, carousel: GalleryHorizontal, video: Film };

function opening(text: string): string {
  return text.length > 48 ? `${text.slice(0, 48).trimEnd()}…` : text;
}

export function StoryMediaEditor({ media, onChange, bodyHtml, onUploadsChange }: StoryMediaEditorProps) {
  // Only worked out once there is something to place.
  const paragraphs = useMemo(() => (media.length ? paragraphTexts(bodyHtml) : []), [bodyHtml, media.length]);
  const videos = media.filter((b) => b.kind === 'video').length;
  const uploads = useRef(0);

  const updateBlock = (id: string, change: (block: StoryMedia) => StoryMedia) =>
    onChange((list) => list.map((b) => (b.id === id ? change(b) : b)));
  const updateItem = (id: string, key: string | undefined, change: Partial<MediaItem>) =>
    updateBlock(id, (b) => ({ ...b, items: b.items.map((item) => (item.key === key ? { ...item, ...change } : item)) }));
  const move = (id: string, step: number) =>
    onChange((list) => {
      const from = list.findIndex((b) => b.id === id);
      const to = from + step;
      if (from < 0 || to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  const busy = (on: boolean) => {
    uploads.current = Math.max(0, uploads.current + (on ? 1 : -1));
    onUploadsChange?.(uploads.current);
  };

  const whereItGoes = (block: StoryMedia) => {
    if (!paragraphs.length) return 'It goes in once the story has some text.';
    const slot = mediaSlot(paragraphs.length, block.after);
    return slot === paragraphs.length
      ? 'Readers see it at the end of the story.'
      : `Readers see it between paragraphs ${slot} and ${slot + 1}.`;
  };

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div>
        <p className="text-sm font-medium text-slate-900">
          Photos and video inside the story <span className="font-normal text-slate-400">— optional</span>
        </p>
        <p className="mt-0.5 text-xs text-slate-500">
          Charts, extra photos, a carousel readers click through, or a short clip, each with a caption and placed
          after the paragraph you pick.
        </p>
      </div>

      {media.map((block, index) => {
        const Icon = ICONS[block.kind];
        const filled = block.items.filter((i) => i.url.trim()).length;
        return (
          <div key={block.id} className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-center gap-2">
              <Icon className="h-4 w-4 text-slate-500" />
              <p className="flex-1 text-sm font-medium text-slate-800">
                {LABELS[block.kind]}
                {block.kind === 'carousel' && (
                  <span className="font-normal text-slate-400"> · {filled} of {MAX_CAROUSEL_PICTURES} photos</span>
                )}
              </p>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={index === 0}
                onClick={() => move(block.id, -1)} title="Move up the list" aria-label="Move up the list">
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={index === media.length - 1}
                onClick={() => move(block.id, 1)} title="Move down the list" aria-label="Move down the list">
                <ArrowDown className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-500 hover:text-red-600"
                onClick={() => onChange((list) => list.filter((b) => b.id !== block.id))}
                title={`Remove this ${LABELS[block.kind].toLowerCase()}`} aria-label={`Remove this ${LABELS[block.kind].toLowerCase()}`}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>

            {block.kind === 'video' ? (
              <div className="space-y-2">
                <VideoUpload
                  value={block.items[0]?.url ?? ''}
                  onChange={(url) => updateItem(block.id, block.items[0]?.key, { url })}
                  onBusyChange={busy}
                />
                <Input
                  value={block.items[0]?.caption ?? ''}
                  onChange={(e) => updateItem(block.id, block.items[0]?.key, { caption: e.target.value })}
                  placeholder="Caption: what readers are watching, and who filmed it"
                  className="text-sm"
                />
              </div>
            ) : (
              block.items.map((item, i) => (
                <div key={item.key ?? i} className="space-y-1">
                  <ImageUpload
                    label={block.kind === 'carousel' ? `Photo ${i + 1}` : 'Image'}
                    value={item.url}
                    onChange={(url) => updateItem(block.id, item.key, { url })}
                    caption={item.caption}
                    onCaptionChange={(caption) => updateItem(block.id, item.key, { caption })}
                    pasteAnywhere={false}
                  />
                  {block.kind === 'carousel' && block.items.length > 2 && (
                    <button
                      type="button"
                      className="text-xs text-slate-500 underline-offset-2 hover:text-red-600 hover:underline"
                      onClick={() => updateBlock(block.id, (b) => ({ ...b, items: b.items.filter((x) => x.key !== item.key) }))}
                    >
                      Take photo {i + 1} out of the carousel
                    </button>
                  )}
                </div>
              ))
            )}

            {block.kind === 'carousel' && block.items.length < MAX_CAROUSEL_PICTURES && (
              <Button type="button" variant="outline" size="sm"
                onClick={() => updateBlock(block.id, (b) => ({ ...b, items: [...b.items, newMediaItem()] }))}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />Add a photo ({block.items.length} of {MAX_CAROUSEL_PICTURES})
              </Button>
            )}

            {block.kind !== 'video' && filled > 0 && block.items.some((i) => i.url.trim() && !i.caption.trim()) && (
              <p className="text-xs text-slate-500">
                {block.kind === 'carousel' ? 'Some photos have no caption yet.' : 'No caption yet.'} Say what it shows,
                and where any numbers come from.
              </p>
            )}

            <div>
              <Label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-400">Where it goes</Label>
              <Select
                value={block.after ? String(block.after) : 'middle'}
                onValueChange={(v) => updateBlock(block.id, (b) => ({ ...b, after: v === 'middle' ? null : Number(v) || null }))}
              >
                <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="middle">Halfway through the story</SelectItem>
                  {Array.from({ length: Math.max(paragraphs.length, block.after ?? 0) }, (_, i) => {
                    const text = paragraphs[i] ?? '';
                    return (
                      <SelectItem key={i + 1} value={String(i + 1)}>
                        After paragraph {i + 1}
                        {i + 1 === paragraphs.length ? ' (the end)' : ''}
                        {text ? `: “${opening(text)}”` : ''}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-slate-400">{whereItGoes(block)}</p>
            </div>
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange((list) => [...list, newMediaBlock('image')])}>
          <ImageIcon className="mr-1.5 h-3.5 w-3.5" />Add a photo
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange((list) => [...list, newMediaBlock('carousel')])}>
          <GalleryHorizontal className="mr-1.5 h-3.5 w-3.5" />Add a carousel
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={videos >= MAX_VIDEOS}
          onClick={() => onChange((list) => [...list, newMediaBlock('video')])}
        >
          <Film className="mr-1.5 h-3.5 w-3.5" />Add a video clip
        </Button>
        <span className="text-xs text-slate-400">
          {videos >= MAX_VIDEOS ? `That's the ${MAX_VIDEOS} clips a story can have.` : `Up to ${MAX_VIDEOS} clips per story.`}
        </span>
      </div>
    </div>
  );
}
