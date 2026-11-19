import { useState, useMemo, useEffect, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Search, PenSquare, Trash2, Copy, Eye, Edit, MoreVertical,
  CheckSquare, Square, Flame, AlertTriangle, History, Star, X, ImageOff, Newspaper,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getAdminArticlesList, deleteAdminArticle, duplicateAdminArticle,
  importJsonArticle, getDeletedArticleIds, getAdminArticle, getAdminArticleBySlug,
  setArticleFeatured, getAdminArticlesMap, getLatestIssueIds, setLatestIssue,
  type AdminArticle,
  WORKFLOW_LABELS, WORKFLOW_COLORS, PRIORITY_COLORS,
} from '@/lib/adminDataService';
import { logActivity } from '@/lib/adminUserService';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { useDataSync } from '@/contexts/DataSyncContext';
import { articles as jsonArticles } from '@/data/seedData';
import { cn } from '@/lib/utils';
import { getImageOrNull } from '@/lib/imageHelpers';
import { CAROUSEL_SLOTS, CAROUSEL_SECONDS } from '@/lib/homepageCarousel';
import { LATEST_ISSUE } from '@/lib/latestIssue';


const SECTION_NAMES: Record<string, string> = {
  us: 'News', arts: 'Arts & Entertainment', opinion: 'Opinion',
  editorial: 'Editorial', sports: 'Sports',
};

const ALL_STATUSES = [
  'pitch', 'assigned', 'draft', 'submitted',
  'in_review', 'approved', 'published', 'archived',
] as const;

function mergeAll(): AdminArticle[] {
  const byId = new Map<string, AdminArticle>();
  const deletedIds = new Set(getDeletedArticleIds().map(String));

  // Admin/Supabase first (source of truth)
  getAdminArticlesList().forEach((a) => {
    if (!deletedIds.has(a.id)) byId.set(a.id, a);
  });
  // As strings: some archive stories have a number for a slug (48925), and the
  // imported copy has the same slug as text, so they never matched and an
  // imported story was listed twice.
  const adminSlugs = new Set(Array.from(byId.values()).map((a) => String(a.slug)));

  // Seed only if not already in admin (by slug) — avoids duplicate when same story in both
  jsonArticles.forEach((a) => {
    if (deletedIds.has(String(a.id)) || adminSlugs.has(String(a.slug))) return;
    byId.set(String(a.id), {
      id: String(a.id), slug: a.slug, headline: a.headline, dek: a.dek,
      body: a.body, image: a.image, images: a.images ?? [],
      imageCaption: a.imageCaption, section: a.section, author: { ...a.author },
      publishedAt: a.publishedAt.toISOString(), updatedAt: a.updatedAt?.toISOString(),
      readingTime: a.readingTime, tags: a.tags, status: 'published', priority: 'normal',
    });
  });

  return Array.from(byId.values());
}

