import { useMemo, useState } from 'react';
import { IconButton } from '@primer/react';
import { ChevronDownIcon, ChevronRightIcon, CommentDiscussionIcon, FoldIcon, UnfoldIcon } from '@primer/octicons-react';
import type { Comment, RepoStatus, ReviewSetChangeFile } from '../../../shared/types';
import { repoLabel } from '../../../shared/types';
import { groupThreads } from './annotations';
import { CommentComposer, CommentThread } from './Comments';
import { FileLink } from './FileLink';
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
  const [expandSignal, setExpandSignal] = useState(0);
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
                    expandSignal={expandSignal}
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
  const reviewSetGroup = groups.find((group) => group.key === 'review-set');
  const lineKeys = [...lineGroups.keys()].filter((key) => !groups.some((group) => group.key === key));
  const fileKeys: string[] = [];
  for (const [key, files] of lineGroups) {
    const { connectionId, repo, position } = parseItemId(`${key}:`);
    for (const path of files.keys()) fileKeys.push(`${connectionId}:${repo}:${position}:${path}`);
  }
  const hasThreads = groups.length > 0 || lineGroups.size > 0;

  return (
    <div className="conversation">
      {hasThreads ? (
        <div className="conversation-tools">
          <IconButton
            icon={UnfoldIcon}
            aria-label="Expand all comments"
            variant="invisible"
            size="small"
            onClick={() => {
              setCollapsedGroups(new Set());
              setFileToggles(new Map(fileKeys.map((key) => [key, false])));
              setExpandSignal((current) => current + 1);
            }}
          />
          <IconButton
            icon={FoldIcon}
            aria-label="Collapse all comments"
            variant="invisible"
            size="small"
            onClick={() => {
              setCollapsedGroups(new Set(groups.map((group) => group.key)));
              setFileToggles(new Map(fileKeys.map((key) => [key, true])));
            }}
          />
        </div>
      ) : null}
      {groups.map((group) => (
        <div className="conversation-group" key={group.key}>
          {groupLabel(group.key, group.label ?? 'Review set')}
          {collapsedGroups.has(group.key) ? null : (
            <>
              <CommentThread
                prId={prId}
                comments={group.comments}
                repos={repos}
                context={group.context}
                collapseResolved
                expandSignal={expandSignal}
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
            {groupLabel(key, stacked ? `${where} · layer ${Number(position) + 1}` : where)}
            {collapsedGroups.has(key) ? null : fileThreads(key, status)}
          </div>
        );
      })}
      {!reviewSetGroup ? (
        <CommentComposer
          prId={prId}
          anchor={{ connectionId: null, repo: null, path: null, line: null, side: null }}
          placeholder="Start a conversation on this pull request"
          onDone={onAdded}
        />
      ) : null}
    </div>
  );
}
