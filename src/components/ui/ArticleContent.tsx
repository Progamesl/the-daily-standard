import { useEffect, useRef, useMemo } from "react";
import { sanitizeArticleHtml } from "@/lib/sanitizeHtml";
import { placeStoryMedia, MEDIA_SLOT_ATTR, type StoryMedia } from "@/lib/storyMedia";
import { StoryMediaPortals } from "@/components/article/StoryMedia";

interface ArticleContentProps {
  html: string;
  className?: string;
  /** Photos, carousels and clips placed between its paragraphs. */
  media?: StoryMedia[];
}

/**
 * Renders article body HTML. Keeps all images (publication + Google Docs embeds);
 * hides broken ones on error. No placeholder boxes.
 */
export function ArticleContent({ html, className = "", media }: ArticleContentProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // Extract font size from className
  const fontSizeStyle: { fontSize?: string; lineHeight?: number } = {};
  if (className.includes('text-xl')) {
    fontSizeStyle.fontSize = '1.25rem';
    fontSizeStyle.lineHeight = 1.9;
  } else if (className.includes('text-lg')) {
    fontSizeStyle.fontSize = '1.125rem';
    fontSizeStyle.lineHeight = 1.85;
  } else {
    fontSizeStyle.fontSize = '1rem';
    fontSizeStyle.lineHeight = 1.8;
  }

  // Clean and enhance the HTML once before rendering.
  //
  // Sanitising comes first and everything below it is presentation. This is put
  // straight into the page with dangerouslySetInnerHTML, so a <script> in a
  // story body would run for every reader — and story bodies come from staff,
  // from a WordPress export, and from pasted Google Docs.
  const cleaned = useMemo(() => {
    // Media goes in as empty markers, which the page fills in below.
    let result = sanitizeArticleHtml(placeStoryMedia(html || "", media)).trim();


    // Normalize HTML to prevent flickering when background data is slightly different
    result = result
      .replace(/&nbsp;/g, " ") // Normalize non-breaking spaces
      .replace(/\s+/g, " ") // Normalize multiple spaces
      .replace(/>\s+</g, "><") // Normalize whitespace between tags
      .trim();

    // If it's just empty paragraphs or whitespace, treat as empty
    if (!result.replace(/<[^>]*>/g, "").trim() && !result.includes("<img")) {
      return "";
    }

    return result
      .replace(/<!--[\s\S]*?-->/g, "") // Strip WP/GDocs comments
      .replace(/\s*class=["'][^"']*wp-[^"']*["']/gi, "") // Strip WP classes
      .replace(/<meta[^>]*>/gi, "") // Strip meta tags
      .replace(/<img([^>]*?)>/gi, (match, attrs) => {
        let newAttrs = attrs;
        if (!attrs.includes("loading")) newAttrs += ' loading="lazy"';
        if (!attrs.includes("decoding")) newAttrs += ' decoding="async"';
        if (!attrs.includes("referrerpolicy")) newAttrs += ' referrerpolicy="no-referrer"';
        return `<img${newAttrs}>`;
      })
      .replace(/(<p[^>]*>)(\s*)([A-Za-z])/, (match, pTag, whitespace, firstLetter, offset, fullString) => {
        if (fullString.indexOf('<p') === offset) {
          return `${pTag}${whitespace}<span class="drop-cap">${firstLetter}</span>`;
        }
        return match;
      });
  }, [html, media]);

  useEffect(() => {
    if (!containerRef.current || !cleaned) return;

    const links = containerRef.current.querySelectorAll("a[href]");
    links.forEach((link) => {
      const href = link.getAttribute("href");
      if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      }
    });

    // Not the story's media blocks: React draws those and handles their own
    // failures, and removing its nodes from under it would break the page.
    const images = Array.from(containerRef.current.querySelectorAll("img"))
      .filter((img) => !img.closest(`[${MEDIA_SLOT_ATTR}]`));
    images.forEach((img) => {
      img.onerror = () => {
        const fig = img.closest("figure");
        if (fig) fig.remove();
        else img.remove();
      };
    });
  }, [cleaned]);

  if (!cleaned) {
    return (
      <div className="py-12 text-center text-muted-foreground font-serif italic border-y border-border/20">
        Article content is being updated or is temporarily unavailable.
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        className={`article-body prose prose-lg max-w-none ap-style ${className}`}
        style={{ ...fontSizeStyle, color: 'hsl(var(--foreground))', minHeight: '100px' }}
        dangerouslySetInnerHTML={{ __html: cleaned }}
      />
      <StoryMediaPortals rootRef={containerRef} html={cleaned} media={media} />
    </>
  );
}
