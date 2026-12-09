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
    },
    {
      category: 'bug',
      title: 'Fix rounding',
      description: '',
      files: [{ connectionId: 7, repo: 'acme/app', position: 0, path: 'src/round.ts' }],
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
    },
  ]);
  const replaced = listChanges(reviewSet);
  expect(replaced).toHaveLength(1);
  expect(replaced[0]!.category).toBe('docs');
  expect(replaced[0]!.files).toEqual([]);
});
