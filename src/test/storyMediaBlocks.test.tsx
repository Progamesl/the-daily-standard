import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";

vi.mock("@/lib/supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "token-1" } } }) } },
}));

import { StoryMediaBlock } from "@/components/article/StoryMedia";
import { ArticleContent } from "@/components/ui/ArticleContent";
import { StoryMediaEditor } from "@/components/admin/StoryMediaEditor";
import { checkVideo, uploadVideo, videoType, VideoUploadError } from "@/lib/videoUpload";
import type { StoryMedia } from "@/lib/storyMedia";

const body = (n: number) => Array.from({ length: n }, (_, i) => `<p>Paragraph ${i + 1}.</p>`).join("");
const carousel: StoryMedia = {
  id: "c",
  kind: "carousel",
  items: [
    { url: "https://x.com/1.jpg", caption: "First" },
    { url: "https://x.com/2.jpg", caption: "Second" },
    { url: "https://x.com/3.jpg", caption: "Third" },
  ],
  after: null,
};
const clip: StoryMedia = { id: "v", kind: "video", items: [{ url: "https://x.com/clip.mp4", caption: "Warm-up" }], after: 1 };

describe("what readers see", () => {
  it("clicks through a carousel with the arrows, the dots and the keyboard, wrapping at the ends", () => {
    render(<StoryMediaBlock block={carousel} />);
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByText("First")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Next photo"));
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(screen.getByText("Second")).toBeInTheDocument();
    expect(screen.queryByText("First")).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Previous photo"));
    fireEvent.click(screen.getByLabelText("Previous photo"));
    expect(screen.getByText("3 / 3")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Show photo 2"));
    expect(screen.getByText("Second")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByText("2 / 3").parentElement!, { key: "ArrowRight" });
    expect(screen.getByText("Third")).toBeInTheDocument();

    // Only the photo showing is announced; the others are hidden from screen readers.
    const visible = screen.getAllByRole("img").filter((img) => img.getAttribute("aria-hidden") !== "true");
    expect(visible.map((img) => img.getAttribute("src"))).toEqual(["https://x.com/3.jpg"]);
  });

  it("shows a carousel whose other photos failed to load as a single photo", () => {
    const { container } = render(<StoryMediaBlock block={carousel} />);
    container.querySelectorAll("img").forEach((img, i) => i > 0 && fireEvent.error(img));
    expect(screen.queryByLabelText("Next photo")).not.toBeInTheDocument();
    expect(screen.getByText("First")).toBeInTheDocument();
  });

  it("plays an uploaded clip with the browser's controls and sound, and a YouTube link in YouTube's player", () => {
    const { container, rerender } = render(<StoryMediaBlock block={clip} />);
    const video = container.querySelector("video")!;
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("src", "https://x.com/clip.mp4#t=0.001");
    expect(video.muted).toBe(false);
    expect(video).not.toHaveAttribute("autoplay");
    expect(screen.getByText("Warm-up")).toBeInTheDocument();

    rerender(<StoryMediaBlock block={{ ...clip, items: [{ url: "https://youtu.be/dQw4w9WgXcQ", caption: "" }] }} />);
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("iframe")).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  });

  it("draws each block between the paragraphs of the article", () => {
    const { container } = render(<ArticleContent html={body(4)} media={[carousel, clip]} />);
    const story = container.querySelector(".article-body")!;
    const sequence = Array.from(story.querySelectorAll("p, figure")).map((el) =>
      el.tagName === "FIGURE" ? (el.querySelector("video") ? "VIDEO" : "CAROUSEL") : el.textContent,
    );
    expect(sequence).toEqual(["Paragraph 1.", "VIDEO", "Paragraph 2.", "CAROUSEL", "Paragraph 3.", "Paragraph 4."]);
    expect(screen.getByLabelText("Next photo").tagName).toBe("BUTTON");
  });
});

