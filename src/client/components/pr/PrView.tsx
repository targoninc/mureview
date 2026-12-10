import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAppContext } from '../../lib/appContext';
import { processFile } from '@pierre/diffs';
import type {
  CodeViewItem,
  DiffLineAnnotation,
  FileContents,
  FileDiffLoadedFiles,
  FileDiffMetadata,
} from '@pierre/diffs';
import { CodeView, type CodeViewHandle, type CodeViewReactOptions, WorkerPoolContextProvider } from '@pierre/diffs/react';
import { BranchName, Button, Checkbox, Dialog, Flash, IconButton, Label, Spinner } from '@primer/react';
import { UserAvatar } from '../UserAvatar';
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CommentDiscussionIcon,
  FileCodeIcon,
  FileDiffIcon,
  GitCommitIcon,
  GitPullRequestIcon,
} from '@primer/octicons-react';
import type {
  Comment,
  FileDiff,
  McpKey,
  PrStatus,
  RepoChecks,
  RepoStatus,
  ReviewMarkBy,
  ReviewSetChange,
  ReviewSetChangeFile,
  ReviewSetDetail,
  ReviewVote,
} from '../../../shared/types';
import { api, basePath, post, put } from '../../lib/api';
import { checkTone } from '../../lib/checks';
import { orderByTree } from '../../lib/fileTree';
import { fileItemId, fileSegments, forgeAvatarUrl, parseItemId, repoItemKey, repoStatusText } from '../../lib/format';
import { repoLabel } from '../../../shared/types';
import { DEFAULT_HARNESS, harnessReviewLink } from '../../../shared/harnesses';
import { repairHunkCounts } from '../../../shared/patch';
import { DEFAULT_COMMENT_FONT_SIZE, DEFAULT_DIFF_FONT_SIZE, diffLineHeight } from '../../../shared/fonts';
import { keybindFor, keybindLabel, matchesKeybind } from '../../../shared/keybinds';
import { useLiveReviewSet, type LiveEvent } from '../../lib/live';
import { marksKey, writeCachedMarks } from '../../lib/markCache';
import { useAutoViewed } from '../../lib/useAutoViewed';
import { useIsMobile } from '../../lib/useIsMobile';
import { ServiceIcon, serviceDetail } from '../ServiceIcon';
import { PrStatusBanner, StackNotes } from './PrStatusBanner';
import { PrHeader } from './PrHeader';
import { CommitList } from './CommitList';
import { FileTreePanel } from './FileTreePanel';
import { ConversationPanel } from './ConversationPanel';
import { ChangeDescription } from './ChangeDescription';
import { FileLink } from './FileLink';
import { ReviewVoteButtons, type ReviewVoteAction } from './ReviewVoteButtons';
import { CommentComposer, CommentThread } from './Comments';
import { DiffMinimap, countFileLines, diffMapRanges } from './DiffMinimap';
import { type AnnotationMeta, type DraftMeta, countConversationThreads, groupThreads, isDraft, threadVersion } from './annotations';

interface ParsedFile {
  id: string;
  connectionId: number;
  host: string;
  repo: string;
  /** The stack layer the file belongs to; -1 for the combined view. */
  position: number;
  /** The tree segment naming the layer, for stacked review sets. */
  layer?: string;
  combined: boolean;
  path: string;
  /** Whether the forge supplied a text diff, rather than a placeholder. */
  text: boolean;
  fileDiff: FileDiffMetadata;
}

interface Draft {
  itemId: string;
  connectionId: number;
  repo: string;
  position: number;
  path: string;
  line: number;
  /** The first line when the draft spans a range of lines. */
  startLine: number | null;
  side: 'additions' | 'deletions';
}

/** The tree label of a stack layer, e.g. "Layer 2 · feature/part-2". */
function layerLabel(repo: RepoStatus): string | undefined {
  if (repo.position < 0) return undefined;
  return `Layer ${repo.position + 1} · ${repo.branch}`;
}

/** Keeps the file being read (and the offset inside it) in the URL hash. */
function writeFileHash(id: string, offset = 0): void {
  const hash = `#file=${encodeURIComponent(id)}${offset > 0 ? `&y=${offset}` : ''}`;
  if (window.location.hash === hash) return;
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${hash}`);
}

function changeCategoryVariant(category: ReviewSetChange['category']): 'success' | 'danger' | 'accent' | 'attention' | 'secondary' | 'done' {
  switch (category) {
    case 'feature':
      return 'success';
    case 'bug':
      return 'danger';
    case 'refactor':
      return 'accent';
    case 'performance':
      return 'attention';
    case 'test':
      return 'done';
    default:
      return 'secondary';
  }
}

/** A placeholder patch keeps non-text and mode-only changes in the review. */
function placeholderPatch(file: FileDiff): string {
  const prev = file.prevPath ?? file.path;
  const minus = file.type === 'added' ? '/dev/null' : `a/${prev}`;
  const plus = file.type === 'deleted' ? '/dev/null' : `b/${file.path}`;
  const note = 'No text preview is available for this file.';
  return `diff --git a/${prev} b/${file.path}\n--- ${minus}\n+++ ${plus}\n@@ -1 +1 @@\n ${note}\n`;
}

function parseFiles(pr: PrStatus, view: 'layers' | 'combined'): ParsedFile[] {
  const parsed: ParsedFile[] = [];
  const entries = view === 'combined' ? (pr.combined ?? []) : pr.repos;
  const stacked = Boolean(pr.combined);
  const repoCounts = new Map<string, number>();
  for (const repo of entries) {
    const key = `${repo.host}/${repo.repo}`;
    repoCounts.set(key, (repoCounts.get(key) ?? 0) + 1);
  }
  const seen = new Set<string>();
  const displayed = new Set<string>();
  // Layers only exist in stacked review sets. A pull request set may hold one
  // entry per pull request, so repeated repositories are told apart by branch
  // instead of a layer number.
  const entryLabel = (repo: RepoStatus): string | undefined => {
    if (repo.position < 0) return undefined;
    if (stacked) return layerLabel(repo);
    if ((repoCounts.get(`${repo.host}/${repo.repo}`) ?? 0) > 1) return repo.branch ?? `#${repo.position + 1}`;
    return undefined;
  };
  for (const repo of entries) {
    const layer = entryLabel(repo);
    for (const file of repo.files ?? []) {
      const id = fileItemId(repo.connectionId, repo.repo, repo.position, file.path);
      const displayKey = `${repo.host}/${repo.repo}/${layer ?? ''}/${file.path}`;
      if (seen.has(id) || displayed.has(displayKey)) continue;
      seen.add(id);
      displayed.add(displayKey);
      let text = Boolean(file.patch);
      let fileDiff = null;
      try {
        fileDiff = processFile(repairHunkCounts(file.patch ?? placeholderPatch(file)), { cacheKey: id });
      } catch {
        fileDiff = null;
      }
      if (!fileDiff) {
        text = false;
        fileDiff = processFile(placeholderPatch(file), { cacheKey: `${id}:placeholder` });
      }
      if (fileDiff) {
        if (!file.patch) {
          fileDiff.type =
            file.type === 'added'
              ? 'new'
              : file.type === 'deleted'
                ? 'deleted'
                : file.type === 'renamed' || file.type === 'copied'
                  ? 'rename-changed'
                  : 'change';
        }
        parsed.push({
          id,
          connectionId: repo.connectionId,
          host: repo.host,
          repo: repo.repo,
          position: repo.position,
          layer,
          combined: repo.position < 0,
          path: file.path,
          text,
          fileDiff,
        });
      }
    }
  }
  return parsed;
}

interface PrViewProps {
  detail: ReviewSetDetail;
  onReload: (fresh?: boolean) => void;
  progress?: { loaded: number; total: number } | null;
}

type CodeViewPostRender = NonNullable<CodeViewReactOptions<AnnotationMeta, undefined>['onPostRender']>;

