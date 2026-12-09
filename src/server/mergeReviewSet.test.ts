import { afterAll, expect, test } from 'bun:test';
import { db } from './db';
import { mergeReviewSetData } from './reviewSets';

const user = 94_001;
const connection = 94_001;
db.run("INSERT INTO users (id, name) VALUES (?, 'merge-set-user')", [user]);
db.run(
  "INSERT INTO forge_connections (id, user_id, kind, base_url, access_token, login) VALUES (?, ?, 'github', 'https://github.com', 'token', 'merge-set-user')",
  [connection, user],
);

function makeSet(id: number, name: string, autoKey: string | null = null): void {
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch, auto_pr_key) VALUES (?, ?, ?, 'pull-requests', '', 'main', ?)",
    [id, user, name, autoKey],
  );
}

function addRepo(setId: number, repo: string, ref: string): void {
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, 0, ?, 'main', ?)",
    [setId, connection, repo, `feature-${ref}`, ref],
  );
}

function openPr(setId: number): number {
  return Number(db.run('INSERT INTO pull_requests (review_set_id) VALUES (?)', [setId]).lastInsertRowid);
}

function addComment(prId: number, body: string, forgeId: string | null = null, parentId: number | null = null): number {
  return Number(
    db.run(
      "INSERT INTO comments (pr_id, body, forge_comment_id, parent_id, connection_id, repo, position, path, line, side) VALUES (?, ?, ?, ?, ?, 'acme/app', 0, 'src/a.ts', 1, 'additions')",
      [prId, body, forgeId, parentId, connection],
    ).lastInsertRowid,
  );
}

afterAll(() => {
  db.run('DELETE FROM review_sets WHERE owner_id = ?', [user]);
  db.run('DELETE FROM forge_connections WHERE id = ?', [connection]);
  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('merging moves repositories, comments, viewed marks and changes, then deletes the source', () => {
  const target = 94_011;
  const source = 94_012;
  makeSet(target, 'Merge target');
  makeSet(source, 'Merge source');
  addRepo(target, 'acme/app', '1');
  addRepo(source, 'acme/app', '1');
  addRepo(source, 'acme/lib', '2');
  const targetPr = openPr(target);
  const sourcePr = openPr(source);
  db.run("INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, 'acme/app', 0, '1')", [
    targetPr,
    connection,
  ]);
  db.run("INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, 'acme/app', 0, '1')", [
    sourcePr,
    connection,
  ]);
  db.run("INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, 'acme/lib', 0, '2')", [
    sourcePr,
    connection,
  ]);

  const targetDuplicate = addComment(targetPr, 'the same forge thread', '100');
  const sourceDuplicate = addComment(sourcePr, 'the same forge thread', '100');
  addComment(sourcePr, 'source only');
  const reply = addComment(sourcePr, 'reply to the forge thread', null, sourceDuplicate);

  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/app', 0, 'src/a.ts')", [
    targetPr,
    user,
    connection,
  ]);
  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/app', 0, 'src/a.ts')", [
    sourcePr,
    user,
    connection,
  ]);
  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/lib', 0, 'src/lib.ts')", [
    sourcePr,
    user,
    connection,
  ]);

  db.run("INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, 'feature', 'Target change', '', 0)", [
    target,
  ]);
  const sourceChange = Number(
    db.run("INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, 'bug', 'Source fix', 'Fixes it', 0)", [
      source,
    ]).lastInsertRowid,
  );
  db.run('INSERT INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, 0, ?)', [
    sourceChange,
    connection,
    'acme/lib',
    'src/lib.ts',
  ]);

  mergeReviewSetData(target, source);

  expect(db.query<{ id: number }, [number]>('SELECT id FROM review_sets WHERE id = ?').get(source)).toBeNull();

  const repos = db
    .query<{ repo: string }, [number]>('SELECT repo FROM review_set_repos WHERE review_set_id = ? ORDER BY repo')
    .all(target);
  expect(repos.map((row) => row.repo)).toEqual(['acme/app', 'acme/lib']);

  const pulls = db
    .query<{ id: number }, [number]>('SELECT id FROM pull_requests WHERE review_set_id = ?')
    .all(target);
  expect(pulls.map((row) => row.id)).toEqual([targetPr]);

  const comments = db
    .query<{ body: string; parent_id: number | null; pr_id: number; id: number }, [number]>(
      'SELECT id, body, parent_id, pr_id FROM comments WHERE pr_id = ? ORDER BY id',
    )
    .all(targetPr);
  expect(comments.map((row) => row.body)).toEqual(['the same forge thread', 'source only', 'reply to the forge thread']);
  expect(comments.find((row) => row.id === reply)?.parent_id).toBe(targetDuplicate);
  expect(comments.every((row) => row.pr_id === targetPr)).toBe(true);

  const reviewed = db
    .query<{ repo: string; path: string }, [number]>(
      'SELECT repo, path FROM reviewed_files WHERE pr_id = ? ORDER BY repo, path',
    )
    .all(targetPr);
  expect(reviewed).toEqual([
    { repo: 'acme/app', path: 'src/a.ts' },
    { repo: 'acme/lib', path: 'src/lib.ts' },
  ]);

  const pullsByRepo = db
    .query<{ repo: string; forge_pr_ref: string }, [number]>(
      'SELECT repo, forge_pr_ref FROM pull_request_repos WHERE pr_id = ? ORDER BY repo',
    )
    .all(targetPr);
  expect(pullsByRepo).toEqual([
    { repo: 'acme/app', forge_pr_ref: '1' },
    { repo: 'acme/lib', forge_pr_ref: '2' },
  ]);

  const changes = db
    .query<{ title: string; position: number }, [number]>(
      'SELECT title, position FROM review_set_changes WHERE review_set_id = ? ORDER BY position',
    )
    .all(target);
  expect(changes).toEqual([
    { title: 'Target change', position: 0 },
    { title: 'Source fix', position: 1 },
  ]);
  const files = db
    .query<{ repo: string; path: string }, [number]>(
      `SELECT f.repo, f.path FROM review_set_change_files f
       JOIN review_set_changes c ON c.id = f.change_id
       WHERE c.review_set_id = ?`,
    )
    .all(target);
  expect(files).toEqual([{ repo: 'acme/lib', path: 'src/lib.ts' }]);
});

