/**
 * Photos, photo carousels and video clips inside a story, drawn where
 * placeStoryMedia left a marker (see src/lib/storyMedia.ts).
 *
 * The story's HTML is put on the page with dangerouslySetInnerHTML, after a
 * filter that strips buttons and anything else that could run. So the blocks
 * are not HTML: each is a React component rendered into its marker through a
 * portal. Addresses come from the story's saved media list, which only keeps
 * real web addresses, and captions are text, never markup.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { MEDIA_SLOT_ATTR, youTubeId, type MediaItem, type StoryMedia } from "@/lib/storyMedia";

type Tone = "light" | "dark";

const captionClass = (tone: Tone) =>
  cn(
    "mt-2 text-center font-sans text-[0.8125rem] leading-snug",
    tone === "dark" ? "text-slate-400" : "text-muted-foreground",
  );

function MediaPicture({ item, tone }: { item: MediaItem; tone: Tone }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure className="not-prose story-media my-8">
      <img
        src={item.url}
        alt={item.caption}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="mx-auto block h-auto max-w-full rounded-lg"
      />
      {item.caption && <figcaption className={captionClass(tone)}>{item.caption}</figcaption>}
    </figure>
  );
}

/**
 * Up to three photos, one at a time. Arrows on either side, dots underneath,
 * a swipe on a phone, or the arrow keys once it has focus. Every photo sits in
 * the same grid cell, so the box is as tall as the tallest one and the text
 * below does not jump as readers click through.
 */
function MediaCarousel({ items: all, tone }: { items: MediaItem[]; tone: Tone }) {
  const [failed, setFailed] = useState<string[]>([]);
  const items = all.filter((item) => !failed.includes(item.url));
  const [index, setIndex] = useState(0);
  const touchX = useRef<number | null>(null);

  if (!items.length) return null;
  if (items.length === 1) return <MediaPicture item={items[0]} tone={tone} />;

  const count = items.length;
  const current = Math.min(index, count - 1);
  const go = (step: number) => setIndex((current + step + count) % count);
  const arrow =
    "absolute top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white shadow transition hover:bg-black/75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

  return (
    <figure className="not-prose story-media my-8" role="group" aria-roledescription="carousel" aria-label={`Photos, ${count}`}>
      <div
        className="relative outline-none"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
        }}
        onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
        onTouchEnd={(e) => {
          const start = touchX.current;
          touchX.current = null;
          const end = e.changedTouches[0]?.clientX;
          if (start == null || end == null || Math.abs(end - start) < 40) return;
          go(end < start ? 1 : -1);
        }}
      >
        <div className="grid">
          {items.map((item, i) => (
            <img
              key={item.url}
              src={item.url}
              alt={item.caption || `Photo ${i + 1} of ${count}`}
              aria-hidden={i !== current}
              loading="lazy"
              decoding="async"
              onError={() => setFailed((f) => [...f, item.url])}
              className={cn(
                "col-start-1 row-start-1 mx-auto block h-auto max-h-[75vh] w-auto max-w-full self-center rounded-lg transition-opacity duration-500",
                i === current ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            />
          ))}
        </div>
        <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className={cn(arrow, "left-2")}>
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button type="button" onClick={() => go(1)} aria-label="Next photo" className={cn(arrow, "right-2")}>
          <ChevronRight className="h-5 w-5" />
        </button>
        <span className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 font-sans text-xs text-white">
          {current + 1} / {count}
        </span>
      </div>
      <div className="mt-3 flex justify-center gap-1">
        {items.map((item, i) => (
          <button
            key={item.url}
            type="button"
            onClick={() => setIndex(i)}
            aria-label={`Show photo ${i + 1}`}
            aria-current={i === current}
            className="flex h-6 w-6 items-center justify-center"
          >
            <span
              className={cn(
                "block h-2 w-2 rounded-full transition-colors",
                i === current
                  ? tone === "dark" ? "bg-slate-200" : "bg-foreground"
                  : tone === "dark" ? "bg-slate-600" : "bg-muted-foreground/40",
              )}
            />
          </button>
        ))}
      </div>
      {items[current].caption && (
        <figcaption className={cn(captionClass(tone), "mt-1")} aria-live="polite">
          {items[current].caption}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * A clip uploaded with the story, with the browser's own controls: play,
 * sound, full screen. Nothing plays until the reader presses play, so it plays
 * with sound. The "#t=0.001" makes Safari on iPhone show the first frame
 * instead of a black box. A YouTube link is shown in YouTube's player.
 */
function MediaVideo({ item, tone }: { item: MediaItem; tone: Tone }) {
  const youTube = youTubeId(item.url);
  return (
    <figure className="not-prose story-media my-8">
      {youTube ? (
        <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${youTube}`}
            title={item.caption || "Video"}
            className="absolute inset-0 h-full w-full"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      ) : (
        <video
          src={`${item.url}#t=0.001`}
          controls
          playsInline
          preload="metadata"
          aria-label={item.caption || "Video clip"}
          className="mx-auto block h-auto max-h-[75vh] max-w-full rounded-lg bg-black"
        />
      )}
      {item.caption && <figcaption className={captionClass(tone)}>{item.caption}</figcaption>}
    </figure>
  );
}

export function StoryMediaBlock({ block, tone = "light" }: { block: StoryMedia; tone?: Tone }) {
  if (block.kind === "video") return <MediaVideo item={block.items[0]} tone={tone} />;
  if (block.kind === "carousel") return <MediaCarousel items={block.items} tone={tone} />;
  return <MediaPicture item={block.items[0]} tone={tone} />;
}

/**
 * Draws each block into its marker inside `rootRef`. `html` is the exact HTML
 * the root was given, so the markers are looked up again whenever it changes.
 */
export function StoryMediaPortals({
  rootRef,
  html,
  media,
  tone = "light",
}: {
  rootRef: RefObject<HTMLElement>;
  html: string;
  media: StoryMedia[] | undefined;
  tone?: Tone;
}) {
  const [slots, setSlots] = useState<Element[]>([]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    setSlots(root && media?.length ? Array.from(root.querySelectorAll(`[${MEDIA_SLOT_ATTR}]`)) : []);
  }, [rootRef, html, media]);

  return (
    <>
      {slots.map((slot) => {
        const block = media?.[Number(slot.getAttribute(MEDIA_SLOT_ATTR))];
        return block ? createPortal(<StoryMediaBlock block={block} tone={tone} />, slot, block.id) : null;
      })}
    </>
  );
}
