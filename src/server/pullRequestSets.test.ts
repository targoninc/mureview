import { afterAll, expect, test } from 'bun:test';
import { db, migratePullRequestReviewSets } from './db';

const user = 95_001;
const connection = 95_001;
db.run("INSERT INTO users (id, name) VALUES (?, 'pr-sets-user')", [user]);
db.run(
  "INSERT INTO forge_connections (id, user_id, kind, base_url, access_token, login) VALUES (?, ?, 'ado', 'https://dev.azure.com/acme', 'token', 'ado-user')",
  [connection, user],
);

afterAll(() => {
  db.run('DELETE FROM review_sets WHERE owner_id = ?', [user]);
  db.run('DELETE FROM forge_connections WHERE id = ?', [connection]);
  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('pull request review sets resolve into one branch pair per repository', () => {
  const set = 95_011;
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'PRs', 'pull-requests', '', 'main')",
    [set, user],
  );
  const addRepo = (repo: string, position: number, branch: string, ref: string) =>
    db.run(
      "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, ?, ?, 'main', ?)",
      [set, connection, repo, position, branch, ref],
    );
  addRepo('acme/app', 0, 'feature/a', '1');
  addRepo('acme/app', 1, 'feature/b', '2');
  addRepo('acme/lib', 0, 'feature/lib', '3');

  const prId = Number(db.run('INSERT INTO pull_requests (review_set_id) VALUES (?)', [set]).lastInsertRowid);
  const addPr = (repo: string, position: number, ref: string) =>
    db.run('INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, ?, ?, ?)', [
      prId,
      connection,
      repo,
      position,
      ref,
    ]);
  addPr('acme/app', 0, '1');
  addPr('acme/app', 1, '2');
  addPr('acme/lib', 0, '3');

  db.run(
    "INSERT INTO comments (pr_id, body, connection_id, repo, position, path, line, side) VALUES (?, 'first', ?, 'acme/app', 0, 'src/a.ts', 1, 'additions')",
    [prId, connection],
  );
  db.run(
    "INSERT INTO comments (pr_id, body, connection_id, repo, position, path, line, side) VALUES (?, 'second', ?, 'acme/app', 1, 'src/a.ts', 2, 'additions')",
    [prId, connection],
  );
  db.run(
    "INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/app', 1, 'src/a.ts')",
    [prId, user, connection],
  );
  const changeId = Number(
    db.run(
      "INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, 'feature', 'x', '', 0)",
      [set],
    ).lastInsertRowid,
  );
  db.run('INSERT INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, 1, ?)', [
    changeId,
    connection,
    'acme/app',
    'src/a.ts',
  ]);

  migratePullRequestReviewSets();

  expect(db.query<{ mode: string }, [number]>('SELECT mode FROM review_sets WHERE id = ?').get(set)?.mode).toBe('per-repo');
  const repos = db
    .query<{ repo: string; position: number; branch: string; pull_request_ref: string }, [number]>(
      'SELECT repo, position, branch, pull_request_ref FROM review_set_repos WHERE review_set_id = ? ORDER BY repo',
    )
    .all(set);
  expect(repos).toEqual([
    { repo: 'acme/app', position: 0, branch: 'feature/b', pull_request_ref: '2' },
    { repo: 'acme/lib', position: 0, branch: 'feature/lib', pull_request_ref: '3' },
  ]);
  const comments = db
    .query<{ body: string; position: number }, [number]>('SELECT body, position FROM comments WHERE pr_id = ? ORDER BY id')
    .all(prId);
  expect(comments).toEqual([
    { body: 'first', position: 0 },
    { body: 'second', position: 0 },
  ]);
  expect(db.query<{ position: number }, [number]>('SELECT position FROM reviewed_files WHERE pr_id = ?').all(prId)).toEqual([
    { position: 0 },
  ]);
  const pulls = db
    .query<{ repo: string; position: number; forge_pr_ref: string }, [number]>(
      'SELECT repo, position, forge_pr_ref FROM pull_request_repos WHERE pr_id = ? ORDER BY repo',
    )
    .all(prId);
  expect(pulls).toEqual([
    { repo: 'acme/app', position: 0, forge_pr_ref: '2' },
    { repo: 'acme/lib', position: 0, forge_pr_ref: '3' },
  ]);
  expect(db.query<{ position: number }, [number]>('SELECT position FROM review_set_change_files WHERE change_id = ?').all(changeId)).toEqual([
    { position: 0 },
  ]);
});
