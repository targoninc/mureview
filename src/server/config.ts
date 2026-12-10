import { join } from 'node:path';

const port = Number(process.env.PORT ?? 8081);
const distDir = process.env.DIST_DIR ?? join(process.cwd(), 'dist');
const baseUrl = (process.env.BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');

export const config = {
  port,
  baseUrl,
  basePath: new URL(baseUrl).pathname.replace(/\/+$/, ''),
  dbPath: process.env.DATABASE_PATH ?? 'data/mureview.db',
  githubClientId: process.env.GITHUB_CLIENT_ID ?? '',
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
  // Optional full callback URL override, e.g. when the OAuth app has a legacy
  // URL registered. Defaults to ${BASE_URL}/api/auth/callback/github.
  githubRedirectUri: (process.env.GITHUB_REDIRECT_URI ?? '').replace(/\/+$/, ''),
  entraClientId: process.env.ENTRA_CLIENT_ID ?? '',
  entraClientSecret: process.env.ENTRA_CLIENT_SECRET ?? '',
  // 'common' allows work, school and personal Microsoft accounts.
  entraTenant: process.env.ENTRA_TENANT ?? 'common',
  sessionSecret: process.env.SESSION_SECRET ?? '',
  distDir,
};

export const constants = {
  sessionCookie: 'mureview_sid',
  stateCookie: 'mureview_oauth_state',
  sessionDays: 30,
  maxBranchesPerRepo: 1,
  maxRepoFiles: 1000,
  maxFileBytes: 200_000,
};
