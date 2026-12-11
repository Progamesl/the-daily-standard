/**
 * POST /api/sync-r2
 *
 * Fetches all published articles from Supabase (+ seed data from octagonData.json),
 * merges them, then uploads two static JSON files to Cloudflare R2:
 *
 *   articles/articles.json          — lightweight list (no body) for homepage/section pages
 *   articles/content/{slug}.json    — full article body for article pages
 *
 * The public site reads from R2 (zero Supabase egress, free Cloudflare CDN egress).
 * Called automatically from the CMS after every article save.
 */

import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let octagonData;
try {
  const raw = readFileSync(join(__dirname, '../src/data/octagonData.json'), 'utf8');
  octagonData = JSON.parse(raw);
} catch {
  octagonData = { articles: [], authors: [], sections: [] };
}

const {
  VITE_SUPABASE_URL: SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET = 'octagon-images',
  R2_S3_ENDPOINT,
} = process.env;

/**
 * Story data the CMS keeps among a story's internal notes, because the
 * articles table has no column for it: co-authors, topic pages, photos and
 * video inside the story, and the latest issue. See
 * src/lib/storyNotes.ts, which this copies. Only these values are published;
 * the notes themselves never leave this file.
 */
function readNoteEntry(notes, kind) {
  if (!Array.isArray(notes)) return null;
  for (const note of notes) {
    try {
      const parsed = JSON.parse(note?.content ?? '');
      if (parsed?.kind === kind) return parsed;
    } catch { /* an ordinary note */ }
  }
  return null;
}

/** Everyone besides the main author who wrote a story. */
function readCoAuthors(notes) {
  const authors = readNoteEntry(notes, 'co_authors')?.authors;
  if (!Array.isArray(authors)) return [];
  return authors
    .filter(a => a && typeof a.id === 'string' && a.id && typeof a.name === 'string' && a.name.trim())
    .map(a => ({ id: a.id, name: a.name.trim() }));
}

/** The topic pages (Politics, Technology…) a story is also listed on. */
function readTopics(notes) {
  const topics = readNoteEntry(notes, 'topics')?.topics;
  return Array.isArray(topics) ? [...new Set(topics.filter(t => typeof t === 'string' && t))] : [];
}

/** Whether the story is in the newest print issue (the Latest Issue page). */
function readLatestIssue(notes) {
  return readNoteEntry(notes, 'latest_issue') !== null;
}

/**
 * Photos, carousels and video clips placed between paragraphs, each with
 * captions (src/lib/storyMedia.ts, which this copies). A story saved before
 * media lists carries its one picture as a 'mid_image' entry instead.
 */
function normalizeStoryMedia(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const ids = new Set();
  let videos = 0;
  value.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const kind = raw.kind === 'carousel' || raw.kind === 'video' ? raw.kind : 'image';
    const items = (Array.isArray(raw.items) ? raw.items : [])
      .filter(item => item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim()))
      .map(item => ({ url: item.url.trim(), caption: typeof item.caption === 'string' ? item.caption.trim() : '' }))
      .slice(0, kind === 'carousel' ? 3 : 1);
    if (!items.length) return;
    if (kind === 'video' && ++videos > 2) return;
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `media-${i + 1}`;
    if (ids.has(id)) id = `media-${i + 1}`;
    ids.add(id);
    const after = Number(raw.after);
    out.push({ id, kind, items, after: Number.isInteger(after) && after > 0 ? after : null });
  });
  return out;
}

function storyMediaOf(row) {
  if (Array.isArray(row.media)) return normalizeStoryMedia(row.media);
  const entry = readNoteEntry(row.internal_notes, 'media');
  if (entry) return normalizeStoryMedia(entry.blocks);
  const mid = row.midImage ?? readNoteEntry(row.internal_notes, 'mid_image');
  return mid
    ? normalizeStoryMedia([{ id: 'mid-image', kind: 'image', items: [{ url: mid.url, caption: mid.caption }], after: mid.after }])
    : [];
}

/**
 * Bylines with each writer's photo and bio from their profile. A story row
 * carries only author_id and author_name (co-authors just an id and a name),
 * and the archive gives most writers a generated initials picture
 * (ui-avatars.com) where a real photo exists, sometimes under a second id for
 * the same person. So authors are matched to profiles by id and by name, and
 * the first real photo wins: the newsroom's author list (kept current by
 * editors) first, then the story's own, then the archive's — many of whose
 * school-website photos have since been taken down. The article page steps
 * past any photo that fails to load. A copy of src/lib/authorProfiles.ts.
 */
function isGeneratedAvatar(url) {
  return /^https?:\/\/ui-avatars\.com\//i.test(url || '');
}

function nameKey(name) {
  return String(name || '').normalize('NFC').trim().toLowerCase();
}

