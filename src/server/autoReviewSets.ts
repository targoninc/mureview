import type { ForgeConnectionRow, UserRow } from './db';
import { db } from './db';
import { connectionsFor } from './auth/identities';
import { mapLimit } from './cache';
import { clientFor, hostOf, organizationOf } from './forges';
import { loadReadableReviewSetRow } from './access';
import { ensureWebhooksForReviewSet } from './webhooks';

/** How often the forge list is refreshed while the setting is on. */
const syncIntervalMs = 2 * 60_000;
const lastSync = new Map<number, number>();
const inflight = new Map<number, Promise<void>>();

/** Whether a review set the user can read already contains this pull request. */
async function coveredByReadableSet(
  userId: number,
  connection: ForgeConnectionRow,
  repo: string,
  ref: string,
): Promise<boolean> {
  const rows = db
    .query<{ id: number; base_url: string }, [string, string, string]>(
      `SELECT DISTINCT rs.id, fc.base_url
       FROM review_sets rs
       JOIN review_set_repos rsr ON rsr.review_set_id = rs.id
       JOIN forge_connections fc ON fc.id = rsr.connection_id
       WHERE fc.kind = ? AND rsr.repo = ? AND rsr.pull_request_ref = ?`,
    )
    .all(connection.kind, repo, ref);
  const host = hostOf(connection.base_url);
  const org = organizationOf(connection.base_url);
  const candidates = new Set<number>();
  for (const row of rows) {
    if (hostOf(row.base_url) !== host || organizationOf(row.base_url) !== org) continue;
    candidates.add(row.id);
  }
  for (const id of candidates) {
    try {
      await loadReadableReviewSetRow(userId, id);
      return true;
    } catch {
      // Not readable with this account's connections.
    }
  }
  return false;
}

/** The identity of an automatically created review set. */
function autoKey(connectionId: number, repo: string, ref: string): string {
  return `${connectionId}:${repo}#${ref}`;
}

export function removeAutoReviewSets(userId: number): void {
  db.run('DELETE FROM review_sets WHERE owner_id = ? AND auto_pr_key IS NOT NULL', [userId]);
  lastSync.delete(userId);
}

/** Whether a forge sync for this user is still running. */
export function autoSyncRunning(userId: number): boolean {
  return inflight.has(userId);
}

/**
 * Mirrors the user's open pull requests into review sets while the setting is
 * on. Pull requests that are no longer open, or that come from a connection
 * that answered successfully but no longer lists them, are removed; manually
 * created review sets are never touched.
 */
export async function syncAutoReviewSets(user: UserRow, force = false): Promise<void> {
  if (user.auto_review_sets !== 1) return;
  const now = Date.now();
  if (!force && (lastSync.get(user.id) ?? 0) + syncIntervalMs > now) return;
  const running = inflight.get(user.id);
  if (running) return running;

  const task = (async () => {
    const connections = connectionsFor(user.id);
    const knownConnections = new Set(connections.map((connection) => connection.id));
    const seen = new Set<string>();
    const succeeded = new Set<number>();

    // Connections answer independently, so a few can run at once without
    // waiting for one slow forge (Azure DevOps especially) before the others.
    await mapLimit(connections, 2, async (connection) => {
      try {
        const client = clientFor(connection);
        if (!client.listOpenPullRequests) return;
        const pullRequests = await client.listOpenPullRequests();
        succeeded.add(connection.id);
        for (const pull of pullRequests) {
          const key = autoKey(connection.id, pull.repo, pull.ref);
          seen.add(key);
          const auto = db
            .query<{ id: number }, [number, string]>('SELECT id FROM review_sets WHERE owner_id = ? AND auto_pr_key = ?')
            .get(user.id, key);
          if (auto) continue;
          // Any readable review set, including one shared by a colleague,
          // already covers this pull request.
          if (await coveredByReadableSet(user.id, connection, pull.repo, pull.ref)) continue;
          const state = await client.pullRequestState?.(pull.repo, pull.ref);
          if (!state || state.state !== 'open' || !state.head || !state.base) continue;
          const name = (pull.title.trim() || `${pull.repo} #${pull.ref}`).slice(0, 200);
          const inserted = db.run(
            `INSERT INTO review_sets (owner_id, name, mode, branch_regex, target_branch, auto_pr_key)
             VALUES (?, ?, 'per-repo', '', ?, ?)`,
            [user.id, name, state.base, key],
          );
          const id = Number(inserted.lastInsertRowid);
          db.run(
            `INSERT INTO review_set_repos
               (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref)
             VALUES (?, ?, ?, 0, ?, ?, ?)`,
            [id, connection.id, pull.repo, state.head, state.base, pull.ref],
          );
          void ensureWebhooksForReviewSet(id);
        }
      } catch (error) {
        // Keep this connection's existing sets when the forge cannot answer.
        console.error(`Could not list open pull requests for ${connection.base_url} (${connection.login}):`, error);
      }
    });

    const autoSets = db
      .query<{ id: number; auto_pr_key: string }, [number]>(
        'SELECT id, auto_pr_key FROM review_sets WHERE owner_id = ? AND auto_pr_key IS NOT NULL',
      )
      .all(user.id);
    for (const row of autoSets) {
      const connectionId = Number(row.auto_pr_key.split(':', 1)[0]);
      if (!knownConnections.has(connectionId)) {
        db.run('DELETE FROM review_sets WHERE id = ?', [row.id]);
      } else if (succeeded.has(connectionId) && !seen.has(row.auto_pr_key)) {
        db.run('DELETE FROM review_sets WHERE id = ?', [row.id]);
      }
    }
  })().finally(() => {
    inflight.delete(user.id);
    // Throttle even after a failed sync, so paging the list does not retry
    // every forge on each poll.
    lastSync.set(user.id, Date.now());
  });

  inflight.set(user.id, task);
  return task;
}
