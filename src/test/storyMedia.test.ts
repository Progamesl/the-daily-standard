import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { pathToFileURL } from "url";
import {
  placeStoryMedia,
  mediaSlot,
  paragraphTexts,
  readStoryMedia,
  withStoryMedia,
  normalizeStoryMedia,
  youTubeId,
  MEDIA_SLOT_ATTR,
  type StoryMedia,
} from "@/lib/storyMedia";
import { readTopics, withTopics } from "@/lib/topics";
import { isStoryDataNote, readNoteEntry, withNoteEntry } from "@/lib/storyNotes";
import { normalizeArticle } from "@/lib/normalizeArticle";
import { sanitizeArticleHtml } from "@/lib/sanitizeHtml";

const body = (n: number) => Array.from({ length: n }, (_, i) => `<p>Paragraph ${i + 1}.</p>`).join("");
const photo = (after: number | null = null, id = "a"): StoryMedia => ({
  id,
  kind: "image",
  items: [{ url: `https://cdn.example.com/${id}.png`, caption: "Turnout by grade" }],
  after,
});

/** The story in order: P1, P2… for paragraphs and M0, M1… for each block's marker. */
function order(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.body.querySelectorAll(`p, [${MEDIA_SLOT_ATTR}]`)).map((el) =>
    el.hasAttribute(MEDIA_SLOT_ATTR)
      ? `M${el.getAttribute(MEDIA_SLOT_ATTR)}`
      : (el.textContent ?? "").replace("Paragraph ", "P").replace(".", ""),
  );
}

describe("placing photos and clips in the story", () => {
  it("goes halfway through when no paragraph is chosen", () => {
    expect(order(placeStoryMedia(body(4), [photo()]))).toEqual(["P1", "P2", "M0", "P3", "P4"]);
    expect(order(placeStoryMedia(body(5), [photo()]))).toEqual(["P1", "P2", "P3", "M0", "P4", "P5"]);
  });

  it("goes after the chosen paragraph, including the last, and stays in a story cut short", () => {
    expect(order(placeStoryMedia(body(5), [photo(1)]))).toEqual(["P1", "M0", "P2", "P3", "P4", "P5"]);
    expect(order(placeStoryMedia(body(3), [photo(3)]))).toEqual(["P1", "P2", "P3", "M0"]);
    // The story was cut after the editor picked paragraph 9.
    expect(order(placeStoryMedia(body(3), [photo(9)]))).toEqual(["P1", "P2", "P3", "M0"]);
    expect(mediaSlot(1, null)).toBe(1);
    expect(mediaSlot(0, 3)).toBe(0);
  });

  it("puts as many as the story has where each was asked for, in list order", () => {
    const media = [photo(1, "a"), photo(3, "b"), photo(1, "c"), photo(null, "d")];
    expect(order(placeStoryMedia(body(4), media))).toEqual(["P1", "M0", "M2", "P2", "M3", "P3", "M1", "P4"]);
  });

  it("counts only paragraphs with words in, outside quotes and lists", () => {
    const html = "<p>One.</p><p> </p><blockquote><p>Quoted.</p></blockquote><p>Two.</p><ul><li><p>Item.</p></li></ul><p>Three.</p>";
    expect(paragraphTexts(html)).toEqual(["One.", "Two.", "Three."]);
  });

  it("finds the paragraphs in a story typed straight into the admin editor", () => {
    // What the editor actually saves: the first line bare, every line after it in a <div>.
    const typed = "First line.<div>Second line.</div><div>Third line.</div><div>Fourth line.</div>";
    expect(paragraphTexts(typed)).toEqual(["First line.", "Second line.", "Third line.", "Fourth line."]);
    const html = placeStoryMedia(typed, [photo()]);
    expect(html.indexOf("Second line.")).toBeLessThan(html.indexOf(MEDIA_SLOT_ATTR));
    expect(html.indexOf(MEDIA_SLOT_ATTR)).toBeLessThan(html.indexOf("Third line."));
    const early = placeStoryMedia(typed, [photo(1)]);
    expect(early.indexOf("First line.")).toBeLessThan(early.indexOf(MEDIA_SLOT_ATTR));
    expect(early.indexOf(MEDIA_SLOT_ATTR)).toBeLessThan(early.indexOf("Second line."));
  });

  it("looks inside a wrapper, as Google Docs pastes have", () => {
    const pasted = '<b id="docs-internal"><p>One.</p><p>Two.</p><p>Three.</p></b>';
    expect(paragraphTexts(pasted)).toEqual(["One.", "Two.", "Three."]);
    const html = placeStoryMedia(pasted, [photo()]);
    expect(html.indexOf("Two.")).toBeLessThan(html.indexOf(MEDIA_SLOT_ATTR));
    expect(html.indexOf(MEDIA_SLOT_ATTR)).toBeLessThan(html.indexOf("Three."));
  });

  it("waits for the body, and leaves a story without media alone", () => {
    expect(placeStoryMedia("", [photo()])).toBe("");
    expect(placeStoryMedia("<p> </p>", [photo()])).toBe("<p> </p>");
    expect(placeStoryMedia("Just one line of text", [photo()])).toContain(MEDIA_SLOT_ATTR);
    expect(placeStoryMedia(body(3), undefined)).toBe(body(3));
    expect(placeStoryMedia(body(3), [])).toBe(body(3));
    // A story of only an embed still gets its media, at the end.
    expect(order(placeStoryMedia('<iframe src="https://open.spotify.com/x"></iframe>', [photo()]))).toEqual(["M0"]);
  });

  it("keeps its markers through the story's HTML filter, which strips buttons", () => {
    const safe = sanitizeArticleHtml(placeStoryMedia(body(2), [photo(), photo(2, "b")]));
    expect(order(safe)).toEqual(["P1", "M0", "P2", "M1"]);
    expect(sanitizeArticleHtml('<p>x</p><button onclick="alert(1)">Next</button>')).not.toContain("button");
  });
});