export default function AdminStories() {
  const { currentUser } = useAdminAuth();
  // Subscribe to Supabase sync - re-renders when fresh data arrives
  const { syncVersion } = useDataSync();
  const [searchParams]      = useSearchParams();
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery]           = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [statusFilter, setStatusFilter]   = useState(searchParams.get('status') ?? 'all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [sortBy, setSortBy]               = useState<'date' | 'title' | 'deadline'>('date');
  const [deleteTarget, setDeleteTarget]   = useState<AdminArticle | null>(null);
  const [selected, setSelected]           = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 25;
  const navigate = useNavigate();

  // Re-render when Supabase sync completes (syncVersion changes)
  useEffect(() => {
    setRefreshKey(prev => prev + 1);
  }, [syncVersion]);

  // Debounce search query for performance
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
      setCurrentPage(1); // Reset to first page on search
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const allArticles = useMemo(mergeAll, [refreshKey]);

  const filtered = useMemo(() => {
    let list = [...allArticles];
    if (debouncedQuery.trim()) {
      const q = debouncedQuery.toLowerCase();
      list = list.filter(a =>
          a.headline.toLowerCase().includes(q) ||
          a.dek?.toLowerCase().includes(q) ||
        a.author.name.toLowerCase().includes(q) ||
        a.assignedToName?.toLowerCase().includes(q)
      );
    }
    if (sectionFilter  !== 'all') list = list.filter(a => a.section === sectionFilter);
    if (statusFilter   !== 'all') list = list.filter(a => a.status  === statusFilter);
    if (priorityFilter !== 'all') list = list.filter(a => (a.priority ?? 'normal') === priorityFilter);

    if (sortBy === 'date')     list.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
    else if (sortBy === 'title')    list.sort((a, b) => a.headline.localeCompare(b.headline));
    else if (sortBy === 'deadline') list.sort((a, b) => {
      if (!a.deadline && !b.deadline) return 0;
      if (!a.deadline) return 1;
      if (!b.deadline) return -1;
      return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
    });
    return list;
  }, [allArticles, debouncedQuery, sectionFilter, statusFilter, priorityFilter, sortBy]);

  // Pagination
  const totalPages = Math.ceil(filtered.length / itemsPerPage);
  const paginatedArticles = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filtered.slice(start, start + itemsPerPage);
  }, [filtered, currentPage, itemsPerPage]);

  // ── Selection ──────────────────────────────────────────────────────────────
  const allSelected  = paginatedArticles.length > 0 && paginatedArticles.every(a => selected.has(a.id));
  const someSelected = paginatedArticles.some(a => selected.has(a.id));
  const selectedList = filtered.filter(a => selected.has(a.id));

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (allSelected) {
      setSelected(prev => {
        const next = new Set(prev);
        paginatedArticles.forEach(a => next.delete(a.id));
        return next;
      });
    } else {
      setSelected(prev => {
        const next = new Set(prev);
        paginatedArticles.forEach(a => next.add(a.id));
        return next;
      });
    }
  };

  // ── Actions ────────────────────────────────────────────────────────────────
  const refresh = () => { setRefreshKey(k => k + 1); setSelected(new Set()); };

  // Deleting now waits for the database and the public site, so the editor is
  // told the truth rather than a hopeful "moved to trash" that fired before
  // anything had actually happened.
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteAdminArticle(
        deleteTarget.id,
        currentUser?.id,
        currentUser?.displayName,
        'Deleted from stories list'
      );
      logActivity(
        'article_trashed',
        `Moved "${deleteTarget.headline}" to the trash`,
        currentUser?.id, deleteTarget.id, currentUser?.displayName,
      );
      toast.success(
        deleteTarget.status === 'published'
          ? 'Story taken off the site and moved to trash'
          : 'Story moved to trash'
      );
      setDeleteTarget(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete the story.');
    } finally {
      setDeleting(false);
    }
  };

  const handleBulkDelete = async () => {
    setDeleting(true);
    // Sequential, not Promise.all: each delete rebuilds the public site, and
    // firing twenty of those at once means twenty racing rebuilds where the
    // last one to finish wins — which may be one that still contains a story
    // deleted after it started reading.
    const failed: string[] = [];
    for (const a of selectedList) {
      try {
        await deleteAdminArticle(a.id, currentUser?.id, currentUser?.displayName, 'Bulk deleted from stories list');
        logActivity('article_trashed', `Moved "${a.headline}" to the trash`, currentUser?.id, a.id, currentUser?.displayName);
      } catch {
        failed.push(a.headline || a.slug || a.id);
      }
    }
    setDeleting(false);
    setBulkDeleteOpen(false);
    refresh();
    const done = selectedList.length - failed.length;
    if (done) toast.success(`${done} ${done === 1 ? 'story' : 'stories'} moved to trash`);
    if (failed.length) toast.error(`Could not delete: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}`);
  };

  const handleDuplicate = async (article: AdminArticle) => {
    let targetId = article.id;
    if (!article.id.match(/^[0-9a-f-]{36}$/i) && !article.id.startsWith('admin_')) {
      try {
        const imported = await importJsonArticle(article as unknown as Record<string, unknown>);
        targetId = imported.id;
        logActivity('article_imported', `Imported "${imported.headline}" so it could be edited`,
          currentUser?.id, imported.id, currentUser?.displayName);
      } catch {
        toast.error('Failed to import story. Please try again.');
        return;
      }
    }
    const duped = await duplicateAdminArticle(targetId);
    if (duped) {
      logActivity('article_duplicated', `Duplicated "${article.headline}"`,
        currentUser?.id, duped.id, currentUser?.displayName);
    }
    if (duped) {
      toast.success('Story duplicated');
      refresh();
    }
  };

  const [editLoading, setEditLoading] = useState(false);

  const handleEdit = async (article: AdminArticle) => {
    // Already in admin (UUID or admin_ id) — open by id
    if (article.id.match(/^[0-9a-f-]{36}$/i) || article.id.startsWith('admin_')) {
      navigate(`/admin/stories/edit/${article.id}`);
      return;
    }
    // Seed-style id: only import if not already in admin (avoids duplicate on section change)
    const alreadyInAdminById = getAdminArticle(article.id);
    if (alreadyInAdminById) {
      navigate(`/admin/stories/edit/${article.id}`);
      return;
    }
    const alreadyInAdminBySlug = getAdminArticleBySlug(article.slug);
    if (alreadyInAdminBySlug) {
      navigate(`/admin/stories/edit/${alreadyInAdminBySlug.id}`);
      return;
    }
    setEditLoading(true);
    try {
      const imported = await importJsonArticle(article as unknown as Record<string, unknown>);
      navigate(`/admin/stories/edit/${imported.id}`);
    } catch (err) {
      console.error('Import seed article failed:', err);
      toast.error('Failed to open story for editing. Please try again.');
    } finally {
      setEditLoading(false);
    }
  };

  const handleReimport = async (article: AdminArticle) => {
    // Only meaningful for legacy seed/JSON stories (non-UUID, non-admin_ IDs)
    if (article.id.match(/^[0-9a-f-]{36}$/i) || article.id.startsWith('admin_')) {
      toast.info('This story is already imported. Use Edit instead.');
      return;
    }
    setEditLoading(true);
    try {
      const imported = await importJsonArticle(article as unknown as Record<string, unknown>);
      toast.success('Story re-imported from archive');
      navigate(`/admin/stories/edit/${imported.id}`);
    } catch (err) {
      console.error('Re-import from archive failed:', err);
      toast.error('Failed to re-import story. Please try again.');
    } finally {
      setEditLoading(false);
    }
  };

  /**
   * The story's id in the database, importing it first if it is an archive
   * story that is only in the bundled file — there is no row to change until
   * then, the same step Edit takes. Asked of the admin's own list rather than
   * read off the id: some archive stories carry database-style ids without
   * being in the database.
   */
  const idInDatabase = async (article: AdminArticle, why: string): Promise<string> => {
    if (getAdminArticlesMap()[article.id]) return article.id;
    const imported = await importJsonArticle(article as unknown as Record<string, unknown>);
    logActivity('article_imported', `Imported "${imported.headline}" so it could be ${why}`,
      currentUser?.id, imported.id, currentUser?.displayName);
    return imported.id;
  };

  // ── Homepage carousel ──────────────────────────────────────────────────────
  // Starred stories, in the order the homepage shows them: newest first.
  const starred = useMemo(
    () => allArticles
      .filter(a => a.featured)
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()),
    [allArticles],
  );
  const [starring, setStarring] = useState<string | null>(null);

  const toggleStar = async (article: AdminArticle) => {
    const on = !article.featured;
    if (on && starred.length >= CAROUSEL_SLOTS) {
      toast.error(`The carousel already has ${CAROUSEL_SLOTS} stories`, {
        description: 'Take the star off one of them first.',
      });
      return;
    }
    setStarring(article.id);
    try {
      const id = await idInDatabase(article, 'starred');
      const publish = await setArticleFeatured(id, on);
      logActivity(
        on ? 'article_starred' : 'article_unstarred',
        on ? `Starred "${article.headline}" for the homepage` : `Took the star off "${article.headline}"`,
        currentUser?.id, id, currentUser?.displayName,
      );
      if (publish && !publish.ok) {
        toast.error('Saved, but the homepage was not updated', { description: publish.reason, duration: 12000 });
      } else if (on) {
        toast.success(article.status === 'published'
          ? 'Starred — it is in the homepage carousel now.'
          : 'Starred — it will join the homepage carousel once it is published.');
      } else {
        toast.success('Star taken off — it has left the homepage carousel.');
      }
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change the star.');
    } finally {
      setStarring(null);
    }
  };

  // ── Latest issue ───────────────────────────────────────────────────────────
  // Stories on the red Latest Issue page. The list holds stories without their
  // notes, where this is kept, so the ids are asked of the database.
  const [issueIds, setIssueIds] = useState<Set<string>>(new Set());
  const [issueLoadFailed, setIssueLoadFailed] = useState(false);
  // One change at a time: each one rebuilds the public site, and two racing
  // rebuilds can finish in the wrong order and leave a story off the page.
  const [issueBusy, setIssueBusy] = useState(false);
  const [clearIssueOpen, setClearIssueOpen] = useState(false);

  const loadIssue = useCallback(async () => {
    try {
      setIssueIds(await getLatestIssueIds());
      setIssueLoadFailed(false);
    } catch {
      setIssueLoadFailed(true);
    }
  }, []);
  useEffect(() => { loadIssue(); }, [loadIssue, syncVersion]);

  const inIssue = useMemo(
    () => allArticles
      .filter(a => issueIds.has(a.id))
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()),
    [allArticles, issueIds],
  );
  const by = { id: currentUser?.id, name: currentUser?.displayName };

  const reportIssuePublish = (publish: Awaited<ReturnType<typeof setLatestIssue>>, done: string) => {
    if (publish && !publish.ok) {
      toast.error('Saved, but the Latest Issue page was not updated', { description: publish.reason, duration: 12000 });
    } else {
      toast.success(done);
    }
  };

  /** Put stories into the latest issue, or take them out. */
  const changeIssue = async (stories: AdminArticle[], on: boolean) => {
    if (!stories.length) return;
    setIssueBusy(true);
    try {
      const ids: string[] = [];
      for (const a of stories) ids.push(await idInDatabase(a, on ? 'put in the latest issue' : 'taken out of the latest issue'));
      const publish = await setLatestIssue(ids, on, by);
      stories.forEach((a, i) => logActivity(
        on ? 'latest_issue_added' : 'latest_issue_removed',
        on ? `Put "${a.headline}" in the latest issue` : `Took "${a.headline}" out of the latest issue`,
        currentUser?.id, ids[i], currentUser?.displayName,
      ));
      const unpublished = stories.filter(a => a.status !== 'published').length;
      const what = stories.length === 1 ? `"${stories[0].headline}"` : `${stories.length} stories`;
      reportIssuePublish(publish, on
        ? `${what} ${stories.length === 1 ? 'is' : 'are'} in the latest issue${unpublished ? ` — ${unpublished === stories.length ? 'it shows' : `${unpublished} will show`} once published` : ''}.`
        : `${what} taken out of the latest issue.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change the latest issue.');
    } finally {
      setIssueBusy(false);
      await loadIssue();
      refresh();
    }
  };

  /** A new issue is out: empty the page so the new one's stories can go in. */
  const clearIssue = async () => {
    // Every story with the mark, including any in the trash, so none comes
    // back into the issue if it is restored.
    const ids = Array.from(issueIds);
    setIssueBusy(true);
    try {
      const publish = await setLatestIssue(ids, false, by);
      logActivity('latest_issue_cleared', `Cleared the latest issue (${ids.length} ${ids.length === 1 ? 'story' : 'stories'}) to make way for a new one`,
        currentUser?.id, undefined, currentUser?.displayName);
      reportIssuePublish(publish, 'The latest issue is empty — mark the new issue\'s stories with the red square.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not clear the latest issue.');
    } finally {
      setIssueBusy(false);
      setClearIssueOpen(false);
      await loadIssue();
      refresh();
    }
  };

  const isOverdue = (a: AdminArticle) =>
    !!a.deadline && new Date(a.deadline) < new Date() && !['published', 'archived'].includes(a.status);

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Stories</h1>
          <p className="text-sm text-slate-500 mt-1">
            {filtered.length} of {allArticles.length} stories
            {someSelected && ` · ${selectedList.length} selected`}
          </p>
        </div>
        <Link to="/admin/stories/new">
          <Button className="gap-2"><PenSquare className="h-4 w-4" />New Story</Button>
        </Link>
      </div>

      {/* Bulk Action Bar */}
      {someSelected && (
        <div className="mb-4 flex items-center gap-2 p-3 bg-slate-900 text-white rounded-xl">
          <span className="text-sm font-medium mr-2">{selectedList.length} selected</span>
          <Button size="sm" variant="outline"
            className="text-white border-white/30 hover:bg-white/10 hover:text-white gap-1.5"
            onClick={() => setBulkDeleteOpen(true)}>
            <Trash2 className="h-3.5 w-3.5" /> Delete Selected
          </Button>
          <Button size="sm" variant="outline"
            className="text-white border-white/30 hover:bg-white/10 hover:text-white gap-1.5"
            disabled={issueBusy}
            onClick={() => {
              const toAdd = selectedList.filter(a => !issueIds.has(a.id));
              if (toAdd.length) changeIssue(toAdd, true);
              else toast.info('Those are all in the latest issue already.');
            }}>
            <Square className="h-3.5 w-3.5 fill-red-500 text-red-500" /> Add to Latest Issue
          </Button>
          <Button size="sm" variant="ghost"
            className="text-white/60 hover:text-white hover:bg-white/10 ml-auto"
            onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      {/* The homepage carousel's slots, so a star is never a mystery: what is
          up there, in what order, and why one might not be showing. */}
      <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
            Homepage carousel
            <span className="font-normal text-slate-500">· {Math.min(starred.length, CAROUSEL_SLOTS)} of {CAROUSEL_SLOTS} starred</span>
          </p>
          <p className="text-xs text-slate-500">
            Fades to the next story every {CAROUSEL_SECONDS} seconds. Star stories in the list below.
          </p>
        </div>
        <ol className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: CAROUSEL_SLOTS }, (_, i) => {
            const a = starred[i];
            if (!a) {
              return (
                <li key={`empty-${i}`} className="rounded-lg border border-dashed border-amber-200 px-3 py-2 text-xs text-slate-400">
                  {i + 1}. Empty — filled by the newest story with a picture
                </li>
              );
            }
            const problem = a.status !== 'published'
              ? 'Not published yet, so not showing'
              : !getImageOrNull(a.image, a.images)
                ? 'No picture, so it cannot show'
                : null;
            return (
              <li key={a.id} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
                <span className="mt-0.5 text-xs font-semibold text-amber-600">{i + 1}.</span>
                <div className="min-w-0 flex-1">
                  <button onClick={() => handleEdit(a)} className="block w-full truncate text-left text-sm font-medium text-slate-900 hover:text-blue-600">
                    {a.headline}
                  </button>
                  {problem && (
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-700">
                      <ImageOff className="h-3 w-3 shrink-0" />{problem}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => toggleStar(a)}
                  disabled={starring === a.id}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                  aria-label={`Take the star off "${a.headline}"`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ol>
        {starred.length > CAROUSEL_SLOTS && (
          <p className="mt-2 text-xs text-amber-700">
            {starred.length} stories are starred; only the newest {CAROUSEL_SLOTS} show. Take the star off the rest.
          </p>
        )}
      </div>

      {/* The Latest Issue page's stories, and the one-step reset for when the
          next issue comes out. */}
      <div className="mb-6 rounded-xl border border-red-200 bg-red-50/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Square className="h-4 w-4 fill-red-600 text-red-600" />
            Latest issue
            <span className="font-normal text-slate-500">
              · {inIssue.length} {inIssue.length === 1 ? 'story' : 'stories'}
            </span>
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-slate-500">
              Listed on the red{' '}
              <a href={`/section/${LATEST_ISSUE.slug}`} target="_blank" rel="noopener noreferrer" className="font-medium text-red-700 hover:underline">
                {LATEST_ISSUE.name}
              </a>{' '}
              page. Mark stories with the red square, or tick several and use Add to Latest Issue.
            </p>
            {issueIds.size > 0 && (
              <Button size="sm" variant="outline" className="h-8 gap-1.5 border-red-200 bg-white text-red-700 hover:bg-red-50 hover:text-red-800"
                disabled={issueBusy} onClick={() => setClearIssueOpen(true)}>
                <Newspaper className="h-3.5 w-3.5" /> Start a new issue
              </Button>
            )}
          </div>
        </div>
        {issueLoadFailed ? (
          <p className="mt-2 text-xs text-red-700">
            Could not load which stories are in the latest issue.{' '}
            <button onClick={loadIssue} className="font-medium underline">Try again</button>
          </p>
        ) : inIssue.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            No stories yet. Until there are, the page tells readers the next issue is on its way.
          </p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {inIssue.map(a => (
              <li key={a.id} className="flex max-w-full items-center gap-1 rounded-full border border-red-200 bg-white py-1 pl-3 pr-1 text-xs">
                <button onClick={() => handleEdit(a)} className="max-w-[16rem] truncate text-left font-medium text-slate-900 hover:text-blue-600">
                  {a.headline}
                </button>
                {a.status !== 'published' && (
                  <span className="shrink-0 text-[11px] text-amber-700">· not published yet</span>
                )}
                <button
                  onClick={() => changeIssue([a], false)}
                  disabled={issueBusy}
                  className="rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                  aria-label={`Take "${a.headline}" out of the latest issue`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, author, reporter…" className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {ALL_STATUSES.map(s => (
              <SelectItem key={s} value={s}>{WORKFLOW_LABELS[s]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sectionFilter} onValueChange={setSectionFilter}>
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="Section" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Sections</SelectItem>
            {Object.entries(SECTION_NAMES).map(([slug, name]) => (
              <SelectItem key={slug} value={slug}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={priorityFilter} onValueChange={setPriorityFilter}>
          <SelectTrigger className="w-[130px]"><SelectValue placeholder="Priority" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Priority</SelectItem>
            <SelectItem value="breaking">🔴 Breaking</SelectItem>
            <SelectItem value="high">High</SelectItem>
            <SelectItem value="normal">Normal</SelectItem>
            <SelectItem value="low">Low</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Sort by" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="date">Newest First</SelectItem>
            <SelectItem value="title">Title A–Z</SelectItem>
            <SelectItem value="deadline">By Deadline</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="hidden md:grid grid-cols-12 gap-4 px-6 py-3 bg-slate-50 border-b text-xs font-medium text-slate-500 uppercase tracking-wider items-center">
          <div className="col-span-1 flex items-center gap-2">
            <button onClick={toggleAll} className="text-slate-400 hover:text-slate-700">
              {allSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
            </button>
            <span title="Star up to four stories for the homepage carousel" className="p-0.5">
              <Star className="h-4 w-4" aria-label="Homepage carousel" />
            </span>
            <span title="Red square: in the latest issue" className="p-0.5">
              <Square className="h-4 w-4 fill-red-600 text-red-600" aria-label="Latest issue" />
            </span>
          </div>
          <div className="col-span-4">Title</div>
          <div className="col-span-2">Section</div>
          <div className="col-span-2">Reporter</div>
          <div className="col-span-1">Status</div>
          <div className="col-span-1">Deadline</div>
          <div className="col-span-1 text-right">Actions</div>
        </div>

        {/* Rows */}
        <div className="divide-y divide-slate-100">
          {paginatedArticles.map((article) => (
            <div key={article.id}
              className={cn(
                'grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 px-6 py-3.5 hover:bg-slate-50 transition-colors items-center',
                selected.has(article.id) && 'bg-blue-50 hover:bg-blue-50',
                isOverdue(article) && 'border-l-2 border-red-400'
              )}>
              {/* Checkbox, the homepage carousel star, and the latest issue */}
              <div className="md:col-span-1 flex items-center gap-2">
                <Checkbox
                  className="hidden md:flex"
                  checked={selected.has(article.id)}
                  onCheckedChange={() => toggleSelect(article.id)}
                />
                <button
                  onClick={() => toggleStar(article)}
                  disabled={starring === article.id}
                  aria-pressed={!!article.featured}
                  aria-label={article.featured
                    ? `Take "${article.headline}" out of the homepage carousel`
                    : `Star "${article.headline}" for the homepage carousel`}
                  title={article.featured
                    ? 'In the homepage carousel — click to take the star off'
                    : starred.length >= CAROUSEL_SLOTS
                      ? `The carousel is full (${CAROUSEL_SLOTS} starred)`
                      : 'Star for the homepage carousel'}
                  className={cn(
                    'rounded p-0.5 transition-colors disabled:opacity-40',
                    article.featured
                      ? 'text-amber-500 hover:text-amber-600'
                      : starred.length >= CAROUSEL_SLOTS
                        ? 'text-slate-200 hover:text-slate-300'
                        : 'text-slate-300 hover:text-amber-500',
                  )}
                >
                  <Star className={cn('h-4 w-4', article.featured && 'fill-amber-400')} />
                </button>
                <button
                  onClick={() => changeIssue([article], !issueIds.has(article.id))}
                  disabled={issueBusy}
                  aria-pressed={issueIds.has(article.id)}
                  aria-label={issueIds.has(article.id)
                    ? `Take "${article.headline}" out of the latest issue`
                    : `Put "${article.headline}" in the latest issue`}
                  title={issueIds.has(article.id)
                    ? 'In the latest issue — click to take it out'
                    : 'Put in the latest issue'}
                  className={cn(
                    'rounded p-0.5 transition-colors disabled:opacity-40',
                    issueIds.has(article.id) ? 'text-red-600 hover:text-red-700' : 'text-slate-300 hover:text-red-600',
                  )}
                >
                  <Square className={cn('h-4 w-4', issueIds.has(article.id) && 'fill-red-600')} />
                </button>
              </div>

              {/* Title */}
              <div className="md:col-span-4 min-w-0">
                <div className="flex items-center gap-1.5 mb-0.5">
                  {article.priority === 'breaking' && <Flame className="h-3.5 w-3.5 text-red-500 shrink-0" />}
                  {article.priority === 'high'     && <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />}
                </div>
                <button onClick={() => handleEdit(article)}
                  className={cn('text-sm font-medium text-slate-900 hover:text-blue-600 transition-colors truncate block text-left w-full',
                    PRIORITY_COLORS[article.priority ?? 'normal'])}>
                  {article.headline}
                </button>
                <p className="text-xs text-slate-400 truncate mt-0.5">{article.dek}</p>
              </div>

              {/* Section */}
              <div className="md:col-span-2">
                <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
                  {SECTION_NAMES[article.section] ?? article.section}
                </span>
              </div>

              {/* Reporter */}
              <div className="md:col-span-2 text-xs text-slate-600 truncate">
                {article.assignedToName ?? article.author.name}
              </div>

              {/* Status */}
              <div className="md:col-span-1">
                <span className={cn(
                  'text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full',
                  WORKFLOW_COLORS[article.status]
                )}>
                  {WORKFLOW_LABELS[article.status]}
                </span>
              </div>

              {/* Deadline */}
              <div className="md:col-span-1 text-xs">
                {article.deadline ? (
                  <span className={cn(isOverdue(article) ? 'text-red-500 font-medium' : 'text-slate-400')}>
                    {new Date(article.deadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </span>
                ) : (
                  <span className="text-slate-300">—</span>
                )}
              </div>

              {/* Actions */}
              <div className="md:col-span-1 flex justify-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => handleEdit(article)}>
                      <Edit className="h-4 w-4 mr-2" />Edit
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link to={`/article/${article.slug}`} target="_blank">
                        <Eye className="h-4 w-4 mr-2" />View on Site
                      </Link>
                    </DropdownMenuItem>
                    {(!article.id.match(/^[0-9a-f-]{36}$/i) && !article.id.startsWith('admin_')) && (
                      <DropdownMenuItem onClick={() => handleReimport(article)}>
                        <History className="h-4 w-4 mr-2" />Re-import from Archive
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={() => handleDuplicate(article)}>
                      <Copy className="h-4 w-4 mr-2" />Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setDeleteTarget(article)}
                      className="text-red-600 focus:text-red-600">
                      <Trash2 className="h-4 w-4 mr-2" />Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ))}

          {filtered.length === 0 && (
            <div className="px-6 py-16 text-center">
              <p className="text-sm text-slate-400">
                {query || sectionFilter !== 'all' || statusFilter !== 'all'
                  ? 'No stories match your filters.'
                  : 'No stories yet. Create your first one!'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-6">
          <p className="text-sm text-slate-600">
            Showing {((currentPage - 1) * itemsPerPage) + 1}–{Math.min(currentPage * itemsPerPage, filtered.length)} of {filtered.length} stories
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage === 1}
            >
              Previous
            </Button>
            <div className="flex items-center gap-1">
              {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                let pageNum;
                if (totalPages <= 5) {
                  pageNum = i + 1;
                } else if (currentPage <= 3) {
                  pageNum = i + 1;
                } else if (currentPage >= totalPages - 2) {
                  pageNum = totalPages - 4 + i;
                } else {
                  pageNum = currentPage - 2 + i;
                }
                return (
                  <Button
                    key={pageNum}
                    variant={currentPage === pageNum ? "default" : "outline"}
                    size="sm"
                    onClick={() => setCurrentPage(pageNum)}
                    className="w-8 h-8 p-0"
                  >
                    {pageNum}
                  </Button>
                );
              })}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Delete Single */}
      <AlertDialog open={!!deleteTarget} onOpenChange={o => { if (!o && !deleting) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this story?</AlertDialogTitle>
            <AlertDialogDescription>
              &ldquo;{deleteTarget?.headline}&rdquo; moves to Trash, where you can restore it.
              {deleteTarget?.status === 'published' && ' It comes off the public site straight away.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={e => { e.preventDefault(); handleDelete(); }}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk Delete */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={o => { if (!deleting) setBulkDeleteOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedList.length} {selectedList.length === 1 ? 'story' : 'stories'}?</AlertDialogTitle>
            <AlertDialogDescription>
              They move to Trash, where you can restore them.
              {selectedList.some(a => a.status === 'published') &&
                ` ${selectedList.filter(a => a.status === 'published').length} of them are live and will come off the public site.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={e => { e.preventDefault(); handleBulkDelete(); }}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {deleting ? 'Deleting…' : `Delete ${selectedList.length}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Start a new issue */}
      <AlertDialog open={clearIssueOpen} onOpenChange={o => { if (!issueBusy) setClearIssueOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start a new issue?</AlertDialogTitle>
            <AlertDialogDescription>
              This takes all {issueIds.size} {issueIds.size === 1 ? 'story' : 'stories'} off the Latest Issue page.
              The stories themselves stay on the site in their sections. Then mark the new issue&rsquo;s
              stories with the red square, or tick them and use Add to Latest Issue.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={issueBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={e => { e.preventDefault(); clearIssue(); }}
              disabled={issueBusy}
              className="bg-red-600 hover:bg-red-700"
            >
              {issueBusy ? 'Clearing…' : 'Clear the latest issue'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