function profileIndex(profiles) {
  const byId = new Map();
  const byName = new Map();
  for (const p of profiles) {
    if (!p || !p.name) continue;
    const id = String(p.id ?? '');
    if (id) byId.set(id, [...(byId.get(id) || []), p]);
    const key = nameKey(p.name);
    byName.set(key, [...(byName.get(key) || []), p]);
  }
  return { byId, byName };
}

function matchesIn(index, author) {
  const found = [
    ...(author.id ? index.byId.get(String(author.id)) || [] : []),
    ...(index.byName.get(nameKey(author.name)) || []),
  ];
  return [...new Set(found)];
}

function withProfile(author, newsroom, archive) {
  if (!author || !author.name) return author;
  const fromNewsroom = matchesIn(newsroom, author);
  const fromArchive = matchesIn(archive, author);
  const pictures = [...fromNewsroom.map(p => p.image), author.image, ...fromArchive.map(p => p.image)].filter(Boolean);
  const image = pictures.find(i => !isGeneratedAvatar(i)) ?? pictures[0] ?? '';
  const bio = author.bio || [...fromNewsroom, ...fromArchive].find(p => p.bio)?.bio || '';
  return { ...author, image, bio };
}

function withProfiles(article, newsroom, archive) {
  return {
    ...article,
    author: withProfile(article.author, newsroom, archive),
    ...(Array.isArray(article.coAuthors) ? { coAuthors: article.coAuthors.map(c => withProfile(c, newsroom, archive)) } : {}),
  };
}

