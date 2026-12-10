import type { Harness } from './harnesses';
import type { UiTheme } from './themes';

export type ForgeKind = 'github' | 'forgejo' | 'ado' | 'tangled';

/** The acting user's decision on a pull request. */
export type ReviewVote = 'approve' | 'waiting' | 'reject';

export type AuthProvider = 'github' | 'forgejo' | 'atproto' | 'email' | 'entra';

export interface McpKey {
  id: number;
  prefix: string;
  clientName: string | null;
  createdAt: string;
  usedAt: string;
  lastUsedAt: string;
}

export interface User {
  id: number;
  name: string;
  avatarUrl: string;
  /** Bundled monospace font id; null means the default. */
  monoFont: string | null;
  /** The interface theme. */
  theme: UiTheme;
  /** The agent harness that opens review sets. */
  harness: Harness;
  /** The text size of diffs, in pixels. */
  diffFontSize: number;
  /** The text size of comments, in pixels. */
  commentFontSize: number;
  /** Mark files as viewed once they were fully seen; see useAutoViewed. */
  autoMarkViewed: boolean;
  /** Hide viewed files from the file tree. */
  hideViewedFiles: boolean;
  /** Return to the review set after a successful merge. */
  returnAfterMerge: boolean;
  /** Show the user's open pull requests as review sets automatically. */
  autoReviewSets: boolean;
  /** Custom keyboard shortcut overrides, keyed by action id. */
  keybinds: Record<string, string>;
}

export interface IdentityInfo {
  id: number;
  provider: AuthProvider;
  displayName: string;
  avatarUrl: string;
  /** Whether this is the identity the current session signed in with. */
  current: boolean;
}

export interface ForgeConnectionInfo {
  id: number;
  kind: ForgeKind;
  baseUrl: string;
  host: string;
  org: string | null;
  login: string;
  avatarUrl: string;
  manageUrl: string | null;
  /** For Tangled: whether an atproto sign-in exists to write with. */
  writeReady?: boolean;
}

export interface MeResponse {
  user: User | null;
  identities: IdentityInfo[];
  connections: ForgeConnectionInfo[];
  providers: AuthProvider[];
  githubOAuthAppUrl: string | null;
  /** The GitHub App's slug, when the installation offers one. */
  githubAppSlug: string | null;
  /** The app's installations on GitHub, when the app is configured. */
  githubInstallations: Array<{
    id: number;
    account: string;
    selection: string;
    organization: boolean;
    /** The granted permissions, to spot what merging still needs. */
    contentsWrite: boolean;
    pullRequestsWrite: boolean;
  }>;
}

export interface TokenWarning {
  connectionId: number;
  kind: ForgeKind;
  message: string;
  displayName: string;
  validTo: string;
  daysLeft: number;
}

export type LoadPhase = 'pending' | 'checking' | 'diffing' | 'done' | 'error';

export interface RefInfo {
  url: string;
  title: string;
  kind: 'pr' | 'issue' | 'work';
}

export interface LoadProgressRepo {
  label: string;
  phase: LoadPhase;
}

export interface LoadProgress {
  repos: LoadProgressRepo[];
  done: number;
  total: number;
  finished: boolean;
}

export type ReviewSetMode = 'pattern' | 'per-repo' | 'stack' | 'pull-requests';

export interface ReviewSetRepo {
  connectionId: number;
  repo: string;
  kind: ForgeKind;
  host: string;
  org: string | null;
  /** Selected source branch in per-repo and stack modes. */
  branch: string | null;
  /** Selected target branch in per-repo mode; the layer below in stack mode. */
  target: string | null;
  /** The layer of a stack; 0 for pattern and per-repo review sets. */
  position: number;
  /** The forge pull request this entry reviews, for pull-request review sets. */
  pullRequest?: string | null;
}

export interface ReviewSet {
  id: number;
  name: string;
  repos: ReviewSetRepo[];
  mode: ReviewSetMode;
  branchRegex: string;
  targetBranch: string;
  createdAt: string;
  /** The latest of its creation, notes and comments. */
  updatedAt: string;
  /** Set when the review set belongs to someone else. */
  owner?: { name: string; avatarUrl: string } | null;
}

export type ChangeCategory = 'feature' | 'bug' | 'refactor' | 'performance' | 'docs' | 'test' | 'chore' | 'other';

