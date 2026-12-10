import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AnchoredOverlay,
  BranchName,
  Button,
  Checkbox,
  Flash,
  Heading,
  IconButton,
  Label,
  Spinner,
  TextInput,
} from '@primer/react';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  FilterIcon,
  GitBranchIcon,
  PlusIcon,
  RepoIcon,
  SearchIcon,
} from '@primer/octicons-react';
import type { MeResponse, ReviewSet } from '../../shared/types';
import { repoLabel } from '../../shared/types';
import { ServiceIcon, serviceDetail } from '../components/ServiceIcon';
import { UserAvatar } from '../components/UserAvatar';
import { SearchableSelect } from '../components/SearchableSelect';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import { useAppContext } from '../lib/appContext';
import { useTitle } from '../lib/useTitle';
import { reviewSetMatches, reviewSetMatchesConnection } from '../lib/reviewSetSearch';

/** Labels a connection like the repository sources in the review set settings. */
function connectionSourceLabel(connection: MeResponse['connections'][number]): string {
  const path = new URL(connection.baseUrl).pathname.replace(/^\/+|\/+$/g, '');
  return `${connection.host}${path ? `/${path}` : ''} · ${connection.login}`;
}

type SortKey = 'name' | 'mode' | 'branches' | 'repos' | 'owner' | 'updated' | 'created';

const modeLabels: Record<ReviewSet['mode'], string> = {
  pattern: 'Pattern-based',
  'per-repo': 'Per-repo',
  stack: 'Stacked branches',
  'pull-requests': 'Pull requests',
};

interface ReviewSetRow {
  key: string;
  set: ReviewSet;
  owned: boolean;
  ownerName: string;
  modeLabel: string;
  modeVariant: 'secondary' | 'accent';
  repoCount: number;
  repoName: string | null;
  layers: number;
  repoTitle: string;
  branchText: string;
  branchTitle: string;
  branchNode: ReactNode;
  updatedLabel: string;
  updatedTitle: string;
  createdLabel: string;
  createdTitle: string;
}

function createdTitle(value: string): string {
  const normalized = value.includes('T') || value.endsWith('Z') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function reviewSetRow(reviewSet: ReviewSet, owned: boolean, currentUserName: string): ReviewSetRow {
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

  let branchText = '';
  let branchNode: ReactNode = null;
  if (reviewSet.mode === 'pull-requests') {
    branchText = `${reviewSet.repos.length} pull requests → their targets`;
    branchNode = (
      <span className="branch-cell" title={branchPairs}>
        <GitBranchIcon size={14} />
        {reviewSet.repos.length} {reviewSet.repos.length === 1 ? 'pull request' : 'pull requests'} → their targets
      </span>
    );
  } else if (reviewSet.mode === 'pattern') {
    branchText = `/${reviewSet.branchRegex}/ → ${reviewSet.targetBranch}`;
    branchNode = (
      <span className="branch-cell">
        <GitBranchIcon size={14} />
        <span className="mono">/{reviewSet.branchRegex}/</span>
        <span className="table-muted">→</span>
        <BranchName>{reviewSet.targetBranch}</BranchName>
      </span>
    );
  } else if (reviewSet.mode === 'stack') {
    branchText = `${layers} layers in ${repos.length} stacks → ${reviewSet.targetBranch}`;
    branchNode = (
      <span className="branch-cell" title={branchPairs}>
        <GitBranchIcon size={14} />
        {layers} {layers === 1 ? 'layer' : 'layers'} → <BranchName>{reviewSet.targetBranch}</BranchName>
      </span>
    );
  } else {
    branchText =
      branches.length === 1
        ? `${branches[0].branch} → ${branches[0].target ?? reviewSet.targetBranch}`
        : sharedTarget !== null
          ? `${branches.length} branches → ${sharedTarget}`
          : `${branches.length} branches → their own targets`;
    branchNode = (
      <span className="branch-cell" title={branchPairs}>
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
    );
  }

  return {
    key: `${owned ? 'owned' : 'shared'}:${reviewSet.id}`,
    set: reviewSet,
    owned,
    ownerName: reviewSet.owner?.name ?? currentUserName,
    modeLabel: modeLabels[reviewSet.mode],
    modeVariant: reviewSet.mode === 'stack' ? 'accent' : 'secondary',
    repoCount: repos.length,
    repoName: repos.length === 1 ? repoLabel(repos[0]) : null,
    layers,
    repoTitle: repos.map((repo) => repoLabel(repo)).join('\n'),
    branchText,
    branchTitle: branchPairs || (reviewSet.mode === 'pattern' ? `target: ${reviewSet.targetBranch}` : ''),
    branchNode,
    updatedLabel: timeAgo(reviewSet.updatedAt),
    updatedTitle: createdTitle(reviewSet.updatedAt),
    createdLabel: timeAgo(reviewSet.createdAt),
    createdTitle: createdTitle(reviewSet.createdAt),
  };
}

function sortValue(row: ReviewSetRow, key: SortKey): string | number {
  switch (key) {
    case 'name':
      return row.set.name;
    case 'mode':
      return row.modeLabel;
    case 'branches':
      return row.branchText;
    case 'repos':
      return row.repoCount;
    case 'owner':
      return row.ownerName;
    case 'updated':
      return row.set.updatedAt;
    case 'created':
      return row.set.createdAt;
  }
}

const columns: { key: SortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'mode', label: 'Mode' },
  { key: 'branches', label: 'Branches' },
  { key: 'repos', label: 'Repositories' },
  { key: 'owner', label: 'Owner' },
  { key: 'updated', label: 'Updated' },
  { key: 'created', label: 'Created' },
];

