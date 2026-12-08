import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Avatar, BranchName, Button, Flash, Heading, Label, Select, Spinner, TextInput } from '@primer/react';
import { GitBranchIcon, PlusIcon, RepoIcon, SearchIcon } from '@primer/octicons-react';
import type { MeResponse, ReviewSet } from '../../shared/types';
import { repoLabel } from '../../shared/types';
import { serviceNames } from '../components/ServiceIcon';
import { api } from '../lib/api';
import { reviewSetMatches, reviewSetMatchesConnection } from '../lib/reviewSetSearch';

function ReviewSetItem({ reviewSet }: { reviewSet: ReviewSet }) {
  // Stacks hold several entries per repository; count the repositories.
  const repos = [...new Map(reviewSet.repos.map((repo) => [`${repo.connectionId}:${repo.repo}`, repo])).values()];
  const layers = reviewSet.mode === 'stack' ? reviewSet.repos.length : 0;
  const branches = reviewSet.repos.filter((repo) => repo.branch);
  const perRepoTargets = new Set(branches.map((repo) => repo.target ?? reviewSet.targetBranch));
  const sharedTarget = perRepoTargets.size === 1 ? [...perRepoTargets][0] : null;
  // Each mode selects branches differently; show what actually happens.
  const branchPairs = branches
    .map((repo) => `${repoLabel(repo)}: ${repo.branch} → ${repo.target ?? reviewSet.targetBranch}`)
    .join('\n');
  const summary =
    reviewSet.mode === 'pull-requests' ? (
      <>
        <Label variant="secondary">pull requests</Label>
        <span className="row" title={branchPairs}>
          <GitBranchIcon size={14} />
          {reviewSet.repos.length} {reviewSet.repos.length === 1 ? 'pull request' : 'pull requests'} → their targets
        </span>
      </>
    ) : reviewSet.mode === 'pattern' ? (
      <>
        <Label variant="secondary">/{reviewSet.branchRegex}/</Label>
        <span className="row">
          <GitBranchIcon size={14} /> target: <BranchName>{reviewSet.targetBranch}</BranchName>
        </span>
      </>
    ) : reviewSet.mode === 'stack' ? (
      <>
        <Label variant="accent">stacked</Label>
        <span className="row" title={branchPairs}>
          <GitBranchIcon size={14} />
          {layers} {layers === 1 ? 'layer' : 'layers'} in {repos.length} {repos.length === 1 ? 'stack' : 'stacks'} →{' '}
          <BranchName>{reviewSet.targetBranch}</BranchName>
        </span>
      </>
    ) : (
      <>
        <Label variant="secondary">per-repo</Label>
        <span className="row" title={branchPairs}>
          <GitBranchIcon size={14} />
          {branches.length === 1 ? (
            <>
              <BranchName>{branches[0].branch}</BranchName> →{' '}
              <BranchName>{branches[0].target ?? reviewSet.targetBranch}</BranchName>
            </>
          ) : sharedTarget !== null ? (
            <>
              {branches.length} branches → <BranchName>{sharedTarget}</BranchName>
            </>
          ) : (
            <>{branches.length} branches → their own targets</>
          )}
        </span>
      </>
    );
  return (
    <Link className="repo-list-item" to={`/review-sets/${reviewSet.id}`}>
      <div className="repo-list-main">
        <Heading as="h2" variant="small">
          {reviewSet.name}
        </Heading>
        <div className="repo-list-meta">
          {reviewSet.owner ? (
            <span className="row">
              <Avatar src={reviewSet.owner.avatarUrl} size={16} alt={reviewSet.owner.name} /> {reviewSet.owner.name}
            </span>
          ) : null}
          {summary}
        </div>
      </div>
      <span className="repo-list-count" title={repos.map((repo) => repoLabel(repo)).join('\n')}>
        <RepoIcon size={14} />
        {repos.length} {repos.length === 1 ? 'repo' : 'repos'}
        {layers > 0 ? ` · ${layers} ${layers === 1 ? 'layer' : 'layers'}` : ''} included
      </span>
    </Link>
  );
}

