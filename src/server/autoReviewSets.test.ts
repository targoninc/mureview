import { afterAll, expect, test } from 'bun:test';
import { encrypt } from './crypto';
import { type UserRow, db } from './db';
import { autoSyncRunning, syncAutoReviewSets } from './autoReviewSets';
import { listReviewSets } from './reviewSets';

let open = true;
let gate: Promise<void> | null = null;
const requests: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (gate) await gate;
    const url = new URL(req.url);
    requests.push(url.pathname + url.search);
    if (url.pathname.endsWith('/repos/issues/search')) {
      if (!open || url.searchParams.get('created') !== 'true') return Response.json([]);
      return Response.json([{ number: 7, title: 'Fix royalties', repository: { full_name: 'acme/app' } }]);
    }
    if (url.pathname.endsWith('/repos/acme/app')) return Response.json({ full_name: 'acme/app' });
    if (url.pathname.endsWith('/repos/acme/app/pulls/7')) {
      return Response.json({ state: 'open', head: { ref: 'feature/royalties', sha: 'head-sha' }, base: { ref: 'main' } });
    }
    if (url.pathname.endsWith('/repos/acme/app/hooks')) {
      return Response.json({ id: 1 }, { status: 201 });
    }
    return new Response('not found', { status: 404 });
  },
});

const user = Number(db.run("INSERT INTO users (name, auto_review_sets) VALUES ('auto-sets', 1)").lastInsertRowid);
const connection = Number(
  db.run(
    "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'forgejo', ?, ?, 'ada')",
    [user, `http://localhost:${server.port}`, encrypt('token')],
  ).lastInsertRowid,
);
const userRow = db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(user)!;
// Keep auto-created sets clear of the test preload's dangling repository row.
db.run(
  "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (92000, ?, 'seed', 'pattern', '', 'main')",
  [user],
);

afterAll(() => {
  db.run('DELETE FROM review_sets WHERE owner_id = ?', [user]);
  db.run('DELETE FROM forge_connections WHERE id = ?', [connection]);
  db.run('DELETE FROM users WHERE id = ?', [user]);
  server.stop(true);
});

test('open pull requests involving the user become review sets', async () => {
  await syncAutoReviewSets(userRow, true);
  const set = db
    .query<{ id: number; name: string; mode: string; target_branch: string }, [number, string]>(
      'SELECT id, name, mode, target_branch FROM review_sets WHERE owner_id = ? AND auto_pr_key = ?',
    )
    .get(user, `${connection}:acme/app#7`);
  expect(set?.name).toBe('Fix royalties');
  expect(set?.mode).toBe('per-repo');
  expect(set?.target_branch).toBe('main');
  const repo = db
    .query<{ branch: string; target_branch: string; pull_request_ref: string }, [number]>(
      'SELECT branch, target_branch, pull_request_ref FROM review_set_repos WHERE review_set_id = ?',
    )
    .get(set!.id);
  expect(repo).toEqual({ branch: 'feature/royalties', target_branch: 'main', pull_request_ref: '7' });
});

test('the review set disappears once the pull request is no longer open', async () => {
  open = false;
  await syncAutoReviewSets(userRow, true);
  const count = db
    .query<{ count: number }, [number]>('SELECT COUNT(*) AS count FROM review_sets WHERE owner_id = ? AND auto_pr_key IS NOT NULL')
    .get(user);
  expect(count?.count).toBe(0);
});

