import { afterAll, expect, test } from 'bun:test';
import { connectionDeletionPreview, deleteConnection, deleteIdentity, passwordLogin, updateAdoToken } from './providers';
import { db } from '../db';
import type { Ctx } from '../router';

// The test preload's v9 schema predates identities; the login query needs it.
db.exec(`
  CREATE TABLE IF NOT EXISTS identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    password_hash TEXT,
    UNIQUE (provider, subject)
  )
`);

function loginRequest(email: string, password: string): Ctx {
  const url = new URL('http://localhost/api/auth/login');
  return {
    req: new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    }),
    url,
    path: '/api/auth/login',
    params: {},
    user: null,
  };
}

test('password login stops after repeated failures for one email', async () => {
  const email = `rate-${Date.now()}@example.com`;
  for (let attempt = 0; attempt < 10; attempt++) {
    await expect(passwordLogin(loginRequest(email, 'wrong-password'))).rejects.toMatchObject({ status: 401 });
  }
  await expect(passwordLogin(loginRequest(email, 'wrong-password'))).rejects.toMatchObject({ status: 429 });
});

test('a user can remove sign-in methods but never the last one', () => {
  const user = db.run("INSERT INTO users (name) VALUES ('sign-ins')").lastInsertRowid;
  const add = (provider: string, subject: string) =>
    Number(
      db.run('INSERT INTO identities (user_id, provider, subject, display_name) VALUES (?, ?, ?, ?)', [
        user,
        provider,
        subject,
        subject,
      ]).lastInsertRowid,
    );
  const email = add('email', 'sign-ins@example.com');
  const github = add('github', 'sign-ins-github');
  const ctx = (id: number) => {
    const url = new URL(`http://localhost/api/identities/${id}`);
    return {
      req: new Request(url, { method: 'DELETE' }),
      url,
      path: `/api/identities/${id}`,
      params: { id: String(id) },
      user: db.query<{ id: number }, [number]>('SELECT * FROM users WHERE id = ?').get(Number(user))!,
    } as unknown as Ctx;
  };

  expect(() => deleteIdentity(ctx(email))).not.toThrow();
  expect(db.query<{ count: number }, [number]>('SELECT COUNT(*) AS count FROM identities WHERE user_id = ?').get(Number(user))?.count).toBe(1);
  expect(() => deleteIdentity(ctx(github))).toThrow('Keep at least one sign-in method so you can sign in again.');
});

function tokenCtx(userId: number, connectionId: number, token: string): Ctx {
  const url = new URL(`http://localhost/api/connections/${connectionId}/token`);
  return {
    req: new Request(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
    url,
    path: `/api/connections/${connectionId}/token`,
    params: { id: String(connectionId) },
    user: db.query<{ id: number }, [number]>('SELECT * FROM users WHERE id = ?').get(userId)!,
  } as unknown as Ctx;
}

test('an Azure DevOps connection accepts a replacement token and account', async () => {
  const user = Number(db.run("INSERT INTO users (name) VALUES ('ado-user')").lastInsertRowid);
  const connection = Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'ado', 'https://dev.azure.com/acme', 'old-token', 'old-account')",
      [user],
    ).lastInsertRowid,
  );
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/_apis/connectionData')) {
      return Response.json({ authenticatedUser: { id: 'u1', providerDisplayName: 'Ada', customDisplayName: 'ada' } });
    }
    if (url.includes('/_apis/projects')) return Response.json({ value: [] });
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const response = await updateAdoToken(tokenCtx(user, connection, 'new-token'));
    expect(response.status).toBe(200);
    const row = db
      .query<{ access_token: string; login: string }, [number]>('SELECT access_token, login FROM forge_connections WHERE id = ?')
      .get(connection)!;
    expect(row.access_token).not.toBe('old-token');
    expect(row.login).toBe('ada');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('only Azure DevOps connections accept a new personal access token', async () => {
  const user = Number(db.run("INSERT INTO users (name) VALUES ('ado-user-2')").lastInsertRowid);
  const connection = Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'github', 'https://github.example', 'token', 'ada')",
      [user],
    ).lastInsertRowid,
  );
  await expect(updateAdoToken(tokenCtx(user, connection, 'new-token'))).rejects.toThrow(
    'Only Azure DevOps connections use personal access tokens.',
  );
});

afterAll(() => {
  db.run("DELETE FROM forge_connections WHERE user_id IN (SELECT id FROM users WHERE name IN ('ado-user', 'ado-user-2'))");
  db.run("DELETE FROM users WHERE name IN ('ado-user', 'ado-user-2')");
});

