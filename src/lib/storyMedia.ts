/**
 * Photos, photo carousels and video clips inside a story — charts, a second
 * or tenth photograph, a few seconds of footage — each shown after the
 * paragraph the editor picks, with its own caption.
 *
 * They are kept as one 'media' entry among the story's internal notes (see
 * storyNotes.ts) rather than written into the body, so an editor can add,
 * move or remove them from their own fields without touching the story's
 * HTML. When the story is shown, placeStoryMedia leaves an empty marker after
 * each chosen paragraph and the page draws the block there (see
 * components/article/StoryMedia.tsx). A carousel needs buttons, which the
 * story's HTML filter rightly strips, so the blocks are never HTML at all.
 *
 * Stories used to carry one picture, as a 'mid_image' entry (or `midImage` in
 * the published JSON). That picture reads back as the first block, and the
 * next save stores it in the new form.
 */

import type { InternalNote } from '@/lib/adminDataService';
import { readNoteEntry, withNoteEntry } from '@/lib/storyNotes';

export type StoryMediaKind = 'image' | 'carousel' | 'video';

export interface MediaItem {
  url: string;
  caption: string;
  /** Used by the editor only, to keep each upload box with its picture; never saved. */
  key?: string;
}

export interface StoryMedia {
  /** Stable, so the editor can reorder blocks without mixing up their fields. */
  id: string;
  kind: StoryMediaKind;
  /** One picture or clip; a carousel has up to MAX_CAROUSEL_PICTURES. */
  items: MediaItem[];
  /** The paragraph it follows, counting from 1; null for halfway through. */
  after: number | null;
}

export const MAX_CAROUSEL_PICTURES = 3;
export const MAX_VIDEOS = 2;
export const MAX_VIDEO_SECONDS = 10;

/** Only real web addresses: anything pasted or dropped is uploaded before it is saved. */
export const isWebAddress = (url: string) => /^https?:\/\//i.test(url);

export function newMediaId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** An empty picture or clip for the editor to fill in. */
export const newMediaItem = (): MediaItem => ({ url: '', caption: '', key: newMediaId() });

/** An empty block for the editor; a carousel starts with room for two photos. */
export function newMediaBlock(kind: StoryMediaKind): StoryMedia {
  return { id: newMediaId(), kind, items: kind === 'carousel' ? [newMediaItem(), newMediaItem()] : [newMediaItem()], after: null };
}

/** Saved media with a key on every picture, so each upload box in the editor stays with its picture. */
export function withItemKeys(media: StoryMedia[]): StoryMedia[] {
  return media.map((block) => ({
    ...block,
    items: block.items.map((item) => (item.key ? item : { ...item, key: newMediaId() })),
  }));
}

function normalizeItem(value: unknown): MediaItem | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const url = typeof v.url === 'string' ? v.url.trim() : '';
  if (!isWebAddress(url)) return null;
  return { url, caption: typeof v.caption === 'string' ? v.caption.trim() : '' };
}

/**
 * The story's media from whatever shape it arrived in. Blocks with nothing in
 * them are dropped, a carousel keeps at most three pictures, and a story keeps
 * at most two clips.
 */
export function normalizeStoryMedia(value: unknown): StoryMedia[] {
  if (!Array.isArray(value)) return [];
  const out: StoryMedia[] = [];
  const ids = new Set<string>();
  let videos = 0;
  value.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const v = raw as Record<string, unknown>;
    const kind: StoryMediaKind = v.kind === 'carousel' || v.kind === 'video' ? v.kind : 'image';
    const items = (Array.isArray(v.items) ? v.items : [])
      .map(normalizeItem)
      .filter((item): item is MediaItem => item !== null)
      .slice(0, kind === 'carousel' ? MAX_CAROUSEL_PICTURES : 1);
    if (!items.length) return;
    if (kind === 'video' && ++videos > MAX_VIDEOS) return;
    let id = typeof v.id === 'string' && v.id.trim() ? v.id.trim() : `media-${i + 1}`;
    if (ids.has(id)) id = `media-${i + 1}`;
    ids.add(id);
    const after = Number(v.after);
    out.push({ id, kind, items, after: Number.isInteger(after) && after > 0 ? after : null });
  });
  return out;
}

/** The single picture stories carried before, as a list of one block. */
export function fromLegacyMidImage(value: unknown): StoryMedia[] {
  if (!value || typeof value !== 'object') return [];
  const v = value as Record<string, unknown>;
  return normalizeStoryMedia([
    { id: 'mid-image', kind: 'image', items: [{ url: v.url, caption: v.caption }], after: v.after },
  ]);
}

