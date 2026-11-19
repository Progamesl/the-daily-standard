import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { InternalNote } from "@/lib/adminDataService";

// A stand-in for Supabase's articles table that records what is written.
const db = vi.hoisted(() => ({
  rows: {} as Record<string, { internal_notes: unknown; status: string }>,
  updates: [] as { id: string; payload: Record<string, unknown> }[],
  contains: [] as { column: string; value: unknown }[],
}));

vi.mock("@/lib/supabaseClient", () => {
  const from = () => ({
    select: (columns: string) => ({
      // The admin's background list load; this stand-in has no list to give.
      order: async () => ({ data: [], error: null }),
      eq: (_col: string, id: string) => ({
        maybeSingle: async () => ({ data: db.rows[id] ?? null, error: null }),
      }),
      contains: async (column: string, value: unknown) => {
        db.contains.push({ column, value });
        const wanted = JSON.parse(String(value)) as { id: string }[];
        const ids = Object.entries(db.rows)
          .filter(([, row]) => Array.isArray(row.internal_notes)
            && wanted.every((w) => (row.internal_notes as { id: string }[]).some((n) => n.id === w.id)))
          .map(([id]) => ({ id }));
        return { data: columns === "id" ? ids : null, error: null };
      },
    }),
    update: (payload: Record<string, unknown>) => ({
      eq: (_col: string, id: string) => ({
        select: async () => {
          db.updates.push({ id, payload });
          if (db.rows[id]) db.rows[id] = { ...db.rows[id], ...payload } as never;
          return { data: db.rows[id] ? [{ id }] : [], error: null };
        },
      }),
    }),
  });
  return { supabase: { from }, isSupabaseConfigured: () => true, getSupabaseClient: () => ({ from }) };
});

import { LATEST_ISSUE, readLatestIssue, withLatestIssue } from "@/lib/latestIssue";
import { isStoryDataNote } from "@/lib/storyNotes";
import { withTopics, readTopics, TOPICS } from "@/lib/topics";
import { normalizeArticle } from "@/lib/normalizeArticle";
import { sections } from "@/data/seedData";
import { setR2ArticleCache, clearR2ArticleCache, getPublicArticlesBySection } from "@/lib/publicDataService";
import { getLatestIssueIds, setLatestIssue } from "@/lib/adminDataService";

const note = (content: string, id = "n1"): InternalNote => ({
  id,
  authorId: "u1",
  authorName: "Editor",
  content,
  createdAt: "2026-10-01T00:00:00.000Z",
  type: "note",
});

describe("the latest issue, kept in a story's notes", () => {
  it("has a page slug no section or topic page uses", () => {
    const taken = new Set([...sections, ...TOPICS].map((s) => s.slug));
    expect(taken.has(LATEST_ISSUE.slug)).toBe(false);
  });

  it("puts a story in and takes it out without touching the other notes", () => {
    const start = withTopics([note("a real note")], ["technology"]);
    const inIssue = withLatestIssue(start, true);
    expect(readLatestIssue(inIssue)).toBe(true);
    expect(readTopics(inIssue)).toEqual(["technology"]);
    expect(inIssue.filter((n) => !isStoryDataNote(n))).toEqual([note("a real note")]);

    const out = withLatestIssue(inIssue, false);
    expect(readLatestIssue(out)).toBe(false);
    expect(out).toEqual(start);
  });

  it("leaves the notes as they are when nothing changes", () => {
    const inIssue = withLatestIssue([note("a")], true);
    expect(withLatestIssue(inIssue, true)).toBe(inIssue);
    const plain = [note("a")];
    expect(withLatestIssue(plain, false)).toBe(plain);
  });

  it("only counts a real true from published data", () => {
    expect(normalizeArticle({ id: "1", slug: "s", latestIssue: true }).latestIssue).toBe(true);
    expect(normalizeArticle({ id: "1", slug: "s", latestIssue: "yes" }).latestIssue).toBe(false);
    expect(normalizeArticle({ id: "1", slug: "s" }).latestIssue).toBe(false);
  });
});

describe("the Latest Issue page", () => {
  afterEach(() => clearR2ArticleCache());

  const story = (id: string, section: string, latestIssue: boolean, day: number) => ({
    article: normalizeArticle({
      id, slug: id, headline: id, section, latestIssue,
      publishedAt: new Date(Date.UTC(2026, 10, day)).toISOString(),
    }),
    featured: false,
    priority: "normal",
  });

  it("lists the issue's stories from every section, newest first, and nothing else", () => {
    setR2ArticleCache([
      story("sports-old", "sports", true, 3),
      story("news-new", "us", true, 10),
      story("news-not-in-issue", "us", false, 12),
    ]);
    expect(getPublicArticlesBySection(LATEST_ISSUE.slug).map((a) => a.id)).toEqual(["news-new", "sports-old"]);
    // And a story stays in its own section too (alongside the archive's).
    expect(getPublicArticlesBySection("us").map((a) => a.id).slice(0, 2)).toEqual(["news-not-in-issue", "news-new"]);
  });
});

describe("marking the latest issue from the Stories page", () => {
  const publishes: string[] = [];

  beforeEach(() => {
    db.rows = {
      a: { internal_notes: [note("a real note")], status: "published" },
      b: { internal_notes: null, status: "draft" },
      c: { internal_notes: withLatestIssue([], true), status: "published" },
    };
    db.updates = [];
    db.contains = [];
    publishes.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      publishes.push(url);
      return new Response(JSON.stringify({ ok: true, total: 3 }), { status: 200 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks the database for just the ids carrying the mark", async () => {
    expect([...(await getLatestIssueIds())]).toEqual(["c"]);
    expect(db.contains).toEqual([{ column: "internal_notes", value: '[{"id":"latest_issue"}]' }]);
  });

  it("writes only the notes, keeps the ones already there, and rebuilds the site once", async () => {
    const result = await setLatestIssue(["a", "b"], true, { id: "u1", name: "Editor" });

    expect(db.updates.map((u) => u.id)).toEqual(["a", "b"]);
    for (const u of db.updates) expect(Object.keys(u.payload)).toEqual(["internal_notes"]);
    const aNotes = db.updates[0].payload.internal_notes as InternalNote[];
    expect(readLatestIssue(aNotes)).toBe(true);
    expect(aNotes.filter((n) => !isStoryDataNote(n))).toEqual([note("a real note")]);
    expect(readLatestIssue(db.updates[1].payload.internal_notes)).toBe(true);

    expect(publishes).toEqual(["/api/sync-r2"]);
    expect(result).toMatchObject({ ok: true });
    expect([...(await getLatestIssueIds())].sort()).toEqual(["a", "b", "c"]);
  });

  it("skips the write for a story already marked, and does not rebuild for drafts alone", async () => {
    await setLatestIssue(["c"], true);
    expect(db.updates).toEqual([]);

    publishes.length = 0;
    expect(await setLatestIssue(["b"], true)).toBeNull();
    expect(publishes).toEqual([]);
  });

  it("clears the issue for a new one", async () => {
    await setLatestIssue(["a"], true);
    await setLatestIssue([...(await getLatestIssueIds())], false);
    expect([...(await getLatestIssueIds())]).toEqual([]);
    expect(db.rows.a.internal_notes).toEqual([note("a real note")]);
  });

  it("says how far it got when a story cannot be changed", async () => {
    await expect(setLatestIssue(["a", "missing", "b"], true)).rejects.toThrow(/1 of 3 stories were changed/);
    // What was saved still reaches readers.
    expect(publishes).toEqual(["/api/sync-r2"]);
  });
});