describe("keeping media with the story", () => {
  const media: StoryMedia[] = [
    photo(2),
    {
      id: "c",
      kind: "carousel",
      items: [
        { url: "https://x.com/1.jpg", caption: "One" },
        { url: "https://x.com/2.jpg", caption: "Two" },
      ],
      after: null,
    },
    { id: "v", kind: "video", items: [{ url: "https://x.com/clip.mp4", caption: "Warm-up" }], after: 1 },
  ];

  it("round-trips through the notes alongside topics, out of the notes panel", () => {
    let notes = withTopics([], ["technology"]);
    notes = withStoryMedia(notes, media);
    expect(readStoryMedia(notes)).toEqual(media);
    expect(readTopics(notes)).toEqual(["technology"]);
    expect(notes.filter((n) => !isStoryDataNote(n))).toEqual([]);
    expect(readStoryMedia(withStoryMedia(notes, []))).toEqual([]);
    expect(withStoryMedia(notes, []).some((n) => isStoryDataNote(n, "media"))).toBe(false);
  });

  it("reads a story's old single picture as its first photo, and replaces it on the next save", () => {
    const old = withNoteEntry([], "mid_image", { url: "https://x.com/chart.png", caption: "Chart", after: 3 });
    expect(readStoryMedia(old)).toEqual([
      { id: "mid-image", kind: "image", items: [{ url: "https://x.com/chart.png", caption: "Chart" }], after: 3 },
    ]);
    const saved = withStoryMedia(old, [...readStoryMedia(old), photo()]);
    expect(readNoteEntry(saved, "mid_image")).toBeNull();
    expect(readStoryMedia(saved).map((b) => b.id)).toEqual(["mid-image", "a"]);
    // Removing every block removes the old picture too, rather than bringing it back.
    expect(readStoryMedia(withStoryMedia(old, []))).toEqual([]);
  });

  it("keeps only web addresses, three photos a carousel and two clips a story", () => {
    const four = [1, 2, 3, 4].map((n) => ({ url: `https://x.com/${n}.jpg`, caption: "" }));
    const clip = (n: number) => ({ kind: "video", items: [{ url: `https://x.com/${n}.mp4` }] });
    const out = normalizeStoryMedia([
      { kind: "image", items: [{ url: "data:image/png;base64,AAAA" }] },
      { kind: "image", items: [{ url: "javascript:alert(1)" }] },
      { kind: "carousel", items: four },
      clip(1),
      clip(2),
      clip(3),
      { kind: "image", items: [{ url: " https://x.com/a.png ", caption: " A ", key: "editor-only" }], after: "3" },
      "nonsense",
    ]);
    expect(out.map((b) => b.kind)).toEqual(["carousel", "video", "video", "image"]);
    expect(out[0].items).toHaveLength(3);
    expect(out[3]).toEqual({ id: "media-7", kind: "image", items: [{ url: "https://x.com/a.png", caption: "A" }], after: 3 });
  });

  it("survives the public normaliser, including stories published with one picture", () => {
    expect(normalizeArticle({ id: "1", slug: "s", media }).media).toEqual(media);
    const old = normalizeArticle({ id: "2", slug: "t", midImage: { url: "https://x.com/c.png", caption: "C" } });
    expect(old.media).toEqual([{ id: "mid-image", kind: "image", items: [{ url: "https://x.com/c.png", caption: "C" }], after: null }]);
    expect("midImage" in old).toBe(false);
    expect(normalizeArticle({ id: "3", slug: "u" }).media).toBeUndefined();
  });

  it("publishes the same media the site reads (api/sync-r2.js and the publish script keep a copy)", () => {
    const fromFile = (path: string) => {
      const src = readFileSync(path, "utf8");
      const start = src.indexOf("function normalizeStoryMedia");
      const end = src.indexOf("\n/**", src.indexOf("function storyMediaOf"));
      return src.slice(start, end);
    };
    const server = fromFile("api/sync-r2.js");
    expect(fromFile("scripts/publishArticlesToR2.mjs")).toBe(server);
    const { storyMediaOf } = new Function("readNoteEntry", `${server}\nreturn { storyMediaOf };`)(readNoteEntry);

    const notes = withStoryMedia([], media);
    expect(storyMediaOf({ internal_notes: notes })).toEqual(readStoryMedia(notes));
    const old = withNoteEntry([], "mid_image", { url: "https://x.com/chart.png", caption: "Chart", after: 3 });
    expect(storyMediaOf({ internal_notes: old })).toEqual(readStoryMedia(old));
    expect(storyMediaOf({ internal_notes: [] })).toEqual([]);
    const messy = [{ kind: "carousel", items: [1, 2, 3, 4].map((n) => ({ url: `https://x.com/${n}.jpg` })) }, { kind: "video", items: [] }];
    expect(storyMediaOf({ media: messy })).toEqual(normalizeStoryMedia(messy));
  });
});