describe("the admin card", () => {
  function Harness({ start = [] as StoryMedia[] }) {
    const [media, setMedia] = useState<StoryMedia[]>(start);
    return <StoryMediaEditor media={media} onChange={(change) => setMedia(change)} bodyHtml={body(3)} />;
  }

  it("takes as many photos as a story needs, three to a carousel, and two clips", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Add a photo"));
    fireEvent.click(screen.getByText("Add a photo"));
    expect(screen.getAllByText("Photo", { selector: "p" })).toHaveLength(2);

    fireEvent.click(screen.getByText("Add a carousel"));
    expect(screen.getByText("Photo 1")).toBeInTheDocument();
    expect(screen.getByText("Photo 2")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Add a photo (2 of 3)"));
    expect(screen.getByText("Photo 3")).toBeInTheDocument();
    expect(screen.queryByText(/Add a photo \(/)).not.toBeInTheDocument();

    const addClip = screen.getByText("Add a video clip").closest("button")!;
    fireEvent.click(addClip);
    fireEvent.click(addClip);
    expect(addClip).toBeDisabled();
    expect(screen.getByText("That's the 2 clips a story can have.")).toBeInTheDocument();
  });

  it("says where each block lands, and moves and removes them", () => {
    const one = { ...clip, id: "one", after: 1 };
    const two = { ...clip, id: "two", after: 3, items: [{ url: "https://x.com/b.mp4", caption: "Second clip" }] };
    render(<Harness start={[one, two]} />);
    expect(screen.getByText("Readers see it between paragraphs 1 and 2.")).toBeInTheDocument();
    expect(screen.getByText("Readers see it at the end of the story.")).toBeInTheDocument();

    fireEvent.click(screen.getAllByLabelText("Move up the list")[1]);
    expect(screen.getAllByPlaceholderText(/Caption: what readers are watching/).map((i) => (i as HTMLInputElement).value))
      .toEqual(["Second clip", "Warm-up"]);

    fireEvent.click(screen.getAllByLabelText("Remove this video clip")[0]);
    expect(screen.getAllByPlaceholderText(/Caption: what readers are watching/)).toHaveLength(1);
    expect(screen.getByText("Add a video clip").closest("button")).not.toBeDisabled();
  });
});

describe("checking a clip before it goes up", () => {
  const file = (name: string, type: string, mb = 1) => {
    const f = new File(["x"], name, { type });
    Object.defineProperty(f, "size", { value: mb * 1024 * 1024 });
    return f;
  };

  it("knows a clip by its name when the system gives no type, as with some iPhone files", () => {
    expect(videoType(file("IMG_0412.MOV", ""))).toBe("video/quicktime");
    expect(videoType(file("clip.avi", ""))).toBeNull();
  });

  it("allows ten seconds (and a trim's worth over), up to 100 MB", () => {
    expect(checkVideo(file("a.mp4", "video/mp4"), 10.3)).toEqual({});
    expect(checkVideo(file("a.mp4", "video/mp4"), 12).error).toMatch(/12 seconds long/);
    expect(checkVideo(file("a.avi", "video/x-msvideo"), 5).error).toMatch(/MP4, MOV or WEBM/);
    expect(checkVideo(file("a.mp4", "video/mp4", 101), 5).error).toMatch(/up to 100 MB/);
    expect(checkVideo(file("a.mp4", "video/mp4", 45), 5).warning).toMatch(/45 MB/);
    expect(checkVideo(file("a.mov", "video/quicktime"), null).warning).toMatch(/MP4 plays everywhere/);
  });
});

describe("uploading a clip", () => {
  type Sent = { method: string; url: string; headers: Record<string, string> };
  let sent: Sent[];
  let respond: (req: Sent) => { status: number; text: string };

  class FakeXHR {
    method = "";
    url = "";
    headers: Record<string, string> = {};
    status = 0;
    responseText = "";
    upload: { onprogress: null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) } = { onprogress: null };
    onload: null | (() => void) = null;
    onerror: null | (() => void) = null;
    open(method: string, url: string) { this.method = method; this.url = url; }
    setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    send() {
      const req = { method: this.method, url: this.url, headers: this.headers };
      sent.push(req);
      const r = respond(req);
      setTimeout(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 });
        if (r.status === 0) return this.onerror?.();
        this.status = r.status;
        this.responseText = r.text;
        this.onload?.();
      }, 0);
    }
  }

  const fetchMock = vi.fn();
  const big = () => new File([new Uint8Array(5 * 1024 * 1024)], "clip.mp4", { type: "video/mp4" });
  const small = () => new File([new Uint8Array(1024)], "clip.mp4", { type: "video/mp4" });

  beforeEach(() => {
    sent = [];
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset().mockResolvedValue(
      new Response(JSON.stringify({ uploadUrl: "https://acct.r2.cloudflarestorage.com/b/videos/1.mp4?sig", url: "https://pub.r2.dev/videos/1.mp4", headers: { "Content-Type": "video/mp4" } })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends a small clip the way photos go, with no setup needed", async () => {
    respond = () => ({ status: 200, text: JSON.stringify({ url: "https://pub.r2.dev/videos/s.mp4" }) });
    const progress = vi.fn();
    await expect(uploadVideo(small(), progress)).resolves.toBe("https://pub.r2.dev/videos/s.mp4");
    expect(sent).toEqual([{ method: "POST", url: "/api/upload-image", headers: { "Content-Type": "video/mp4", "X-File-Name": "clip.mp4" } }]);
    expect(progress).toHaveBeenCalledWith(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a big clip straight to storage with a signed link asked for as the signed-in user", async () => {
    respond = () => ({ status: 200, text: "" });
    await expect(uploadVideo(big())).resolves.toBe("https://pub.r2.dev/videos/1.mp4");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/upload-video");
    expect(init.headers.Authorization).toBe("Bearer token-1");
    expect(JSON.parse(init.body)).toEqual({ type: "video/mp4", size: 5 * 1024 * 1024 });
    expect(sent).toEqual([{ method: "PUT", url: "https://acct.r2.cloudflarestorage.com/b/videos/1.mp4?sig", headers: { "Content-Type": "video/mp4" } }]);
  });

  it("falls back to the signed link when the small route is not there", async () => {
    respond = (req) => (req.method === "POST" ? { status: 404, text: "Not found" } : { status: 200, text: "" });
    await expect(uploadVideo(small())).resolves.toBe("https://pub.r2.dev/videos/1.mp4");
    expect(sent.map((r) => r.method)).toEqual(["POST", "PUT"]);
  });

  it("explains the one-time storage setting when the browser is not let through", async () => {
    respond = () => ({ status: 0, text: "" });
    const upload = uploadVideo(big());
    await expect(upload).rejects.toBeInstanceOf(VideoUploadError);
    await expect(upload).rejects.toThrow(/docs\/VIDEO_UPLOADS\.md/);
  });

  it("passes on what the server said when it refuses", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Only staff accounts can upload video." }), { status: 403 }));
    await expect(uploadVideo(big())).rejects.toThrow("Only staff accounts can upload video.");
    expect(sent).toEqual([]);
  });
});
