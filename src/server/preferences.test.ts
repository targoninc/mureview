import { describe, expect, test } from 'bun:test';
import { publicUser } from './auth/session';
import { type UserRow, db } from './db';
import { updatePreferences, updateProfile } from './preferences';
import type { Ctx } from './router';

function addUser(name: string): number {
  const inserted = db.run('INSERT INTO users (name) VALUES (?)', [name]);
  return Number(inserted.lastInsertRowid);
}

function userRow(id: number): UserRow {
  return db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(id)!;
}

function userCtx(userId: number, body: unknown): Ctx {
  const url = new URL('http://localhost/api/me/preferences');
  return {
    req: new Request(url, { method: 'PUT', body: JSON.stringify(body) }),
    url,
    path: '/api/me/preferences',
    params: {},
    user: userRow(userId),
  };
}

describe('updatePreferences', () => {
  test('boolean preferences default to off', () => {
    const id = addUser('pref-default');
    expect(publicUser(userRow(id))).toMatchObject({ autoMarkViewed: false, hideViewedFiles: false, returnAfterMerge: false });
  });

  test('boolean preferences are saved and read back', async () => {
    const id = addUser('pref-toggle');
    await updatePreferences(userCtx(id, { autoMarkViewed: true, hideViewedFiles: true, returnAfterMerge: true }));
    expect(publicUser(userRow(id))).toMatchObject({ autoMarkViewed: true, hideViewedFiles: true, returnAfterMerge: true });

    await updatePreferences(userCtx(id, { autoMarkViewed: false }));
    expect(publicUser(userRow(id))).toMatchObject({ autoMarkViewed: false, hideViewedFiles: true });
  });

  test('rejects non-boolean preference values', async () => {
    const id = addUser('pref-invalid');
    await expect(updatePreferences(userCtx(id, { hideViewedFiles: 'yes' }))).rejects.toThrow('"hideViewedFiles" must be a boolean.');
    expect(publicUser(userRow(id)).hideViewedFiles).toBe(false);
  });

  test('the theme defaults to GitHub and only accepts known themes', async () => {
    const id = addUser('pref-theme');
    expect(publicUser(userRow(id)).theme).toBe('github');

    await updatePreferences(userCtx(id, { theme: 'shadcn' }));
    expect(publicUser(userRow(id)).theme).toBe('shadcn');

    await expect(updatePreferences(userCtx(id, { theme: 'solarized' }))).rejects.toThrow('Unknown theme');
    expect(publicUser(userRow(id)).theme).toBe('shadcn');
  });

  test('the harness defaults to None and only accepts known harnesses', async () => {
    const id = addUser('pref-harness');
    expect(publicUser(userRow(id)).harness).toBe('none');

    await updatePreferences(userCtx(id, { harness: 'vscode' }));
    expect(publicUser(userRow(id)).harness).toBe('vscode');

    await expect(updatePreferences(userCtx(id, { harness: 'emacs' }))).rejects.toThrow('Unknown harness');
    expect(publicUser(userRow(id)).harness).toBe('vscode');
  });

  test('monospace fonts still save through the same route', async () => {
    const id = addUser('pref-font');
    await updatePreferences(userCtx(id, { monoFont: 'fira-code' }));
    expect(userRow(id).mono_font).toBe('fira-code');
    await expect(updatePreferences(userCtx(id, { monoFont: 'comic-sans' }))).rejects.toThrow('Unknown monospace font.');
  });

  test('the diff font size defaults to 15 and only accepts the offered sizes', async () => {
    const id = addUser('pref-size');
    expect(publicUser(userRow(id)).diffFontSize).toBe(15);

    await updatePreferences(userCtx(id, { diffFontSize: 18 }));
    expect(publicUser(userRow(id)).diffFontSize).toBe(18);

    await expect(updatePreferences(userCtx(id, { diffFontSize: 99 }))).rejects.toThrow('diff font size');
    await expect(updatePreferences(userCtx(id, { diffFontSize: '18' }))).rejects.toThrow('diff font size');
    expect(publicUser(userRow(id)).diffFontSize).toBe(18);

    expect(publicUser(userRow(id)).commentFontSize).toBe(16);
    await updatePreferences(userCtx(id, { commentFontSize: 13 }));
    expect(publicUser(userRow(id)).commentFontSize).toBe(13);
    await expect(updatePreferences(userCtx(id, { commentFontSize: 99 }))).rejects.toThrow('comment font size');
  });
});

test('keybind overrides save, read back, and reject invalid or duplicate shortcuts', async () => {
  const id = addUser('pref-keybinds');
  await updatePreferences(userCtx(id, { keybinds: { 'previous-file': 'Ctrl+Alt+P' } }));
  expect(publicUser(userRow(id)).keybinds).toEqual({ 'previous-file': 'Ctrl+Alt+P' });

  await expect(updatePreferences(userCtx(id, { keybinds: { 'previous-file': 'not a shortcut' } }))).rejects.toThrow(
    'valid keyboard combination',
  );
  await expect(
    updatePreferences(userCtx(id, { keybinds: { 'next-file': 'Mod+Shift+ArrowUp' } })),
  ).rejects.toThrow('assigned to more than one action');

  await updatePreferences(userCtx(id, { keybinds: {} }));
  expect(publicUser(userRow(id)).keybinds).toEqual({});
});

test('the auto review sets toggle saves and clears the sets it created', async () => {
  const id = addUser('pref-auto-sets');
  expect(publicUser(userRow(id)).autoReviewSets).toBe(false);

  await updatePreferences(userCtx(id, { autoReviewSets: true }));
  expect(publicUser(userRow(id)).autoReviewSets).toBe(true);

  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch, auto_pr_key) VALUES (91001, ?, 'Auto', 'pull-requests', '', 'main', '1:acme/app#7')",
    [id],
  );
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (91002, ?, 'Manual', 'pattern', '', 'main')",
    [id],
  );

  await updatePreferences(userCtx(id, { autoReviewSets: false }));
  expect(publicUser(userRow(id)).autoReviewSets).toBe(false);
  const names = db.query<{ name: string }, [number]>('SELECT name FROM review_sets WHERE owner_id = ? ORDER BY name').all(id);
  expect(names.map((row) => row.name)).toEqual(['Manual']);
});

test('profile nickname and avatar save and validate', async () => {
  const id = addUser('profile');
  const profileCtx = (body: unknown): Ctx => {
    const url = new URL('http://localhost/api/me/profile');
    return {
      req: new Request(url, { method: 'PUT', body: JSON.stringify(body) }),
      url,
      path: '/api/me/profile',
      params: {},
      user: userRow(id),
    };
  };

  await updateProfile(profileCtx({ name: 'Ada', avatarUrl: 'https://example.com/ada.png' }));
  expect(publicUser(userRow(id))).toMatchObject({ name: 'Ada', avatarUrl: 'https://example.com/ada.png' });

  await expect(updateProfile(profileCtx({ name: '   ' }))).rejects.toThrow('Enter a nickname.');
  await expect(updateProfile(profileCtx({ name: 'Ada', avatarUrl: 'javascript:alert(1)' }))).rejects.toThrow(
    'http or https',
  );

  await updateProfile(profileCtx({ name: 'Ada', avatarUrl: '' }));
  expect(publicUser(userRow(id)).avatarUrl).toBe('');
});