/** The story's media, read from its internal notes. */
export function readStoryMedia(notes: unknown): StoryMedia[] {
  const entry = readNoteEntry(notes, 'media');
  if (entry) return normalizeStoryMedia(entry.blocks);
  return fromLegacyMidImage(readNoteEntry(notes, 'mid_image'));
}

/** The internal notes with the story's media set, or removed when there is none. */
export function withStoryMedia(
  notes: InternalNote[] | undefined,
  media: StoryMedia[],
  by?: { id?: string; name?: string },
): InternalNote[] {
  const blocks = normalizeStoryMedia(media);
  // The one picture a story used to have is now the first of its blocks.
  const current = withNoteEntry(notes, 'mid_image', null, by);
  return withNoteEntry(current, 'media', blocks.length ? { blocks } : null, by);
}

/** The YouTube video a link points at, or null for anything else. */
export function youTubeId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1);
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:embed|shorts|live)\/([^/]+)/.exec(u.pathname)?.[1] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
}

const BLOCK = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI',
  'BLOCKQUOTE', 'FIGURE', 'TABLE', 'PRE', 'HR', 'IFRAME',
]);
/** Blocks that are never a paragraph and never hold the story's paragraphs. */
const NOT_PARAGRAPHS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'FIGURE', 'TABLE', 'PRE', 'HR', 'IFRAME']);

interface Paragraph { anchor: Node; text: string }

/**
 * The story's paragraphs, in order, each with the node to place media after.
 *
 * Bodies come in three shapes, and all of them have to count. Imports and the
 * WordPress archive use <p>. A story typed straight into the admin editor has
 * its first line as bare text and every line after it in a <div>. And Google
 * Docs pastes wrap everything in an inline element. So a paragraph is any
 * <p> or <div> with words and no blocks inside, or a run of loose text and
 * inline tags between blocks; quotes, lists, headings, tables and figures are
 * never paragraphs.
 */
function paragraphsOf(root: Element): Paragraph[] {
  const found: Paragraph[] = [];
  let run: Node[] = [];
  const endRun = () => {
    const text = run.map((n) => n.textContent ?? '').join('');
    if (text.trim()) found.push({ anchor: run[run.length - 1], text });
    run = [];
  };
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      run.push(node);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const holdsBlocks = Array.from(el.children).some((c) => BLOCK.has(c.tagName));
    if (!BLOCK.has(el.tagName) && !holdsBlocks) {
      run.push(el);
      continue;
    }
    endRun();
    if (NOT_PARAGRAPHS.has(el.tagName)) continue;
    if (holdsBlocks) found.push(...paragraphsOf(el));
    else if (el.textContent?.trim()) found.push({ anchor: el, text: el.textContent });
  }
  endRun();
  return found;
}

function parse(html: string): Document | null {
  if (typeof DOMParser === 'undefined') return null;
  return new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
}

/** The text of each paragraph, so the editor can say which one a block follows. */
export function paragraphTexts(html: string): string[] {
  const doc = parse(html || '');
  if (!doc) return [];
  return paragraphsOf(doc.body).map((p) => p.text.replace(/\s+/g, ' ').trim());
}

/**
 * Which paragraph a block follows, given how many the story has: the one
 * chosen, or halfway when none was. A story cut short after the editor chose
 * keeps the block at its end rather than losing it.
 */
export function mediaSlot(paragraphCount: number, after: number | null): number {
  if (paragraphCount <= 0) return 0;
  const wanted = after ?? Math.ceil(paragraphCount / 2);
  return Math.min(Math.max(1, wanted), paragraphCount);
}

/** Marks where block N goes; the page draws the block into it. */
export const MEDIA_SLOT_ATTR = 'data-story-media';

/**
 * The story's HTML with an empty marker for each block, after the paragraph
 * it follows. Blocks after the same paragraph keep their order.
 */
export function placeStoryMedia(html: string, media: StoryMedia[] | null | undefined): string {
  if (!media?.length || !html) return html;
  const doc = parse(html);
  if (!doc) return html;

  const paragraphs = paragraphsOf(doc.body);
  // No words yet (the body is still loading): wait for it rather than show
  // the media on its own. A body of only pictures or embeds gets them at the end.
  if (!paragraphs.length && !doc.body.querySelector('img, iframe, video, figure, table')) return html;

  const lastPlaced = new Map<Node, ChildNode>();
  media.forEach((_, i) => {
    const marker = doc.createElement('div');
    marker.setAttribute(MEDIA_SLOT_ATTR, String(i));
    const slot = mediaSlot(paragraphs.length, media[i].after);
    if (slot === 0) {
      doc.body.appendChild(marker);
      return;
    }
    const anchor = paragraphs[slot - 1].anchor;
    (lastPlaced.get(anchor) ?? (anchor as ChildNode)).after(marker);
    lastPlaced.set(anchor, marker);
  });
  return doc.body.innerHTML;
}
