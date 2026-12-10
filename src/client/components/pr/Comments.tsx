import { useEffect, useState, type ReactNode } from 'react';
import { Button, Flash, IconButton, Label, Textarea, useConfirm } from '@primer/react';
import { UserAvatar } from '../UserAvatar';
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  FileDiffIcon,
  IssueReopenedIcon,
  LinkExternalIcon,
  SyncIcon,
  TrashIcon,
} from '@primer/octicons-react';
import type { Comment, RepoStatus } from '../../../shared/types';
import { del, post } from '../../lib/api';
import { useAppContext } from '../../lib/appContext';
import { forgeCommentLink, timeAgo } from '../../lib/format';
import { keybindFor, matchesKeybind } from '../../../shared/keybinds';
import { serviceNames } from '../ServiceIcon';
import { CommentBody } from './CommentBody';
import type { Side } from './annotations';

export interface CommentAnchor {
  connectionId: number | null;
  repo: string | null;
  position?: number;
  path: string | null;
  line: number | null;
  startLine?: number | null;
  side: Side | null;
}

const generalAnchor: CommentAnchor = { connectionId: null, repo: null, path: null, line: null, side: null };

export function CommentThread({
  prId,
  comments,
  repos,
  context,
  code,
  collapseResolved = false,
  expandSignal,
  onAdded,
  onDeleted,
  onJumpToDiff,
}: {
  prId: number | null;
  comments: Comment[];
  repos?: RepoStatus[];
  /** The pull request the thread belongs to, for replies to general comments. */
  context?: { connectionId: number; repo: string; position: number };
  /** Line context shown inside the thread, under the first comment header. */
  code?: ReactNode;
  /** Start a resolved conversation folded, so old threads take less room. */
  collapseResolved?: boolean;
  /** Changes whenever the conversation asks every thread to open. */
  expandSignal?: number;
  onAdded?: (comment: Comment) => void;
  onDeleted: (id: number) => void;
  /** Scroll the diff view to this comment; line comments only. */
  onJumpToDiff?: (comment: Comment) => void;
}) {
  const confirm = useConfirm();
  const { user } = useAppContext();
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [discussionCollapsed, setDiscussionCollapsed] = useState(
    () => collapseResolved && comments.some((comment) => comment.resolved),
  );
  useEffect(() => {
    if (expandSignal) setDiscussionCollapsed(false);
  }, [expandSignal]);

  const toggleCollapsed = (id: number) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const remove = async (id: number) => {
    const approved = await confirm({
      title: 'Delete this comment?',
      content: 'The comment will be permanently removed from this review and on the forge.',
      confirmButtonContent: 'Delete',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    setError(null);
    try {
      await del(`/comments/${id}`);
      onDeleted(id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const anchored = comments.find((comment) => comment.path);
  const anchor: CommentAnchor = anchored
    ? {
        connectionId: anchored.connectionId,
        repo: anchored.repo,
        position: anchored.position,
        path: anchored.path,
        line: anchored.line,
        startLine: anchored.startLine,
        side: anchored.side,
      }
    : context
      ? { connectionId: context.connectionId, repo: context.repo, position: context.position, path: null, line: null, side: null }
      : generalAnchor;
  // Replies answer the whole thread: continue the forge thread of the first
  // comment that exists there, otherwise the first comment.
  const parent = comments.find((comment) => comment.forgeCommentId) ?? comments[0];
  const [resolvedOverride, setResolvedOverride] = useState<boolean | null>(null);

  const parentRepo =
    repos && parent?.connectionId !== null && parent?.repo
      ? repos.find((entry) => entry.connectionId === parent.connectionId && entry.repo === parent.repo)
      : undefined;
  const canResolve = Boolean(
    parent?.forgeCommentId && parentRepo && (parentRepo.kind === 'ado' || (parentRepo.kind === 'github' && parent.path)),
  );
  const resolved = resolvedOverride ?? parent?.resolved ?? false;

  const toggleResolved = async () => {
    if (!parent) return;
    try {
      await post(`/comments/${parent.id}/resolve`, { resolved: !resolved });
      setResolvedOverride(!resolved);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="comment-thread">
      {comments.length > 1 || resolved ? (
        <button
          type="button"
          className="comment-thread-toggle"
          aria-expanded={!discussionCollapsed}
          aria-label={discussionCollapsed ? 'Expand discussion' : 'Collapse discussion'}
          onClick={() => setDiscussionCollapsed((current) => !current)}
        >
          {discussionCollapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
          {discussionCollapsed && resolved ? <Label variant="success">resolved</Label> : null}
          {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
        </button>
      ) : null}
      {discussionCollapsed ? null : (
        <>
          {error ? <Flash variant="danger">{error}</Flash> : null}
          {comments.map((comment, index) => {
        const link = repos ? forgeCommentLink(repos, comment) : null;
        const canDelete = comment.authorId !== null && comment.authorId === user?.id;
        const isCollapsed = collapsed.has(comment.id);
        return (
          <div className="comment" key={comment.id}>
            <div className="comment-header">
              <IconButton
                icon={isCollapsed ? ChevronRightIcon : ChevronDownIcon}
                aria-label={isCollapsed ? 'Expand comment' : 'Collapse comment'}
                variant="invisible"
                size="small"
                onClick={() => toggleCollapsed(comment.id)}
              />
              <UserAvatar src={comment.author.avatarUrl} name={comment.author.name} size={30} />
              <div className="comment-author">
                <strong>{comment.author.name}</strong>
                <span className="comment-meta">
                  {timeAgo(comment.createdAt)}
                  {comment.source === 'forge' ? (
                    <span
                      className="comment-sync"
                      role="img"
                      aria-label="Written on the forge pull request and imported here"
                      title="Written on the forge pull request and imported here"
                    >
                      <CloudIcon size={12} />
                    </span>
                  ) : comment.synced && comment.path ? (
                    <span
                      className="comment-sync"
                      role="img"
                      aria-label="Mirrored to the forge pull request for this repository"
                      title="Mirrored to the forge pull request for this repository"
                    >
                      <SyncIcon size={12} />
                    </span>
                  ) : null}
                </span>
              </div>
              <span style={{ flex: 1 }} />
              {onJumpToDiff && comment.path ? (
                <IconButton
                  icon={FileDiffIcon}
                  aria-label="Show comment in the diff"
                  variant="invisible"
                  size="small"
                  onClick={() => onJumpToDiff(comment)}
                />
              ) : null}
              {link ? (
                <a
                  className="comment-forge-link"
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open comment on ${serviceNames[link.kind]}`}
                  title={`Open comment on ${serviceNames[link.kind]}`}
                >
                  <LinkExternalIcon size={14} />
                </a>
              ) : null}
              {canResolve && comment.id === parent?.id ? (
                <>
                  {resolved ? <Label variant="success">resolved</Label> : null}
                  <IconButton
                    icon={resolved ? IssueReopenedIcon : CheckCircleIcon}
                    aria-label={resolved ? 'Reactivate conversation' : 'Resolve conversation'}
                    variant="invisible"
                    size="small"
                    onClick={toggleResolved}
                  />
                </>
              ) : null}
              {canDelete ? (
                <IconButton
                  icon={TrashIcon}
                  aria-label="Delete comment"
                  variant="invisible"
                  size="small"
                  onClick={() => remove(comment.id)}
                />
              ) : null}
            </div>
            {isCollapsed ? null : (
              <>
                {index === 0 && code ? code : null}
                <div className="comment-body">
                  <CommentBody body={comment.body} repos={repos} repo={comment} />
                </div>
              </>
            )}
          </div>
        );
          })}
          {prId !== null && onAdded ? (
            <div className="comment-reply-composer">
              <CommentComposer prId={prId} anchor={anchor} parentId={parent?.id} placeholder="Reply" onDone={onAdded} />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export function CommentComposer({
  prId,
  anchor,
  parentId,
  placeholder,
  autoFocus,
  onCancel,
  onDone,
}: {
  prId: number;
  anchor: CommentAnchor;
  parentId?: number;
  placeholder?: string;
  autoFocus?: boolean;
  onCancel?: () => void;
  onDone: (comment: Comment) => void;
}) {
  const { user } = useAppContext();
  const submitCombo = keybindFor(user?.keybinds, 'submit-comment');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(Boolean(autoFocus));

  const submit = async () => {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await post<{ comment: Comment }>(`/prs/${prId}/comments`, { ...anchor, parentId: parentId ?? null, body });
      setBody('');
      setExpanded(false);
      onDone(result.comment);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="composer">
      <Textarea
        block
        rows={expanded ? 3 : 1}
        value={body}
        placeholder={placeholder ?? 'Leave a comment'}
        autoFocus={autoFocus}
        onChange={(event) => {
          setBody(event.target.value);
          if (!expanded) setExpanded(true);
        }}
        onFocus={() => setExpanded(true)}
        onBlur={() => {
          if (!body.trim()) setExpanded(false);
        }}
        onKeyDown={(event) => {
          if (matchesKeybind(event, submitCombo)) submit();
        }}
      />
      {error ? <Flash variant="danger">{error}</Flash> : null}
      {expanded ? (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
          <Button variant="primary" disabled={busy || !body.trim()} onClick={submit}>
            {busy ? 'Commenting…' : parentId ? 'Reply' : 'Comment'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