export function Dashboard() {
  useTitle('Review sets');
  const [reviewSets, setReviewSets] = useState<ReviewSet[] | null>(null);
  const [sharedSets, setSharedSets] = useState<ReviewSet[] | null>(null);
  const [connections, setConnections] = useState<MeResponse['connections']>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState(() => searchParams.get('q') ?? '');
  const [mode, setMode] = useState<'all' | ReviewSet['mode']>(() => {
    const value = searchParams.get('mode');
    return value === 'pattern' || value === 'per-repo' || value === 'stack' || value === 'pull-requests' ? value : 'all';
  });
  const [author, setAuthor] = useState(() => searchParams.get('author') ?? 'all');
  const [hiddenConnections, setHiddenConnections] = useState<Set<number>>(() => {
    const ids = (searchParams.get('hidden') ?? '')
      .split(',')
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0);
    return new Set(ids);
  });
  const [filterOpen, setFilterOpen] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; direction: 'asc' | 'desc' }>({ key: 'updated', direction: 'desc' });
  const navigate = useNavigate();
  const { user } = useAppContext();
  const filtersRef = useRef<HTMLDivElement>(null);
  const [filtersHeight, setFiltersHeight] = useState(0);
  const [filtersStuck, setFiltersStuck] = useState(false);

  // Keep the filters in the URL, so reloading or sharing the page keeps them.
  useEffect(() => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (query.trim()) next.set('q', query);
        else next.delete('q');
        if (mode !== 'all') next.set('mode', mode);
        else next.delete('mode');
        if (author !== 'all') next.set('author', author);
        else next.delete('author');
        if (hiddenConnections.size > 0) next.set('hidden', [...hiddenConnections].join(','));
        else next.delete('hidden');
        return next.toString() === current.toString() ? current : next;
      },
      { replace: true },
    );
  }, [query, mode, author, hiddenConnections, setSearchParams]);

  useEffect(() => {
    const element = filtersRef.current;
    if (!element) return;
    const update = () => setFiltersHeight(element.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = filtersRef.current;
    const scroll = element?.closest('.page-scroll');
    if (!element || !scroll) return;
    const update = () => {
      const edge = scroll.getBoundingClientRect().top;
      setFiltersStuck(element.getBoundingClientRect().top <= edge + 0.5);
    };
    update();
    scroll.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      scroll.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let polls = 0;
    // The cached list renders at once; a background forge sync adds or removes
    // pull-request sets, so poll while the server says it is still syncing.
    const load = async (): Promise<void> => {
      try {
        const result = await api<{ reviewSets: ReviewSet[]; sharedReviewSets?: ReviewSet[]; syncing?: boolean }>(
          '/review-sets',
        );
        if (cancelled) return;
        setReviewSets(result.reviewSets);
        setSharedSets(result.sharedReviewSets ?? []);
        setError(null);
        if (result.syncing && polls < 60) {
          polls += 1;
          timer = window.setTimeout(load, 2000);
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    };
    void load();
    api<MeResponse>('/me')
      .then((me) => setConnections(me.connections))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const visibleConnections = useMemo(
    () => connections.filter((connection) => !hiddenConnections.has(connection.id)),
    [connections, hiddenConnections],
  );

  const selfName = user?.name ?? 'You';
  const authors = useMemo(() => {
    const names = new Set<string>();
    if ((reviewSets ?? []).length > 0) names.add(selfName);
    for (const reviewSet of sharedSets ?? []) {
      if (reviewSet.owner?.name) names.add(reviewSet.owner.name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [reviewSets, sharedSets, selfName]);

  const matchesSource = (reviewSet: ReviewSet, owned: boolean) =>
    !connections.length || visibleConnections.some((connection) => reviewSetMatchesConnection(reviewSet, connection, owned));
  const matchesAuthor = (reviewSet: ReviewSet, owned: boolean) =>
    author === 'all' || author === (owned ? selfName : reviewSet.owner?.name);

  const filteredOwned = useMemo(
    () =>
      (reviewSets ?? []).filter(
        (reviewSet) =>
          (mode === 'all' || reviewSet.mode === mode) &&
          reviewSetMatches(reviewSet, query) &&
          matchesAuthor(reviewSet, true) &&
          matchesSource(reviewSet, true),
      ),
    [reviewSets, mode, query, author, selfName, connections, visibleConnections],
  );
  const filteredShared = useMemo(
    () =>
      (sharedSets ?? []).filter(
        (reviewSet) =>
          (mode === 'all' || reviewSet.mode === mode) &&
          reviewSetMatches(reviewSet, query) &&
          matchesAuthor(reviewSet, false) &&
          matchesSource(reviewSet, false),
      ),
    [sharedSets, mode, query, author, connections, visibleConnections],
  );
  const filtering = Boolean(query.trim()) || mode !== 'all' || author !== 'all' || hiddenConnections.size > 0;

  const rows = useMemo(() => {
    const name = user?.name ?? 'You';
    return [
      ...filteredOwned.map((reviewSet) => reviewSetRow(reviewSet, true, name)),
      ...filteredShared.map((reviewSet) => reviewSetRow(reviewSet, false, name)),
    ];
  }, [filteredOwned, filteredShared, user?.name]);

  const sortedRows = useMemo(() => {
    const direction = sort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const left = sortValue(a, sort.key);
      const right = sortValue(b, sort.key);
      const compared =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : String(left).localeCompare(String(right), undefined, { sensitivity: 'base', numeric: true });
      return compared !== 0 ? compared * direction : a.set.name.localeCompare(b.set.name);
    });
  }, [rows, sort]);

  const changeSort = (key: SortKey) => {
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: key === 'created' || key === 'repos' || key === 'updated' ? 'desc' : 'asc' },
    );
  };

  const toggleConnection = (id: number) => {
    setHiddenConnections((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="page-scroll dashboard-page">
      <div
        className="page-inner"
        style={filtersHeight ? ({ '--dashboard-filters-height': `${filtersHeight}px` } as CSSProperties) : undefined}
      >
        <div className="page-title-row">
          <Heading as="h1" variant="medium">
            Review sets
          </Heading>
          <Button variant="primary" leadingVisual={PlusIcon} onClick={() => navigate('/review-sets/new')}>
            New review set
          </Button>
        </div>

        <div className={`dashboard-filter-box${filtersStuck ? ' stuck' : ''}`} ref={filtersRef}>
          <div className="dashboard-filters">
          <TextInput
            block
            leadingVisual={SearchIcon}
            aria-label="Filter review sets"
            placeholder="Filter by name, repository, branch, or target"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <SearchableSelect
            ariaLabel="Filter by mode"
            value={mode}
            options={[
              { value: 'all', label: 'All modes' },
              { value: 'pattern', label: 'Pattern-based' },
              { value: 'per-repo', label: 'Per-repo' },
              { value: 'stack', label: 'Stacked branches' },
              { value: 'pull-requests', label: 'Pull requests' },
            ]}
            onChange={(value) => setMode(value as typeof mode)}
          />
          {authors.length > 1 ? (
            <SearchableSelect
              ariaLabel="Filter by author"
              value={author}
              options={[
                { value: 'all', label: 'All authors' },
                ...authors.map((name) => ({ value: name, label: name === selfName ? `${name} (you)` : name })),
              ]}
              onChange={setAuthor}
            />
          ) : null}
          {connections.length > 0 ? (
            <AnchoredOverlay
              open={filterOpen}
              onOpen={() => setFilterOpen(true)}
              onClose={() => setFilterOpen(false)}
              width="auto"
              align="end"
              renderAnchor={(anchorProps) => (
                <IconButton
                  {...anchorProps}
                  icon={FilterIcon}
                  aria-label="Filter review sets by source forge connection"
                  variant={hiddenConnections.size > 0 ? 'primary' : 'default'}
                />
              )}
            >
              <div className="stack sources-menu" style={{ padding: 12, gap: 8 }}>
                <strong style={{ fontSize: 12 }}>Sources</strong>
                {connections.map((connection) => (
                  <label key={connection.id} className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 12 }}>
                    <Checkbox checked={!hiddenConnections.has(connection.id)} onChange={() => toggleConnection(connection.id)} />
                    <ServiceIcon kind={connection.kind} detail={serviceDetail(connection.kind, connection)} />
                    <span className="source-label">{connectionSourceLabel(connection)}</span>
                  </label>
                ))}
              </div>
            </AnchoredOverlay>
          ) : null}
          {filtering ? (
            <Button
              size="small"
              variant="invisible"
              onClick={() => {
                setQuery('');
                setMode('all');
                setAuthor('all');
                setHiddenConnections(new Set());
              }}
            >
              Clear
            </Button>
          ) : null}
          </div>
        </div>

        {error ? <Flash variant="danger">{error}</Flash> : null}
        {!reviewSets && !error ? <Spinner aria-label="Loading review sets" /> : null}

        {reviewSets && sortedRows.length === 0 ? (
          <div className="empty-state">
            {filtering ? 'No review sets match these filters.' : 'No review sets yet. Create one to watch a branch across repositories.'}
          </div>
        ) : null}

        {sortedRows.length > 0 ? (
          <div className="review-sets-table-wrap">
            <table className="review-sets-table">
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      aria-sort={
                        sort.key === column.key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'
                      }
                    >
                      <button type="button" className="table-sort" onClick={() => changeSort(column.key)}>
                        {column.label}
                        {sort.key === column.key ? (
                          sort.direction === 'asc' ? (
                            <ChevronUpIcon size={12} />
                          ) : (
                            <ChevronDownIcon size={12} />
                          )
                        ) : null}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr
                    key={row.key}
                    className="review-sets-row"
                    onClick={() => navigate(`/review-sets/${row.set.id}`)}
                  >
                    <td>
                      <Link
                        className="review-set-name"
                        to={`/review-sets/${row.set.id}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {row.set.name}
                      </Link>
                    </td>
                    <td>
                      <Label variant={row.modeVariant}>{row.modeLabel}</Label>
                    </td>
                    <td className="review-set-branches" title={row.branchTitle}>
                      {row.branchNode}
                    </td>
                    <td title={row.repoTitle}>
                      <span className="row" style={{ gap: 6 }}>
                        <RepoIcon size={14} />
                        {row.repoName ? <span className="review-set-repo-name">{row.repoName}</span> : row.repoCount}
                        {row.layers > 0 ? (
                          <span className="table-muted">
                            · {row.layers} {row.layers === 1 ? 'layer' : 'layers'}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td>
                      {row.owned ? (
                        <span className="review-set-owner" title="You">
                          <UserAvatar src={user?.avatarUrl} name={user?.name ?? 'You'} size={16} />
                          {user?.name ?? 'You'}
                        </span>
                      ) : row.set.owner ? (
                        <span className="review-set-owner">
                          <UserAvatar src={row.set.owner.avatarUrl} name={row.set.owner.name} size={16} />
                          {row.set.owner.name}
                        </span>
                      ) : (
                        <span className="table-muted">—</span>
                      )}
                    </td>
                    <td className="review-set-created" title={row.updatedTitle}>
                      {row.updatedLabel}
                    </td>
                    <td className="review-set-created" title={row.createdTitle}>
                      {row.createdLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
