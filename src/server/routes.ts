import { atprotoCallback, atprotoLoginStart } from './auth/atproto';
import {
  connectAdo,
  connectionDeletionPreview,
  deleteAccountData,
  deleteConnection,
  deleteIdentity,
  entraCallback,
  entraLoginStart,
  forgejoCallback,
  forgejoLoginStart,
  githubCallback,
  githubLoginStart,
  listConnections,
  logout,
  me,
  passwordLogin,
  register,
  updateAdoToken,
} from './auth/providers';
import { changeImageRoute } from './changes';
import { createCommentRoute, deleteCommentRoute, listCommentsRoute, resolveCommentRoute } from './comments';
import { deleteAvatar, forgeAvatarRoute, uploadAvatar, userAvatarRoute } from './avatars';
import { resolveMentionRoute, resolveReferenceRoute } from './refs';
import { config } from './config';
import { reviewPullRequestRoute } from './reviews';
import { forgeWebhook, githubAppWebhook } from './webhooks';
import { updatePreferences, updateProfile } from './preferences';
import { mergeReviewSet, streamMergePreview } from './merge';
import { listAvailableRepos, listRepoBranches, streamAvailableRepos } from './repoSearch';
import { setReviewedRoute } from './reviewed';
import {
  createReviewSet,
  createReviewSetFromPullRequests,
  deleteReviewSet,
  getRepoFile,
  getReviewSetCommits,
  getReviewSetChecks,
  getReviewSetDiscussion,
  getReviewSetProgress,
  listReviewSets,
  mergeReviewSetInto,
  streamReviewSetDetail,
  updateReviewSet,
} from './reviewSets';
import { Router } from './router';
import { requireUser } from './auth/session';
import type { Ctx } from './router';
import { HttpError, json } from './http';
import { listWarnings } from './warnings';
import { mcpEndpoint, mcpMethodNotAllowed } from './mcp';
import { createMcpKeyRoute, deleteMcpKeyRoute, listMcpKeysRoute } from './mcpKeys';

export const api = new Router();

api.get('/api/me', me, true);
api.put('/api/me/preferences', updatePreferences);
api.put('/api/me/profile', updateProfile);
api.get('/api/warnings', listWarnings);
api.post('/api/mcp', mcpEndpoint, true);
api.get('/api/mcp', mcpMethodNotAllowed, true);
api.delete('/api/mcp', mcpMethodNotAllowed, true);
api.post('/api/mcp/keys', createMcpKeyRoute);
api.get('/api/mcp/keys', listMcpKeysRoute);
api.delete('/api/mcp/keys/:id', deleteMcpKeyRoute);
api.post('/api/auth/register', register, true);
api.post('/api/auth/login', passwordLogin, true);
api.post('/api/auth/logout', logout, true);
api.get('/api/auth/login/github', githubLoginStart, true);
api.get('/api/auth/callback/github', githubCallback, true);
// Legacy callback path, kept so OAuth apps registered before the provider
// split keep working.
api.get('/api/auth/callback', githubCallback, true);
api.post('/api/auth/login/forgejo', forgejoLoginStart, true);
api.get('/api/auth/callback/forgejo', forgejoCallback, true);
api.get('/api/auth/login/atproto', atprotoLoginStart, true);
api.get('/api/auth/callback/atproto', atprotoCallback, true);
api.get('/api/auth/login/entra', entraLoginStart, true);
api.get('/api/auth/callback/entra', entraCallback, true);

api.get('/api/connections', listConnections);
api.post('/api/connections/ado', connectAdo);
api.put('/api/connections/:id/token', updateAdoToken);
api.delete('/api/account/data', deleteAccountData);
api.get('/api/connections/:id/deletion-preview', connectionDeletionPreview);
api.delete('/api/connections/:id', deleteConnection);
api.delete('/api/identities/:id', deleteIdentity);
api.get('/api/repos', (ctx: Ctx) => listAvailableRepos(requireUser(ctx), ctx.url.searchParams.get('fresh') === '1').then((result) => json(result)));
api.get('/api/repos/file', getRepoFile);
api.get('/api/repos/stream', (ctx: Ctx) => { requireUser(ctx); return streamAvailableRepos(ctx); });
api.get('/api/repos/branches', (ctx: Ctx) => {
  const user = requireUser(ctx);
  const connectionId = Number(ctx.url.searchParams.get('connectionId'));
  const repo = ctx.url.searchParams.get('repo') ?? '';
  if (!Number.isInteger(connectionId) || !repo) throw new HttpError(400, 'A connection and repository are required.');
  return listRepoBranches(user, connectionId, repo).then((branches) => json({ branches }));
});

api.get('/api/review-sets', listReviewSets);
api.post('/api/review-sets', createReviewSet);
api.post('/api/review-sets/from-pull-requests', createReviewSetFromPullRequests);
api.get('/api/review-sets/:id/detail', streamReviewSetDetail);
api.get('/api/review-sets/:id/progress', getReviewSetProgress);
api.get('/api/review-sets/:id/commits', getReviewSetCommits);
api.get('/api/review-sets/:id/checks', getReviewSetChecks);
api.get('/api/review-sets/:id/discussion', getReviewSetDiscussion);
api.put('/api/review-sets/:id', updateReviewSet);
api.post('/api/review-sets/:id/merge-from', mergeReviewSetInto);
api.delete('/api/review-sets/:id', deleteReviewSet);
api.get('/api/review-sets/:id/merge', streamMergePreview);
api.post('/api/review-sets/:id/merge', mergeReviewSet);
api.post('/api/review-sets/:id/review', reviewPullRequestRoute);
api.post('/api/webhooks/forge/:connectionId', forgeWebhook, true);
api.post('/api/webhooks/github-app', githubAppWebhook, true);

api.get('/api/change-images/:id/:position', changeImageRoute);
api.get('/api/prs/:id/comments', listCommentsRoute);
api.post('/api/prs/:id/comments', createCommentRoute);
api.delete('/api/comments/:id', deleteCommentRoute);
api.post('/api/comments/:id/resolve', resolveCommentRoute);
api.get('/api/forge-avatar', forgeAvatarRoute);
api.post('/api/me/avatar', uploadAvatar);
api.delete('/api/me/avatar', deleteAvatar);
api.get('/api/user-avatar/:id', userAvatarRoute);
api.get('/api/refs', resolveReferenceRoute);
api.get('/api/mentions', resolveMentionRoute);
api.put('/api/prs/:id/reviewed', setReviewedRoute);

export function handleApi(req: Request, path: string, user: Parameters<typeof me>[0]['user']) {
  return api.handle(req, path, user, new URL(config.baseUrl).origin);
}