describe("YouTube links", () => {
  it("finds the video in each kind of link, and nothing in other links", () => {
    expect(youTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")).toBe("dQw4w9WgXcQ");
    expect(youTubeId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeId("https://m.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeId("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeId("https://pub-x.r2.dev/videos/clip.mp4")).toBeNull();
    expect(youTubeId("https://evil.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youTubeId("not a link")).toBeNull();
  });
});

describe("the signed upload link for clips (api/upload-video.js)", () => {
  // Server code, loaded from disk as the server loads it.
  const uploadVideoApi = () => import(/* @vite-ignore */ pathToFileURL(resolve("api/upload-video.js")).href);

  it("matches the worked example in AWS's Signature Version 4 documentation", async () => {
    const { presignUrl } = await uploadVideoApi();
    const url = presignUrl({
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      expiresIn: 86400,
      now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("signs the clip's type, so the upload has to say what it is", async () => {
    const { presignUrl } = await uploadVideoApi();
    const url = new URL(
      presignUrl({
        method: "PUT",
        url: "https://acct.r2.cloudflarestorage.com/octagon-images/videos/abc.mp4",
        accessKeyId: "id",
        secretAccessKey: "secret",
        headers: { "Content-Type": "video/mp4" },
        now: new Date("2026-12-10T12:00:00Z"),
      }),
    );
    expect(url.pathname).toBe("/octagon-images/videos/abc.mp4");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(url.searchParams.get("X-Amz-Credential")).toBe("id/20261210/auto/s3/aws4_request");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  });
});
