import type { ReviewSet } from '../../shared/types';

export function reviewSetSearchText(reviewSet: ReviewSet): string {
  const branches = reviewSet.repos.flatMap((repo) => [repo.repo, repo.branch ?? '', repo.target ?? '']);
  return [reviewSet.name, reviewSet.mode, reviewSet.branchRegex, reviewSet.targetBranch, ...branches]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function reviewSetMatches(reviewSet: ReviewSet, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || reviewSetSearchText(reviewSet).includes(needle);
}

export function reviewSetMatchDescription(reviewSet: ReviewSet, query: string): string | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  for (const repo of reviewSet.repos) {
    const branch = repo.branch ?? repo.target;
    if (repo.repo.toLowerCase().includes(needle)) return branch ? `${repo.repo} · ${branch}` : repo.repo;
    if (branch && branch.toLowerCase().includes(needle)) return `${repo.repo} · ${branch}`;
    if (repo.target && repo.target.toLowerCase().includes(needle)) return `${repo.repo} · ${repo.target}`;
  }
  return null;
}