test('listing review sets answers before the forge sync finishes', async () => {
  open = true;
  let release = () => {};
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slowUser = Number(db.run("INSERT INTO users (name, auto_review_sets) VALUES ('slow-sets', 1)").lastInsertRowid);
  const slowConnection = Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'forgejo', ?, ?, 'ada')",
      [slowUser, `http://localhost:${server.port}`, encrypt('token')],
    ).lastInsertRowid,
  );
  const slowRow = db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(slowUser)!;
  const url = new URL('http://localhost/api/review-sets');
  const started = performance.now();
  const response = await listReviewSets({
    req: new Request(url),
    url,
    path: '/api/review-sets',
    params: {},
    user: slowRow,
  });
  const body = (await response.json()) as { syncing?: boolean; reviewSets: unknown[] };
  expect(performance.now() - started).toBeLessThan(1000);
  expect(body.syncing).toBe(true);
  expect(body.reviewSets).toEqual([]);

  release();
  gate = null;
  while (autoSyncRunning(slowUser)) await Bun.sleep(10);
  const created = db
    .query<{ name: string }, [number]>('SELECT name FROM review_sets WHERE owner_id = ? AND auto_pr_key IS NOT NULL')
    .get(slowUser);
  expect(created?.name).toBe('Fix royalties');

  db.run('DELETE FROM review_sets WHERE owner_id = ?', [slowUser]);
  db.run('DELETE FROM forge_connections WHERE id = ?', [slowConnection]);
  db.run('DELETE FROM users WHERE id = ?', [slowUser]);
});

function sharedSetForReading(options: {
  id: number;
  mode: 'per-repo' | 'pattern';
  branchRegex?: string;
  repoBranch?: string | null;
  pullRequestRef?: string | null;
}): { colleague: number; colleagueRow: UserRow; owner: number; ownerConnection: number; colleagueConnection: number } {
  const owner = Number(db.run("INSERT INTO users (name, auto_review_sets) VALUES ('shared-owner', 1)").lastInsertRowid);
  const ownerConnection = Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'forgejo', ?, ?, 'ada')",
      [owner, `http://localhost:${server.port}`, encrypt('token')],
    ).lastInsertRowid,
  );
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'Shared', ?, ?, 'main')",
    [options.id, owner, options.mode, options.branchRegex ?? ''],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/app', 0, ?, 'main', ?)",
    [options.id, ownerConnection, options.repoBranch ?? null, options.pullRequestRef ?? null],
  );
  const colleague = Number(db.run("INSERT INTO users (name, auto_review_sets) VALUES ('shared-reader', 1)").lastInsertRowid);
  const colleagueConnection = Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'forgejo', ?, ?, 'ada')",
      [colleague, `http://localhost:${server.port}`, encrypt('token')],
    ).lastInsertRowid,
  );
  const colleagueRow = db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(colleague)!;
  return { colleague, colleagueRow, owner, ownerConnection, colleagueConnection };
}

function cleanSharedSet(setup: ReturnType<typeof sharedSetForReading>, id: number): void {
  db.run('DELETE FROM review_sets WHERE id = ?', [id]);
  db.run('DELETE FROM forge_connections WHERE id IN (?, ?)', [setup.ownerConnection, setup.colleagueConnection]);
  db.run('DELETE FROM users WHERE id IN (?, ?)', [setup.owner, setup.colleague]);
}

async function autoSetCount(userId: number): Promise<number> {
  return (
    db
      .query<{ count: number }, [number]>('SELECT COUNT(*) AS count FROM review_sets WHERE owner_id = ? AND auto_pr_key IS NOT NULL')
      .get(userId)?.count ?? 0
  );
}

test('an open pull request already in a readable shared set is not duplicated', async () => {
  open = true;
  gate = null;
  const setup = sharedSetForReading({ id: 93020, mode: 'per-repo', repoBranch: 'feature/royalties', pullRequestRef: '7' });
  await syncAutoReviewSets(setup.colleagueRow, true);
  expect(await autoSetCount(setup.colleague)).toBe(0);
  cleanSharedSet(setup, 93020);
});

test('a shared set with the source branch but no PR ref still blocks the duplicate', async () => {
  open = true;
  gate = null;
  const setup = sharedSetForReading({ id: 93021, mode: 'per-repo', repoBranch: 'feature/royalties' });
  await syncAutoReviewSets(setup.colleagueRow, true);
  expect(await autoSetCount(setup.colleague)).toBe(0);
  cleanSharedSet(setup, 93021);
});

test('a shared pattern set matching the source branch blocks the duplicate', async () => {
  open = true;
  gate = null;
  const setup = sharedSetForReading({ id: 93022, mode: 'pattern', branchRegex: '^feature/' });
  await syncAutoReviewSets(setup.colleagueRow, true);
  expect(await autoSetCount(setup.colleague)).toBe(0);
  cleanSharedSet(setup, 93022);
});
