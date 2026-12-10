import { afterAll, expect, test } from 'bun:test';
import { type UserRow, db } from './db';
import { readableReviewSets } from './reviewSets';

const user = Number(db.run("INSERT INTO users (name) VALUES ('updated-user')").lastInsertRowid);
const userRow = db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(user)!;
const reviewSet = Number(
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch, created_at) VALUES (93010, ?, 'Updated', 'pull-requests', '', 'main', '2026-01-01 00:00:00')",
    [user],
  ).lastInsertRowid,
);

afterAll(() => {
  db.run('DELETE FROM review_sets WHERE id = 93010');
  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('the review set list reports the latest notes or comment as updated', async () => {
  let sets = await readableReviewSets(userRow);
  expect(sets.reviewSets[0]!.updatedAt).toBe('2026-01-01 00:00:00');

  db.run(
    "INSERT INTO review_set_changes (review_set_id, category, title, created_at) VALUES (?, 'feature', 'Note', '2026-02-01 10:00:00')",
    [reviewSet],
  );
  const pr = Number(
    db.run("INSERT INTO pull_requests (review_set_id, created_at) VALUES (?, '2026-01-05 00:00:00')", [reviewSet]).lastInsertRowid,
  );
  db.run("INSERT INTO comments (pr_id, body, created_at) VALUES (?, 'hello', '2026-03-01 09:00:00')", [pr]);

  sets = await readableReviewSets(userRow);
  expect(sets.reviewSets[0]!.updatedAt).toBe('2026-03-01 09:00:00');
});