export function PrView({ detail, onReload, progress }: PrViewProps) {
  const { reviewSet, pr, changes } = detail;
  const { user } = useAppContext();
  const diffFontSize = user?.diffFontSize ?? DEFAULT_DIFF_FONT_SIZE;
  const commentFontSize = user?.commentFontSize ?? DEFAULT_COMMENT_FONT_SIZE;
  const diffLine = diffLineHeight(diffFontSize);
  const navigate = useNavigate();
  const location = useLocation();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab: 'files' | 'commits' = tabParam === 'commits' ? 'commits' : 'files';
  const sideParam = searchParams.get('side');
  const sideTab: 'changes' | 'conversation' = sideParam === 'conversation' ? 'conversation' : 'changes';

  // Both sidebar tabs live in the URL, so shared and reloaded pages keep them.
  const updateUrl = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(updates)) {
        if (value === null) params.delete(key);
        else params.set(key, value);
      }
      const search = params.toString();
      navigate(
        { pathname: location.pathname, search: search ? `?${search}` : '', hash: window.location.hash },
        { replace: true },
      );
    },
    [navigate, searchParams, location.pathname],
  );
  const setTab = useCallback(
    (next: 'files' | 'commits') => updateUrl({ tab: next === 'files' ? null : next }),
    [updateUrl],
  );
  const setSideTab = useCallback(
    (next: 'changes' | 'conversation') => updateUrl({ side: next === 'changes' ? null : next }),
    [updateUrl],
  );
  const [panel, setPanel] = useState<'files' | 'commits' | 'conversation' | null>(() =>
    isMobile ? (tabParam === 'commits' ? 'commits' : sideParam === 'conversation' ? 'conversation' : null) : null,
  );
  const [pullsOpen, setPullsOpen] = useState(false);
  const [imageViewer, setImageViewer] = useState<{
    changeId: number;
    title: string;
    images: ReviewSetChange['images'];
    index: number;
  } | null>(null);
  const [votes, setVotes] = useState<Map<string, ReviewVote>>(new Map());
  const [pendingVote, setPendingVote] = useState<ReviewVoteAction | null>(null);
  const [pendingRepo, setPendingRepo] = useState<string | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [collapsedChecks, setCollapsedChecks] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [comments, setComments] = useState<Comment[]>(pr.comments);
  const addComment = useCallback((comment: Comment) => {
    setComments((current) => (current.some((item) => item.id === comment.id) ? current : [...current, comment]));
  }, []);
  const [reviewed, setReviewedItems] = useState<Set<string>>(
    () => new Set(pr.reviewed.map((mark) => fileItemId(mark.connectionId, mark.repo, mark.position, mark.path))),
  );
  const [visibleItems, setVisibleItems] = useState<Set<string>>(new Set());
  const [fullyVisibleItems, setFullyVisibleItems] = useState<Set<string>>(new Set());
  const [reviewedBy, setReviewedBy] = useState<ReviewMarkBy[]>(pr.reviewedBy ?? []);
  const [revealViewed, setRevealViewed] = useState(false);
  const [view, setView] = useState<'layers' | 'combined'>('layers');
  const [checks, setChecks] = useState<RepoChecks[]>([]);
  const [mcpConnected, setMcpConnected] = useState(false);
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>(
    () => (window.localStorage.getItem('mureview:diff-style') === 'split' ? 'split' : 'unified'),
  );
  const [splitRatio, setSplitRatio] = useState(() => {
    const stored = Number(window.localStorage.getItem('mureview:split-ratio'));
    return Number.isFinite(stored) && stored >= 0.2 && stored <= 0.8 ? stored : 0.5;
  });
  const [splitBounds, setSplitBounds] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [splitActive, setSplitActive] = useState(false);
  const [fileMode, setFileMode] = useState<'all' | 'single'>(
    () => (window.localStorage.getItem('mureview:file-mode') === 'single' ? 'single' : 'all'),
  );
  const [headerCollapsed, setHeaderCollapsed] = useState(
    () => window.localStorage.getItem('mureview:header-collapsed') === '1',
  );
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [expandedChangeFiles, setExpandedChangeFiles] = useState<Set<number>>(new Set());
  const [fullFileId, setFullFileId] = useState<string | null>(null);
  const [fullFile, setFullFile] = useState<{ key: string; content: string } | null>(null);
  const [fullFileLines, setFullFileLines] = useState<{ key: string; total: number } | null>(null);
  const [fullFileLoading, setFullFileLoading] = useState(false);
  const [fullFileError, setFullFileError] = useState<string | null>(null);
  const toggleDiffStyle = useCallback(() => {
    setDiffStyle((current) => {
      const next = current === 'unified' ? 'split' : 'unified';
      window.localStorage.setItem('mureview:diff-style', next);
      return next;
    });
  }, []);
  const toggleHeaderCollapsed = useCallback(() => {
    setHeaderCollapsed((current) => {
      const next = !current;
      window.localStorage.setItem('mureview:header-collapsed', next ? '1' : '0');
      return next;
    });
  }, []);
  const sidebarMin = 220;
  const sidebarMax = () => Math.max(sidebarMin, window.innerWidth - 520);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(window.localStorage.getItem('mureview:sidebar-width'));
    return Number.isFinite(stored) && stored > 0 ? Math.min(Math.max(stored, sidebarMin), sidebarMax()) : 320;
  });
  const changesMin = 240;
  const changesMax = () => Math.max(changesMin, window.innerWidth - sidebarWidth - 400);
  const [changesWidth, setChangesWidth] = useState(() => {
    const stored = Number(window.localStorage.getItem('mureview:changes-width'));
    return Number.isFinite(stored) && stored > 0 ? Math.min(Math.max(stored, changesMin), changesMax()) : 300;
  });
  const codeViewRef = useRef<CodeViewHandle<AnnotationMeta, undefined>>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const diffsRef = useRef<HTMLDivElement>(null);
  const splitDragging = useRef(false);
  const visibleFrame = useRef<number | null>(null);
  const visibleTrailing = useRef<number | null>(null);
  const restoredFromUrl = useRef(false);
  const initialHash = useRef(window.location.hash);
  const urlItem = useRef<string | null>(null);
  const urlAt = useRef(0);
  const fullFilesCache = useRef(new Map<string, Promise<FileDiffLoadedFiles>>());

  useEffect(() => setComments(pr.comments), [pr.comments]);
  // Pull forge comments while the review is open, so comments written on the
  // forge appear without a reload even when no webhook is configured.
  useEffect(() => {
    if (!pr.prId) return;
    let cancelled = false;
    const load = () => {
      void api<{ comments: Comment[] }>(`/prs/${pr.prId}/comments?sync=1`)
        .then((result) => {
          if (!cancelled) setComments(result.comments);
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(load, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pr.prId]);

  useEffect(
    () => setReviewedItems(new Set(pr.reviewed.map((mark) => fileItemId(mark.connectionId, mark.repo, mark.position, mark.path)))),
    [pr.reviewed],
  );
  // Keep the browser cache of this user's checkmarks current, so the next
  // visit paints them right away.
  useEffect(() => {
    if (!user || !pr.prId) return;
    void writeCachedMarks(
      marksKey(user.id, reviewSet.id),
      [...reviewed].map((itemId) => parseItemId(itemId)),
    );
  }, [reviewed, pr.prId, reviewSet.id, user]);
  const loadChecks = useCallback(() => {
    api<{ repos: RepoChecks[] }>(`/review-sets/${reviewSet.id}/checks`)
      .then((result) => setChecks(result.repos))
      .catch(() => undefined);
  }, [reviewSet.id]);
  useEffect(() => loadChecks(), [loadChecks]);
  // Forge policies (a minimum reviewer count, say) change after a vote, so
  // read them again whenever the pull requests dialog opens.
  useEffect(() => {
    if (pullsOpen) loadChecks();
  }, [pullsOpen, loadChecks]);
  useEffect(() => {
    if ((user?.harness ?? DEFAULT_HARNESS) === 'none') {
      setMcpConnected(false);
      return;
    }
    let cancelled = false;
    api<{ keys: McpKey[] }>('/mcp/keys')
      .then((result) => {
        if (!cancelled) setMcpConnected(result.keys.length > 0);
      })
      .catch(() => {
        if (!cancelled) setMcpConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.harness]);
  useEffect(() => {
    window.localStorage.setItem('mureview:sidebar-width', String(sidebarWidth));
  }, [sidebarWidth]);
  useEffect(() => {
    window.localStorage.setItem('mureview:changes-width', String(changesWidth));
  }, [changesWidth]);
  useEffect(() => {
    const onResize = () => setChangesWidth((current) => Math.min(Math.max(current, changesMin), changesMax()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [sidebarWidth]);

  const beginSidebarResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      const move = (moveEvent: PointerEvent) => {
        setSidebarWidth(Math.min(Math.max(startWidth + moveEvent.clientX - startX, sidebarMin), sidebarMax()));
      };
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        document.body.classList.remove('sidebar-resizing');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      document.body.classList.add('sidebar-resizing');
    },
    [sidebarWidth],
  );

  const beginChangesResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = changesWidth;
      const move = (moveEvent: PointerEvent) => {
        setChangesWidth(Math.min(Math.max(startWidth - (moveEvent.clientX - startX), changesMin), changesMax()));
      };
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        document.body.classList.remove('sidebar-resizing');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      document.body.classList.add('sidebar-resizing');
    },
    [changesWidth, sidebarWidth],
  );

  const computeVisibleItems = useCallback((withUrl: boolean) => {
    const viewer = codeViewRef.current?.getInstance();
    const scroll = scrollRef.current;
    if (!viewer || !scroll) return;
    const bounds = scroll.getBoundingClientRect();
    const topEdge = bounds.top + 1;
    const bottomEdge = bounds.bottom - 1;

    // One layout read per rendered item; measuring inside a sort comparator
    // forces a reflow per comparison and makes scrolling large diffs janky.
    const measured: { id: string; top: number; bottom: number }[] = [];
    for (const rendered of viewer.getRenderedItems()) {
      const rect = rendered.element.getBoundingClientRect();
      measured.push({ id: rendered.id, top: rect.top, bottom: rect.bottom });
    }

    const next = new Set<string>();
    // Fully visible files can be marked as viewed automatically; see useAutoViewed.
    const nextFully = new Set<string>();
    let top: { id: string; top: number } | null = null;
    for (const item of measured) {
      if (item.bottom <= topEdge || item.top >= bottomEdge) continue;
      next.add(item.id);
      if (item.top >= topEdge && item.bottom <= bottomEdge) nextFully.add(item.id);
      if (!top || item.top < top.top) top = { id: item.id, top: item.top };
    }
    setVisibleItems((current) => (current.size === next.size && [...next].every((id) => current.has(id)) ? current : next));
    setFullyVisibleItems((current) =>
      current.size === nextFully.size && [...nextFully].every((id) => current.has(id)) ? current : nextFully,
    );

    // Keep the file being read (and the offset inside it) in the URL, so a
    // reload lands back at the same scroll position. Browsers throttle
    // history updates, so only rewrite it when the top file moved and a moment
    // has passed since the last write.
    if (withUrl && top && (top.id !== urlItem.current || performance.now() - urlAt.current > 500)) {
      urlItem.current = top.id;
      urlAt.current = performance.now();
      writeFileHash(top.id, Math.max(0, Math.round(bounds.top - top.top)));
    }
  }, []);

  const updateVisibleItems = useCallback(() => {
    if (visibleFrame.current === null) {
      visibleFrame.current = requestAnimationFrame(() => {
        visibleFrame.current = null;
        computeVisibleItems(false);
      });
    }
    // Virtualized items mount after the scroll event, so check again once settled.
    if (visibleTrailing.current !== null) clearTimeout(visibleTrailing.current);
    visibleTrailing.current = window.setTimeout(() => {
      visibleTrailing.current = null;
      computeVisibleItems(true);
    }, 150);
  }, [computeVisibleItems]);

  useEffect(
    () => () => {
      if (visibleFrame.current !== null) cancelAnimationFrame(visibleFrame.current);
      if (visibleTrailing.current !== null) clearTimeout(visibleTrailing.current);
    },
    [],
  );

  const parsed = useMemo(() => parseFiles(pr, view), [pr, view]);
  // Match the file tree's order (directories first, then files, alphabetical).
  const ordered = useMemo(
    () =>
      orderByTree(
        parsed.map((entry) => ({
          ...entry,
          itemId: entry.id,
          segments: fileSegments(entry.host, entry.repo, entry.path, entry.layer),
        })),
      ),
    [parsed],
  );

  useEffect(() => {
    // The diff view renders its items lazily; retry so the first view is
    // measured (and its viewed marks made) even without a scroll.
    const timers = [150, 400, 800].map((delay) => window.setTimeout(updateVisibleItems, delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [ordered, updateVisibleItems]);

  // The single file view shows one file; focus follows the tree, the deep
  // link and the previous/next buttons.
  const focusedEntry = ordered.find((entry) => entry.id === focusedId);
  const activeEntry = focusedEntry ?? ordered[0];
  const activeIndex = activeEntry ? ordered.indexOf(activeEntry) : -1;
  const previousEntry = activeIndex > 0 ? ordered[activeIndex - 1] : undefined;
  const nextEntry = activeIndex >= 0 && activeIndex < ordered.length - 1 ? ordered[activeIndex + 1] : undefined;
  const activeRepo = activeEntry
    ? pr.repos.find(
        (repo) => repo.connectionId === activeEntry.connectionId && repo.repo === activeEntry.repo && repo.position === activeEntry.position,
      )
    : undefined;
  const fullFileMode = fileMode === 'single' && Boolean(activeEntry && fullFileId === activeEntry.id);
  const fullFileHydrate =
    fullFileMode &&
    Boolean(activeEntry && (activeEntry.fileDiff.type === 'change' || activeEntry.fileDiff.type === 'rename-changed'));
  const fullFileContentMode = fullFileMode && activeEntry?.fileDiff.type === 'rename-pure';
  const fullFileRef = activeEntry
    ? activeEntry.fileDiff.type === 'deleted'
      ? (activeRepo?.targetSha ?? activeRepo?.target)
      : (activeRepo?.headSha ?? activeRepo?.branch)
    : undefined;
  const fullFileKey = activeEntry && fullFileRef ? `${activeEntry.id}:${fullFileRef}` : null;

  const loadFullDiffFiles = useCallback(
    async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
      if (!activeEntry || !activeRepo) throw new Error('The file is no longer in view.');
      const oldRef = activeRepo.mergeBase ?? activeRepo.targetSha ?? activeRepo.target;
      const newRef = activeRepo.headSha ?? activeRepo.branch;
      if (!oldRef || !newRef) throw new Error('This file cannot be loaded at this revision.');
      const oldPath = fileDiff.prevName ?? activeEntry.path;
      const key = `${activeEntry.id}:${oldRef}:${newRef}:${oldPath}:${activeEntry.path}`;
      const cached = fullFilesCache.current.get(key);
      const withLineCount = (files: FileDiffLoadedFiles): FileDiffLoadedFiles => {
        if (fullFileKey && files.newFile) {
          setFullFileLines({ key: fullFileKey, total: countFileLines(files.newFile.contents) });
        }
        return files;
      };
      if (cached) return cached.then(withLineCount);
      const fetchFile = async (ref: string, path: string): Promise<FileContents> => {
        const params = new URLSearchParams({
          connectionId: String(activeEntry.connectionId),
          repo: activeEntry.repo,
          ref,
          path,
        });
        const result = await api<{ content: string }>(`/repos/file?${params.toString()}`);
        return { name: path, contents: result.content, cacheKey: `${key}:${path}:${ref}` };
      };
      const task = Promise.all([fetchFile(oldRef, oldPath), fetchFile(newRef, activeEntry.path)]).then(
        ([oldFile, newFile]) => ({ oldFile, newFile }),
      );
      fullFilesCache.current.set(key, task);
      try {
        return withLineCount(await task);
      } catch (error) {
        fullFilesCache.current.delete(key);
        throw error;
      }
    },
    [activeEntry, activeRepo, fullFileKey],
  );

  useEffect(() => {
    if (!fullFileContentMode || !activeEntry || !fullFileKey) {
      setFullFileLoading(false);
      setFullFileError(null);
      return;
    }
    if (fullFile?.key === fullFileKey) return;
    let cancelled = false;
    setFullFileLoading(true);
    setFullFileError(null);
    const params = new URLSearchParams({
      connectionId: String(activeEntry.connectionId),
      repo: activeEntry.repo,
      ref: fullFileRef!,
      path: activeEntry.path,
    });
    api<{ content: string }>(`/repos/file?${params.toString()}`)
      .then((result) => {
        if (!cancelled) setFullFile({ key: fullFileKey, content: result.content });
      })
      .catch((err: Error) => {
        if (!cancelled) setFullFileError(err.message);
      })
      .finally(() => {
        if (!cancelled) setFullFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fullFileContentMode, activeEntry, fullFileKey, fullFileRef, fullFile?.key]);

  const toggleFileMode = useCallback(() => {
    setFileMode((current) => {
      const next = current === 'all' ? 'single' : 'all';
      window.localStorage.setItem('mureview:file-mode', next);
      if (next === 'single') {
        const visible = ordered.find((entry) => visibleItems.has(entry.id));
        setFocusedId(visible?.id ?? ordered[0]?.id ?? null);
      }
      return next;
    });
  }, [ordered, visibleItems]);

  const treeVisibleItems = fileMode === 'single' && activeEntry ? new Set([activeEntry.id]) : visibleItems;

  const parsedById = useMemo(() => new Map(parsed.map((entry) => [entry.id, entry])), [parsed]);
  const parsedRef = useRef(parsedById);
  parsedRef.current = parsedById;

  // A change file points at a layer; in the combined view the same path is
  // rendered as one cumulative entry.
  const changeItemId = useCallback(
    (file: ReviewSetChangeFile): string | null => {
      const exact = fileItemId(file.connectionId, file.repo, file.position, file.path);
      if (parsedById.has(exact)) return exact;
      const combined = ordered.find(
        (entry) =>
          entry.position < 0 &&
          entry.connectionId === file.connectionId &&
          entry.repo === file.repo &&
          entry.path === file.path,
      );
      return combined?.id ?? null;
    },
    [parsedById, ordered],
  );

  const visibleChanges = useMemo(() => {
    const visible =
      fileMode === 'single' && activeEntry
        ? new Set([activeEntry.id])
        : visibleItems.size > 0
          ? visibleItems
          : new Set(ordered.map((entry) => entry.id));
    return changes.filter((change) =>
      change.files.some((file) => {
        const id = changeItemId(file);
        return id !== null && visible.has(id);
      }),
    );
  }, [changes, fileMode, activeEntry, visibleItems, ordered, changeItemId]);

  const openChangeFile = (file: ReviewSetChangeFile) => {
    const id = changeItemId(file);
    if (!id) return;
    setTab('files');
    if (fileMode === 'single') setFocusedId(id);
    else codeViewRef.current?.scrollTo({ type: 'item', id, align: 'start' });
    writeFileHash(id);
  };

  // The single file view replaces the whole diff, so no scroll event follows a
  // click; name the file in the URL directly.
  useEffect(() => {
    if (fileMode === 'single' && activeEntry) writeFileHash(activeEntry.id);
  }, [fileMode, activeEntry?.id]);

  // A line comment in the conversation scrolls the diff to its annotation.
  const pendingCommentJump = useRef<{ id: string; line: number; side: 'additions' | 'deletions' } | null>(null);
  const jumpToComment = (comment: Comment) => {
    if (!comment.path || comment.connectionId === null || !comment.repo || comment.line === null) return;
    const id = fileItemId(comment.connectionId, comment.repo, comment.position, comment.path);
    const side = comment.side === 'deletions' ? 'deletions' : 'additions';
    if (isMobile) setPanel(null);
    writeFileHash(id);
    if (fileMode === 'single' && activeEntry?.id !== id) {
      pendingCommentJump.current = { id, line: comment.line, side };
      setFocusedId(id);
      return;
    }
    codeViewRef.current?.scrollTo({ type: 'line', id, lineNumber: comment.line, side, align: 'center' });
  };

  useEffect(() => {
    const jump = pendingCommentJump.current;
    if (!jump || fileMode !== 'single' || activeEntry?.id !== jump.id) return;
    pendingCommentJump.current = null;
    const timer = window.setTimeout(() => {
      codeViewRef.current?.scrollTo({ type: 'line', id: jump.id, lineNumber: jump.line, side: jump.side, align: 'center' });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [fileMode, activeEntry?.id]);

  const moveImage = (step: number) =>
    setImageViewer((current) => {
      if (!current) return current;
      const count = current.images.length;
      return { ...current, index: (current.index + step + count) % count };
    });
  const imageViewerOpen = imageViewer !== null;
  useEffect(() => {
    if (!imageViewerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      moveImage(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [imageViewerOpen]);

  const toggleChangeFiles = (id: number) => {
    setExpandedChangeFiles((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const threadsByItem = useMemo(() => groupThreads(comments), [comments]);
  const threadCount = useMemo(() => countConversationThreads(comments), [comments]);
  const viewersByItem = useMemo(() => {
    const map = new Map<string, ReviewMarkBy['user'][]>();
    for (const mark of reviewedBy) {
      const id = fileItemId(mark.connectionId, mark.repo, mark.position, mark.path);
      map.set(id, [...(map.get(id) ?? []), mark.user]);
    }
    return map;
  }, [reviewedBy]);

  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const comment of comments) {
      if (!comment.path || comment.connectionId === null || !comment.repo) continue;
      const id = fileItemId(comment.connectionId, comment.repo, comment.position, comment.path);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [comments]);

  // Other tabs, devices and the forge itself push changes through the socket.
  const liveReload = useRef<number | null>(null);
  const onLiveEvent = useCallback(
    (event: LiveEvent) => {
      if (event.reviewSetId !== reviewSet.id) return;
      if ('prId' in event && event.prId !== undefined && pr.prId !== null && event.prId !== pr.prId) return;
      if (event.type === 'reviewed') {
        setReviewedBy((current) => {
          const viewer = { id: event.userId, name: event.userName ?? 'Someone', avatarUrl: event.userAvatar ?? '' };
          const ids = new Set(event.itemIds);
          const next = current.filter((mark) => {
            const id = fileItemId(mark.connectionId, mark.repo, mark.position, mark.path);
            return !(ids.has(id) && mark.user.id === event.userId);
          });
          if (event.reviewed) {
            for (const itemId of event.itemIds) {
                const parsed = parseItemId(itemId);
              next.push({ ...parsed, user: viewer });
            }
          }
          return next;
        });
        if (event.userId !== user?.id) return;
        setReviewedItems((current) => {
          const next = new Set(current);
          for (const id of event.itemIds) {
            if (event.reviewed) next.add(id);
            else next.delete(id);
          }
          return next;
        });
        return;
      }
      if (event.type === 'comment') {
        if (event.action === 'created') {
          const created = event.comment;
          setComments((current) => (current.some((comment) => comment.id === created.id) ? current : [...current, created]));
        } else if (event.action === 'deleted') {
          setComments((current) => current.filter((comment) => comment.id !== event.commentId));
        } else {
          setComments((current) =>
            current.map((comment) => (comment.id === event.commentId ? { ...comment, resolved: event.resolved ?? comment.resolved } : comment)),
          );
        }
        return;
      }
      if (event.type === 'vote') {
        if (event.userId !== user?.id) return;
        setVotes((current) => {
          const next = new Map(current);
          if (event.vote === 'none') next.delete(repoItemKey(event));
          else next.set(repoItemKey(event), event.vote);
          return next;
        });
        return;
      }
      if (event.type === 'comments' && pr.prId) {
        void api<{ comments: Comment[] }>(`/prs/${pr.prId}/comments`)
          .then((data) => setComments(data.comments))
          .catch(() => undefined);
        return;
      }
      if (event.type === 'prs') {
        if (liveReload.current !== null) return;
        liveReload.current = window.setTimeout(() => {
          liveReload.current = null;
          onReload(false);
        }, 800);
      }
    },
    [reviewSet.id, pr.prId, user?.id, onReload],
  );
  useLiveReviewSet(reviewSet.id, onLiveEvent);

  const buildItem = useCallback(
    (entry: (typeof ordered)[number]): CodeViewItem<AnnotationMeta> => {
      const threads = threadsByItem.get(entry.id) ?? [];
      const annotations: DiffLineAnnotation<AnnotationMeta>[] = threads.map((thread) => ({
        side: thread.side,
        lineNumber: thread.line,
        metadata: thread,
      }));
      if (draft?.itemId === entry.id) {
        const draftMeta: DraftMeta = {
          draft: true,
          threadKey: `${entry.id}:draft`,
          connectionId: entry.connectionId,
          repo: entry.repo,
          position: entry.position,
          path: entry.path,
          side: draft.side,
          startLine: draft.startLine,
          line: draft.line,
          comments: [],
        };
        annotations.push({ side: draft.side, lineNumber: draft.line, metadata: draftMeta });
      }
      return { id: entry.id, type: 'diff', fileDiff: entry.fileDiff, annotations, version: threadVersion(threads, draft?.itemId ?? null, entry.id) };
    },
    [threadsByItem, draft],
  );

  const items = useMemo<CodeViewItem<AnnotationMeta>[]>(() => ordered.map(buildItem), [ordered, buildItem]);
  const singleItems = useMemo<CodeViewItem<AnnotationMeta>[]>(() => {
    if (!activeEntry) return [];
    if (fullFileContentMode && fullFile?.key === fullFileKey) {
      return [
        {
          id: activeEntry.id,
          type: 'file',
          file: { name: activeEntry.path, contents: fullFile.content, cacheKey: `full:${fullFileKey}` },
        },
      ];
    }
    return [buildItem(activeEntry)];
  }, [activeEntry, buildItem, fullFileContentMode, fullFile, fullFileKey]);

  const minimapRanges = useMemo(
    () => (fullFileHydrate && activeEntry ? diffMapRanges(activeEntry.fileDiff) : []),
    [fullFileHydrate, activeEntry],
  );
  const minimapLines = fullFileLines?.key === fullFileKey ? fullFileLines.total : 0;
  const navigateToLine = useCallback(
    (lineNumber: number, behavior: 'smooth' | 'instant') => {
      if (!activeEntry) return;
      codeViewRef.current?.scrollTo({
        type: 'line',
        id: activeEntry.id,
        lineNumber,
        side: 'additions',
        align: 'center',
        behavior,
      });
    },
    [activeEntry],
  );

  // The rendered diff lives in a shadow tree, so the commented lines are
  // marked from each item's annotations after every render.
  const highlightCommentedLines = useCallback<CodeViewPostRender>((node, _instance, _phase, context) => {
    const root = node.shadowRoot;
    if (!root) return;
    const item = context.item;
    if (item.type !== 'diff') return;
    const ranges: Array<{ side: 'additions' | 'deletions'; start: number; end: number }> = [];
    for (const annotation of item.annotations ?? []) {
      const meta = annotation.metadata;
      if (!meta) continue;
      const start = meta.startLine ?? meta.line;
      ranges.push({ side: meta.side, start: Math.min(start, meta.line), end: Math.max(start, meta.line) });
    }
    for (const line of root.querySelectorAll<HTMLElement>('[data-line]')) {
      line.removeAttribute('data-commented');
      if (!ranges.length) continue;
      const lineNumber = Number(line.dataset.line);
      if (!Number.isInteger(lineNumber)) continue;
      const lineType = line.dataset.lineType ?? '';
      const inAdditions = Boolean(line.closest('[data-additions]'));
      const inDeletions = Boolean(line.closest('[data-deletions]'));
      const commented = ranges.some((range) => {
        if (lineNumber < range.start || lineNumber > range.end) return false;
        if (inAdditions) return range.side === 'additions';
        if (inDeletions) return range.side === 'deletions';
        if (lineType.includes('addition')) return range.side === 'additions';
        if (lineType.includes('deletion')) return range.side === 'deletions';
        return true;
      });
      if (commented) line.setAttribute('data-commented', '');
    }
  }, []);

  const options = useMemo<CodeViewReactOptions<AnnotationMeta, undefined>>(
    () => ({
      theme: { dark: 'pierre-dark', light: 'pierre-light' },
      themeType: 'dark',
      diffStyle,
      unsafeCSS:
        '[data-diff-type="split"][data-overflow="scroll"] { grid-template-columns: var(--mureview-split-left, 1fr) var(--mureview-split-right, 1fr); } [data-diff-type="split"][data-overflow="scroll"] [data-deletions] { border-right-color: var(--mureview-split-line, var(--borderColor-default)); } [data-diffs-header="default"] { min-height: 44px; } [data-line][data-commented] { background-image: linear-gradient(var(--bgColor-accent-muted), var(--bgColor-accent-muted)); box-shadow: inset 2px 0 0 var(--fgColor-accent); }',
      enableGutterUtility: !fullFileMode,
      enableLineSelection: !fullFileMode && !isMobile,
      expandUnchanged: fullFileHydrate,
      loadDiffFiles: fullFileHydrate ? loadFullDiffFiles : undefined,
      stickyHeaders: true,
      hunkSeparators: 'line-info',
      itemMetrics: { lineHeight: diffLine },
      layout: { paddingTop: 0, paddingBottom: 0, gap: 8 },
      onPostRender: highlightCommentedLines,
      onGutterUtilityClick: (range, context) => {
        if (fullFileMode) return;
        const entry = parsedRef.current.get(context.item.id);
        if (!entry || entry.combined || !entry.text) return;
        const startSide = range.side ?? 'additions';
        const side = range.endSide ?? startSide;
        const low = Math.min(range.start, range.end);
        const high = Math.max(range.start, range.end);
        const sameSide = startSide === side;
        setDraft({
          itemId: entry.id,
          connectionId: entry.connectionId,
          repo: entry.repo,
          position: entry.position,
          path: entry.path,
          line: sameSide ? high : range.end,
          startLine: sameSide && low < high ? low : null,
          side,
        });
      },
      onLineNumberClick: (props, context) => {
        // Touch devices have no hover gutter; tapping a line number opens the
        // comment composer instead.
        if (fullFileMode) return;
        if (!window.matchMedia('(pointer: coarse)').matches) return;
        if (!('annotationSide' in props)) return;
        const entry = parsedRef.current.get(context.item.id);
        if (!entry || entry.combined || !entry.text) return;
        setDraft({
          itemId: entry.id,
          connectionId: entry.connectionId,
          repo: entry.repo,
          position: entry.position,
          path: entry.path,
          line: props.lineNumber,
          startLine: null,
          side: props.annotationSide,
        });
      },
    }),
    [diffStyle, diffLine, fullFileMode, fullFileHydrate, loadFullDiffFiles, highlightCommentedLines, isMobile],
  );

  const renderAnnotation = useCallback(
    (annotation: DiffLineAnnotation<AnnotationMeta>) => {
      const meta = annotation.metadata;
      if (!meta) return null;
      if (isDraft(meta)) {
        return (
          <CommentComposer
            prId={pr.prId ?? 0}
            anchor={{ connectionId: meta.connectionId, repo: meta.repo, position: meta.position, path: meta.path, line: meta.line, startLine: meta.startLine, side: meta.side }}
            autoFocus
            onCancel={() => setDraft(null)}
            onDone={(comment) => {
              setDraft(null);
              addComment(comment);
            }}
          />
        );
      }
      return (
        <CommentThread
          prId={pr.prId}
          comments={meta.comments}
          repos={pr.repos}
          onAdded={addComment}
          onDeleted={(id) => setComments((current) => current.filter((item) => item.id !== id))}
        />
      );
    },
    [pr.prId, pr.repos, addComment],
  );

  const applyReviewed = useCallback(
    async (itemIds: string[], value: boolean) => {
      if (!pr.prId) return;
      const files = itemIds.map((itemId) => parsedRef.current.get(itemId)).filter((entry): entry is ParsedFile => Boolean(entry));
      if (!files.length) return;

      const apply = (on: boolean) =>
        setReviewedItems((current) => {
          const copy = new Set(current);
          for (const file of files) {
            if (on) copy.add(file.id);
            else copy.delete(file.id);
          }
          return copy;
        });

      apply(value);
      try {
        await put(`/prs/${pr.prId}/reviewed`, {
          reviewed: value,
          files: files.map((file) => ({ connectionId: file.connectionId, repo: file.repo, position: file.position, path: file.path })),
        });
      } catch (error) {
        apply(!value);
        console.error('Could not update the reviewed state:', error);
      }
    },
    [pr.prId],
  );

  // Files that have been seen can leave the tree, when that setting is on.
  const treeEntries = useMemo(
    () => (view === 'combined' ? (pr.combined ?? []) : pr.repos),
    [view, pr.combined, pr.repos],
  );
  const viewedInTree = useMemo(() => {
    const ids = new Set<string>();
    for (const repo of treeEntries) {
      if (repo.position < 0) continue;
      for (const file of repo.files ?? []) {
        const id = fileItemId(repo.connectionId, repo.repo, repo.position, file.path);
        if (reviewed.has(id)) ids.add(id);
      }
    }
    return ids;
  }, [treeEntries, reviewed]);
  const hideViewedPref = user?.hideViewedFiles ?? false;
  const hiddenViewedItems = hideViewedPref && !revealViewed ? viewedInTree : undefined;

  useAutoViewed({
    enabled: user?.autoMarkViewed ?? false,
    prId: pr.prId,
    fileMode,
    focused: activeEntry,
    fullyVisible: fullyVisibleItems,
    reviewed,
    fileById: parsedById,
    markViewed: (itemIds) => void applyReviewed(itemIds, true),
  });

  const renderHeaderMetadata = useCallback(
    (item: CodeViewItem<AnnotationMeta>) => {
      const entry = parsedRef.current.get(item.id);
      // Viewed marks belong to layers; the cumulative view is read-only.
      if (!entry || !pr.prId || entry.combined) return null;
      const viewers = viewersByItem.get(entry.id) ?? [];
      const full = fullFileMode && activeEntry?.id === entry.id;
      return (
        <span className="diff-header-metadata">
          {viewers.length > 0 ? (
            <span className="viewed-avatars" title={viewers.map((viewer) => viewer.name).join(', ')}>
              {viewers.slice(0, 5).map((viewer) => (
                <UserAvatar key={viewer.id} src={viewer.avatarUrl} name={viewer.name} size={18} />
              ))}
              {viewers.length > 5 ? <span className="viewed-avatars-more">+{viewers.length - 5}</span> : null}
            </span>
          ) : null}
          <label className="viewed-toggle" title="Mark this file as reviewed">
            <Checkbox checked={reviewed.has(entry.id)} onChange={() => applyReviewed([entry.id], !reviewed.has(entry.id))} />
            Viewed
          </label>
          {entry.text && entry.fileDiff.type !== 'new' && entry.fileDiff.type !== 'deleted' ? (
            <Button
              size="small"
              variant="invisible"
              leadingVisual={FileCodeIcon}
              onClick={() => {
                if (full) {
                  setFullFileId(null);
                  return;
                }
                setFocusedId(entry.id);
                setFileMode('single');
                window.localStorage.setItem('mureview:file-mode', 'single');
                setFullFileId(entry.id);
              }}
            >
              {full ? 'Show diff' : 'Full file'}
            </Button>
          ) : null}
        </span>
      );
    },
    [reviewed, applyReviewed, pr.prId, viewersByItem, fullFileMode, activeEntry?.id],
  );

  const hasFiles = parsed.length > 0;
  // Added, deleted and pure-rename files render on one side; a split only
  // exists when a file has content on both sides.
  const hasSideBySide = parsed.some(
    (file) => file.fileDiff.type === 'change' || file.fileDiff.type === 'rename-changed',
  );

  useEffect(() => {
    window.localStorage.setItem('mureview:split-ratio', String(splitRatio));
  }, [splitRatio]);

  useEffect(() => {
    const scroll = scrollRef.current;
    const host = diffsRef.current;
    if (diffStyle !== 'split' || !hasSideBySide || !scroll || !host) {
      setSplitBounds(null);
      return;
    }
    const update = () => {
      const scrollRect = scroll.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      setSplitBounds({
        left: scrollRect.left - hostRect.left,
        top: scrollRect.top - hostRect.top,
        width: scroll.clientWidth,
        height: scroll.clientHeight,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [diffStyle, hasSideBySide, fileMode, activeEntry?.id, view]);

  const nudgeSplit = useCallback((delta: number) => {
    setSplitRatio((current) => Math.min(Math.max(current + delta, 0.2), 0.8));
  }, []);

  const beginSplitResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!splitBounds || splitBounds.width <= 0) return;
      event.preventDefault();
      splitDragging.current = true;
      setSplitActive(true);
      const startX = event.clientX;
      const startRatio = splitRatio;
      const move = (moveEvent: PointerEvent) => {
        const next = startRatio + (moveEvent.clientX - startX) / splitBounds.width;
        setSplitRatio(Math.min(Math.max(next, 0.2), 0.8));
      };
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        document.body.classList.remove('split-resizing');
        splitDragging.current = false;
        setSplitActive(false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      document.body.classList.add('split-resizing');
    },
    [splitBounds, splitRatio],
  );

  // Restore the scroll position from the URL once the diffs are rendered.
  useEffect(() => {
    if (restoredFromUrl.current || !hasFiles) return;
    const params = new URLSearchParams(initialHash.current.replace(/^#/, ''));
    const file = params.get('file');
    if (!file || !parsed.some((entry) => entry.id === file)) return;
    restoredFromUrl.current = true;
    if (fileMode === 'single') {
      setFocusedId(file);
      return;
    }
    const offset = Number(params.get('y') ?? 0);
    const timer = window.setTimeout(() => {
      codeViewRef.current?.scrollTo({ type: 'item', id: file, align: 'start' });
      if (offset > 0) {
        window.setTimeout(() => {
          const scroll = scrollRef.current;
          if (scroll) scroll.scrollTop += offset;
        }, 120);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [hasFiles, parsed, fileMode]);
  const reviewedCount = parsed.filter((entry) => reviewed.has(entry.id)).length;
  const commitCount = pr.repos.reduce((count, repo) => count + (repo.commits?.length ?? 0), 0);
  const checksByRepo = useMemo(() => new Map(checks.map((entry) => [`${entry.connectionId}:${entry.repo}`, entry.checks])), [checks]);
  const checksFailing = checks.some((entry) => entry.checks.state === 'failure');
  const checksReady = checks.every((entry) => entry.checks.state === 'success' || entry.checks.state === 'none');
  const pullRequests = pr.repos.filter((repo) => repo.pullRequest);
  const reposWithoutPulls = pr.repos.filter((repo) => !repo.pullRequest && repo.position >= 0);

  const previousCombo = keybindFor(user?.keybinds, 'previous-file');
  const nextCombo = keybindFor(user?.keybinds, 'next-file');
  useEffect(() => {
    if (fileMode !== 'single') return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Only text entry swallows the shortcut; checkboxes and buttons keep it.
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest(
            'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="url"], input[type="tel"], input[type="number"]',
          ) !== null)
      ) {
        return;
      }
      const entry = matchesKeybind(event, previousCombo)
        ? previousEntry
        : matchesKeybind(event, nextCombo)
          ? nextEntry
          : undefined;
      if (!entry) return;
      event.preventDefault();
      setFocusedId(entry.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fileMode, previousEntry, nextEntry, previousCombo, nextCombo]);

  const fileNavButton = (entry: (typeof ordered)[number] | undefined, direction: 'previous' | 'next') => (
    <button
      type="button"
      className="single-file-nav-button"
      disabled={!entry}
      aria-label={entry ? `${direction === 'previous' ? 'Previous' : 'Next'} file: ${entry.path}` : `No ${direction} file`}
      onClick={() => entry && setFocusedId(entry.id)}
    >
      {direction === 'previous' ? <ChevronUpIcon size={16} /> : <ChevronDownIcon size={16} />}
      <span className="single-file-nav-label">{direction === 'previous' ? 'Previous file' : 'Next file'}</span>
      <span className="single-file-nav-hint">{keybindLabel(direction === 'previous' ? previousCombo : nextCombo)}</span>
      {entry ? <span className="single-file-nav-path">{entry.path}</span> : null}
      <span className="single-file-nav-count">
        {activeIndex + 1} / {ordered.length}
      </span>
    </button>
  );

  const codeViewStyle = {
    height: '100%',
    overflow: 'auto',
    '--diffs-font-size': `${diffFontSize}px`,
    '--diffs-line-height': `${diffLine}px`,
    '--mureview-split-left': `${splitRatio * 100}%`,
    '--mureview-split-right': `${(1 - splitRatio) * 100}%`,
    '--mureview-split-line': splitActive ? 'var(--fgColor-accent)' : 'var(--borderColor-default)',
  } as CSSProperties;

  const voteKey = repoItemKey;
  // No decision yet (or none of the reviewers voted) is no state at all.
  const voteOf = (repo: RepoStatus): ReviewVote | null => votes.get(voteKey(repo)) ?? repo.pullRequest?.review ?? null;
  const castVote = async (repo: RepoStatus, vote: ReviewVoteAction) => {
    setVoteError(null);
    setPendingVote(vote);
    setPendingRepo(voteKey(repo));
    setVotes((current) => {
      const next = new Map(current);
      if (vote === 'none') next.delete(voteKey(repo));
      else next.set(voteKey(repo), vote);
      return next;
    });
    try {
      await post(`/review-sets/${reviewSet.id}/review`, {
        connectionId: repo.connectionId,
        repo: repo.repo,
        position: repo.position,
        vote,
      });
      loadChecks();
    } catch (err) {
      setVoteError((err as Error).message);
      setVotes((current) => {
        const next = new Map(current);
        next.delete(voteKey(repo));
        return next;
      });
    } finally {
      setPendingVote(null);
      setPendingRepo(null);
    }
  };

  const reviewable = pr.repos.filter((repo) => repo.pullRequest?.review !== undefined && repo.position >= 0);
  const reviewState: ReviewVote | null =
    reviewable.length > 0 && reviewable.every((repo) => voteOf(repo) === voteOf(reviewable[0])) ? voteOf(reviewable[0]) : null;
  const [voting, setVoting] = useState(false);
  const voteOnAll = async (vote: ReviewVoteAction) => {
    setVoting(true);
    setPendingVote(vote);
    setVoteError(null);
    try {
      for (const repo of reviewable) {
        await post(`/review-sets/${reviewSet.id}/review`, {
          connectionId: repo.connectionId,
          repo: repo.repo,
          position: repo.position,
          vote,
        });
        setVotes((current) => {
          const next = new Map(current);
          if (vote === 'none') next.delete(voteKey(repo));
          else next.set(voteKey(repo), vote);
          return next;
        });
      }
      loadChecks();
    } catch (err) {
      setVoteError((err as Error).message);
    } finally {
      setVoting(false);
      setPendingVote(null);
    }
  };

  const openPanel = (next: 'files' | 'commits' | 'conversation') => {
    if (next === 'conversation') setSideTab('conversation');
    else setTab(next);
    setPanel(next);
  };

  const filesPanel = hasFiles ? (
    <FileTreePanel
      entries={treeEntries}
      stacked={Boolean(pr.combined)}
      reviewedItems={reviewed}
      hiddenItems={hiddenViewedItems}
      visibleItems={treeVisibleItems}
      focusedItemId={fileMode === 'single' ? (activeEntry?.id ?? null) : null}
      commentCounts={commentCounts}
      onSelectItem={(itemId) => {
        if (fileMode === 'single') setFocusedId(itemId);
        else codeViewRef.current?.scrollTo({ type: 'item', id: itemId, align: 'start' });
        writeFileHash(itemId);
        if (isMobile) setPanel(null);
      }}
      onSetReviewed={applyReviewed}
    />
  ) : (
    <div className="empty-state">No files to show.</div>
  );
  const commitsPanel = <CommitList repos={pr.repos} target={reviewSet.targetBranch} />;
  const conversationPanel = (
    <ConversationPanel
      prId={pr.prId}
      comments={comments}
      repos={pr.repos}
      onOpenFile={openChangeFile}
      onAdded={addComment}
      onDeleted={(id) => setComments((current) => current.filter((item) => item.id !== id))}
      onJumpToComment={jumpToComment}
      stacked={reviewSet.mode === 'stack'}
    />
  );
  const openReviewUrl = mcpConnected
    ? harnessReviewLink(
        user?.harness ?? DEFAULT_HARNESS,
        `${window.location.origin}${basePath}/review-sets/${reviewSet.id}`,
      )
    : null;

  return (
    <WorkerPoolContextProvider
      poolOptions={{
        // Highlighting runs in workers; on the main thread it re-tokenizes
        // items as they enter the virtual window and scrolling large diffs
        // stutters.
        workerFactory: () => new Worker(new URL('@pierre/diffs/worker/worker.js', import.meta.url), { type: 'module' }),
        poolSize: 2,
      }}
      highlighterOptions={{ theme: { dark: 'pierre-dark', light: 'pierre-light' } }}
    >
    <div className="pr-page" style={{ '--comment-font-size': `${commentFontSize}px` } as CSSProperties}>
      <PrHeader
        detail={detail}
        onReload={onReload}
        onMerge={() => navigate(`/review-sets/${reviewSet.id}/merge`)}
        openReviewUrl={openReviewUrl}
        reviewedCount={reviewedCount}
        compact={isMobile}
        threadCount={threadCount}
        commitCount={commitCount}
        diffStyle={diffStyle}
        onToggleDiffStyle={toggleDiffStyle}
        fileMode={fileMode}
        onToggleFileMode={toggleFileMode}
        collapsed={headerCollapsed}
        onToggleCollapsed={toggleHeaderCollapsed}
        hiddenViewedCount={hideViewedPref ? viewedInTree.size : 0}
        revealViewed={revealViewed}
        onToggleRevealViewed={() => setRevealViewed((current) => !current)}
        reviewState={reviewable.length > 0 ? reviewState : undefined}
        onVoteAll={reviewable.length > 0 ? voteOnAll : undefined}
        voting={voting}
        pendingVote={pendingVote}
        reviewRows={reviewable.map((repo) => ({
          key: voteKey(repo),
          label:
            reviewSet.mode === 'stack' && repo.position > 0
              ? `${repoLabel(repo)} · layer ${repo.position + 1}`
              : repoLabel(repo),
          vote: voteOf(repo),
          reviewers: repo.pullRequest?.reviewers?.map((reviewer) => ({
            ...reviewer,
            avatarUrl: forgeAvatarUrl(repo.kind, repo.connectionId, reviewer.avatarUrl),
          })),
        }))}
        progress={progress ?? null}
        onOpenFiles={() => openPanel('files')}
        onOpenCommits={() => openPanel('commits')}
        onOpenConversation={() => openPanel('conversation')}
        onShowPullRequests={() => setPullsOpen(true)}
        checksFailing={checksFailing}
        checksReady={checksReady}
      />
      <StackNotes pr={pr} />
      <div className="pr-banners">
        {voteError ? <Flash variant="danger">{voteError}</Flash> : null}
        <PrStatusBanner pr={pr} />
      </div>
      <div className="pr-body">
        {isMobile ? null : (
          <>
            <aside className="pr-sidebar" style={{ width: sidebarWidth }}>
              <div className="pr-sidebar-tabs">
                <Button
                  size="small"
                  variant={tab === 'files' ? 'primary' : 'invisible'}
                  leadingVisual={FileDiffIcon}
                  onClick={() => setTab('files')}
                >
                  Files
                </Button>
                <Button
                  size="small"
                  variant={tab === 'commits' ? 'primary' : 'invisible'}
                  leadingVisual={GitCommitIcon}
                  onClick={() => setTab('commits')}
                >
                  Commits ({commitCount})
                </Button>
              </div>
              <div className="pr-sidebar-content">{tab === 'commits' ? commitsPanel : filesPanel}</div>
            </aside>
            <div
              className="sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the file panel"
              onPointerDown={beginSidebarResize}
            />
          </>
        )}
        <div className="pr-main">
          {pr.combined ? (
            <div className="stack-view-toggle">
              <span className="stack-view-label">Stack view</span>
              <Button size="small" variant={view === 'layers' ? 'primary' : 'invisible'} onClick={() => setView('layers')}>
                Layer by layer
              </Button>
              <Button size="small" variant={view === 'combined' ? 'primary' : 'invisible'} onClick={() => setView('combined')}>
                All together
              </Button>
              <span className="stack-view-hint">
                {view === 'combined' ? (
                  <>
                    The whole stack against <BranchName>{reviewSet.targetBranch}</BranchName>. Comments belong to
                    layers, so switch back to Layer by layer to write them.
                  </>
                ) : (
                  'Every layer against the branch below it. Merging happens bottom-up.'
                )}
              </span>
            </div>
          ) : null}
          <div className="pr-diffs" ref={diffsRef}>
            {hasFiles ? (
              fileMode === 'single' ? (
                <div className="single-file-view">
                  <div className="single-file-nav">{fileNavButton(previousEntry, 'previous')}</div>
                  {fullFileContentMode && fullFile?.key !== fullFileKey ? (
                    fullFileError ? (
                      <div className="empty-state stack" style={{ gap: 8, alignItems: 'center' }}>
                        <span>{fullFileError}</span>
                        <Button size="small" onClick={() => setFullFileId(null)}>
                          Show diff
                        </Button>
                      </div>
                    ) : (
                      <div className="empty-state">
                        <Spinner size="small" aria-label={fullFileLoading ? 'Loading the full file' : 'Loading'} />
                      </div>
                    )
                  ) : (
                    <CodeView
                      key={`single:${activeEntry?.id ?? ''}:${fullFileMode ? 'full' : 'diff'}`}
                      className={fullFileMode ? 'full-file-diff' : undefined}
                      ref={codeViewRef}
                      items={singleItems}
                      options={options}
                      containerRef={scrollRef}
                      onScroll={updateVisibleItems}
                      renderAnnotation={renderAnnotation}
                      renderHeaderMetadata={renderHeaderMetadata}
                      style={codeViewStyle}
                    />
                  )}
                  {minimapRanges.length > 0 && minimapLines > 0 ? (
                    <DiffMinimap
                      ranges={minimapRanges}
                      totalLines={minimapLines}
                      scrollRef={scrollRef}
                      resetKey={`${activeEntry?.id ?? ''}:${fullFileMode ? 'full' : 'diff'}`}
                      onNavigate={navigateToLine}
                    />
                  ) : null}
                  <div className="single-file-nav">{fileNavButton(nextEntry, 'next')}</div>
                </div>
              ) : (
                <CodeView
                  key="all"
                  ref={codeViewRef}
                  items={items}
                  options={options}
                  containerRef={scrollRef}
                  onScroll={updateVisibleItems}
                  renderAnnotation={renderAnnotation}
                  renderHeaderMetadata={renderHeaderMetadata}
                  style={codeViewStyle}
                />
              )
            ) : (
              <div className="empty-state">There are no reviewable file changes in this pull request.</div>
            )}
            {diffStyle === 'split' && hasSideBySide && !isMobile && splitBounds ? (
              <div
                className="split-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the split diff"
                aria-valuemin={20}
                aria-valuemax={80}
                aria-valuenow={Math.round(splitRatio * 100)}
                tabIndex={0}
                style={{
                  left: splitBounds.left + splitBounds.width * splitRatio,
                  top: splitBounds.top,
                  height: splitBounds.height,
                }}
                onPointerDown={beginSplitResize}
                onPointerEnter={() => setSplitActive(true)}
                onPointerLeave={() => {
                  if (!splitDragging.current) setSplitActive(false);
                }}
                onFocus={() => setSplitActive(true)}
                onBlur={() => {
                  if (!splitDragging.current) setSplitActive(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault();
                    nudgeSplit(-0.02);
                  } else if (event.key === 'ArrowRight') {
                    event.preventDefault();
                    nudgeSplit(0.02);
                  }
                }}
              />
            ) : null}
          </div>
        </div>
        {!isMobile ? (
          <>
            <div
              className="sidebar-resizer changes-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the changes panel"
              onPointerDown={beginChangesResize}
            />
            <aside className="pr-changes-sidebar" style={{ width: changesWidth }} aria-label="Changes and conversation">
              <div className="pr-changes-tabs">
                <Button
                  size="small"
                  variant={sideTab === 'changes' ? 'primary' : 'invisible'}
                  leadingVisual={FileDiffIcon}
                  onClick={() => setSideTab('changes')}
                >
                  Changes ({visibleChanges.length})
                </Button>
                <Button
                  size="small"
                  variant={sideTab === 'conversation' ? 'primary' : 'invisible'}
                  leadingVisual={CommentDiscussionIcon}
                  onClick={() => setSideTab('conversation')}
                >
                  Conversation ({threadCount})
                </Button>
              </div>
              {sideTab === 'conversation' ? (
                <div className="pr-changes-conversation">{conversationPanel}</div>
              ) : (
                <div className="pr-changes-content">
                  {visibleChanges.length === 0 ? (
                    <span className="pr-changes-empty">
                      {changes.length === 0
                        ? 'No change descriptions yet.'
                        : 'No described changes touch the files in view.'}
                    </span>
                  ) : (
                    visibleChanges.map((change) => (
                      <article className="change-card" key={change.id}>
                        <div className="change-card-head">
                          <Label className="change-category" variant={changeCategoryVariant(change.category)}>
                            {change.category}
                          </Label>
                          <span className="change-card-title">{change.title}</span>
                        </div>
                        {change.description ? <ChangeDescription text={change.description} /> : null}
                        {change.images.length > 0 ? (
                          <div className="change-card-images">
                            {change.images.map((image, index) => (
                              <button
                                type="button"
                                key={`${image.mimeType}:${index}`}
                                className="change-card-image"
                                aria-label={`Open image ${index + 1} of ${change.images.length}`}
                                title="Open the image"
                                onClick={() =>
                                  setImageViewer({ changeId: change.id, title: change.title, images: change.images, index })
                                }
                              >
                                <img
                                  src={`${basePath}/api/change-images/${change.id}/${index}`}
                                  alt={`${change.title} — image ${index + 1}`}
                                  loading="lazy"
                                />
                              </button>
                            ))}
                          </div>
                        ) : null}
                        {change.files.length > 0 ? (
                          <div className="change-card-files">
                            <button
                              type="button"
                              className="change-files-toggle"
                              aria-expanded={expandedChangeFiles.has(change.id)}
                              onClick={() => toggleChangeFiles(change.id)}
                            >
                              {expandedChangeFiles.has(change.id) ? (
                                <ChevronDownIcon size={12} />
                              ) : (
                                <ChevronRightIcon size={12} />
                              )}
                              {change.files.length} {change.files.length === 1 ? 'file' : 'files'} for this change
                            </button>
                            {expandedChangeFiles.has(change.id) ? (
                              <div className="change-card-file-list">
                                {change.files.map((file) => {
                                  const itemId = changeItemId(file);
                                  return (
                                    <FileLink
                                      key={`${file.connectionId}:${file.repo}:${file.position}:${file.path}`}
                                      path={file.path}
                                      title={`${file.repo}${reviewSet.mode === 'stack' && file.position > 0 ? ` · layer ${file.position + 1}` : ''} · ${file.path}`}
                                      inView={itemId !== null && treeVisibleItems.has(itemId)}
                                      onOpen={() => openChangeFile(file)}
                                    />
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    ))
                  )}
                </div>
              )}
            </aside>
          </>
        ) : null}
      </div>

      {isMobile && panel ? (
        <Dialog
          title={panel === 'files' ? 'Files' : panel === 'commits' ? 'Commits' : 'Conversation'}
          width="calc(100vw - 24px)"
          height="auto"
          onClose={() => setPanel(null)}
          footerButtons={[{ content: 'Close', onClick: () => setPanel(null), buttonType: 'default' }]}
        >
          <div className="mobile-panel">{panel === 'commits' ? commitsPanel : panel === 'conversation' ? conversationPanel : filesPanel}</div>
        </Dialog>
      ) : null}

      {imageViewer ? (
        <Dialog
          title={imageViewer.title}
          width="min(1100px, 94vw)"
          height="auto"
          onClose={() => setImageViewer(null)}
          footerButtons={[{ content: 'Close', onClick: () => setImageViewer(null), buttonType: 'default' }]}
        >
          <div className="image-viewer">
            <button
              type="button"
              className="image-viewer-nav"
              aria-label="Previous image"
              disabled={imageViewer.images.length < 2}
              onClick={() => moveImage(-1)}
            >
              <ChevronLeftIcon size={20} />
            </button>
            <div className="image-viewer-stage">
              <img
                src={`${basePath}/api/change-images/${imageViewer.changeId}/${imageViewer.index}`}
                alt={`${imageViewer.title} — image ${imageViewer.index + 1}`}
              />
              {imageViewer.images.length > 1 ? (
                <span className="image-viewer-count">
                  {imageViewer.index + 1} / {imageViewer.images.length}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="image-viewer-nav"
              aria-label="Next image"
              disabled={imageViewer.images.length < 2}
              onClick={() => moveImage(1)}
            >
              <ChevronRightIcon size={20} />
            </button>
          </div>
        </Dialog>
      ) : null}

      {pullsOpen ? (
        <Dialog
          title="Pull requests"
          width="min(1100px, 90vw)"
          onClose={() => setPullsOpen(false)}
          footerButtons={[{ content: 'Close', onClick: () => setPullsOpen(false), buttonType: 'default' }]}
        >
          <div className="stack" style={{ gap: 20 }}>
            <div className="stack" style={{ gap: 12 }}>
              {voteError ? <Flash variant="danger">{voteError}</Flash> : null}
              {pullRequests.length === 0 ? (
                <span style={{ color: 'var(--fgColor-muted)', fontSize: 12 }}>No pull requests yet.</span>
              ) : null}
              {pullRequests.map((repo) => {
                const repoChecks = checksByRepo.get(`${repo.connectionId}:${repo.repo}`);
                const key = `${repo.connectionId}:${repo.repo}`;
                const isCollapsed = collapsedChecks.has(key);
                return (
                  <div className="pr-checks-group" key={key}>
                    <div className="dialog-row">
                      {repoChecks && repoChecks.runs.length > 0 ? (
                        <IconButton
                          icon={isCollapsed ? ChevronRightIcon : ChevronDownIcon}
                          aria-label={isCollapsed ? 'Show checks' : 'Hide checks'}
                          variant="invisible"
                          size="small"
                          onClick={() =>
                            setCollapsedChecks((current) => {
                              const next = new Set(current);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            })
                          }
                        />
                      ) : null}
                      <div className="stack" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                        <span className="row" style={{ gap: 6 }}>
                          <ServiceIcon kind={repo.kind} detail={serviceDetail(repo.kind, repo)} />
                          <span className="mono" style={{ fontSize: 12 }}>
                            {repo.host}/{repo.repo}
                          </span>
                        </span>
                        <span className="row" style={{ gap: 6, color: 'var(--fgColor-muted)', fontSize: 12 }}>
                          {repo.branch ? <BranchName>{repo.branch}</BranchName> : null}
                          <span aria-hidden="true">→</span>
                          <BranchName>{repo.target || reviewSet.targetBranch}</BranchName>
                        </span>
                      </div>
                      {repo.pullRequest?.review !== undefined &&
                      repo.pullRequest.state !== 'closed' &&
                      repo.pullRequest.state !== 'merged' ? (
                        <ReviewVoteButtons
                          vote={voteOf(repo)}
                          pending={pendingRepo === voteKey(repo) ? pendingVote : null}
                          onVote={(vote) => castVote(repo, vote)}
                        />
                      ) : null}
                      <Button
                        as="a"
                        href={repo.pullRequest!.url}
                        target="_blank"
                        rel="noreferrer"
                        size="small"
                        leadingVisual={GitPullRequestIcon}
                      >
                        PR #{repo.pullRequest!.ref}
                      </Button>
                      {repo.pullRequest!.state === 'closed' ? <Label variant="secondary">Already closed</Label> : null}
                      {repo.pullRequest!.state === 'merged' ? <Label variant="success">Merged</Label> : null}
                    </div>
                    {repoChecks ? (
                      repoChecks.runs.length === 0 ? (
                        <span style={{ color: 'var(--fgColor-muted)', fontSize: 12, paddingLeft: 8 }}>
                          No checks reported for this branch.
                        </span>
                      ) : isCollapsed ? null : (
                        <div className="stack" style={{ gap: 6, paddingLeft: 8 }}>
                          {repoChecks.runs.map((run) => (
                            <div className="check-row" key={run.name}>
                              <span className={`check-dot checks-${run.state}`} />
                              <span style={{ flex: 1, minWidth: 0, fontSize: 12 }}>{run.name}</span>
                              {run.url ? (
                                <Button as="a" href={run.url} target="_blank" rel="noreferrer" size="small" variant="invisible">
                                  Details
                                </Button>
                              ) : null}
                              <Label variant={checkTone[run.state]}>{run.state}</Label>
                            </div>
                          ))}
                        </div>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
            {reposWithoutPulls.length > 0 ? (
              <div className="stack" style={{ gap: 6 }}>
                <strong style={{ fontSize: 12 }}>Repositories without a pull request</strong>
                {reposWithoutPulls.map((repo) => (
                  <div className="dialog-row" key={`${repo.connectionId}:${repo.repo}`}>
                    <span className="row" style={{ gap: 6, fontSize: 12 }}>
                      <span className="mono">
                        {repo.host}/{repo.repo}
                      </span>
                      {repo.branch ? <BranchName>{repo.branch}</BranchName> : null}
                    </span>
                    <span style={{ color: repo.prError ? 'var(--fgColor-danger)' : 'var(--fgColor-muted)', fontSize: 12 }}>
                      {repo.prError ?? repoStatusText(repo)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
    </WorkerPoolContextProvider>
  );
}
