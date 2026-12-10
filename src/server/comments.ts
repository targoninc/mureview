import type { Comment, CommentInput } from '../shared/types';
import { loadReadableReviewSetRow } from './access';
import { connectionOrMatching } from './auth/identities';
import { publicUser, requireUser } from './auth/session';
import { type ForgeConnectionRow, db } from './db';
import { clientFor } from './forges';
import { syncForgeComments } from './commentSync';
import { hostOf } from './forges/types';
import { HttpError, json, readJson } from './http';
import { publishForPr } from './live';
import { markCommentSynced, repoPullRequest } from './pullRequests';
import type { Ctx } from './router';

interface CommentRow {
  id: number;
  pr_id: number;
  connection_id: number | null;
  author_id: number | null;
  author_name: string;
  author_avatar: string;
  repo: string | null;
  position: number;
  path: string | null;
  start_line: number | null;
  line: number | null;
  side: string | null;
  body: string;
  synced_at: string | null;
  forge_comment_id: string | null;
  parent_id: number | null;
  resolved: number | null;
  source: string;
  created_at: string;
}

export interface PrRow {
  id: number;
  review_set_id: number;
  closed_at: string | null;
  owner_id: number;
}

const SELECT_COMMENT = `SELECT c.* FROM comments c`;

const connectionHosts = new Map<number, string>();

/**
 * Avatars hosted on the forge itself (Azure DevOps and some Forgejo setups)
 * need the connection credentials, so they are served through our own
 * /api/forge-avatar endpoint. Public avatars on other hosts are left alone.
 */
function proxiedAvatar(connectionId: number | null, avatarUrl: string): string {
  if (!connectionId || !avatarUrl) return avatarUrl;
  let host = connectionHosts.get(connectionId);
  if (host === undefined) {
    const row = db.query<{ base_url: string }, [number]>('SELECT base_url FROM forge_connections WHERE id = ?').get(connectionId);
    host = row ? hostOf(row.base_url) : '';
    connectionHosts.set(connectionId, host);
  }
  if (!host) return avatarUrl;
  try {
    if (new URL(avatarUrl).host !== host) return avatarUrl;
  } catch {
    return avatarUrl;
  }
  return `/api/forge-avatar?connectionId=${connectionId}&url=${encodeURIComponent(avatarUrl)}`;
}

function toComment(row: CommentRow): Comment {
  return {
    id: row.id,
    prId: row.pr_id,
    author: {
      name: row.author_name,
      avatarUrl: proxiedAvatar(row.connection_id, row.author_avatar),
    },
    authorId: row.author_id,
    connectionId: row.connection_id,
    repo: row.repo,
    position: row.position,
    path: row.path,
    startLine: row.start_line,
    line: row.line,
    side: row.side === 'additions' || row.side === 'deletions' ? row.side : null,
    body: row.body,
    synced: row.synced_at !== null,
    source: row.source === 'forge' ? 'forge' : 'mureview',
    forgeCommentId: row.forge_comment_id,
    parentId: row.parent_id,
    resolved: row.resolved === null ? null : row.resolved === 1,
    createdAt: row.created_at,
  };
}

export function listUnsyncedComments(prId: number): Comment[] {
  const rows = db
    .query<CommentRow, [number]>(`${SELECT_COMMENT} WHERE c.pr_id = ? AND c.path IS NOT NULL AND c.synced_at IS NULL ORDER BY c.id`)
    .all(prId);
  return rows.map(toComment);
}

export function listComments(prId: number): Comment[] {
  const rows = db
    .query<CommentRow, [number]>(`${SELECT_COMMENT} WHERE c.pr_id = ? ORDER BY c.created_at, c.id`)
    .all(prId);
  return rows.map(toComment);
}

/** Loads a pull request the user may read: their own or a shared review set's. */
export async function loadReadablePr(userId: number, id: number): Promise<PrRow> {
  const pr = db.query<PrRow, [number]>('SELECT id, review_set_id, closed_at FROM pull_requests WHERE id = ?').get(id);
  if (!pr) throw new HttpError(404, 'Pull request not found');
  const access = await loadReadableReviewSetRow(userId, pr.review_set_id);
  return { ...pr, owner_id: access.row.owner_id };
}

/**
 * Comments always carry the commenting user as their author, also on review
 * sets owned by someone else. Line comments must point at one of the review
 * set's repositories, which reference the owner's connections.
 */