test('without an open pull request in the target, the source pull request moves over', () => {
  const target = 94_013;
  const source = 94_014;
  makeSet(target, 'Empty target');
  makeSet(source, 'Pull request source');
  addRepo(target, 'acme/target', '3');
  addRepo(source, 'acme/source', '4');
  const sourcePr = openPr(source);
  addComment(sourcePr, 'kept comment');
  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/source', 0, 'src/s.ts')", [
    sourcePr,
    user,
    connection,
  ]);

  mergeReviewSetData(target, source);

  const moved = db
    .query<{ review_set_id: number }, [number]>('SELECT review_set_id FROM pull_requests WHERE id = ?')
    .get(sourcePr);
  expect(moved?.review_set_id).toBe(target);
  const comments = db.query<{ body: string }, [number]>('SELECT body FROM comments WHERE pr_id = ?').all(sourcePr);
  expect(comments).toEqual([{ body: 'kept comment' }]);
  const reviewed = db
    .query<{ repo: string }, [number]>('SELECT repo FROM reviewed_files WHERE pr_id = ?')
    .all(sourcePr);
  expect(reviewed).toEqual([{ repo: 'acme/source' }]);
});

test('auto-created pull request sets for the same repository keep every pull request', () => {
  const target = 94_015;
  const source = 94_016;
  makeSet(target, 'Auto target', '94001:acme/app#1');
  makeSet(source, 'Auto source', '94001:acme/app#2');
  addRepo(target, 'acme/app', '1');
  addRepo(source, 'acme/app', '2');
  const targetPr = openPr(target);
  const sourcePr = openPr(source);
  db.run("INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, 'acme/app', 0, '1')", [
    targetPr,
    connection,
  ]);
  db.run("INSERT INTO pull_request_repos (pr_id, connection_id, repo, position, forge_pr_ref) VALUES (?, ?, 'acme/app', 0, '2')", [
    sourcePr,
    connection,
  ]);
  addComment(targetPr, 'target thread', '200');
  addComment(sourcePr, 'source thread', '201');
  addComment(sourcePr, 'source note');
  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/app', 0, 'src/a.ts')", [
    sourcePr,
    user,
    connection,
  ]);
  const sourceChange = Number(
    db.run("INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, 'feature', 'Second PR', '', 0)", [
      source,
    ]).lastInsertRowid,
  );
  db.run('INSERT INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, 0, ?)', [
    sourceChange,
    connection,
    'acme/app',
    'src/a.ts',
  ]);

  mergeReviewSetData(target, source);

  const repos = db
    .query<{ position: number; pull_request_ref: string }, [number]>(
      'SELECT position, pull_request_ref FROM review_set_repos WHERE review_set_id = ? ORDER BY position',
    )
    .all(target);
  expect(repos).toEqual([
    { position: 0, pull_request_ref: '1' },
    { position: 1, pull_request_ref: '2' },
  ]);

  const hints = db
    .query<{ body: string; position: number }, [number]>('SELECT body, position FROM comments WHERE pr_id = ? ORDER BY id')
    .all(targetPr);
  expect(hints).toEqual([
    { body: 'target thread', position: 0 },
    { body: 'source thread', position: 1 },
    { body: 'source note', position: 1 },
  ]);

  const reviewed = db
    .query<{ position: number; path: string }, [number]>('SELECT position, path FROM reviewed_files WHERE pr_id = ?')
    .all(targetPr);
  expect(reviewed).toEqual([{ position: 1, path: 'src/a.ts' }]);

  const pulls = db
    .query<{ position: number; forge_pr_ref: string }, [number]>(
      'SELECT position, forge_pr_ref FROM pull_request_repos WHERE pr_id = ? ORDER BY position',
    )
    .all(targetPr);
  expect(pulls).toEqual([
    { position: 0, forge_pr_ref: '1' },
    { position: 1, forge_pr_ref: '2' },
  ]);

  const files = db
    .query<{ position: number }, [number]>(
      `SELECT f.position FROM review_set_change_files f
       JOIN review_set_changes c ON c.id = f.change_id
       WHERE c.review_set_id = ?`,
    )
    .all(target);
  expect(files).toEqual([{ position: 1 }]);

  // The consolidated set is no longer a single tracked pull request, so the
  // automatic sync must not delete it when that pull request closes.
  const autoKey = db.query<{ auto_pr_key: string | null }, [number]>('SELECT auto_pr_key FROM review_sets WHERE id = ?').get(target);
  expect(autoKey?.auto_pr_key).toBeNull();
});

