import { expect, test } from 'bun:test';
import { deleteIdentity, passwordLogin } from './providers';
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