function normalizeAnchor(reviewSetId: number, input: CommentInput) {
  // A general comment may still name the pull request it belongs to, so the
  // discussion can group comments by their repository.
  const connectionId = Number(input.connectionId);
  const position = Number.isInteger(input.position) && (input.position ?? 0) >= 0 ? (input.position as number) : 0;
  const hasContext =
    Number.isInteger(connectionId) && typeof input.repo === 'string' && Boolean(input.repo);
  if (hasContext) {
    const known = db
      .query<{ repo: string }, [number, number, string, number]>(
        'SELECT repo FROM review_set_repos WHERE review_set_id = ? AND connection_id = ? AND repo = ? AND position = ?',
      )
      .get(reviewSetId, connectionId, input.repo as string, position);
    if (!known) throw new HttpError(400, 'That repository does not belong to this review set.');
  }

  if (!input.path) {
    return hasContext
      ? { connectionId, repo: input.repo as string, position, path: null, line: null, startLine: null, side: null }
      : { connectionId: null, repo: null, position: 0, path: null, line: null, startLine: null, side: null };
  }
  if (!hasContext) throw new HttpError(400, 'A valid connection is required for line comments.');
  if (!Number.isInteger(input.line) || (input.line as number) < 1) throw new HttpError(400, 'A line number is required for line comments.');
  if (input.side !== 'additions' && input.side !== 'deletions') throw new HttpError(400, 'A valid diff side is required for line comments.');
  const startLine =
    Number.isInteger(input.startLine) && (input.startLine as number) >= 1 && (input.startLine as number) < (input.line as number)
      ? (input.startLine as number)
      : null;
  return { connectionId, repo: input.repo as string, position, path: input.path, line: input.line, startLine, side: input.side };
}

export async function listCommentsRoute(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const pr = await loadReadablePr(user.id, Number(ctx.params.id));
  // The review page polls with sync=1 so comments written on the forge show up
  // without a reload. The sync itself is throttled per pull request.
  if (ctx.url.searchParams.get('sync') === '1' && !pr.closed_at) {
    const targets = db
      .query<{ connection_id: number; repo: string; position: number; forge_pr_ref: string }, [number]>(
        'SELECT connection_id, repo, position, forge_pr_ref FROM pull_request_repos WHERE pr_id = ?',
      )
      .all(pr.id);
    const clients = new Map<number, ReturnType<typeof clientFor>>();
    for (const target of targets) {
      const connection = connectionOrMatching(user.id, target.connection_id);
      if (connection) clients.set(target.connection_id, clientFor(connection));
    }
    if (clients.size > 0) {
      await syncForgeComments(
        pr.id,
        clients,
        targets.map((target) => ({
          connectionId: target.connection_id,
          repo: target.repo,
          position: target.position,
          pullRequestRef: target.forge_pr_ref,
        })),
      );
    }
  }
  return json({ comments: listComments(pr.id) });
}

export async function createCommentRoute(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const pr = await loadReadablePr(user.id, Number(ctx.params.id));
  if (pr.closed_at) throw new HttpError(400, 'This pull request is closed. Comments are only kept while it is open.');

  const input = await readJson<CommentInput>(ctx.req);
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) throw new HttpError(400, 'Write something before commenting.');
  if (body.length > 10_000) throw new HttpError(400, 'Comments are limited to 10000 characters.');

  let parentId: number | null = null;
  if (input.parentId !== undefined && input.parentId !== null) {
    const candidate = Number(input.parentId);
    const parent = Number.isInteger(candidate)
      ? db.query<{ id: number }, [number, number]>('SELECT id FROM comments WHERE id = ? AND pr_id = ?').get(candidate, pr.id)
      : null;
    if (!parent) throw new HttpError(400, 'The comment you are replying to no longer exists.');
    parentId = parent.id;
  }

  const anchor = normalizeAnchor(pr.review_set_id, input);
  const inserted = db.run(
    'INSERT INTO comments (pr_id, author_id, author_name, author_avatar, connection_id, repo, position, path, start_line, line, side, body, parent_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [pr.id, user.id, publicUser(user).name, user.avatar_url, anchor.connectionId, anchor.repo, anchor.position, anchor.path, anchor.startLine, anchor.line, anchor.side, body, parentId, 'mureview'],
  );
  const commentId = Number(inserted.lastInsertRowid);
  const row = db.query<CommentRow, [number]>(`${SELECT_COMMENT} WHERE c.id = ?`).get(commentId)!;
  await syncCommentToPullRequest(user.id, pr.id, row);
  const synced = db.query<CommentRow, [number]>(`${SELECT_COMMENT} WHERE c.id = ?`).get(commentId)!;
  const created = toComment(synced);
  publishForPr(pr.id, { type: 'comment', action: 'created', comment: created });
  return json({ comment: created }, 201);
}

/**
 * Line comments are mirrored onto the repository's forge pull request right
 * away; general comments stay in mureview. Replies continue the forge thread
 * when the comment being answered already exists there. Comments on someone
 * else's review set are posted with the commenting user's own connection, so
 * the forge shows them as the real author.
 */