test('a pull request review set folds into a pattern-based one', () => {
  const target = 94_017;
  const source = 94_018;
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'Pattern target', 'pattern', '^feature-', 'main')",
    [target, user],
  );
  makeSet(source, 'Pull request source');
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/web', 0, NULL, 'main', NULL)",
    [target, connection],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/app', 0, 'feature-1', 'main', '1')",
    [source, connection],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/app', 1, 'feature-2', 'main', '2')",
    [source, connection],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/lib', 0, 'feature-3', 'main', '3')",
    [source, connection],
  );
  const sourcePr = openPr(source);
  for (const [body, position] of [
    ['first pull request', 0],
    ['second pull request', 1],
    ['library pull request', 0],
  ] as const) {
    db.run(
      "INSERT INTO comments (pr_id, body, connection_id, repo, position, path, line, side) VALUES (?, ?, ?, ?, ?, 'src/a.ts', 1, 'additions')",
      [sourcePr, body, connection, body === 'library pull request' ? 'acme/lib' : 'acme/app', position],
    );
  }
  db.run("INSERT INTO reviewed_files (pr_id, user_id, connection_id, repo, position, path) VALUES (?, ?, ?, 'acme/app', 1, 'src/a.ts')", [
    sourcePr,
    user,
    connection,
  ]);
  const sourceChange = Number(
    db.run("INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, 'feature', 'Second PR', '', 0)", [
      source,
    ]).lastInsertRowid,
  );
  db.run('INSERT INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, 1, ?)', [
    sourceChange,
    connection,
    'acme/app',
    'src/a.ts',
  ]);

  mergeReviewSetData(target, source);

  const repos = db
    .query<{ repo: string; position: number; branch: string | null; pull_request_ref: string | null }, [number]>(
      'SELECT repo, position, branch, pull_request_ref FROM review_set_repos WHERE review_set_id = ? ORDER BY repo, position',
    )
    .all(target);
  expect(repos).toEqual([
    { repo: 'acme/app', position: 0, branch: 'feature-2', pull_request_ref: '2' },
    { repo: 'acme/lib', position: 0, branch: 'feature-3', pull_request_ref: '3' },
    { repo: 'acme/web', position: 0, branch: null, pull_request_ref: null },
  ]);

  const comments = db
    .query<{ body: string; position: number }, [number]>('SELECT body, position FROM comments WHERE pr_id = ? ORDER BY id')
    .all(sourcePr);
  expect(comments).toEqual([
    { body: 'first pull request', position: 0 },
    { body: 'second pull request', position: 0 },
    { body: 'library pull request', position: 0 },
  ]);
  const reviewed = db
    .query<{ position: number }, [number]>("SELECT position FROM reviewed_files WHERE pr_id = ? AND repo = 'acme/app'")
    .all(sourcePr);
  expect(reviewed).toEqual([{ position: 0 }]);
  const files = db
    .query<{ position: number }, [number]>(
      `SELECT f.position FROM review_set_change_files f
       JOIN review_set_changes c ON c.id = f.change_id
       WHERE c.review_set_id = ?`,
    )
    .all(target);
  expect(files).toEqual([{ position: 0 }]);
});

test('a stack folds into a per-repository review set as one branch', () => {
  const target = 94_019;
  const source = 94_020;
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'Per-repo target', 'per-repo', '', 'main')",
    [target, user],
  );
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, 'Stack source', 'stack', '', 'develop')",
    [source, user],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/app', 0, 'feature-a', NULL, NULL)",
    [source, connection],
  );
  db.run(
    "INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, 'acme/app', 1, 'feature-b', NULL, NULL)",
    [source, connection],
  );
  const sourcePr = openPr(source);
  db.run(
    "INSERT INTO comments (pr_id, body, connection_id, repo, position, path, line, side) VALUES (?, 'top layer note', ?, 'acme/app', 1, 'src/a.ts', 1, 'additions')",
    [sourcePr, connection],
  );

  mergeReviewSetData(target, source);

  const repos = db
    .query<{ position: number; branch: string | null; target_branch: string | null }, [number]>(
      'SELECT position, branch, target_branch FROM review_set_repos WHERE review_set_id = ?',
    )
    .all(target);
  expect(repos).toEqual([{ position: 0, branch: 'feature-b', target_branch: 'develop' }]);
  const comments = db.query<{ position: number }, [number]>('SELECT position FROM comments WHERE pr_id = ?').all(sourcePr);
  expect(comments).toEqual([{ position: 0 }]);
});
