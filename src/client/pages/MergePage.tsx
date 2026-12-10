import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { BranchName, Button, Checkbox, Dialog, Flash, Heading, Label, Spinner, useConfirm } from '@primer/react';
import { CheckCircleFillIcon, ClockIcon, GitMergeIcon, GitPullRequestIcon, InfoIcon, XCircleFillIcon } from '@primer/octicons-react';
import { nothingToMerge } from '../../shared/types';
import type { ForgeKind, MergePreviewRepo, MergeResult, NothingToMerge, RepoStatus, ReviewSetMode, ReviewSetRepo } from '../../shared/types';
import { post } from '../lib/api';
import { useAppContext } from '../lib/appContext';
import { useTitle } from '../lib/useTitle';
import { checkTone } from '../lib/checks';
import { streamJson } from '../lib/ndjson';
import { repoItemKey, repoStatusText } from '../lib/format';
import { Confetti } from '../components/Confetti';
import { MergeResultsFlash } from '../components/pr/merge';
import { ReviewSetLoading } from '../components/pr/ReviewSetLoading';
import { ServiceIcon, serviceDetail } from '../components/ServiceIcon';

type ConflictTone = 'success' | 'danger' | 'attention' | 'secondary';

type MergeEvent =
  | { target: string; repos: ReviewSetRepo[]; mode: ReviewSetMode }
  | { status: RepoStatus }
  | { checking: number }
  | { repo: MergePreviewRepo }
  | { done: { canMerge: boolean } }
  | { error: string };

interface RepoCardInfo {
  connectionId: number;
  kind: ForgeKind;
  host: string;
  org: string | null;
  repo: string;
  position: number;
  status?: RepoStatus;
  preview?: MergePreviewRepo;
}

function cardKey(entry: { connectionId: number; repo: string; position: number }): string {
  return repoItemKey(entry);
}

function conflictBadge(repo: MergePreviewRepo): { text: string; tone: ConflictTone; iconOnly?: boolean } {
  if (repo.error) return { text: repo.error, tone: 'danger' };
  if (repo.conflicts === 'detected') {
    return {
      text:
        repo.conflictFiles.length > 0
          ? `${repo.conflictFiles.length} conflicting ${repo.conflictFiles.length === 1 ? 'file' : 'files'}`
          : 'merge conflicts',
      tone: 'danger',
    };
  }
  if (repo.conflicts === 'unknown') return { text: 'conflicts could not be checked', tone: 'attention' };
  if (!repo.targetExists) return { text: `creates ${repo.target}`, tone: 'secondary' };
  return { text: 'no conflicts', tone: 'success', iconOnly: true };
}

type SkippedCounts = Record<NothingToMerge, number>;

/** One compact sentence about the repositories that are not shown as cards. */
function skippedSummary(counts: SkippedCounts): string | null {
  const total = counts['no-branch'] + counts.merged + counts['no-changes'];
  if (total === 0) return null;
  const parts = [
    counts['no-branch'] > 0 ? `${counts['no-branch']} ${counts['no-branch'] === 1 ? 'has' : 'have'} no matching branch` : '',
    counts.merged > 0 ? `${counts.merged} ${counts.merged === 1 ? 'is' : 'are'} already merged` : '',
    counts['no-changes'] > 0 ? `${counts['no-changes']} ${counts['no-changes'] === 1 ? 'has' : 'have'} no changes` : '',
  ].filter(Boolean);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${total} ${total === 1 ? 'repository' : 'repositories'} can't be merged: ${list}.`;
}

