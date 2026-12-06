/**
 * Byline photos and bios, filled in from the writers' profiles.
 *
 * A story saved in the CMS carries only its author's id and name (co-authors
 * the same), so its byline had no photo and fell back to the site logo, even
 * though the writer's author page showed one. The WordPress archive gives most
 * writers a generated picture of their initials (ui-avatars.com), and often
 * has a real photo for the same person under a second id. And many photos
 * linked from the school's website have since been taken down there.
 *
 * So a byline author is matched to profiles by id and by name, and the page
 * tries every picture found, best first — real photos, then initials, then
 * the site logo — moving on whenever one fails to load.
 *
 * /api/sync-r2 and scripts/publishArticlesToR2.mjs choose the first photo
 * when they publish, with their own copy of this, since server code cannot
 * import from src; the newsroom's author list comes first there.
 */

import type { Author } from '@/data/seedData';

type Profile = Pick<Author, 'id' | 'name' | 'image' | 'bio'>;

/** Shown when nobody has a picture of the writer, or none of them load. */
export const NO_PHOTO = '/favicon.png';

/** A picture drawn from someone's initials rather than a photo of them. */
export function isGeneratedAvatar(url: string | null | undefined): boolean {
  return /^https?:\/\/ui-avatars\.com\//i.test(url ?? '');
}

const nameKey = (name: string | undefined) => (name ?? '').normalize('NFC').trim().toLowerCase();

/** The profiles that are this writer, in the order given: same id or same name. */
function matchesFor(author: Author, profiles: Profile[]): Profile[] {
  const key = nameKey(author.name);
  return profiles.filter((p) =>
    (author.id && String(p.id) === String(author.id)) || (key && nameKey(p.name) === key));
}

/**
 * Every picture worth trying for the writer, best first: the story's own, then
 * their profiles', real photos before initials, and the site logo last.
 */
export function authorPhotos(author: Author, profiles: Profile[]): string[] {
  const all = [author.image, ...matchesFor(author, profiles).map((p) => p.image)]
    .filter((i): i is string => !!i && i !== NO_PHOTO);
  const unique = [...new Set(all)];
  return [...unique.filter((i) => !isGeneratedAvatar(i)), ...unique.filter(isGeneratedAvatar), NO_PHOTO];
}

/** The author with their best photo, and a bio from their profile where the story has none. */
export function withProfile(author: Author, profiles: Profile[]): Author {
  const image = authorPhotos(author, profiles)[0];
  const bio = author.bio || matchesFor(author, profiles).find((p) => p.bio)?.bio || '';
  return image === (author.image || NO_PHOTO) && bio === author.bio ? author : { ...author, image, bio };
}
