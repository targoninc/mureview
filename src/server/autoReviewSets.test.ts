import { afterAll, expect, test } from 'bun:test';
import { encrypt } from './crypto';
import { type UserRow, db } from './db';
import { syncAutoReviewSets } from './autoReviewSets';

let open = true;
const requests: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    requests.push(url.pathname + url.search);
    if (url.pathname.endsWith('/repos/issues/search')) {
      if (!open || url.searchParams.get('created') !== 'true') return Response.json([]);
      return Response.json([{ number: 7, title: 'Fix royalties', repository: { full_name: 'acme/app' } }]);
    }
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
  expect(set?.mode).toBe('pull-requests');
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
