import { createHash } from 'node:crypto';
import type { User } from '../../shared/types';
import { harnessOption } from '../../shared/harnesses';
import { uiThemeOption } from '../../shared/themes';
import { constants, config } from '../config';
import { randomToken } from '../crypto';
import { type UserRow, db } from '../db';
import { HttpError, clearCookie, parseCookies, setCookie } from '../http';
import type { Ctx } from '../router';

function keybindOverrides(value: string): Record<string, string> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

export function publicUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    avatarUrl: row.avatar_url,
    monoFont: row.mono_font ?? null,
    theme: uiThemeOption(row.theme).id,
    harness: harnessOption(row.harness).id,
    diffFontSize: row.diff_font_size,
    commentFontSize: row.comment_font_size,
    autoMarkViewed: row.auto_mark_viewed === 1,
    hideViewedFiles: row.hide_viewed_files === 1,
    returnAfterMerge: row.return_after_merge === 1,
    autoReviewSets: row.auto_review_sets === 1,
    keybinds: keybindOverrides(row.keybinds),
  };
}

function sessionTokenHash(token: string): string {
  return `sha256:${createHash('sha256').update(token).digest('hex')}`;
}

export function getSessionUser(req: Request): UserRow | null {
  const token = parseCookies(req.headers.get('cookie'))[constants.sessionCookie];
  if (!token) return null;
  return (
    db
      .query<UserRow, [string, string]>(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE ((s.token NOT LIKE 'sha256:%' AND s.token = ?) OR s.token = ?)
           AND s.expires_at > datetime('now')`,
      )
      .get(token, sessionTokenHash(token)) ?? null
  );
}

export function requireUser(ctx: Ctx): UserRow {
  if (!ctx.user) throw new HttpError(401, 'Sign in to continue.');
  return ctx.user;
}

/** The sign-in method (identity) the request's session was created with. */
export function getSessionIdentityId(req: Request): number | null {
  const token = parseCookies(req.headers.get('cookie'))[constants.sessionCookie];
  if (!token) return null;
  return (
    db
      .query<{ identity_id: number | null }, [string, string]>(
        `SELECT identity_id FROM sessions
         WHERE ((token NOT LIKE 'sha256:%' AND token = ?) OR token = ?)
           AND expires_at > datetime('now')`,
      )
      .get(token, sessionTokenHash(token))?.identity_id ?? null
  );
}

export const cookiePath = () => config.basePath || '/';
export const isSecure = () => config.baseUrl.startsWith('https');

export function startSession(userId: number, identityId: number | null = null): string {
  const token = randomToken();
  db.run(`INSERT INTO sessions (token, user_id, identity_id, expires_at) VALUES (?, ?, ?, datetime('now', ?))`, [
    sessionTokenHash(token),
    userId,
    identityId,
    `+${constants.sessionDays} days`,
  ]);
  return setCookie(constants.sessionCookie, token, {
    path: cookiePath(),
    httpOnly: true,
    secure: isSecure(),
    maxAge: constants.sessionDays * 86400,
  });
}

export function endSession(req: Request): string {
  const token = parseCookies(req.headers.get('cookie'))[constants.sessionCookie];
  if (token) db.run('DELETE FROM sessions WHERE token = ? OR token = ?', [token, sessionTokenHash(token)]);
  return clearCookie(constants.sessionCookie, cookiePath(), isSecure());
}