function RepoCard({ repo, stacked }: { repo: MergePreviewRepo; stacked: boolean }) {
  const badge = conflictBadge(repo);
  return (
    <div className="merge-card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 4 }}>
          <span className="row" style={{ gap: 6 }}>
            <ServiceIcon kind={repo.kind} detail={serviceDetail(repo.kind, repo)} />
            <span className="mono">
              {repo.host}/{repo.repo}
            </span>
          </span>
          <span className="row" style={{ gap: 6, color: 'var(--fgColor-muted)', fontSize: 12 }}>
            {stacked && repo.position > 0 ? `Layer ${repo.position + 1} · ` : ''}
            <BranchName>{repo.branch}</BranchName> → <BranchName>{repo.target}</BranchName>
          </span>
        </div>
        <div className="row merge-card-meta" style={{ gap: 8, alignItems: 'center' }}>
          <span className="repo-list-meta">
            <span>
              {repo.files} {repo.files === 1 ? 'file' : 'files'}
            </span>
            <span className="additions">+{repo.additions ?? 0}</span>
            <span className="deletions">−{repo.deletions ?? 0}</span>
            {repo.aheadBy > 0 || repo.behindBy > 0 ? (
              <span
                title={`${repo.aheadBy} commits ahead, ${repo.behindBy} commits behind`}
                aria-label={`${repo.aheadBy} commits ahead, ${repo.behindBy} commits behind`}
              >
                {repo.behindBy} | {repo.aheadBy}
              </span>
            ) : null}
            {repo.uncheckedFiles > 0 ? <span>{repo.uncheckedFiles} files not checked</span> : null}
          </span>
          {repo.canComplete === 'no' ? <Label variant="attention">no permission</Label> : null}
          {repo.checks.state === 'failure' ? <Label variant="danger">checks failing</Label> : null}
          {badge.iconOnly ? (
            <span className="merge-ok-indicator" role="img" aria-label="no conflicts" title="no conflicts">
              <CheckCircleFillIcon size={16} />
            </span>
          ) : (
            <Label variant={badge.tone}>{badge.text}</Label>
          )}
          {repo.pullRequest ? (
            <Button
              as="a"
              href={repo.pullRequest.url}
              target="_blank"
              rel="noreferrer"
              size="small"
              leadingVisual={GitPullRequestIcon}
            >
              PR #{repo.pullRequest.ref}
            </Button>
          ) : null}
        </div>
      </div>
      {repo.conflictFiles.length > 0 ? (
        <div className="merge-conflicts">
          {repo.conflictFiles.map((path) => (
            <span className="mono" key={path}>
              {path}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Everything merged: a celebration instead of cards and details. */
function MergeCelebration({ results, reviewSetId }: { results: MergeResult[]; reviewSetId: string }) {
  const navigate = useNavigate();
  const { user } = useAppContext();
  const [open, setOpen] = useState(false);
  const [returnProgress, setReturnProgress] = useState(0);
  const autoReturn = user?.returnAfterMerge ?? false;
  const mergedPrs = results.reduce((total, result) => total + result.mergedPrs, 0);

  useEffect(() => {
    if (!autoReturn) return;
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / 10_000);
      setReturnProgress(progress);
      if (progress >= 1) navigate(`/review-sets/${reviewSetId}`);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [autoReturn, navigate, reviewSetId]);
  return (
    <div className="merge-celebration">
      <Confetti />
      <h1 className="merge-celebration-title">Merge complete</h1>
      <div className="row" style={{ gap: 8 }}>
        <div className="merge-return-action">
          <Button variant="primary" onClick={() => navigate(`/review-sets/${reviewSetId}`)}>
            Back to review set
          </Button>
          {autoReturn ? (
            <span
              className="merge-return-progress"
              role="progressbar"
              aria-label="Returning to the review set"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(returnProgress * 100)}
            >
              <span className="merge-return-progress-fill" style={{ width: `${returnProgress * 100}%` }} />
            </span>
          ) : null}
        </div>
        <Button onClick={() => navigate('/')}>Back to Home</Button>
      </div>
      <button
        type="button"
        className="merge-celebration-toggle"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {mergedPrs} {mergedPrs === 1 ? 'PR' : 'PRs'} merged
      </button>
      {open ? (
        <ul className="merge-celebration-list">
          {results.map((result) => (
            <li key={result.label}>
              <span className="mono">{result.label}</span>: {result.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MergeCard({ card, stacked }: { card: RepoCardInfo; stacked: boolean }) {
  if (card.preview) return <RepoCard repo={card.preview} stacked={stacked} />;
  const status = card.status;
  // Until the repository's status arrives, and until its preview card is
  // computed, the values that will fill the row stand in as skeletons.
  const pending = !status || status.state === 'open';
  return (
    <div className="merge-card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 4 }}>
          <span className="row" style={{ gap: 6 }}>
            <ServiceIcon kind={card.kind} detail={serviceDetail(card.kind, card)} />
            <span className="mono">
              {card.host}/{card.repo}
            </span>
          </span>
          {status?.branch ? (
            <span className="row">
              <BranchName>{status.branch}</BranchName>
            </span>
          ) : pending ? (
            <span className="row">
              <span className="skeleton skeleton-branch" role="status" aria-label="Checking the branch" />
            </span>
          ) : null}
        </div>
        <div className="row merge-card-meta" style={{ gap: 8, alignItems: 'center' }}>
          {pending ? (
            <>
              <span className="skeleton skeleton-meta" role="status" aria-label="Checking the diff" />
              <span className="skeleton skeleton-label" />
            </>
          ) : (
            <Label variant={status.state === 'error' ? 'danger' : 'secondary'}>{repoStatusText(status)}</Label>
          )}
        </div>
      </div>
      {status?.state === 'error' && status.error ? (
        <span className="load-meta" title={status.error}>
          {status.error}
        </span>
      ) : null}
    </div>
  );
}

export function MergePage() {
  useTitle('Merge branches');
  const { id } = useParams();
  const navigate = useNavigate();
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<ReviewSetMode>('pattern');
  const [cards, setCards] = useState<RepoCardInfo[]>([]);
  const [statusLoaded, setStatusLoaded] = useState(0);
  const [mergesLoaded, setMergesLoaded] = useState(0);
  const [openTotal, setOpenTotal] = useState(0);
  const [canMerge, setCanMerge] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [results, setResults] = useState<MergeResult[] | null>(null);
  const [deleteBranches, setDeleteBranches] = useState(() => window.localStorage.getItem('mureview:merge-delete-branches') === '1');
  const [checksOpen, setChecksOpen] = useState(false);
  const confirm = useConfirm();

  // The stream sends the target branch and every repository first, then each
  // repository's status as its branch is inspected, then the preview cards
  // (conflicts, checks, diffs) one by one.
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setTarget('');
    setCards([]);
    setStatusLoaded(0);
    setMergesLoaded(0);
    setOpenTotal(0);
    setCanMerge(false);
    setReady(false);
    setError(null);

    const patch = (key: string, update: (card: RepoCardInfo) => RepoCardInfo) =>
      setCards((current) => current.map((card) => (cardKey(card) === key ? update(card) : card)));

    const handle = (event: MergeEvent) => {
      if ('target' in event) {
        setTarget(event.target);
        setMode(event.mode);
        setCards(
          event.repos.map((repo) => ({
            connectionId: repo.connectionId,
            kind: repo.kind,
            host: repo.host,
            org: repo.org,
            repo: repo.repo,
            position: repo.position,
          })),
        );
      } else if ('status' in event) {
        const key = cardKey(event.status);
        patch(key, (card) => ({ ...card, status: event.status }));
        setStatusLoaded((current) => current + 1);
      } else if ('checking' in event) {
        setOpenTotal(event.checking);
      } else if ('repo' in event) {
        const key = cardKey(event.repo);
        patch(key, (card) => ({ ...card, preview: event.repo }));
        setMergesLoaded((current) => current + 1);
      } else if ('done' in event) {
        setCanMerge(event.done.canMerge);
        setReady(true);
      } else if ('error' in event) {
        setError(event.error);
      }
    };

    streamJson<MergeEvent>(`/review-sets/${id}/merge`, handle, controller.signal).catch((err: Error) => {
      if (err.name !== 'AbortError') setError(err.message);
    });
    return () => controller.abort();
  }, [id]);

  const runMerge = async () => {
    if (deleteBranches) {
      const approved = await confirm({
        title: 'Delete the source branches?',
        content: 'Each source branch is deleted on the forge as soon as its changes have landed.',
        confirmButtonContent: 'Merge and delete',
        confirmButtonType: 'danger',
      });
      if (!approved) return;
    }
    setMerging(true);
    setError(null);
    try {
      const result = await post<{ results: MergeResult[] }>(`/review-sets/${id}/merge`, { deleteBranches });
      setResults(result.results);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setMerging(false);
    }
  };

  const started = cards.length > 0 || ready;

  // Repositories with nothing to merge (no matching branch, already merged or
  // no changes) are only summarized, so they do not take up vertical space.
  const skipped = useMemo(() => {
    const counts: SkippedCounts = { 'no-branch': 0, merged: 0, 'no-changes': 0 };
    for (const card of cards) {
      const reason = card.status ? nothingToMerge(card.status) : null;
      if (reason) counts[reason] += 1;
    }
    return counts;
  }, [cards]);
  const skippedTotal = skipped['no-branch'] + skipped.merged + skipped['no-changes'];
  const visibleCards = useMemo(
    () => cards.filter((card) => !card.status || nothingToMerge(card.status) === null),
    [cards],
  );

  if (error && !started) {
    return (
      <div className="page-scroll">
        <div className="page-inner">
          <Flash variant="danger">{error}</Flash>
        </div>
      </div>
    );
  }

  if (!started) {
    return <ReviewSetLoading id={id} title="Checking what would be merged…" />;
  }

  if (id && results && results.length > 0 && results.every((result) => result.ok)) {
    return (
      <div className="page-scroll">
        <MergeCelebration results={results} reviewSetId={id} />
      </div>
    );
  }

  const previews = cards.map((card) => card.preview).filter((entry): entry is MergePreviewRepo => Boolean(entry));
  const runs = previews.flatMap((repo) => repo.checks.runs);
  const failing = runs.filter((run) => run.state === 'failure').length;
  const pending = runs.filter((run) => run.state === 'pending' || run.state === 'unknown').length;
  const passing = runs.length - failing - pending;
  const checksState = failing > 0 ? 'failure' : pending > 0 ? 'pending' : runs.length > 0 ? 'success' : 'none';
  const conflictCount = previews.filter((repo) => repo.conflicts === 'detected').length;
  const blockedCount = previews.filter((repo) => repo.canComplete === 'no').length;
  const stacked = mode === 'stack' && previews.some((repo) => repo.position > 0);
  const stackCount = new Set(previews.map((repo) => `${repo.connectionId}:${repo.repo}`)).size;
  const checksLabel =
    checksState === 'failure'
      ? `${failing} ${failing === 1 ? 'check' : 'checks'} failing`
      : checksState === 'pending'
        ? `${passing}/${runs.length} checks passed, ${pending} running`
        : `${passing}/${runs.length} checks passed`;
  const ChecksIcon = checksState === 'failure' ? XCircleFillIcon : checksState === 'pending' ? ClockIcon : CheckCircleFillIcon;

  const progress =
    statusLoaded < cards.length
      ? { text: `Checking repositories ${statusLoaded}/${cards.length}`, done: statusLoaded, total: cards.length }
      : !ready && mergesLoaded < openTotal
        ? { text: `Checking merges ${mergesLoaded}/${openTotal}`, done: mergesLoaded, total: openTotal }
        : null;

  return (
    <div className="page-scroll">
      <div className="page-inner" style={{ maxWidth: 760 }}>
        <Heading as="h1" variant="medium">
          {target ? (
            <>
              Merge into <BranchName>{target}</BranchName>
            </>
          ) : (
            'Merge branches'
          )}
        </Heading>
        {skippedTotal > 0 ? (
          <p className="row" style={{ gap: 6, margin: 0, color: 'var(--fgColor-muted)', fontSize: 12 }}>
            <InfoIcon />
            {skippedSummary(skipped)}
          </p>
        ) : null}
        {ready && (results || openTotal === 0 || stacked) ? (
          <p style={{ margin: 0, color: 'var(--fgColor-muted)' }}>
            {results
              ? 'The merge finished. Review the per-repository results below.'
              : openTotal === 0
                ? 'Nothing to merge: no matched branch has changes against the target branch.'
                : `${openTotal} ${openTotal === 1 ? 'layer' : 'layers'} across ${stackCount} ${stackCount === 1 ? 'stack' : 'stacks'} will be merged bottom-up: each layer's pull request is retargeted onto ${target} and merged in order. Conflicts and checks are evaluated first.`}
          </p>
        ) : null}

        {progress ? (
          <p className="row" style={{ gap: 6, margin: 0, color: 'var(--fgColor-muted)', fontSize: 12 }}>
            <Spinner size="small" aria-label={progress.text} />
            {progress.text}
            <span
              className="mini-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <span
                className="mini-progress-fill"
                style={{ width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
              />
            </span>
          </p>
        ) : null}

        {error ? <Flash variant="danger">{error}</Flash> : null}
        {results ? <MergeResultsFlash results={results} /> : null}
        {conflictCount > 0 && !results ? (
          <Flash variant="danger">
            <strong>
              {conflictCount} {stacked ? (conflictCount === 1 ? 'layer has' : 'layers have') : conflictCount === 1 ? 'repository has' : 'repositories have'} merge conflicts.
            </strong>{' '}
            Resolve them on the forge (or retarget the branch pattern) before merging.
          </Flash>
        ) : null}
        {checksState === 'failure' && !results ? (
          <Flash variant="danger">
            <strong>Pre-merge checks are failing.</strong> Fix or re-run them, or merge manually on the forge.
          </Flash>
        ) : null}
        {blockedCount > 0 && !results ? (
          <Flash variant="danger">
            <strong>
              You cannot complete pull requests in {blockedCount} {stacked ? (blockedCount === 1 ? 'layer' : 'layers') : blockedCount === 1 ? 'repository' : 'repositories'}.
            </strong>{' '}
            Ask someone with write access to merge, or merge manually on the forge.
          </Flash>
        ) : null}

        {visibleCards.length > 0 ? (
          <section className="merge-group" aria-label="Repositories to merge">
            {visibleCards.map((card) => (
              <MergeCard key={cardKey(card)} card={card} stacked={mode === 'stack'} />
            ))}
          </section>
        ) : null}

        <div className="form-actions">
          <label className="merge-delete-branches" title="Delete each source branch once its changes have landed">
            <Checkbox
              checked={deleteBranches}
              onChange={() => {
                setDeleteBranches((current) => {
                  window.localStorage.setItem('mureview:merge-delete-branches', current ? '0' : '1');
                  return !current;
                });
              }}
            />
            <span>
              <strong style={{ fontSize: 13 }}>Delete source branches</strong>
              <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}> after merging them</span>
            </span>
          </label>
          <Button onClick={() => navigate(`/review-sets/${id}`)}>{results ? 'Back to review set' : 'Cancel'}</Button>
          <div className="row" style={{ gap: 8 }}>
            {runs.length > 0 ? (
              <Button
                variant="invisible"
                leadingVisual={<ChecksIcon className={`checks-${checksState}`} />}
                onClick={() => setChecksOpen(true)}
              >
                {checksLabel}
              </Button>
            ) : null}
            {results ? null : (
              <Button variant="primary" leadingVisual={GitMergeIcon} disabled={!ready || !canMerge || merging} onClick={runMerge}>
                {!ready ? 'Checking…' : merging ? 'Merging…' : stacked ? `Merge ${openTotal} ${openTotal === 1 ? 'layer' : 'layers'}` : `Merge ${openTotal} ${openTotal === 1 ? 'branch' : 'branches'}`}
              </Button>
            )}
          </div>
        </div>
      </div>

      {checksOpen ? (
        <Dialog
          title="Pre-merge checks"
          width="large"
          onClose={() => setChecksOpen(false)}
          footerButtons={[{ content: 'Close', onClick: () => setChecksOpen(false), buttonType: 'default' }]}
        >
          <div className="stack" style={{ gap: 20 }}>
            {previews.map((repo) => (
              <div className="stack" style={{ gap: 8 }} key={cardKey(repo)}>
                <span className="row" style={{ gap: 6, fontSize: 12 }}>
                  <strong className="mono">
                    {repo.host}/{repo.repo}
                  </strong>
                  <BranchName>{repo.branch}</BranchName>
                </span>
                {repo.checks.runs.length === 0 ? (
                  <span style={{ color: 'var(--fgColor-muted)', fontSize: 12 }}>No checks reported for this branch.</span>
                ) : (
                  repo.checks.runs.map((run) => (
                    <div className="check-row" key={run.name}>
                      <span className={`check-dot checks-${run.state}`} />
                      <div className="stack" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                        <span style={{ fontSize: 13 }}>{run.name}</span>
                        {run.description ? <span style={{ color: 'var(--fgColor-muted)', fontSize: 12 }}>{run.description}</span> : null}
                      </div>
                      {run.url ? (
                        <Button as="a" href={run.url} target="_blank" rel="noreferrer" size="small" variant="invisible">
                          Details
                        </Button>
                      ) : null}
                      <Label variant={checkTone[run.state]}>{run.state}</Label>
                    </div>
                  ))
                )}
              </div>
            ))}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
