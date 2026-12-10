import { useMemo, useState } from 'react';
import { IconButton } from '@primer/react';
import { ChevronDownIcon, ChevronRightIcon, CommentDiscussionIcon, FoldIcon, UnfoldIcon } from '@primer/octicons-react';
import type { Comment, RepoStatus, ReviewSetChangeFile } from '../../../shared/types';
import { repoLabel } from '../../../shared/types';
import { groupThreads } from './annotations';
import { CommentComposer, CommentThread } from './Comments';
import { FileLink } from './FileLink';
import { SearchableSelect } from '../SearchableSelect';
import { parseItemId, repoItemKey } from '../../lib/format';
import { type SnippetLine, codeSnippet } from '../../lib/snippet';

interface ConversationPanelProps {
  prId: number | null;
  comments: Comment[];
  repos?: RepoStatus[];
  onOpenFile: (file: ReviewSetChangeFile) => void;
  onAdded: (comment: Comment) => void;
  onDeleted: (id: number) => void;
  onJumpToComment?: (comment: Comment) => void;
  /** Name the entries as stack layers; pull request entries are no layers. */
  stacked?: boolean;
}

interface ConversationGroup {
  key: string;
  label: string | null;
  context?: { connectionId: number; repo: string; position: number };
  comments: Comment[];
}