function connectionCtx(userId: number, connectionId: number, method = 'DELETE', action = ''): Ctx {
  const url = new URL(`http://localhost/api/connections/${connectionId}${action}`);
  return {
    req: new Request(url, { method }),
    url,
    path: url.pathname,
    params: { id: String(connectionId) },
    user: db.query<{ id: number }, [number]>('SELECT * FROM users WHERE id = ?').get(userId)!,
  } as unknown as Ctx;
}

function addConnection(userId: number, login: string): number {
  return Number(
    db.run(
      "INSERT INTO forge_connections (user_id, kind, base_url, access_token, login) VALUES (?, 'github', 'https://github.com', 'token', ?)",
      [userId, login],
    ).lastInsertRowid,
  );
}

function addSet(userId: number, id: number, name: string): void {
  db.run(
    "INSERT INTO review_sets (id, owner_id, name, mode, branch_regex, target_branch) VALUES (?, ?, ?, 'pull-requests', '', 'main')",
    [id, userId, name],
  );
}

function addRepo(setId: number, connectionId: number): void {
  db.run(
    'INSERT INTO review_set_repos (review_set_id, connection_id, repo, position, branch, target_branch, pull_request_ref) VALUES (?, ?, ?, 0, ?, ?, ?)',
    [setId, connectionId, `acme/repo-${connectionId}`, 'feature', 'main', '7'],
  );
}

test('deleting a connection keeps review sets that still have repositories', () => {
  const user = Number(db.run("INSERT INTO users (name) VALUES ('disconnect-user')").lastInsertRowid);
  const connectionA = addConnection(user, 'account-a');
  const connectionB = addConnection(user, 'account-b');
  addSet(user, 93001, 'Kept set');
  db.run("UPDATE review_sets SET auto_pr_key = ? WHERE id = 93001", [`${connectionA}:acme/repo#7`]);
  addRepo(93001, connectionA);
  addRepo(93001, connectionB);

  expect(deleteConnection(connectionCtx(user, connectionA)).status).toBe(200);
  expect(
    db.query<{ auto_pr_key: string | null }, []>('SELECT auto_pr_key FROM review_sets WHERE id = 93001').get(),
  ).toEqual({ auto_pr_key: null });
  expect(
    db.query<{ connection_id: number }, []>('SELECT connection_id FROM review_set_repos WHERE review_set_id = 93001').all(),
  ).toEqual([{ connection_id: connectionB }]);

  db.run('DELETE FROM review_sets WHERE id = 93001');
  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('a review set left with no repositories is deleted', () => {
  const user = Number(db.run("INSERT INTO users (name) VALUES ('orphan-user')").lastInsertRowid);
  const connection = addConnection(user, 'account-c');
  addSet(user, 93002, 'Orphan set');
  addRepo(93002, connection);

  expect(deleteConnection(connectionCtx(user, connection)).status).toBe(200);
  expect(db.query('SELECT id FROM review_sets WHERE id = 93002').get()).toBeNull();

  db.run('DELETE FROM users WHERE id = ?', [user]);
});

test('the deletion preview counts orphaned sets and their local-only data', () => {
  const user = Number(db.run("INSERT INTO users (name) VALUES ('preview-user')").lastInsertRowid);
  const connection = addConnection(user, 'account-d');
  const other = addConnection(user, 'account-e');

  addSet(user, 93003, 'Set with notes');
  addRepo(93003, connection);
  db.run("INSERT INTO review_set_changes (review_set_id, category, title) VALUES (93003, 'feature', 'Notes')");

  addSet(user, 93004, 'Set with a local comment');
  addRepo(93004, connection);
  const pr = Number(db.run('INSERT INTO pull_requests (review_set_id) VALUES (93004)').lastInsertRowid);
  db.run("INSERT INTO comments (pr_id, connection_id, repo, path, line, side, body) VALUES (?, ?, 'acme/repo', 'src/a.ts', 1, 'additions', 'local')", [pr, connection]);

  addSet(user, 93005, 'Kept set');
  addRepo(93005, other);

  const preview = (connectionDeletionPreview(connectionCtx(user, connection, 'GET', '/deletion-preview')) as Response).json() as Promise<{
    reviewSets: number;
    reviewSetsWithLocalData: number;
  }>;
  return preview.then((value) => {
    expect(value).toEqual({ reviewSets: 2, reviewSetsWithLocalData: 2 });
    db.run('DELETE FROM review_sets WHERE id IN (93003, 93004, 93005)');
    db.run('DELETE FROM users WHERE id = ?', [user]);
  });
});
