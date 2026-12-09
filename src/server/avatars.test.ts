import { afterAll, expect, test } from 'bun:test';
import { db } from './db';
import { deleteAvatar, uploadAvatar, userAvatarRoute } from './avatars';
import type { Ctx } from './router';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n1cAAAAASUVORK5CYII=',
  'base64',
);
const userId = Number(db.run("INSERT INTO users (name) VALUES ('avatar-user')").lastInsertRowid);
const user = db.query<{ id: number }, [number]>('SELECT * FROM users WHERE id = ?').get(userId)!;

function ctx(path: string, body?: Buffer): Ctx {
  const url = new URL(`http://localhost${path}`);
  return {
    req: new Request(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'image/png' } : {},
      body: body ? new Uint8Array(body) : undefined,
    }),
    url,
    path,
    params: { id: String(userId) },
    user: user as Ctx['user'],
  };
}

afterAll(() => {
  db.run('DELETE FROM users WHERE id = ?', [userId]);
});

test('uploaded avatars are stored as binary and served back', async () => {
  const response = await uploadAvatar(ctx('/api/me/avatar', png));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { user: { avatarUrl: string } };
  expect(body.user.avatarUrl).toContain(`/api/user-avatar/${userId}?v=`);

  const stored = db
    .query<{ mime_type: string; data: Uint8Array }, [number]>('SELECT mime_type, data FROM user_avatars WHERE user_id = ?')
    .get(userId);
  expect(stored?.mime_type).toBe('image/png');
  expect(Buffer.from(stored!.data).equals(png)).toBe(true);

  const served = userAvatarRoute(ctx(`/api/user-avatar/${userId}`));
  expect(served.status).toBe(200);
  expect(served.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await served.arrayBuffer()).equals(png)).toBe(true);
});

test('removing an avatar deletes its binary and clears the URL', () => {
  const response = deleteAvatar(ctx('/api/me/avatar'));
  expect(response.status).toBe(200);
  expect(db.query<{ count: number }, [number]>('SELECT COUNT(*) AS count FROM user_avatars WHERE user_id = ?').get(userId)?.count).toBe(0);
  expect(db.query<{ avatar_url: string }, [number]>('SELECT avatar_url FROM users WHERE id = ?').get(userId)?.avatar_url).toBe('');
});

test('avatars over 10 MB are rejected', async () => {
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
  await expect(uploadAvatar(ctx('/api/me/avatar', oversized))).rejects.toThrow('10 MB');
});
