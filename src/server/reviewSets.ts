import type { ForgeKind, ReviewSet, ReviewSetDetail, ReviewSetInput, ReviewSetRepo } from '../shared/types';
import {
  loadReadableReviewSetRow,
  ownerInfo,
  reposAccessible,
  reviewSetRow,
  type OwnerInfo,
  type ReviewSetRow,
} from './access';
import { mapLimit } from './cache';
import { type ForgeConnectionRow, type UserRow, db } from './db';
import { clientFor, hostOf, organizationOf } from './forges';
import { HttpError, json, readJson, requireString } from './http';
import { buildPrStatus, clientsFor, clientsForActor } from './pr';
import { canManageRepoList, canManageReviewSet } from './permissions';
import { listComments } from './comments';
import { syncForgeComments } from './commentSync';
import { publish } from './live';
import { ensureWebhooksForReviewSet } from './webhooks';
import { listReviewed } from './reviewed';
import { readRun } from './progress';
import { syncAutoReviewSets, autoSyncRunning } from './autoReviewSets';
import { listChanges } from './changes';
import { forgeErrorMessage } from './validate';
import { normalizeRepo } from './repos';
import { parsePullRequestLinks } from './pullRequestLinks';
import { connectionsFor, connectionOrMatching } from './auth/identities';
import type { Ctx } from './router';

interface RepoRow {
  connection_id: number;
  repo: string;
  branch: string | null;
  target_branch: string | null;
  position: number;
  pull_request_ref: string | null;
  kind: ForgeKind;
  base_url: string;
}

function reposFor(reviewSetId: number): ReviewSetRepo[] {
  return db
    .query<RepoRow, [number]>(
      `SELECT rsr.connection_id, rsr.repo, rsr.branch, rsr.target_branch, rsr.position, rsr.pull_request_ref, fc.kind, fc.base_url
       FROM review_set_repos rsr
       JOIN forge_connections fc ON fc.id = rsr.connection_id
       WHERE rsr.review_set_id = ?
       ORDER BY fc.kind, fc.base_url, rsr.repo, rsr.position`,
    )
    .all(reviewSetId)
    .map((row) => ({
      connectionId: row.connection_id,
      repo: row.repo,
      kind: row.kind,
      host: hostOf(row.base_url),
      org: organizationOf(row.base_url),
      branch: row.branch,
      target: row.target_branch,
      position: row.position,
      pullRequest: row.pull_request_ref,
    }));
}

