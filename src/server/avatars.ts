import { createHash } from 'node:crypto';
import { connectionOrMatching, userById } from './auth/identities';
import { publicUser, requireUser } from './auth/session';
import { config } from './config';
import { db } from './db';
import { clientFor } from './forges';
import { HttpError, json } from './http';
import type { Ctx } from './router';

const cacheMax = 200;
const cacheTtl = 60 * 60 * 1000;
const cache = new Map<string, { contentType: string; body: Buffer; at: number }>();

function imageResponse(contentType: string, body: Buffer): Response {
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=600',
      'Content-Length': String(body.length),
    },
  });
}

/**
 * Serves avatars that live behind forge authentication. Only URLs on the
 * connection's own host are fetched, so this cannot be used as an open proxy.
 */
export async function forgeAvatarRoute(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const connectionId = Number(ctx.url.searchParams.get('connectionId'));
  const raw = ctx.url.searchParams.get('url') ?? '';
  // On shared review sets the comment's avatar belongs to the owner's
  // connection; fall back to the viewer's matching connection, which is what
  // they also need to post comments with.
  const connection = Number.isInteger(connectionId) ? connectionOrMatching(user.id, connectionId) : null;
  if (!connection) throw new HttpError(404, 'Connection not found');

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'Invalid avatar URL');
  }
  const base = new URL(connection.base_url);
  if (url.host !== base.host || url.protocol !== base.protocol) {
    throw new HttpError(400, 'Avatar URL is not hosted on the connection host');
  }

  const key = `${connection.id}:${url.toString()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < cacheTtl) return imageResponse(hit.contentType, hit.body);

  const image = await clientFor(connection).fetchAvatar(url.toString());
  if (!image) throw new HttpError(404, 'Avatar not available');

  cache.set(key, { ...image, at: Date.now() });
  while (cache.size > cacheMax) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return imageResponse(image.contentType, image.body);
}

const maxAvatarBytes = 10 * 1024 * 1024;
const avatarTypes = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/avif']);

/** Stores a profile avatar as binary and points the user at it. */
export async function uploadAvatar(ctx: Ctx): Promise<Response> {
  const user = requireUser(ctx);
  const type = (ctx.req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!avatarTypes.has(type)) {
    throw new HttpError(400, 'Upload a PNG, JPEG, WebP, GIF, or AVIF image.');
  }
  const declared = Number(ctx.req.headers.get('content-length') ?? 0);
  if (declared > maxAvatarBytes) throw new HttpError(413, 'Avatars can be at most 10 MB.');
  const buffer = Buffer.from(await ctx.req.arrayBuffer());
  if (buffer.length === 0) throw new HttpError(400, 'The image is empty.');
  if (buffer.length > maxAvatarBytes) throw new HttpError(413, 'Avatars can be at most 10 MB.');

  db.run(
    `INSERT INTO user_avatars (user_id, mime_type, data, updated_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET mime_type = excluded.mime_type, data = excluded.data, updated_at = datetime('now')`,
    [user.id, type, buffer],
  );
  const version = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  const url = `${config.baseUrl}${config.basePath}/api/user-avatar/${user.id}?v=${version}`;
  db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, user.id]);
  return json({ user: publicUser(userById(user.id)!) });
}

export function deleteAvatar(ctx: Ctx): Response {
  const user = requireUser(ctx);
  db.run('DELETE FROM user_avatars WHERE user_id = ?', [user.id]);
  db.run("UPDATE users SET avatar_url = '' WHERE id = ?", [user.id]);
  return json({ user: publicUser(userById(user.id)!) });
}

/** Serves a user's uploaded avatar. Signed-in viewers see it on shared sets. */
export function userAvatarRoute(ctx: Ctx): Response {
  requireUser(ctx);
  const id = Number(ctx.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Avatar not found');
  const avatar = db
    .query<{ mime_type: string; data: Uint8Array }, [number]>('SELECT mime_type, data FROM user_avatars WHERE user_id = ?')
    .get(id);
  if (!avatar) throw new HttpError(404, 'Avatar not found');
  return new Response(new Uint8Array(avatar.data), {
    headers: {
      'Content-Type': avatar.mime_type,
      'Content-Length': String(avatar.data.byteLength),
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