function rowToPublic(row) {
  const coAuthors = Array.isArray(row.coAuthors) ? row.coAuthors : readCoAuthors(row.internal_notes);
  const topics = Array.isArray(row.topics) ? row.topics : readTopics(row.internal_notes);
  const media = storyMediaOf(row);
  const latestIssue = row.latestIssue === true || readLatestIssue(row.internal_notes);
  return {
    id: String(row.id ?? ''),
    slug: row.slug ?? '',
    headline: row.headline ?? '',
    dek: row.dek ?? '',
    body: row.body ?? '',
    image: row.image ?? '',
    images: row.images ?? [],
    imageCaption: row.image_caption ?? row.imageCaption ?? '',
    section: row.section ?? '',
    author: {
      id: String(row.author?.id ?? row.author_id ?? ''),
      name: row.author?.name ?? row.author_name ?? '',
      role: row.author?.role ?? 'Student Journalist',
      bio: row.author?.bio ?? '',
      image: row.author?.image ?? '',
      email: row.author?.email,
      twitter: row.author?.twitter,
    },
    publishedAt: row.published_at ?? row.publishedAt ?? new Date().toISOString(),
    updatedAt: row.updated_at ?? row.updatedAt ?? null,
    readingTime: row.reading_time ?? row.readingTime ?? 1,
    tags: row.tags ?? [],
    featured: row.featured ?? false,
    priority: row.priority ?? 'normal',
    isCinematic: row.is_cinematic ?? row.isCinematic ?? false,
    // Narration recorded ahead of time, if this story has any.
    audioUrl: row.audio_url ?? row.audioUrl ?? '',
    ...(coAuthors.length ? { coAuthors } : {}),
    ...(topics.length ? { topics } : {}),
    ...(latestIssue ? { latestIssue: true } : {}),
    ...(media.length ? { media } : {}),
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return res.status(500).json({ error: 'Supabase not configured (missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY)' });
  }
  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_S3_ENDPOINT) {
    return res.status(500).json({ error: 'R2 not configured (missing R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or R2_S3_ENDPOINT)' });
  }

  try {
    // 1. Fetch published articles from Supabase
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { data, error } = await supabase
      .from('articles')
      .select('id,slug,headline,dek,body,image,images,image_caption,section,author_id,author_name,published_at,updated_at,reading_time,tags,featured,priority,is_cinematic,audio_url,internal_notes')
      .eq('status', 'published');

    if (error) throw error;

    const supabaseArticles = (data || []).map(rowToPublic);

    // 1b. Slugs the newsroom has taken down.
    //
    // Most of the archive exists only in octagonData.json, and the seed layer
    // below adds all of it unconditionally. So unpublishing or deleting one of
    // those historical stories did nothing at all — it reappeared on the next
    // sync, straight out of the file. That matters: student papers get asked to
    // take old stories down about real people, and the CMS reported success
    // while the story stayed up.
    //
    // Any slug that has a row in the database whose status is not 'published'
    // has been deliberately taken off the site, so the seed copy is skipped.
    //
    // This has to run with the service-role key. Everything else here uses the
    // anonymous key, which row-level security restricts to published rows —
    // exactly the rows this query is trying to exclude — so with the anon key
    // it silently returns nothing and the withholding never happens.
    const withheld = new Set();
    if (SUPABASE_SERVICE_ROLE_KEY) {
      const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: withheldRows, error: withheldError } = await admin
        .from('articles')
        .select('slug')
        .neq('status', 'published');
      if (withheldError) throw withheldError;
      for (const r of withheldRows || []) if (r.slug) withheld.add(r.slug);
    } else {
      console.warn('[sync-r2] No SUPABASE_SERVICE_ROLE_KEY — cannot withhold seed stories that were taken down.');
    }

    // 2. Load seed articles from octagonData.json (WordPress export / historical articles)
    const seedArticles = (octagonData.articles || [])
      .filter(a => a.slug && !withheld.has(a.slug))
      .map(rowToPublic);

    // 3. Merge: Supabase overrides seed for same slug, but preserve body if new one is empty
    const bySlug = {};
    for (const a of seedArticles) {
      if (a.slug) bySlug[a.slug] = a;
    }
    for (const a of supabaseArticles) {
      if (!a.slug) continue;
      const existing = bySlug[a.slug];
      if (existing && !a.body && existing.body) {
        bySlug[a.slug] = { ...a, body: existing.body };
      } else {
        bySlug[a.slug] = a;
      }
    }

    // 3b. Writers' photos and bios for the bylines, from the newsroom's author
    // list (readable with the anonymous key) and the archive's. Without these
    // a story saved in the CMS has no byline photo at all.
    const { data: authorRows, error: authorsError } = await supabase.from('authors').select('id,name,bio,image');
    if (authorsError) console.warn('[sync-r2] Could not load author profiles; bylines keep what the stories carry.', authorsError.message);
    const newsroom = profileIndex(authorRows || []);
    const archive = profileIndex(octagonData.authors || []);
    for (const slug of Object.keys(bySlug)) bySlug[slug] = withProfiles(bySlug[slug], newsroom, archive);

    // 4. Build list (no body) sorted newest first
    const list = Object.values(bySlug)
      .map(({ body: _b, ...rest }) => rest)
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

    // 5. Upload to R2
    const s3 = new S3Client({
      region: 'auto',
      endpoint: R2_S3_ENDPOINT,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    });
    const uploads = [];

    // A. Upload the lightweight list - Short cache for the list to ensure updates appear quickly
    uploads.push(s3.send(new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: 'articles/articles.json',
      Body: JSON.stringify(list),
      ContentType: 'application/json',
      CacheControl: 'public, max-age=60, stale-while-revalidate=300', 
    })));

    const articleCacheControl = 'public, max-age=3600, stale-while-revalidate=86400';

    // B. Upload individual article files (THE CORE OPTIMIZATION)
    // This allows the frontend to fetch only the data for the specific story being read.
    for (const article of Object.values(bySlug)) {
      if (!article.slug) continue;
      uploads.push(s3.send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: `articles/content/${article.slug}.json`,
        Body: JSON.stringify(article),
        ContentType: 'application/json',
        CacheControl: articleCacheControl,
      })));
    }

    // Wait for all uploads to complete
    await Promise.all(uploads);

    // C. Take down stories that are no longer published.
    //
    // Rewriting the list is not enough. Every article also lives at
    // articles/content/{slug}.json, which the article page fetches directly by
    // slug — so an unpublished or deleted story stayed readable at its own URL
    // forever, to anyone holding the link or finding it through a search
    // engine. Anything under that prefix that isn't in this run's published set
    // is removed.
    const shouldExist = new Set(
      Object.values(bySlug).filter(a => a.slug).map(a => `articles/content/${a.slug}.json`),
    );
    const stale = [];
    let token;
    do {
      const page = await s3.send(new ListObjectsV2Command({
        Bucket: R2_BUCKET,
        Prefix: 'articles/content/',
        ContinuationToken: token,
      }));
      for (const obj of page.Contents || []) {
        if (!shouldExist.has(obj.Key)) stale.push({ Key: obj.Key });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);

    for (let i = 0; i < stale.length; i += 1000) {
      await s3.send(new DeleteObjectsCommand({
        Bucket: R2_BUCKET,
        Delete: { Objects: stale.slice(i, i + 1000), Quiet: true },
      }));
    }
    if (stale.length) {
      console.log(`[sync-r2] Took down ${stale.length} story file(s) no longer published.`);
    }

    console.log(`[sync-r2] Synced ${list.length} articles to R2 as individual files.`);
    return res.status(200).json({
      ok: true,
      total: list.length,
      supabase: supabaseArticles.length,
      seed: seedArticles.length,
      withheld: withheld.size,
      removed: stale.length,
      keys: {
        list: 'articles/articles.json',
        contentPrefix: 'articles/content/',
      },
    });
  } catch (err) {
    console.error('[sync-r2] Error:', err);
    return res.status(500).json({ error: err?.message || 'Sync failed' });
  }
}