async function syncCommentToPullRequest(userId: number, prId: number, row: CommentRow): Promise<void> {
  if (!row.path || row.connection_id === null || !row.repo || row.line === null || !row.side) return;
  const pull = repoPullRequest(prId, row.connection_id, row.repo, row.position);
  if (!pull) return;
  const connection = connectionForComment(userId, row.connection_id);
  if (!connection) return;
  const parent = row.parent_id
    ? db.query<{ forge_comment_id: string | null }, [number]>('SELECT forge_comment_id FROM comments WHERE id = ?').get(row.parent_id)
    : null;
  try {
    const posted = await clientFor(connection).postReviewComment(row.repo, pull.forge_pr_ref, {
      body: row.body,
      path: row.path,
      line: row.line,
      startLine: row.start_line ?? undefined,
      side: row.side as 'additions' | 'deletions',
      commitId: pull.head_sha || undefined,
      replyTo: parent?.forge_comment_id ?? undefined,
    });
    markCommentSynced(row.id, posted.id);
    // The forge names the account the comment ended up under; show that
    // account instead of the mureview sign-in identity.
    if (posted.author && (posted.author.name || posted.author.avatarUrl)) {
      db.run(
        "UPDATE comments SET author_name = COALESCE(NULLIF(?, ''), author_name), author_avatar = COALESCE(NULLIF(?, ''), author_avatar) WHERE id = ?",
        [posted.author.name, posted.author.avatarUrl, row.id],
      );
    }
  } catch (error) {
    console.error(`Could not sync comment ${row.id} to the forge:`, error);
  }
}

/**
 * The connection to act on a review set repository with: the user's own
 * connection when the repository is theirs, otherwise their connection to the
 * same forge and organization as the review set's connection.
 */
function connectionForComment(userId: number, ownerConnectionId: number): ForgeConnectionRow | null {
  return connectionOrMatching(userId, ownerConnectionId);
}

/**
 * Only a comment's own author may delete it. The comment is removed on the
 * forge first: when that fails nothing changes locally, otherwise a later
 * sync would simply import the comment again (without its author).
 */
/**
 * Resolves or reactivates the forge thread a comment belongs to. The acting
 * user's own connection is used, so the forge decides whether they may.
 */
export async function resolveCommentRoute(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const input = await readJson<{ resolved?: unknown }>(ctx.req);
  if (typeof input.resolved !== 'boolean') throw new HttpError(400, '"resolved" must be a boolean');

  const comment = db
    .query<{ id: number; connection_id: number | null; repo: string | null; position: number; pr_id: number; forge_comment_id: string | null }, [number]>(
      'SELECT id, connection_id, repo, position, pr_id, forge_comment_id FROM comments WHERE id = ?',
    )
    .get(Number(ctx.params.id));
  if (!comment) throw new HttpError(404, 'Comment not found');
  await loadReadablePr(user.id, comment.pr_id);
  if (!comment.forge_comment_id || comment.connection_id === null || !comment.repo) {
    throw new HttpError(400, 'This comment has no forge thread to resolve.');
  }

  const pull = repoPullRequest(comment.pr_id, comment.connection_id, comment.repo, comment.position);
  const connection = connectionOrMatching(user.id, comment.connection_id);
  if (!pull || !connection) throw new HttpError(400, 'The forge pull request for this comment is gone.');

  const client = clientFor(connection);
  if (!client.setCommentResolved) throw new HttpError(400, 'This forge does not support resolving comments.');
  try {
    await client.setCommentResolved(comment.repo, pull.forge_pr_ref, comment.forge_comment_id, input.resolved);
  } catch (error) {
    console.error(`Could not resolve comment ${comment.id} on the forge:`, error);
    throw new HttpError(502, 'The forge refused to change the resolved state.');
  }

  const value = input.resolved ? 1 : 0;
  db.run('UPDATE comments SET resolved = ? WHERE id = ?', [value, comment.id]);
  if (connection.kind === 'ado') {
    // All comments of an Azure DevOps thread share its id prefix.
    const thread = comment.forge_comment_id.split(':')[0];
    db.run('UPDATE comments SET resolved = ? WHERE pr_id = ? AND connection_id = ? AND repo = ? AND forge_comment_id LIKE ?', [
      value,
      comment.pr_id,
      comment.connection_id,
      comment.repo,
      `${thread}:%`,
    ]);
  }
  publishForPr(comment.pr_id, { type: 'comment', action: 'resolved', commentId: comment.id, resolved: input.resolved });
  return json({ ok: true, resolved: input.resolved });
}

export async function deleteCommentRoute(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const comment = db
    .query<
      { id: number; author_id: number | null; connection_id: number | null; repo: string | null; position: number; pr_id: number; forge_comment_id: string | null },
      [number]
    >('SELECT id, author_id, connection_id, repo, position, pr_id, forge_comment_id FROM comments WHERE id = ?')
    .get(Number(ctx.params.id));
  if (!comment || comment.author_id === null || comment.author_id !== user.id) {
    throw new HttpError(404, 'Comment not found');
  }

  if (comment.forge_comment_id && comment.connection_id !== null && comment.repo) {
    const pull = repoPullRequest(comment.pr_id, comment.connection_id, comment.repo, comment.position);
    const connection = pull ? connectionForComment(user.id, comment.connection_id) : null;
    if (pull && connection) {
      try {
        await clientFor(connection).deleteComment(comment.repo, pull.forge_pr_ref, comment.forge_comment_id);
      } catch (error) {
        console.error(`Could not delete comment ${comment.id} on the forge:`, error);
        throw new HttpError(502, 'The comment could not be deleted on the forge, so it was kept here. Try again later.');
      }
    }
  }

  db.run('DELETE FROM comments WHERE id = ?', [comment.id]);
  publishForPr(comment.pr_id, { type: 'comment', action: 'deleted', commentId: comment.id });
  return json({ ok: true });
}