export function Dashboard() {
  const [reviewSets, setReviewSets] = useState<ReviewSet[] | null>(null);
  const [sharedSets, setSharedSets] = useState<ReviewSet[] | null>(null);
  const [connections, setConnections] = useState<MeResponse['connections']>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'all' | ReviewSet['mode']>('all');
  const [source, setSource] = useState('all');
  const navigate = useNavigate();

  useEffect(() => {
    api<{ reviewSets: ReviewSet[]; sharedReviewSets?: ReviewSet[] }>('/review-sets')
      .then((result) => {
        setReviewSets(result.reviewSets);
        setSharedSets(result.sharedReviewSets ?? []);
      })
      .catch((err: Error) => setError(err.message));
    api<MeResponse>('/me')
      .then((me) => setConnections(me.connections))
      .catch(() => undefined);
  }, []);

  const sourceConnection = useMemo(
    () => connections.find((connection) => String(connection.id) === source) ?? null,
    [connections, source],
  );

  const filteredOwned = useMemo(
    () =>
      (reviewSets ?? []).filter(
        (reviewSet) =>
          (mode === 'all' || reviewSet.mode === mode) &&
          reviewSetMatches(reviewSet, query) &&
          reviewSetMatchesConnection(reviewSet, sourceConnection, true),
      ),
    [reviewSets, mode, query, sourceConnection],
  );
  const filteredShared = useMemo(
    () =>
      (sharedSets ?? []).filter(
        (reviewSet) =>
          (mode === 'all' || reviewSet.mode === mode) &&
          reviewSetMatches(reviewSet, query) &&
          reviewSetMatchesConnection(reviewSet, sourceConnection, false),
      ),
    [sharedSets, mode, query, sourceConnection],
  );
  const filtering = Boolean(query.trim()) || mode !== 'all' || sourceConnection !== null;

  return (
    <div className="page-scroll">
      <div className="page-inner">
        <div className="page-title-row">
          <Heading as="h1" variant="medium">
            Review sets
          </Heading>
          <Button variant="primary" leadingVisual={PlusIcon} onClick={() => navigate('/review-sets/new')}>
            New review set
          </Button>
        </div>

        <div className="dashboard-filters">
          <TextInput
            block
            leadingVisual={SearchIcon}
            aria-label="Filter review sets"
            placeholder="Filter by name, repository, branch, or target"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Select aria-label="Filter by mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
            <Select.Option value="all">All modes</Select.Option>
            <Select.Option value="pattern">Pattern-based</Select.Option>
            <Select.Option value="per-repo">Per-repo</Select.Option>
            <Select.Option value="stack">Stacked branches</Select.Option>
            <Select.Option value="pull-requests">Pull requests</Select.Option>
          </Select>
          {connections.length > 0 ? (
            <Select
              aria-label="Filter by source forge connection"
              value={source}
              onChange={(event) => setSource(event.target.value)}
            >
              <Select.Option value="all">All connections</Select.Option>
              {connections.map((connection) => (
                <Select.Option key={connection.id} value={String(connection.id)}>
                  {serviceNames[connection.kind]} · {connection.host}/{connection.login}
                </Select.Option>
              ))}
            </Select>
          ) : null}
          {filtering ? (
            <Button
              size="small"
              variant="invisible"
              onClick={() => {
                setQuery('');
                setMode('all');
                setSource('all');
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>

        {error ? <Flash variant="danger">{error}</Flash> : null}
        {!reviewSets && !error ? <Spinner aria-label="Loading review sets" /> : null}

        {reviewSets && filteredOwned.length === 0 && filteredShared.length === 0 ? (
          <div className="empty-state">
            {filtering ? 'No review sets match these filters.' : 'No review sets yet. Create one to watch a branch across repositories.'}
          </div>
        ) : null}

        {filteredOwned.length > 0 ? (
          <div className="repo-list">
            {filteredOwned.map((reviewSet) => (
              <ReviewSetItem key={reviewSet.id} reviewSet={reviewSet} />
            ))}
          </div>
        ) : null}

        {filteredShared.length > 0 ? (
          <>
            <Heading as="h2" variant="small" className="section-heading">
              Review sets from others
            </Heading>
            <div className="repo-list">
              {filteredShared.map((reviewSet) => (
                <ReviewSetItem key={reviewSet.id} reviewSet={reviewSet} />
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