function toReviewSet(row: ReviewSetRow): ReviewSet {
  return {
    id: row.id,
    name: row.name,
    repos: reposFor(row.id),
    mode:
      row.mode === 'per-repo' || row.mode === 'stack' || row.mode === 'pull-requests'
        ? row.mode
        : 'pattern',
    branchRegex: row.branch_regex,
    targetBranch: row.target_branch,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

export interface ReadableReviewSet {
  reviewSet: ReviewSet;
  ownerId: number;
  owned: boolean;
  owner: OwnerInfo | null;
}

export async function loadReadableReviewSet(user: UserRow, id: number): Promise<ReadableReviewSet> {
  const access = await loadReadableReviewSetRow(user.id, id);
  return { reviewSet: toReviewSet(access.row), ownerId: access.row.owner_id, owned: access.owned, owner: access.owner };
}

export function requireId(ctx: Ctx): number {
  const id = Number(ctx.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Review set not found');
  return id;
}

/** Maps a submitted connection id to the connection to store, or null when it is unknown. */
type ConnectionResolver = (connectionId: number) => number | null;

function parseInput(user: UserRow, body: unknown, resolveConnection?: ConnectionResolver): ReviewSetInput {
  const record = (body ?? {}) as Record<string, unknown>;
  const name = requireString(record.name, 'name', 200);
  const mode: ReviewSetInput['mode'] =
    record.mode === 'per-repo' || record.mode === 'stack' || record.mode === 'pull-requests'
      ? record.mode
      : 'pattern';

  const raw = Array.isArray(record.repos) ? record.repos : [];
  const own = new Set(connectionsFor(user.id).map((connection) => connection.id));
  const resolve = resolveConnection ?? ((connectionId: number) => (own.has(connectionId) ? connectionId : null));
  const repos: ReviewSetInput['repos'] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    const item = (entry ?? {}) as {
      connectionId?: unknown;
      repo?: unknown;
      branch?: unknown;
      target?: unknown;
      position?: unknown;
      pullRequest?: unknown;
    };
    const submitted = Number(item.connectionId);
    const connectionId = Number.isInteger(submitted) ? resolve(submitted) : null;
    if (connectionId === null) {
      throw new HttpError(400, 'Every repository must reference one of your forge connections.');
    }
    const repo = typeof item.repo === 'string' ? normalizeRepo(item.repo) : null;
    if (!repo) throw new HttpError(400, `"${String(item.repo)}" is not a valid repository name. Use "owner/name".`);

    const branch = typeof item.branch === 'string' && item.branch.trim() ? item.branch.trim().slice(0, 255) : null;
    const target = typeof item.target === 'string' && item.target.trim() ? item.target.trim().slice(0, 255) : null;
    const pullRequest =
      typeof item.pullRequest === 'string' && item.pullRequest.trim() ? item.pullRequest.trim().slice(0, 255) : null;
    const position = Number.isInteger(Number(item.position)) && Number(item.position) >= 0 ? Number(item.position) : 0;

    if (mode === 'pull-requests') {
      if (!pullRequest) throw new HttpError(400, `Every pull request needs a link.`);
      const key = `${connectionId}:${repo}:${position}:${pullRequest}`;
      if (seen.has(key)) continue;
      seen.add(key);
    } else if (mode === 'stack') {
      if (!branch) throw new HttpError(400, `Every layer of a stack needs a branch (${repo}).`);
      const key = `${connectionId}:${repo}:${position}`;
      if (seen.has(key)) continue;
      seen.add(key);
    } else {
      const key = `${connectionId}:${repo}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (mode === 'per-repo' && (!branch || !target)) {
        throw new HttpError(400, `Pick a source and target branch for ${repo}.`);
      }
    }
    repos.push({
      connectionId,
      repo,
      branch,
      target: mode === 'stack' ? null : target,
      position: mode === 'stack' || mode === 'pull-requests' ? position : 0,
      pullRequest: mode === 'pull-requests' ? pullRequest : null,
    });
  }

  if (!repos.length) throw new HttpError(400, 'Add at least one repository.');
  if (repos.length > 50) throw new HttpError(400, 'A review set can include at most 50 repositories.');

  if (mode === 'stack') {
    // Every repository's layers must be numbered 0..n-1 without gaps, and no
    // branch may appear twice in one stack.
    const byRepo = new Map<string, { positions: number[]; branches: string[] }>();
    for (const repo of repos) {
      const key = `${repo.connectionId}:${repo.repo}`;
      const group = byRepo.get(key) ?? { positions: [], branches: [] };
      group.positions.push(repo.position ?? 0);
      group.branches.push(repo.branch!);
      byRepo.set(key, group);
    }
    for (const [key, group] of byRepo) {
      const sorted = [...group.positions].sort((a, b) => a - b);
      if (sorted.some((position, index) => position !== index)) {
        throw new HttpError(400, `The layers of ${key.split(':')[1]} must be numbered in order without gaps.`);
      }
      if (new Set(group.branches).size !== group.branches.length) {
        throw new HttpError(400, `A branch can only appear once in the stack of ${key.split(':')[1]}.`);
      }
    }
  }

  const branchRegex = mode === 'pattern' ? requireString(record.branchRegex, 'branchRegex', 500) : '';
  // Per-repository and pull-request sets target each repository separately, so
  // the set-level target is optional there; pattern and stack sets need one.
  const targetBranch =
    mode === 'per-repo' || mode === 'pull-requests'
      ? (typeof record.targetBranch === 'string' ? record.targetBranch.trim().slice(0, 255) : '')
      : requireString(record.targetBranch, 'targetBranch', 255);
  return { name, repos, mode, branchRegex, targetBranch };
}

function saveRepos(reviewSetId: number, repos: ReviewSetInput['repos']): void {
  const apply = db.transaction(() => {
    db.run('DELETE FROM review_set_repos WHERE review_set_id = ?', [reviewSetId]);
    for (const repo of repos) {
      db.run(
        'INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          reviewSetId,
          repo.connectionId,
          repo.repo,
          repo.position ?? 0,
          repo.branch ?? null,
          repo.target ?? null,
          repo.pullRequest ?? null,
        ],
      );
    }
  });
  apply();
}

function isFresh(ctx: Ctx): boolean {
  return ctx.url.searchParams.get('fresh') === '1';
}

/**
 * The core detail response stays cheap: no forge pull request creation, no
 * comment syncing and no commit lists. Comments and reviewed files come from
 * the database so the diff renders immediately; the forge work happens in
 * parallel afterwards via the comments and commits endpoints.
 */
async function loadStatusContext(user: UserRow, id: number) {
  const access = await loadReadableReviewSet(user, id);
  const connections = connectionsFor(access.ownerId);
  return { access, connections, clients: clientsForActor(user.id, connections) };
}

export async function buildDetail(user: UserRow, id: number, fresh = false): Promise<ReviewSetDetail> {
  const { access, connections, clients } = await loadStatusContext(user, id);
  const [pr, canManage] = await Promise.all([
    buildPrStatus(connections, access.reviewSet, fresh, {
      commits: false,
      ensurePulls: false,
      progress: true,
      progressUserId: user.id,
      viewerId: user.id,
      clients,
    }),
    canManageReviewSet(user.id, access.reviewSet, connections),
  ]);
  return {
    reviewSet: access.reviewSet,
    pr,
    changes: listChanges(access.reviewSet.id),
    owned: access.owned,
    owner: access.owner,
    canManage,
  };
}

/** What the review set load is doing right now, for the loading screen. */
export function getReviewSetProgress(ctx: Ctx): Response {
  const user = ctx.user!;
  return json({ progress: readRun(user.id, requireId(ctx)) });
}

/**
 * Streams the detail as the repositories finish, so the diff can appear as
 * soon as the first repository is ready and the rest fill in lazily. Lines:
 * `{reviewSet, owned, owner}`, `{canManage}`, `{repo}` per repository,
 * `{done: PrStatus}` or `{error}`.
 */
export async function streamReviewSetDetail(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const { access, connections, clients } = await loadStatusContext(user, requireId(ctx));
  const fresh = isFresh(ctx);
  if (fresh && !(await canManageReviewSet(user.id, access.reviewSet, connections))) {
    throw new HttpError(403, 'You need merge permission on every repository in this review set to refresh it.');
  }
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The client went away; further writes are pointless but harmless.
        }
      };
      try {
        send({
          reviewSet: access.reviewSet,
          owned: access.owned,
          owner: access.owner,
          changes: listChanges(access.reviewSet.id),
        });
        const permission = canManageReviewSet(user.id, access.reviewSet, connections)
          .then((canManage) => send({ canManage }))
          .catch(() => send({ canManage: false }));
        const pr = await buildPrStatus(connections, access.reviewSet, fresh, {
          commits: false,
          ensurePulls: false,
          headSync: true,
          progress: true,
          progressUserId: user.id,
          // The viewed marks ride along with the fast detail, instead of
          // waiting for the slower discussion (comments, forge sync).
          viewerId: user.id,
          onRepo: (repo) => send({ repo }),
          clients,
        });
        send({ done: pr });
        await permission;
      } catch (error) {
        console.error('Could not stream the review set detail:', error);
        send({ error: 'Could not load the review set.' });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function getReviewSetCommits(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const { access, connections, clients } = await loadStatusContext(user, requireId(ctx));
  const fresh = ctx.url.searchParams.get('fresh') === '1';
  const status = await buildPrStatus(connections, access.reviewSet, fresh, {
    discussions: false,
    commits: true,
    includeFiles: false,
    ensurePulls: false,
    clients,
  });
  return json({
    repos: status.repos.map((repo) => ({
      connectionId: repo.connectionId,
      repo: repo.repo,
      position: repo.position,
      commits: repo.commits ?? [],
    })),
  });
}

/** The checks of every matched branch, for the pull request list. */
export async function getReviewSetChecks(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const { access, connections, clients } = await loadStatusContext(user, requireId(ctx));
  const status = await buildPrStatus(connections, access.reviewSet, false, {
    discussions: false,
    commits: false,
    includeFiles: false,
    ensurePulls: false,
    clients,
  });
  const open = status.repos.filter((repo) => repo.state === 'open' && repo.branch);

  const repos = await mapLimit(open, 3, async (repo) => {
    const client = clients.get(repo.connectionId);
    if (!client)
      return { connectionId: repo.connectionId, repo: repo.repo, position: repo.position, checks: { state: 'unknown' as const, runs: [] } };
    try {
      if (!repo.headSha)
        return { connectionId: repo.connectionId, repo: repo.repo, position: repo.position, checks: { state: 'none' as const, runs: [] } };
      return {
        connectionId: repo.connectionId,
        repo: repo.repo,
        position: repo.position,
        checks: await client.checks(repo.repo, repo.headSha, { pullRequest: repo.pullRequest?.ref }),
      };
    } catch (error) {
      console.error(`Could not read the checks for ${repo.repo}:`, error);
      return { connectionId: repo.connectionId, repo: repo.repo, position: repo.position, checks: { state: 'unknown' as const, runs: [] } };
    }
  });

  return json({ repos });
}

/**
 * The slower enrichment: ensures the forge pull requests exist, imports new
 * forge comments (throttled) and reports the attached pull request links.
 */
export async function getReviewSetDiscussion(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const { access, connections, clients } = await loadStatusContext(user, requireId(ctx));
  // Creating forge pull requests is a write: only viewers who may merge every
  // branch trigger it, and they do it with their own credentials.
  const canManage = await canManageReviewSet(user.id, access.reviewSet, connections);
  const status = await buildPrStatus(connections, access.reviewSet, false, {
    discussions: false,
    commits: false,
    includeFiles: false,
    ensurePulls: canManage,
    headSync: true,
    clients,
  });

  if (status.prId && status.state === 'open') {
    const targets = db
      .query<{ connection_id: number; repo: string; position: number; forge_pr_ref: string }, [number]>(
        'SELECT connection_id, repo, position, forge_pr_ref FROM pull_request_repos WHERE pr_id = ?',
      )
      .all(status.prId)
      .map((row) => ({ connectionId: row.connection_id, repo: row.repo, position: row.position, pullRequestRef: row.forge_pr_ref }));
    await syncForgeComments(status.prId, clients, targets, ctx.url.searchParams.get('sync') === 'force');
  }

  return json({
    comments: status.prId ? listComments(status.prId) : [],
    reviewed: status.prId ? listReviewed(status.prId, user.id) : [],
    pullRequests: status.repos
      .filter((repo) => repo.pullRequest)
      .map((repo) => ({ connectionId: repo.connectionId, repo: repo.repo, position: repo.position, ...repo.pullRequest! })),
    // Why creating a forge pull request failed, so the review page can say it.
    prErrors: status.repos
      .filter((repo) => repo.prError)
      .map((repo) => ({ connectionId: repo.connectionId, repo: repo.repo, position: repo.position, message: repo.prError! })),
  });
}

export async function readableReviewSets(
  user: UserRow,
): Promise<{ reviewSets: ReviewSet[]; sharedReviewSets: ReviewSet[] }> {
  const rows = db
    .query<ReviewSetRow, []>(
      `SELECT rs.*,
         MAX(
           rs.created_at,
           COALESCE((SELECT MAX(rc.created_at) FROM review_set_changes rc WHERE rc.review_set_id = rs.id), rs.created_at),
           COALESCE((SELECT MAX(c.created_at) FROM comments c JOIN pull_requests p ON p.id = c.pr_id WHERE p.review_set_id = rs.id), rs.created_at)
         ) AS updated_at
       FROM review_sets rs
       ORDER BY rs.name COLLATE NOCASE`,
    )
    .all();
  const reviewSets: ReviewSet[] = [];
  const foreign: ReviewSetRow[] = [];
  for (const row of rows) {
    if (row.owner_id === user.id) reviewSets.push(toReviewSet(row));
    else foreign.push(row);
  }

  const sharedReviewSets: ReviewSet[] = [];
  await mapLimit(foreign, 3, async (row) => {
    const reviewSet = toReviewSet(row);
    if (!(await reposAccessible(user.id, reviewSet.repos))) return;
    sharedReviewSets.push({ ...reviewSet, owner: ownerInfo(row.owner_id) });
  });
  sharedReviewSets.sort((a, b) => a.name.localeCompare(b.name));

  return { reviewSets, sharedReviewSets };
}

export async function listReviewSets(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  // The database is the cache: its rows answer at once, while validating the
  // automatic review sets and discovering new pull requests keeps going in the
  // background. The client polls while `syncing` is true.
  void syncAutoReviewSets(user).catch((error) => {
    console.error('Could not refresh the automatic review sets:', error);
  });
  const syncing = autoSyncRunning(user.id);
  return json({ ...(await readableReviewSets(user)), syncing });
}

/** The full text of one file at a revision, for the full-file view. */
export async function getRepoFile(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const connectionId = Number(ctx.url.searchParams.get('connectionId'));
  const repo = normalizeRepo(ctx.url.searchParams.get('repo') ?? '');
  const ref = (ctx.url.searchParams.get('ref') ?? '').trim();
  const path = (ctx.url.searchParams.get('path') ?? '').trim();
  if (!Number.isInteger(connectionId) || !repo || !ref || !path) {
    throw new HttpError(400, 'A connection, repository, revision and path are required.');
  }
  if (ref.length > 255 || path.length > 1024) throw new HttpError(400, 'Invalid file request.');
  const connection = connectionOrMatching(user.id, connectionId);
  if (!connection) throw new HttpError(404, 'Connection not found');
  const content = await clientFor(connection).readFile(repo, ref, path);
  if (content === null) throw new HttpError(404, 'This file cannot be shown as text.');
  return json({ content });
}

export async function createReviewSet(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const input = parseInput(user, await readJson(ctx.req));
  const inserted = db.run('INSERT INTO review_sets (owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, ?, ?, ?)', [
    user.id,
    input.name,
    input.mode,
    input.branchRegex,
    input.targetBranch,
  ]);
  const id = Number(inserted.lastInsertRowid);
  saveRepos(id, input.repos);
  // The review itself is built by the review page's stream, so saving stays
  // quick and the page can show what is loading repository by repository.
  void ensureWebhooksForReviewSet(id);
  return json({ detail: { reviewSet: toReviewSet(reviewSetRow(id)!), owned: true } }, 201);
}

export async function createReviewSetFromPullRequests(ctx: Ctx): Promise<Response> {
  const body = (await readJson(ctx.req)) as { name?: unknown; urls?: unknown };
  const reviewSet = await createFromPullRequestUrls(
    ctx.user!,
    body.urls,
    typeof body.name === 'string' ? body.name : '',
  );
  return json({ detail: { reviewSet, owned: true } }, 201);
}

/** Creates a pull-request review set from URLs, for the API and MCP tools. */
export async function createFromPullRequestUrls(
  user: UserRow,
  urls: unknown,
  requestedName = '',
): Promise<ReviewSet> {
  const connections = connectionsFor(user.id);
  let links;
  try {
    links = parsePullRequestLinks(urls, connections);
  } catch (error) {
    throw new HttpError(400, forgeErrorMessage(error));
  }
  if (links.length === 0) throw new HttpError(400, 'Paste at least one pull request URL.');
  if (links.length > 50) throw new HttpError(400, 'A review set can include at most 50 pull requests.');

  // The imported pull requests resolve into per-repository branch pairs, so
  // review sets created from them behave like any other branch review.
  const repos: ReviewSetInput['repos'] = [];
  const seen = new Set<string>();
  for (const link of links) {
    const client = clientFor(link.connection);
    if (!client.pullRequestState) {
      throw new HttpError(400, `${link.connection.kind} pull requests cannot be imported yet.`);
    }
    try {
      const state = await client.pullRequestState(link.repo, link.ref);
      if (!state || !state.head || !state.base) {
        throw new HttpError(400, `Pull request ${link.repo}#${link.ref} was not found.`);
      }
      const key = `${link.connection.id}:${link.repo}`;
      if (seen.has(key)) continue;
      seen.add(key);
      repos.push({
        connectionId: link.connection.id,
        repo: link.repo,
        branch: state.head,
        target: state.base,
        position: 0,
        pullRequest: link.ref,
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, `Could not read ${link.repo}#${link.ref}: ${forgeErrorMessage(error)}.`);
    }
  }
  if (repos.length === 0) throw new HttpError(400, 'Paste at least one pull request URL.');

  const name =
    requestedName.trim().slice(0, 200) ||
    (links.length === 1 ? `${links[0].repo} #${links[0].ref}` : `Pull request review (${links.length})`);
  const targetBranch = repos.every((repo) => repo.target === repos[0].target) ? (repos[0].target ?? '') : '';
  const inserted = db.run(
    "INSERT INTO review_sets (owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'per-repo', '', ?)",
    [user.id, name, targetBranch],
  );
  const id = Number(inserted.lastInsertRowid);
  saveRepos(id, repos);
  void ensureWebhooksForReviewSet(id);
  return toReviewSet(reviewSetRow(id)!);
}

/**
 * Repositories a non-owner submits are resolved to the owner's connections so
 * the review set stays bound to its owner. Repositories the editor adds must
 * still be reachable with their own connections.
 */
async function parseForeignInput(
  user: UserRow,
  reviewSet: ReviewSet,
  ownerConnections: ForgeConnectionRow[],
  body: unknown,
): Promise<ReviewSetInput> {
  const ownerById = new Map(ownerConnections.map((connection) => [connection.id, connection]));
  const own = connectionsFor(user.id);
  const usedBySet = new Set(reviewSet.repos.map((repo) => repo.connectionId));
  const input = parseInput(user, body, (submitted) => {
    const owner = ownerById.get(submitted);
    if (owner) return owner.id;
    const actor = own.find((connection) => connection.id === submitted);
    if (!actor) return null;
    const candidates = ownerConnections.filter(
      (connection) =>
        connection.kind === actor.kind &&
        hostOf(connection.base_url) === hostOf(actor.base_url) &&
        (actor.kind !== 'ado' || organizationOf(connection.base_url) === organizationOf(actor.base_url)),
    );
    const preferred = candidates.find((connection) => usedBySet.has(connection.id)) ?? candidates[0];
    return preferred?.id ?? null;
  });

  const repos = input.repos.map((repo) => {
    const connection = ownerById.get(repo.connectionId)!;
    return { kind: connection.kind, host: hostOf(connection.base_url), org: organizationOf(connection.base_url), repo: repo.repo };
  });
  if (!(await reposAccessible(user.id, repos))) {
    throw new HttpError(403, 'You can only use repositories you can reach with your own connections.');
  }
  if (!(await canManageRepoList(user.id, input.repos, ownerConnections))) {
    throw new HttpError(403, 'You need merge permission on every repository in this review set.');
  }
  return input;
}

export async function updateReviewSet(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const id = requireId(ctx);
  const access = await loadReadableReviewSet(user, id);
  const connections = connectionsFor(access.ownerId);
  if (!(await canManageReviewSet(user.id, access.reviewSet, connections))) {
    throw new HttpError(403, 'You need merge permission on every repository in this review set to change its settings.');
  }
  const body = await readJson(ctx.req);
  const input = access.owned ? parseInput(user, body) : await parseForeignInput(user, access.reviewSet, connections, body);
  db.run('UPDATE review_sets SET name = ?, mode = ?, branch_regex = ?, target_branch = ? WHERE id = ?', [
    input.name,
    input.mode,
    input.branchRegex,
    input.targetBranch,
    id,
  ]);
  saveRepos(id, input.repos);
  // Permission was required to get here, so the editor can manage the set.
  void ensureWebhooksForReviewSet(id);
  return json({ detail: { reviewSet: toReviewSet(reviewSetRow(id)!), owned: access.owned, canManage: true } });
}

function openPrId(reviewSetId: number): number | null {
  return (
    db
      .query<{ id: number }, [number]>(
        'SELECT id FROM pull_requests WHERE review_set_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1',
      )
      .get(reviewSetId)?.id ?? null
  );
}

interface MergeRepoRow {
  connection_id: number;
  repo: string;
  position: number;
  branch: string | null;
  target_branch: string | null;
  pull_request_ref: string | null;
}

/** A source layer whose position changes when it is merged into the target. */
interface PositionMove {
  connectionId: number;
  repo: string;
  from: number;
  to: number;
}

/** A source repository entry prepared for the target's mode. */
interface MergeEntry {
  connectionId: number;
  repo: string;
  position: number;
  branch: string | null;
  target: string | null;
  pullRequest: string | null;
}

function repoKey(row: { connectionId: number; repo: string }): string {
  return JSON.stringify([row.connectionId, row.repo]);
}

/**
 * Adds the source's repositories to the target and reports where their layers
 * end up. Pattern and per-repository sets hold one entry per repository, so
 * source entries fold into it; stacks and pull request sets append, so every
 * layer and pull request keeps its own entry instead of replacing one of the
 * target's.
 */
function mergeRepos(targetId: number, entries: MergeEntry[], targetMode: string): PositionMove[] {
  const byRepo = new Map<string, MergeEntry[]>();
  const targetRepos = db
    .query<MergeRepoRow, [number]>(
      'SELECT connection_id, repo, position, branch, target_branch, pull_request_ref FROM review_set_repos WHERE review_set_id = ? ORDER BY repo, position, rowid',
    )
    .all(targetId)
    .map((row) => ({
      connectionId: row.connection_id,
      repo: row.repo,
      position: row.position,
      branch: row.branch,
      target: row.target_branch,
      pullRequest: row.pull_request_ref,
    }));
  for (const row of targetRepos) {
    const key = repoKey(row);
    byRepo.set(key, [...(byRepo.get(key) ?? []), row]);
  }

  const positional = targetMode === 'stack' || targetMode === 'pull-requests';
  const moves: PositionMove[] = [];

  if (!positional) {
    // One entry per repository: the topmost source entry represents the
    // repository, and every source layer moves onto that single entry.
    const groups = new Map<string, MergeEntry[]>();
    for (const entry of entries) {
      const key = repoKey(entry);
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    for (const group of groups.values()) {
      const top = group.reduce((best, entry) => (entry.position > best.position ? entry : best), group[0]);
      const existing = byRepo.get(repoKey(top)) ?? [];
      const position = existing[0]?.position ?? 0;
      for (const entry of group) {
        moves.push({ connectionId: entry.connectionId, repo: entry.repo, from: entry.position, to: position });
      }
      if (existing.length > 0) continue;
      db.run(
        'INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [targetId, top.connectionId, top.repo, 0, top.branch, top.target, top.pullRequest],
      );
      byRepo.set(repoKey(top), [{ ...top, position: 0 }]);
    }
    return moves;
  }

  for (const entry of entries) {
    const key = repoKey(entry);
    const existing = byRepo.get(key) ?? [];
    // A branch or pull request the target already tracks keeps its entry.
    const twin = existing.find((candidate) =>
      targetMode === 'stack'
        ? entry.branch !== null && candidate.branch === entry.branch
        : entry.pullRequest !== null && candidate.pullRequest === entry.pullRequest,
    );
    if (twin) {
      moves.push({ connectionId: entry.connectionId, repo: entry.repo, from: entry.position, to: twin.position });
      continue;
    }
    const position = existing.reduce((next, candidate) => Math.max(next, candidate.position + 1), 0);
    db.run(
      'INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [targetId, entry.connectionId, entry.repo, position, entry.branch, entry.target, entry.pullRequest],
    );
    byRepo.set(key, [...existing, { ...entry, position }]);
    if (position !== entry.position) {
      moves.push({ connectionId: entry.connectionId, repo: entry.repo, from: entry.position, to: position });
    }
  }
  return moves;
}

/**
 * Prepares another review set's entries for the target's mode. A branch is
 * resolved from the tracked forge pull request when the source does not store
 * one (pattern-based sets select branches with a regular expression), and a
 * pull request is resolved likewise when the target is a pull request set.
 */
async function mergeEntriesFrom(
  sourceSet: ReviewSet,
  targetSet: ReviewSet,
  connections: ForgeConnectionRow[],
): Promise<MergeEntry[]> {
  const needsPullRequest = targetSet.mode === 'pull-requests';
  const needsBranch = targetSet.mode === 'stack' || targetSet.mode === 'per-repo';
  const clients = clientsFor(connections);

  const entries = await mapLimit(sourceSet.repos, 4, async (repo): Promise<MergeEntry> => {
    let pullRequest = repo.pullRequest ?? null;
    if (!pullRequest && (needsPullRequest || (needsBranch && !repo.branch))) {
      pullRequest =
        db
          .query<{ forge_pr_ref: string }, [number, number, string, number]>(
            `SELECT rp.forge_pr_ref FROM pull_request_repos rp
             JOIN pull_requests p ON p.id = rp.pr_id
             WHERE p.review_set_id = ? AND rp.connection_id = ? AND rp.repo = ? AND rp.position = ?
             ORDER BY (p.closed_at IS NULL) DESC, rp.pr_id DESC LIMIT 1`,
          )
          .get(sourceSet.id, repo.connectionId, repo.repo, repo.position)?.forge_pr_ref ?? null;
    }
    let branch = repo.branch;
    let target = repo.target ?? sourceSet.targetBranch;
    if (needsBranch && !branch && pullRequest) {
      try {
        const state = await clients.get(repo.connectionId)?.pullRequestState?.(repo.repo, pullRequest);
        if (state) {
          branch = state.head;
          target = repo.target ?? state.base;
        }
      } catch (error) {
        console.error(`Could not read the branch of ${repo.repo} #${pullRequest}:`, error);
      }
    }
    return {
      connectionId: repo.connectionId,
      repo: repo.repo,
      position: repo.position,
      branch,
      target: target || targetSet.targetBranch,
      pullRequest,
    };
  });

  const withoutPullRequest = needsPullRequest ? entries.find((entry) => !entry.pullRequest) : undefined;
  if (withoutPullRequest) {
    throw new HttpError(
      400,
      `No pull request is tracked for ${withoutPullRequest.repo}; open its review set once, then merge again.`,
    );
  }
  const withoutBranch = needsBranch ? entries.find((entry) => !entry.branch) : undefined;
  if (withoutBranch) {
    throw new HttpError(400, `No branch could be found for ${withoutBranch.repo}, so it cannot be moved into this review set.`);
  }
  return entries;
}

/**
 * Moves everything another review set holds into this one: its repositories,
 * comments, viewed marks, forge pull request links and described changes. The
 * other review set is deleted afterwards. Callers check permissions first.
 */
export function mergeReviewSetData(
  targetId: number,
  sourceId: number,
  entries?: MergeEntry[],
  connectionMap?: Map<number, number>,
): void {
  const targetPrId = openPrId(targetId);
  const sourcePrId = openPrId(sourceId);
  const targetMode =
    db.query<{ mode: string }, [number]>('SELECT mode FROM review_sets WHERE id = ?').get(targetId)?.mode ?? 'pattern';
  const sourceTarget = db
    .query<{ target_branch: string }, [number]>('SELECT target_branch FROM review_sets WHERE id = ?')
    .get(sourceId)?.target_branch;
  const sourceEntries =
    entries ??
    db
      .query<MergeRepoRow, [number]>(
        'SELECT connection_id, repo, position, branch, target_branch, pull_request_ref FROM review_set_repos WHERE review_set_id = ? ORDER BY repo, position, rowid',
      )
      .all(sourceId)
      .map((row) => ({
        connectionId: row.connection_id,
        repo: row.repo,
        position: row.position,
        branch: row.branch,
        target: row.target_branch ?? (sourceTarget || null),
        pullRequest: row.pull_request_ref,
      }));

  const apply = db.transaction(() => {
    const moves = mergeRepos(targetId, sourceEntries, targetMode);
    const repoCount = db
      .query<{ count: number }, [number]>('SELECT COUNT(*) AS count FROM review_set_repos WHERE review_set_id = ?')
      .get(targetId)!.count;
    if (repoCount > 50) {
      throw new HttpError(400, 'A review set can include at most 50 repositories, so these review sets cannot be merged.');
    }

    // Layer references (comments, viewed marks, pull request links and change
    // files) follow the entry they were written on.
    const remapPosition = (connectionId: number, repo: string, position: number) =>
      moves.find(
        (move) => move.connectionId === connectionId && move.repo === repo && move.from === position,
      )?.to ?? position;
    const remapConnection = (connectionId: number) => connectionMap?.get(connectionId) ?? connectionId;
    // A merged auto-created review set no longer tracks a single pull request,
    // so the forge sync must not delete it when that pull request closes.
    db.run('UPDATE review_sets SET auto_pr_key = NULL WHERE id = ?', [targetId]);

    if (connectionMap && sourcePrId !== null) {
      for (const [from, to] of connectionMap) {
        if (from === to) continue;
        db.run('UPDATE OR REPLACE comments SET connection_id = ? WHERE pr_id = ? AND connection_id = ?', [to, sourcePrId, from]);
        db.run('UPDATE OR REPLACE reviewed_files SET connection_id = ? WHERE pr_id = ? AND connection_id = ?', [
          to,
          sourcePrId,
          from,
        ]);
        db.run('UPDATE OR REPLACE pull_request_repos SET connection_id = ? WHERE pr_id = ? AND connection_id = ?', [
          to,
          sourcePrId,
          from,
        ]);
      }
    }

    // Described changes move over after the ones the target already has.
    const nextPosition = db
      .query<{ next: number }, [number]>(
        'SELECT COALESCE(MAX(position) + 1, 0) AS next FROM review_set_changes WHERE review_set_id = ?',
      )
      .get(targetId)!.next;
    const changes = db
      .query<{ id: number; category: string; title: string; description: string }, [number]>(
        'SELECT id, category, title, description FROM review_set_changes WHERE review_set_id = ? ORDER BY position, id',
      )
      .all(sourceId);
    for (const [index, change] of changes.entries()) {
      const inserted = db.run(
        'INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, ?, ?, ?, ?)',
        [targetId, change.category, change.title, change.description, nextPosition + index],
      );
      const files = db
        .query<{ connection_id: number; repo: string; position: number; path: string }, [number]>(
          'SELECT connection_id, repo, position, path FROM review_set_change_files WHERE change_id = ?',
        )
        .all(change.id);
      for (const file of files) {
        const connectionId = remapConnection(file.connection_id);
        db.run(
          'INSERT OR IGNORE INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, ?, ?)',
          [
            Number(inserted.lastInsertRowid),
            connectionId,
            file.repo,
            remapPosition(connectionId, file.repo, file.position),
            file.path,
          ],
        );
      }
    }

    if (sourcePrId !== null) {
      // Stamp the old positions with temporary ones first: a target position
      // can equal another layer's source position, and updating in one pass
      // would then move that layer a second time.
      const remapTable = (table: 'comments' | 'reviewed_files' | 'pull_request_repos') => {
        const pending = moves.filter((move) => move.from !== move.to);
        const where = 'pr_id = ? AND connection_id = ? AND repo = ? AND position = ?';
        for (const [index, move] of pending.entries()) {
          db.run(`UPDATE OR REPLACE ${table} SET position = ? WHERE ${where}`, [
            -(index + 1),
            sourcePrId,
            move.connectionId,
            move.repo,
            move.from,
          ]);
        }
        for (const [index, move] of pending.entries()) {
          db.run(`UPDATE OR REPLACE ${table} SET position = ? WHERE ${where}`, [
            move.to,
            sourcePrId,
            move.connectionId,
            move.repo,
            -(index + 1),
          ]);
        }
      };
      remapTable('comments');
      remapTable('reviewed_files');
      remapTable('pull_request_repos');
    }

    if (targetPrId !== null && sourcePrId !== null) {
      // The same forge thread may have been imported into both sets; keep the
      // target's copy, point replies at it and drop the source's duplicate.
      const duplicates = db
        .query<{ source_id: number; target_id: number }, [number, number]>(
          `SELECT s.id AS source_id, t.id AS target_id
           FROM comments s
           JOIN comments t ON t.forge_comment_id = s.forge_comment_id
           WHERE s.pr_id = ? AND t.pr_id = ? AND s.forge_comment_id IS NOT NULL`,
        )
        .all(sourcePrId, targetPrId);
      for (const duplicate of duplicates) {
        db.run('UPDATE comments SET parent_id = ? WHERE pr_id = ? AND parent_id = ?', [
          duplicate.target_id,
          sourcePrId,
          duplicate.source_id,
        ]);
        db.run('DELETE FROM comments WHERE id = ?', [duplicate.source_id]);
      }
      db.run('UPDATE comments SET pr_id = ? WHERE pr_id = ?', [targetPrId, sourcePrId]);
      db.run(
        `INSERT OR IGNORE INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path, created_at)
         SELECT ?, user_id, connection_id, repo, position, path, created_at FROM reviewed_files WHERE pr_id = ?`,
        [targetPrId, sourcePrId],
      );
      db.run('DELETE FROM reviewed_files WHERE pr_id = ?', [sourcePrId]);
      db.run(
        `INSERT OR IGNORE INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref, head_sha, created_at)
         SELECT ?, connection_id, repo, position, forge_pr_ref, head_sha, created_at FROM pull_request_repos WHERE pr_id = ?`,
        [targetPrId, sourcePrId],
      );
      db.run('DELETE FROM pull_request_repos WHERE pr_id = ?', [sourcePrId]);
      db.run('DELETE FROM pull_requests WHERE id = ?', [sourcePrId]);
    } else if (sourcePrId !== null) {
      // Nothing is open on the target, so the source's pull request moves over.
      db.run('UPDATE pull_requests SET review_set_id = ? WHERE id = ?', [targetId, sourcePrId]);
    }

    db.run('DELETE FROM review_sets WHERE id = ?', [sourceId]);
  });
  apply();
}

/**
 * Points entries owned by the acting user at the target owner's matching
 * connections, so a review set shared from another account keeps its owner's
 * connections. The mapped connections are returned as well, for the comments
 * and marks that move along.
 */
function entriesForOwner(
  entries: MergeEntry[],
  actorConnections: ForgeConnectionRow[],
  ownerConnections: ForgeConnectionRow[],
  targetRepos: ReviewSet['repos'],
): { entries: MergeEntry[]; connectionMap: Map<number, number> } {
  const actorById = new Map(actorConnections.map((connection) => [connection.id, connection]));
  const usedBySet = new Set(targetRepos.map((repo) => repo.connectionId));
  const connectionMap = new Map<number, number>();
  const mapped = entries.map((entry) => {
    const actor = actorById.get(entry.connectionId);
    if (!actor) throw new HttpError(403, 'You can only move repositories you can reach with your own connections.');
    const candidates = ownerConnections.filter(
      (connection) =>
        connection.kind === actor.kind &&
        hostOf(connection.base_url) === hostOf(actor.base_url) &&
        (actor.kind !== 'ado' || organizationOf(connection.base_url) === organizationOf(actor.base_url)),
    );
    const owner = candidates.find((connection) => usedBySet.has(connection.id)) ?? candidates[0];
    if (!owner) {
      throw new HttpError(403, `The owner of this review set has no matching connection for ${entry.repo}.`);
    }
    connectionMap.set(entry.connectionId, owner.id);
    return { ...entry, connectionId: owner.id };
  });
  return { entries: mapped, connectionMap };
}

/**
 * Merges another review set into this one. Anyone who may manage both review
 * sets' repositories can merge into a shared review set; the merged-in set
 * must belong to the acting user, since it is deleted afterwards.
 */
export async function mergeReviewSetInto(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const id = requireId(ctx);
  const body = (await readJson(ctx.req)) as { sourceId?: unknown };
  const sourceId = Number(body.sourceId);
  if (!Number.isInteger(sourceId) || sourceId <= 0) throw new HttpError(400, 'A review set to merge is required.');
  if (sourceId === id) throw new HttpError(400, 'A review set cannot be merged into itself.');

  const access = await loadReadableReviewSet(user, id);
  const source = reviewSetRow(sourceId);
  if (!source || source.owner_id !== user.id) throw new HttpError(404, 'Review set not found');
  const sourceSet = toReviewSet(source);
  const ownerConnections = connectionsFor(access.ownerId);
  const actorConnections = access.owned ? ownerConnections : connectionsFor(user.id);
  if (!(await canManageReviewSet(user.id, access.reviewSet, ownerConnections))) {
    throw new HttpError(403, 'You need merge permission on every repository in this review set to merge another one into it.');
  }
  if (!(await canManageRepoList(user.id, sourceSet.repos, actorConnections))) {
    throw new HttpError(403, 'You need merge permission on every repository in both review sets to merge them.');
  }

  let entries = await mergeEntriesFrom(sourceSet, access.reviewSet, actorConnections);
  let connectionMap: Map<number, number> | undefined;
  if (!access.owned) {
    ({ entries, connectionMap } = entriesForOwner(entries, actorConnections, ownerConnections, access.reviewSet.repos));
  }
  mergeReviewSetData(id, sourceId, entries, connectionMap);
  void ensureWebhooksForReviewSet(id);
  void publish(id, { type: 'prs', reason: 'merge-set' });
  return json({ detail: { reviewSet: toReviewSet(reviewSetRow(id)!), owned: access.owned, canManage: true } });
}

export function deleteReviewSet(ctx: Ctx): Response {
  const user = ctx.user!;
  const result = db.run('DELETE FROM review_sets WHERE id = ? AND owner_id = ?', [requireId(ctx), user.id]);
  if (result.changes === 0) throw new HttpError(404, 'Review set not found');
  return json({ ok: true });
}
