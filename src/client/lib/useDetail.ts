import { useCallback, useEffect, useRef, useState } from 'react';
import type { PrStatus, RepoStatus, ReviewSet, ReviewSetChange, ReviewSetDetail } from '../../shared/types';
import { streamJson } from './ndjson';

interface LoadCount {
  loaded: number;
  total: number;
}

type StreamEvent =
  | { reviewSet: ReviewSet; owned: boolean; owner: ReviewSetDetail['owner']; changes?: ReviewSetChange[] }
  | { canManage: boolean }
  | { repo: RepoStatus }
  | { done: PrStatus }
  | { error: string };

const loadingPr = (): PrStatus => ({
  state: 'loading',
  errors: [],
  repos: [],
  prId: null,
  comments: [],
  reviewed: [],
  reviewedBy: [],
  stats: { repos: 0, files: 0, additions: 0, deletions: 0 },
});

/**
 * Loads a review set while streaming the repository statuses: the page can
 * render as soon as the first repository is ready and fill in the rest, with
 * `loading` reporting how many repositories have arrived. The refreshing flag
 * reports whether an old detail is being replaced.
 */
export function useDetail(id: string | undefined) {
  const [detail, setDetail] = useState<ReviewSetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<LoadCount | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const detailRef = useRef<ReviewSetDetail | null>(null);
  detailRef.current = detail;

  const reload = useCallback(
    (fresh = false) => {
      if (!id) return;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;

      // While a reload streams in, the repositories of the previous detail
      // stay visible until their replacements arrive, so nothing blinks away.
      const previousRepos = detailRef.current?.pr.repos ?? [];
      let reviewSet: ReviewSet | null = null;
      let owned = true;
      let owner: ReviewSetDetail['owner'] = null;
      let canManage = false;
      let changes: ReviewSetChange[] = [];
      let currentPr: PrStatus | null = null;
      const repoEvents: RepoStatus[] = [];

      const commit = (pr: PrStatus) => {
        if (!reviewSet) return;
        currentPr = pr;
        setDetail({ reviewSet, owned, owner, canManage, changes, pr });
      };

      const handle = (event: StreamEvent) => {
        if ('reviewSet' in event) {
          reviewSet = event.reviewSet;
          owned = event.owned;
          owner = event.owner;
          changes = event.changes ?? [];
          // Provisional until the permission event arrives; the server gates
          // every action anyway.
          canManage = event.owned;
          setLoading({ loaded: 0, total: event.reviewSet.repos.length });
          // A review set without repositories never produces a repo event.
          if (event.reviewSet.repos.length === 0) commit(loadingPr());
        } else if ('canManage' in event) {
          canManage = event.canManage;
          if (currentPr) commit(currentPr);
        } else if ('repo' in event) {
          repoEvents.push(event.repo);
          setLoading({ loaded: repoEvents.length, total: reviewSet?.repos.length ?? repoEvents.length });
          const replaced = (repo: (typeof previousRepos)[number]) =>
            repoEvents.some(
              (entry) => entry.connectionId === repo.connectionId && entry.repo === repo.repo && entry.position === repo.position,
            );
          commit({ ...loadingPr(), repos: [...repoEvents, ...previousRepos.filter((repo) => !replaced(repo))] });
        } else if ('done' in event) {
          commit(event.done);
          setLoading(null);
        } else if ('error' in event) {
          setError(event.error);
          setLoading(null);
        }
      };

      setError(null);
      setLoading(null);

      void (async () => {
        try {
          await streamJson<StreamEvent>(`/review-sets/${id}/detail${fresh ? '?fresh=1' : ''}`, handle, controller.signal);
        } catch (err) {
          if ((err as Error).name === 'AbortError') return;
          setError((err as Error).message);
          setLoading(null);
        }
      })();
    },
    [id],
  );

  useEffect(() => {
    setDetail(null);
    reload();
  }, [reload]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  return { detail, error, loading, reload };
}