/** The commented lines shown inside the thread, under its comment header. */
function CodeContext({ lines }: { lines: SnippetLine[] }) {
  return (
    <div className="code-snippet comment-code mono">
      {lines.map((line) => (
        <div
          key={`${line.number}:${line.kind}`}
          className={`code-snippet-line${line.target ? ' code-snippet-target' : ''}${line.kind === 'addition' ? ' code-snippet-addition' : ''}${line.kind === 'deletion' ? ' code-snippet-deletion' : ''}`}
        >
          <span className="code-snippet-number">{line.number}</span>
          <span className="code-snippet-text">{line.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * General comments belong to the pull request they were written on, so the
 * conversation shows one thread per repository (and stack layer) instead of
 * mixing comments from different pull requests together. Line comments carry
 * their code snippet inside the thread, the way Azure DevOps shows them.
 */
export function ConversationPanel({
  prId,
  comments,
  repos,
  onOpenFile,
  onAdded,
  onDeleted,
  onJumpToComment,
  stacked = false,
}: ConversationPanelProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [composerScope, setComposerScope] = useState(() => {
    const only = repos?.length === 1 ? repos[0] : undefined;
    return only ? `${only.connectionId}:${only.repo}:${only.position}` : 'review-set';
  });
  const [expandSignals, setExpandSignals] = useState<Map<string, number>>(new Map());
  // Explicit file choices; files whose threads are all resolved start folded.
  const [fileToggles, setFileToggles] = useState<Map<string, boolean>>(new Map());
  const toggleGroup = (key: string) =>
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggleFile = (key: string, foldedByDefault: boolean) =>
    setFileToggles((current) => {
      const next = new Map(current);
      next.set(key, !(current.get(key) ?? foldedByDefault));
      return next;
    });

  const expandRepo = (key: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    setFileToggles((current) => {
      const next = new Map(current);
      for (const fileKey of fileKeysFor(key)) next.set(fileKey, false);
      return next;
    });
    setExpandSignals((current) => {
      const next = new Map(current);
      next.set(key, (next.get(key) ?? 0) + 1);
      return next;
    });
  };

  const collapseRepo = (key: string) => {
    setCollapsedGroups((current) => new Set(current).add(key));
    setFileToggles((current) => {
      const next = new Map(current);
      for (const fileKey of fileKeysFor(key)) next.set(fileKey, true);
      return next;
    });
  };

  const groupLabel = (key: string, label: string) => {
    const collapsed = collapsedGroups.has(key);
    return (
      <button
        type="button"
        className="conversation-group-label"
        aria-expanded={!collapsed}
        onClick={() => toggleGroup(key)}
      >
        {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
        <span>{label}</span>
      </button>
    );
  };

  const groups = useMemo(() => {
    const general = comments.filter((comment) => !comment.path);
    const byKey = new Map<string, ConversationGroup>();

    for (const comment of general) {
      const key = comment.connectionId === null || !comment.repo ? 'review-set' : repoItemKey({ connectionId: comment.connectionId, repo: comment.repo, position: comment.position });
      const group = byKey.get(key) ?? {
        key,
        label: null,
        context:
          comment.connectionId === null || !comment.repo
            ? undefined
            : { connectionId: comment.connectionId, repo: comment.repo, position: comment.position },
        comments: [],
      };
      group.comments.push(comment);
      byKey.set(key, group);
    }

    // Name each group after its repository, and its layer when the review set
    // is stacked.
    const ordered = [...byKey.values()].sort((a, b) => (a.key === 'review-set' ? 1 : b.key === 'review-set' ? -1 : a.key.localeCompare(b.key)));
    for (const group of ordered) {
      if (!group.context) continue;
      const status = repos?.find(
        (repo) => repo.connectionId === group.context!.connectionId && repo.repo === group.context!.repo && repo.position === group.context!.position,
      );
      const where = status ? repoLabel(status) : group.context.repo;
      group.label = stacked ? `${where} · layer ${group.context.position + 1}` : where;
    }
    return ordered;
  }, [comments, repos, stacked]);

  // Line comments, grouped by pull request and then by file.
  const lineGroups = useMemo(() => {
    const threads = groupThreads(comments);
    const byKey = new Map<string, Map<string, Array<{ threadKey: string; line: number; startLine: number | null; side: 'additions' | 'deletions'; comments: Comment[] }>>>();
    for (const list of threads.values()) {
      for (const thread of list) {
        const key = repoItemKey(thread);
        const files = byKey.get(key) ?? new Map();
        const entries = files.get(thread.path) ?? [];
        entries.push({ threadKey: thread.threadKey, line: thread.line, startLine: thread.startLine, side: thread.side, comments: thread.comments });
        files.set(thread.path, entries);
        byKey.set(key, files);
      }
    }
    return byKey;
  }, [comments]);
  const composerOptions = useMemo(() => {
    const stacked = (repos ?? []).some((repo) => repo.position > 0);
    return [
      { value: 'review-set', label: 'Review set' },
      ...(repos ?? []).map((repo) => ({
        value: `${repo.connectionId}:${repo.repo}:${repo.position}`,
        label: stacked ? `${repoLabel(repo)} · layer ${repo.position + 1}` : repoLabel(repo),
      })),
    ];
  }, [repos]);

  const fileKeysFor = (key: string): string[] => {
    const files = lineGroups.get(key);
    if (!files) return [];
    const { connectionId, repo, position } = parseItemId(`${key}:`);
    return [...files.keys()].map((path) => `${connectionId}:${repo}:${position}:${path}`);
  };

  const snippetFor = (
    repo: RepoStatus | undefined,
    path: string,
    line: number,
    side: 'additions' | 'deletions',
    startLine: number | null,
  ) => {
    const file = repo?.files?.find((entry) => entry.path === path);
    if (!file?.patch) return null;
    return codeSnippet(file.patch, line, side, 1, startLine);
  };

  const groupHeader = (key: string, label: string) => (
    <div className="conversation-group-head">
      {groupLabel(key, label)}
      <IconButton
        icon={UnfoldIcon}
        aria-label={`Expand all comments in ${label}`}
        variant="invisible"
        size="small"
        onClick={() => expandRepo(key)}
      />
      <IconButton
        icon={FoldIcon}
        aria-label={`Collapse all comments in ${label}`}
        variant="invisible"
        size="small"
        onClick={() => collapseRepo(key)}
      />
    </div>
  );

  const fileThreads = (key: string, repo: RepoStatus | undefined) => {
    const files = lineGroups.get(key);
    if (!files) return null;
    const { connectionId, repo: repoName, position } = parseItemId(`${key}:`);
    return [...files.entries()].map(([path, entries]) => {
      const fileKey = `${connectionId}:${repoName}:${position}:${path}`;
      // A thread is resolved through the comment that carries the forge
      // thread, the same one the thread component asks.
      const resolvedThread = (thread: (typeof entries)[number]) => {
        const parent = thread.comments.find((comment) => comment.forgeCommentId) ?? thread.comments[0];
        return Boolean(parent?.resolved);
      };
      const foldedByDefault = entries.every(resolvedThread);
      const collapsed = fileToggles.get(fileKey) ?? foldedByDefault;
      const commentCount = entries.reduce((count, entry) => count + entry.comments.length, 0);
      return (
        <div className="conversation-file" key={path}>
          <div className="conversation-file-head">
            <button
              type="button"
              className="conversation-file-toggle"
              aria-expanded={!collapsed}
              aria-label={`${collapsed ? 'Expand' : 'Collapse'} the comments on ${path}`}
              onClick={() => toggleFile(fileKey, foldedByDefault)}
            >
              {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
            </button>
            <span
              className="conversation-file-comments"
              title={`${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`}
              aria-label={`${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`}
            >
              <CommentDiscussionIcon size={12} />
              {commentCount}
            </span>
            <FileLink
              path={path}
              title={`${repoName}${stacked && position > 0 ? ` · layer ${position + 1}` : ''} · ${path}`}
              onOpen={() => onOpenFile({ connectionId, repo: repoName, position, path })}
            />
          </div>
          {collapsed
            ? null
            : entries.map((entry) => {
                const snippet = snippetFor(repo, path, entry.line, entry.side, entry.startLine);
                return (
                  <CommentThread
                    key={entry.threadKey}
                    prId={prId}
                    comments={entry.comments}
                    repos={repos}
                    code={snippet ? <CodeContext lines={snippet.lines} /> : undefined}
                    collapseResolved
                    expandSignal={expandSignals.get(key)}
                    onAdded={onAdded}
                    onDeleted={onDeleted}
                    onJumpToDiff={onJumpToComment}
                  />
                );
              })}
        </div>
      );
    });
  };

  if (!prId) return null;
  const scopeRepo =
    composerScope === 'review-set'
      ? undefined
      : (repos ?? []).find((repo) => `${repo.connectionId}:${repo.repo}:${repo.position}` === composerScope);
  const lineKeys = [...lineGroups.keys()].filter((key) => !groups.some((group) => group.key === key));
  return (
    <div className="conversation">
      {groups.map((group) => (
        <div className="conversation-group" key={group.key}>
          {groupHeader(group.key, group.label ?? 'Review set')}
          {collapsedGroups.has(group.key) ? null : (
            <>
              <CommentThread
                prId={prId}
                comments={group.comments}
                repos={repos}
                context={group.context}
                collapseResolved
                expandSignal={expandSignals.get(group.key)}
                onAdded={onAdded}
                onDeleted={onDeleted}
              />
              {fileThreads(group.key, repos?.find((repo) => group.context && repo.connectionId === group.context.connectionId && repo.repo === group.context.repo && repo.position === group.context.position))}
            </>
          )}
        </div>
      ))}
      {lineKeys.map((key) => {
        const { connectionId, repo, position } = parseItemId(`${key}:`);
        const status = repos?.find(
          (entry) => entry.connectionId === connectionId && entry.repo === repo && entry.position === position,
        );
        const where = status ? repoLabel(status) : repo;
        return (
          <div className="conversation-group" key={key}>
            {groupHeader(key, stacked ? `${where} · layer ${Number(position) + 1}` : where)}
            {collapsedGroups.has(key) ? null : fileThreads(key, status)}
          </div>
        );
      })}
      <div className="conversation-composer">
        <div className="conversation-composer-scope">
          <span>Comment on</span>
          <SearchableSelect
            ariaLabel="Comment on"
            value={composerScope}
            options={composerOptions}
            onChange={setComposerScope}
            size="small"
          />
        </div>
        <CommentComposer
          prId={prId}
          anchor={
            scopeRepo
              ? {
                  connectionId: scopeRepo.connectionId,
                  repo: scopeRepo.repo,
                  position: scopeRepo.position,
                  path: null,
                  line: null,
                  side: null,
                }
              : { connectionId: null, repo: null, path: null, line: null, side: null }
          }
          placeholder={scopeRepo ? `Start a conversation on ${repoLabel(scopeRepo)}` : 'Start a conversation on this review set'}
          onDone={onAdded}
        />
      </div>
    </div>
  );
}