export interface ReviewSetChangeFile {
  connectionId: number;
  repo: string;
  /** The stack layer the file belongs to; 0 otherwise. */
  position: number;
  path: string;
}

/** One picture attached to a described change. */
export interface ReviewSetChangeImage {
  mimeType: string;
}

/** One meta-level change in a review set, spanning one or more files. */
export interface ReviewSetChange {
  id: number;
  category: ChangeCategory;
  title: string;
  description: string;
  files: ReviewSetChangeFile[];
  /** Pictures shown under the description; index into `/api/change-images/:id/:index`. */
  images: ReviewSetChangeImage[];
}

export interface ReviewSetInput {
  name: string;
  repos: {
    connectionId: number;
    repo: string;
    branch?: string | null;
    target?: string | null;
    position?: number;
    pullRequest?: string | null;
  }[];
  mode: ReviewSetMode;
  branchRegex: string;
  targetBranch: string;
}

export interface RepoSource {
  /** Identifies the source; one connection may offer several (GitHub App installations). */
  id: string;
  connectionId: number;
  kind: ForgeKind;
  host: string;
  org: string | null;
  login: string;
  label: string;
}

export interface AvailableRepo {
  /** The source this repository belongs to (see RepoSource.id). */
  sourceId: string;
  connectionId: number;
  repo: string;
  kind: ForgeKind;
  host: string;
  org: string | null;
  login: string;
  sourceLabel: string;
  private: boolean;
}

