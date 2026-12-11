/**
 * npm run publish:r2
 *
 * Manual equivalent of POST /api/sync-r2.
 * Fetches all published articles from Supabase + seed data from octagonData.json,
 * merges them, and uploads the static JSON files consumed by src/lib/r2Articles.ts:
 *
 *   articles/articles.json          — lightweight list for homepage/section pages
 *   articles/content/{slug}.json    — full article body for article pages
 *
 * Run after any bulk Supabase change. Normal CMS saves still call /api/sync-r2.
 */

import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const octagonData = JSON.parse(
  readFileSync(join(__dirname, '../src/data/octagonData.json'), 'utf8')
);

function getRequiredEnv() {
  const env = {
    SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET: process.env.R2_BUCKET || 'octagon-images',
    R2_S3_ENDPOINT: process.env.R2_S3_ENDPOINT,
  };

  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
  }
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_S3_ENDPOINT) {
    throw new Error('Missing R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or R2_S3_ENDPOINT');
  }

  return env;
}

/** Co-authors, topic pages, photos and video inside the story, and the latest issue, kept among a story's internal notes — copies of the ones in api/sync-r2.js. */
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

function readCoAuthors(notes) {
  const authors = readNoteEntry(notes, 'co_authors')?.authors;
  if (!Array.isArray(authors)) return [];
  return authors
    .filter(a => a && typeof a.id === 'string' && a.id && typeof a.name === 'string' && a.name.trim())
    .map(a => ({ id: a.id, name: a.name.trim() }));
}

function readTopics(notes) {
  const topics = readNoteEntry(notes, 'topics')?.topics;
  return Array.isArray(topics) ? [...new Set(topics.filter(t => typeof t === 'string' && t))] : [];
}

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
    ...(coAuthors.length ? { coAuthors } : {}),
    ...(topics.length ? { topics } : {}),
    ...(latestIssue ? { latestIssue: true } : {}),
    ...(media.length ? { media } : {}),
  };
}

export async function publishArticlesToR2() {
  const env = getRequiredEnv();

  console.log('Fetching published articles from Supabase...');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY);
  const { data, error } = await supabase
    .from('articles')
    .select('id,slug,headline,dek,body,image,images,image_caption,section,author_id,author_name,published_at,updated_at,reading_time,tags,featured,priority,is_cinematic,internal_notes')
    .eq('status', 'published');

  if (error) throw error;

  const supabaseArticles = (data || []).map(rowToPublic);
  console.log(`  ${supabaseArticles.length} articles from Supabase`);

  const seedArticles = (octagonData.articles || []).filter(a => a.slug).map(rowToPublic);
  console.log(`  ${seedArticles.length} articles from octagonData.json`);

  const bySlug = {};
  for (const article of seedArticles) {
    if (article.slug) bySlug[article.slug] = article;
  }
  for (const article of supabaseArticles) {
    if (!article.slug) continue;
    const existing = bySlug[article.slug];
    bySlug[article.slug] = existing && !article.body && existing.body
      ? { ...article, body: existing.body }
      : article;
  }

  // Writers' photos and bios for the bylines; see withProfile above.
  const { data: authorRows, error: authorsError } = await supabase.from('authors').select('id,name,bio,image');
  if (authorsError) console.warn(`  Could not load author profiles (${authorsError.message}); bylines keep what the stories carry.`);
  const newsroom = profileIndex(authorRows || []);
  const archive = profileIndex(octagonData.authors || []);
  for (const slug of Object.keys(bySlug)) bySlug[slug] = withProfiles(bySlug[slug], newsroom, archive);

  const list = Object.values(bySlug)
    .map(({ body: _body, ...rest }) => rest)
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

  console.log(`  ${list.length} total articles after merge`);

  const s3 = new S3Client({
    region: 'auto',
    endpoint: env.R2_S3_ENDPOINT,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  });

  const uploads = [];
  const listCacheControl = 'public, max-age=60, stale-while-revalidate=300';
  const articleCacheControl = 'public, max-age=3600, stale-while-revalidate=86400';

  console.log('Uploading articles/articles.json...');
  uploads.push(s3.send(new PutObjectCommand({
    Bucket: env.R2_BUCKET,
    Key: 'articles/articles.json',
    Body: JSON.stringify(list),
    ContentType: 'application/json',
    CacheControl: listCacheControl,
  })));

  for (const article of Object.values(bySlug)) {
    if (!article.slug) continue;
    uploads.push(s3.send(new PutObjectCommand({
      Bucket: env.R2_BUCKET,
      Key: `articles/content/${article.slug}.json`,
      Body: JSON.stringify(article),
      ContentType: 'application/json',
      CacheControl: articleCacheControl,
    })));
  }

  await Promise.all(uploads);

  const result = {
    total: list.length,
    supabase: supabaseArticles.length,
    seed: seedArticles.length,
    keys: {
      list: 'articles/articles.json',
      contentPrefix: 'articles/content/',
    },
  };
  console.log(`Done. Synced ${result.total} articles to R2.`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  publishArticlesToR2().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
