import { expect, test } from 'bun:test';
import { db } from '../db';
import { getSessionIdentityId, getSessionUser, startSession } from './session';

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    identity_id INTEGER,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

test('new session tokens are stored hashed and legacy tokens still work', () => {
  const cookie = startSession(1, 42);
  const token = /mureview_sid=([^;]+)/.exec(cookie)?.[1];
  expect(token).toBeTruthy();
  const stored = db.query<{ token: string }, []>('SELECT token FROM sessions WHERE user_id = 1 ORDER BY rowid DESC LIMIT 1').get();
  expect(stored?.token.startsWith('sha256:')).toBe(true);
  const request = new Request('http://localhost/', { headers: { cookie: `mureview_sid=${token}` } });
  expect(getSessionUser(request)?.id).toBe(1);
  expect(getSessionIdentityId(request)).toBe(42);

  db.run("INSERT INTO sessions (token, user_id, expires_at) VALUES ('legacy-token', 1, datetime('now', '+1 day'))");
  const legacy = new Request('http://localhost/', { headers: { cookie: 'mureview_sid=legacy-token' } });
  expect(getSessionUser(legacy)?.id).toBe(1);
  expect(getSessionIdentityId(legacy)).toBeNull();
});