export interface RepoSearchResponse {
  repos: AvailableRepo[];
  sources: RepoSource[];
  errors: { connectionId: number; message: string }[];
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'changed';

export interface FileDiff {
  path: string;
  prevPath?: string;
  type: FileStatus;
  additions: number;
  deletions: number;
  patch: string | null;
}

export type RepoPrState = 'no-match' | 'merged' | 'open' | 'error';

export interface RepoStatus {
  connectionId: number;
  kind: ForgeKind;
  host: string;
  org: string | null;
  repo: string;
  accessible: boolean;
  error?: string;
  matches: string[];
  branch: string | null;
  /** The branch the matched branch is compared against. */
  target: string;
  /** The layer of a stack this entry is; 0 otherwise. */
  position: number;
  /** A note about a collapsed or missing layer, for the review page. */
  note?: string;
  targetExists: boolean;
  state: RepoPrState;
  aheadBy?: number;
  behindBy?: number;
  additions?: number;
  deletions?: number;
  truncated?: boolean;
  fileCount?: number;
  headSha?: string;
  targetSha?: string;
  mergeBase?: string;
  pullRequest?: {
    ref: string;
    url: string;
    review?: ReviewVote | null;
    /** The pull request's state on the forge. */
    state?: 'open' | 'closed' | 'merged';
    /** Where the forge says the pull request points now. */
    head?: string;
    base?: string;
    mergeable?: boolean | null;
    /** Everyone's decisions, when the forge reports them. */
    reviewers?: Array<{ name: string; avatarUrl?: string; vote: ReviewVote; you?: boolean }>;
  };
  /** Why creating the forge pull request failed, when it did. */
  prError?: string;
  commits?: CommitInfo[];
  commitsTruncated?: boolean;
  files?: FileDiff[];
}

/**
 * Why a repository has nothing to merge, or null when it does. Repositories
 * that fit none of these still need attention (for example a read error).
 */
export type NothingToMerge = 'no-branch' | 'merged' | 'no-changes';

export function nothingToMerge(repo: Pick<RepoStatus, 'state' | 'files'>): NothingToMerge | null {
  if (repo.state === 'no-match') return 'no-branch';
  if (repo.state === 'merged') return 'merged';
  if (repo.state === 'open' && repo.files?.length === 0) return 'no-changes';
  return null;
}

export type PrLifecycle = 'loading' | 'invalid' | 'empty' | 'open' | 'closed';

export interface Comment {
  id: number;
  prId: number;
  author: { name: string; avatarUrl: string };
  /** The mureview user who wrote the comment; null for imported forge comments. */
  authorId: number | null;
  connectionId: number | null;
  repo: string | null;
  position: number;
  path: string | null;
  /** The first line of a multi-line comment; null for a single-line one. */
  startLine: number | null;
  line: number | null;
  side: 'additions' | 'deletions' | null;
  body: string;
  synced: boolean;
  source: 'mureview' | 'forge';
  forgeCommentId: string | null;
  parentId: number | null;
  /** Resolved state of the forge thread; null when there is no forge thread. */
  resolved: boolean | null;
  createdAt: string;
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  url?: string;
}

export interface CommentInput {
  connectionId: number | null;
  repo: string | null;
  position?: number;
  path: string | null;
  line: number | null;
  startLine?: number | null;
  side: 'additions' | 'deletions' | null;
  body: string;
  parentId?: number | null;
}

export interface ReviewMark {
  connectionId: number;
  repo: string;
  position: number;
  path: string;
}

/** A file one user marked as viewed, for showing who reviewed what. */
export interface ReviewMarkBy extends ReviewMark {
  user: { id: number; name: string; avatarUrl: string };
}

export interface PrStatus {
  state: PrLifecycle;
  errors: string[];
  repos: RepoStatus[];
  /** For stacked review sets: one cumulative diff per repository (position -1). */
  combined?: RepoStatus[];
  prId: number | null;
  comments: Comment[];
  reviewed: ReviewMark[];
  /** Who marked what as viewed, for the avatars in the file headers. */
  reviewedBy: ReviewMarkBy[];
  stats: { repos: number; files: number; additions: number; deletions: number };
}

export interface ReviewSetDetail {
  reviewSet: ReviewSet;
  pr: PrStatus;
  changes: ReviewSetChange[];
  /** False when the review set belongs to another user and is only readable. */
  owned: boolean;
  owner: { name: string; avatarUrl: string } | null;
  /** Whether the viewer may merge every branch, and so change settings or refresh. */
  canManage: boolean;
}

export interface MergeResult {
  connectionId: number;
  label: string;
  ok: boolean;
  message: string;
  /** The pull requests that ended up merged for this repository. */
  mergedPrs: number;
}

export type ConflictState = 'none' | 'detected' | 'unknown';

export interface CheckInfo {
  name: string;
  state: 'success' | 'failure' | 'pending' | 'neutral' | 'skipped' | 'unknown';
  description?: string;
  url?: string;
}

export interface ChecksSummary {
  state: 'none' | 'pending' | 'success' | 'failure' | 'unknown';
  runs: CheckInfo[];
}

export interface MergePreviewRepo {
  connectionId: number;
  kind: ForgeKind;
  host: string;
  repo: string;
  /** The layer of a stack this entry is; 0 otherwise. */
  position: number;
  branch: string;
  target: string;
  targetExists: boolean;
  aheadBy: number;
  behindBy: number;
  files: number;
  additions: number;
  deletions: number;
  truncated: boolean;
  conflicts: ConflictState;
  conflictFiles: string[];
  checkedFiles: number;
  uncheckedFiles: number;
  /** Whether the acting account may complete pull requests in this repository. */
  canComplete: 'yes' | 'no' | 'unknown';
  checks: ChecksSummary;
  pullRequest?: {
    ref: string;
    url: string;
    review?: ReviewVote | null;
    /** The pull request's state on the forge. */
    state?: 'open' | 'closed' | 'merged';
    /** Where the forge says the pull request points now. */
    head?: string;
    base?: string;
    mergeable?: boolean | null;
  };
  error?: string;
}

export interface ReviewSetDiscussion {
  comments: Comment[];
  reviewed: ReviewMark[];
  pullRequests: { connectionId: number; repo: string; position: number; ref: string; url: string }[];
  /** Pull request creation failures, surfaced on the review page. */
  prErrors?: { connectionId: number; repo: string; position: number; message: string }[];
}

export interface RepoCommits {
  connectionId: number;
  repo: string;
  position: number;
  commits: CommitInfo[];
}

export interface RepoChecks {
  connectionId: number;
  repo: string;
  position: number;
  checks: ChecksSummary;
}

export interface MergePreview {
  target: string;
  repos: MergePreviewRepo[];
  canMerge: boolean;
}

/** The repository as it should be shown: Tangled identifiers already start with their host. */
export function repoLabel(repo: { host: string; repo: string }): string {
  return repo.repo.startsWith(`${repo.host}/`) ? repo.repo : `${repo.host}/${repo.repo}`;
}
