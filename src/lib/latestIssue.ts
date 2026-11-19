/**
 * The Latest Issue page: every story from the newest print issue.
 *
 * The paper comes out in issues, so readers get one place for all of the
 * current one, whatever section each story is in. Editors mark stories with
 * the red square on the admin Stories page (or the switch in the editor), and
 * clear the lot when the next issue comes out.
 *
 * Whether a story is in it is kept as a 'latest_issue' entry among its
 * internal notes, because the articles table has no column for it — see
 * storyNotes.ts. The public site receives it as `latestIssue: true`.
 */

import type { Section } from '@/data/seedData';
import type { InternalNote } from '@/lib/adminDataService';
import { readNoteEntry, withNoteEntry } from '@/lib/storyNotes';

/** Laid out like any section page, at /section/latest-issue. */
export const LATEST_ISSUE: Section = {
  id: 'latest-issue',
  name: 'Latest Issue',
  slug: 'latest-issue',
  description: 'Every story from our newest print issue',
};

/**
 * The entry's note id. withNoteEntry files every entry under its kind, so
 * this is also how the admin asks the database which stories are in the
 * issue without loading anybody's notes.
 */
export const LATEST_ISSUE_NOTE_ID = 'latest_issue';

/** True when the story is in the latest issue, read from its internal notes. */
export function readLatestIssue(notes: unknown): boolean {
  return readNoteEntry(notes, 'latest_issue') !== null;
}

/** The internal notes with the story put into the latest issue, or taken out. */
export function withLatestIssue(
  notes: InternalNote[] | undefined,
  inIssue: boolean,
  by?: { id?: string; name?: string },
): InternalNote[] {
  return withNoteEntry(notes, 'latest_issue', inIssue ? {} : null, by);
}
