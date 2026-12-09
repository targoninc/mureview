import { afterAll, expect, test } from 'bun:test';
import { db } from './db';
import { listChanges, setChanges } from './changes';

const user = Number(db.run("INSERT INTO users (name) VALUES ('changes-user')").lastInsertRowid);
const reviewSet = Number(
  db.run(
    "INSERT INTO review_sets (owner_id, name, mode, branch_regex, target_branch) VALUES (?, 'Changes', 'pattern', '^feature$', 'main')",
    [user],
  ).lastInsertRowid,
);

afterAll(() => {
  db.run('DELETE FROM review_sets WHERE id = ?', [reviewSet]);
  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('change descriptions are replaced and keep their file assignments', () => {
  setChanges(reviewSet, [
    {
      category: 'feature',
      title: 'Add royalty splits',
      description: 'Splits royalties by contributor.',
      files: [
        { connectionId: 7, repo: 'acme/app', position: 0, path: 'src/royalty.ts' },
        { connectionId: 7, repo: 'acme/app', position: 1, path: 'src/royalty.ts' },
      ],
      images: [],
    },
    {
      category: 'bug',
      title: 'Fix rounding',
      description: '',
      files: [{ connectionId: 7, repo: 'acme/app', position: 0, path: 'src/round.ts' }],
      images: [],
    },
  ]);

  const changes = listChanges(reviewSet);
  expect(changes.map((change) => [change.category, change.title])).toEqual([
    ['feature', 'Add royalty splits'],
    ['bug', 'Fix rounding'],
  ]);
  expect(changes[0]!.files).toEqual([
    { connectionId: 7, repo: 'acme/app', position: 0, path: 'src/royalty.ts' },
    { connectionId: 7, repo: 'acme/app', position: 1, path: 'src/royalty.ts' },
  ]);

  setChanges(reviewSet, [
    {
      category: 'docs',
      title: 'Document royalties',
      description: '',
      files: [],
      images: [],
    },
  ]);
  const replaced = listChanges(reviewSet);
  expect(replaced).toHaveLength(1);
  expect(replaced[0]!.category).toBe('docs');
  expect(replaced[0]!.files).toEqual([]);
});

test('change pictures are stored with a change and replaced with it', () => {
  setChanges(reviewSet, [
    {
      category: 'feature',
      title: 'With picture',
      description: '',
      files: [],
      images: [{ mimeType: 'image/png', data: new Uint8Array([137, 80, 78, 71]) }],
    },
  ]);
  expect(listChanges(reviewSet)[0]!.images).toEqual([{ mimeType: 'image/png' }]);
  const stored = db
    .query<{ data: Uint8Array }, [number]>(
      `SELECT i.data FROM review_set_change_images i
       JOIN review_set_changes c ON c.id = i.change_id
       WHERE c.review_set_id = ?`,
    )
    .get(reviewSet);
  expect([...(stored?.data ?? [])]).toEqual([137, 80, 78, 71]);

  setChanges(reviewSet, [{ category: 'docs', title: 'No picture', description: '', files: [], images: [] }]);
  const remaining = db
    .query<{ count: number }, [number]>(
      `SELECT COUNT(*) AS count FROM review_set_change_images i
       JOIN review_set_changes c ON c.id = i.change_id
       WHERE c.review_set_id = ?`,
    )
    .get(reviewSet);
  expect(remaining?.count).toBe(0);
});
