import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AnchoredOverlay,
  BranchName,
  Button,
  Checkbox,
  Flash,
  FormControl,
  Heading,
  IconButton,
  Select,
  Spinner,
  Textarea,
  TextInput,
  useConfirm,
} from '@primer/react';
import { FilterIcon, LockIcon, PlusIcon, SearchIcon, TrashIcon, XIcon } from '@primer/octicons-react';
import type { AvailableRepo, RepoSource, ReviewSet, ReviewSetMode, ReviewSetRepo } from '../../shared/types';
import { repoLabel } from '../../shared/types';
import { ServiceIcon, serviceDetail } from '../components/ServiceIcon';
import { del, post, put, api } from '../lib/api';
import { streamJson } from '../lib/ndjson';
import { useDetail } from '../lib/useDetail';

interface FormState {
  name: string;
  mode: ReviewSetMode;
  selected: ReviewSetRepo[];
  branchRegex: string;
  targetBranch: string;
}

const emptyForm: FormState = { name: '', mode: 'pattern', selected: [], branchRegex: '', targetBranch: 'main' };

type BranchList = { state: 'loading' } | { state: 'error' } | { state: 'ready'; branches: string[] };

type RepoStreamEvent =
  | {
      type: 'connections';
      connections: { connectionId: number; kind: ReviewSetRepo['kind']; host: string; login: string; label: string }[];
    }
  | { type: 'loaded'; connectionId: number; sources: RepoSource[]; repos: AvailableRepo[]; error: { connectionId: number; message: string } | null }
  | { type: 'done' }
  | { type: 'error'; message: string };

interface PendingSource {
  connectionId: number;
  kind: ReviewSetRepo['kind'];
  host: string;
  login: string;
  label: string;
}

export function ReviewSetFormPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const editing = Boolean(id);
  const { detail, error: loadError } = useDetail(id);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prLinks, setPrLinks] = useState('');
  const [importing, setImporting] = useState(false);
  const [available, setAvailable] = useState<AvailableRepo[] | null>(null);
  const [sources, setSources] = useState<RepoSource[]>([]);
  const [repoErrors, setRepoErrors] = useState<{ connectionId: number; message: string }[]>([]);
  const [pendingSources, setPendingSources] = useState<PendingSource[]>([]);
  const [search, setSearch] = useState('');
  const [hiddenSources, setHiddenSources] = useState<Set<string>>(new Set());
  const [filterOpen, setFilterOpen] = useState(false);
  const [branches, setBranches] = useState<Record<string, BranchList>>({});
  const [otherSets, setOtherSets] = useState<ReviewSet[] | null>(null);
  const [mergeSearch, setMergeSearch] = useState('');
  const [mergingSetId, setMergingSetId] = useState<number | null>(null);
  const confirm = useConfirm();

  const branchKey = (connectionId: number, repo: string) => `${connectionId}:${repo}`;

  // A foreign review set's repositories reference the owner's connections; act
  // on them with the viewer's own matching connection.
  const actorConnectionId = (item: ReviewSetRepo): number => {
    if (!detail || detail.owned) return item.connectionId;
    if (sources.some((source) => source.connectionId === item.connectionId)) return item.connectionId;
    return (
      sources.find(
        (source) => source.kind === item.kind && source.host === item.host && (item.kind !== 'ado' || source.org === item.org),
      )?.connectionId ?? item.connectionId
    );
  };

  const loadBranches = (connectionId: number, repo: string, fetchConnectionId = connectionId) => {
    const key = branchKey(connectionId, repo);
    setBranches((current) => (current[key] ? current : { ...current, [key]: { state: 'loading' } }));
    api<{ branches: string[] }>(`/repos/branches?connectionId=${fetchConnectionId}&repo=${encodeURIComponent(repo)}`)
      .then((result) => setBranches((current) => ({ ...current, [key]: { state: 'ready', branches: result.branches } })))
      .catch(() => setBranches((current) => ({ ...current, [key]: { state: 'error' } })));
  };

  useEffect(() => {
    if (form.mode === 'pattern' || !sources.length) return;
    for (const item of form.selected) {
      if (!branches[branchKey(item.connectionId, item.repo)]) {
        loadBranches(item.connectionId, item.repo, actorConnectionId(item));
      }
    }
  }, [form.mode, form.selected, sources, detail]);

  useEffect(() => {
    const controller = new AbortController();
    setAvailable(null);
    setSources([]);
    setRepoErrors([]);
    setPendingSources([]);
    const handle = (event: RepoStreamEvent) => {
      if (event.type === 'connections') {
        setPendingSources(event.connections);
        if (event.connections.length === 0) setAvailable([]);
      } else if (event.type === 'loaded') {
        setPendingSources((current) => current.filter((source) => source.connectionId !== event.connectionId));
        setAvailable((current) => [...(current ?? []), ...event.repos]);
        setSources((current) => [...current, ...event.sources]);
        if (event.error) setRepoErrors((current) => [...current, event.error!]);
      } else if (event.type === 'error') {
        setPendingSources([]);
        setAvailable((current) => current ?? []);
        setRepoErrors([{ connectionId: 0, message: event.message }]);
      }
    };
    streamJson<RepoStreamEvent>('/repos/stream', handle, controller.signal).catch((err: Error) => {
      if (err.name === 'AbortError') return;
      setPendingSources([]);
      setAvailable((current) => current ?? []);
      setRepoErrors((current) => [...current, { connectionId: 0, message: err.message }]);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!detail) return;
    setForm({
      name: detail.reviewSet.name,
      mode: detail.reviewSet.mode,
      selected: detail.reviewSet.repos,
      branchRegex: detail.reviewSet.branchRegex,
      targetBranch: detail.reviewSet.targetBranch || 'main',
    });
  }, [detail]);

  // The owner's other review sets, as candidates to merge into this one.
  useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    api<{ reviewSets: ReviewSet[] }>('/review-sets')
      .then((result) => {
        if (!cancelled) setOtherSets(result.reviewSets);
      })
      .catch(() => {
        if (!cancelled) setOtherSets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [editing]);

  const mergeCandidates = useMemo(
    () => (otherSets ?? []).filter((set) => String(set.id) !== id),
    [otherSets, id],
  );

  const visibleMergeCandidates = useMemo(() => {
    const needle = mergeSearch.trim().toLowerCase();
    return needle ? mergeCandidates.filter((set) => set.name.toLowerCase().includes(needle)) : mergeCandidates;
  }, [mergeCandidates, mergeSearch]);

  const update = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));

  // Show the account/org on repositories whose host is served by more than one
  // connection (e.g. several Azure DevOps organizations).
  const ambiguousHosts = useMemo(() => {
    const hosts = new Map<string, number>();
    for (const source of sources) hosts.set(source.host, (hosts.get(source.host) ?? 0) + 1);
    return new Set([...hosts.entries()].filter(([, count]) => count > 1).map(([host]) => host));
  }, [sources]);

  const results = useMemo(() => {
    if (!available) return [];
    const needle = search.trim().toLowerCase();
    return available
      .filter((repo) => !hiddenSources.has(repo.sourceId))
      .filter(
        (repo) =>
          !form.selected.some(
            (item) =>
              item.repo === repo.repo &&
              (item.connectionId === repo.connectionId ||
                (item.kind === repo.kind && item.host === repo.host && (repo.kind !== 'ado' || item.org === repo.org))),
          ),
      )
      .filter((repo) => !needle || repoLabel(repo).toLowerCase().includes(needle))
      .slice(0, 100);
  }, [available, form.selected, search, hiddenSources]);

  const addRepo = (repo: AvailableRepo) => {
    update({
      selected: [
        ...form.selected,
        {
          connectionId: repo.connectionId,
          repo: repo.repo,
          kind: repo.kind,
          host: repo.host,
          org: repo.org,
          branch: null,
          target: null,
          position: 0,
        },
      ],
    });
    setSearch('');
  };

  const addAllResults = () => {
    const additions = results.map((repo) => ({
      connectionId: repo.connectionId,
      repo: repo.repo,
      kind: repo.kind,
      host: repo.host,
      org: repo.org,
      branch: null,
      target: null,
      position: 0,
    }));
    update({ selected: [...form.selected, ...additions] });
    setSearch('');
  };

  /** The source a selected repository belongs to, for its label. */
  const sourceLabelFor = (item: ReviewSetRepo): string | undefined => {
    const connectionId = actorConnectionId(item);
    const owner = item.repo.split('/')[0].toLowerCase();
    const source =
      sources.find((candidate) => candidate.connectionId === connectionId && candidate.login.toLowerCase() === owner) ??
      sources.find((candidate) => candidate.connectionId === connectionId);
    return source?.label;
  };

  const toggleSource = (sourceId: string) => {
    setHiddenSources((current) => {
      const next = new Set(current);
      if (next.has(sourceId)) next.delete(sourceId);
      else next.add(sourceId);
      return next;
    });
  };

  const removeRepo = (connectionId: number, repo: string) => {
    update({ selected: form.selected.filter((item) => !(item.connectionId === connectionId && item.repo === repo)) });
  };

  /** The layers of one repository, bottom (position 0) first. */
  const stackOf = (connectionId: number, repo: string): ReviewSetRepo[] =>
    form.selected
      .filter((item) => item.connectionId === connectionId && item.repo === repo)
      .sort((a, b) => a.position - b.position);

  /** The distinct repositories in selection order. */
  const stacks = useMemo(() => {
    const seen = new Map<string, ReviewSetRepo>();
    for (const item of form.selected) {
      const key = `${item.connectionId}:${item.repo}`;
      if (!seen.has(key)) seen.set(key, item);
    }
    return [...seen.values()];
  }, [form.selected]);

  const addLayer = (item: ReviewSetRepo) => {
    const layers = stackOf(item.connectionId, item.repo);
    update({
      selected: [
        ...form.selected,
        { ...item, branch: null, target: null, position: layers.length },
      ],
    });
  };

  const removeLayer = (connectionId: number, repo: string, position: number) => {
    const remaining = stackOf(connectionId, repo).filter((layer) => layer.position !== position);
    const renumbered = remaining.map((layer, index) => ({ ...layer, position: index }));
    update({
      selected: [...form.selected.filter((item) => !(item.connectionId === connectionId && item.repo === repo)), ...renumbered],
    });
  };

  const setRepoBranches = (connectionId: number, repo: string, patch: { branch?: string; target?: string }, position = 0) => {
    update({
      selected: form.selected.map((item) =>
        item.connectionId === connectionId && item.repo === repo && item.position === position ? { ...item, ...patch } : item,
      ),
    });
  };

  const branchOptions = (item: ReviewSetRepo, value: string | null, usedBranches: string[] = []): string[] => {
    const list = branches[branchKey(item.connectionId, item.repo)];
    const known = (list?.state === 'ready' ? list.branches : []).filter((branch) => !usedBranches.includes(branch));
    return value && !known.includes(value) ? [value, ...known] : known;
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const body = {
      name: form.name,
      mode: form.mode,
      repos: form.selected.map((item) => ({
        connectionId: item.connectionId,
        repo: item.repo,
        branch: item.branch,
        target: item.target,
        position: item.position,
        pullRequest: item.pullRequest,
      })),
      branchRegex: form.branchRegex,
      targetBranch: form.targetBranch,
    };
    try {
      const result = editing
        ? await put<{ detail: { reviewSet: ReviewSet } }>(`/review-sets/${id}`, body)
        : await post<{ detail: { reviewSet: ReviewSet } }>('/review-sets', body);
      navigate(`/review-sets/${result.detail.reviewSet.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const createFromPullRequests = async () => {
    setImporting(true);
    setError(null);
    try {
      const result = await post<{ detail: { reviewSet: ReviewSet } }>('/review-sets/from-pull-requests', {
        name: form.name,
        urls: prLinks,
      });
      navigate(`/review-sets/${result.detail.reviewSet.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const mergeSet = async (source: ReviewSet) => {
    if (!id) return;
    const approved = await confirm({
      title: 'Merge another review set?',
      content: `Everything in “${source.name}” moves into this review set: its repositories, comments, viewed marks and described changes. “${source.name}” is then deleted. This cannot be undone.`,
      confirmButtonContent: 'Merge review sets',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    setMergingSetId(source.id);
    setError(null);
    try {
      const result = await post<{ detail: { reviewSet: ReviewSet } }>(`/review-sets/${id}/merge-from`, {
        sourceId: source.id,
      });
      setForm((current) => ({ ...current, selected: result.detail.reviewSet.repos }));
      setOtherSets((current) => (current ?? []).filter((set) => set.id !== source.id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setMergingSetId(null);
    }
  };

  const remove = async () => {
    if (!id) return;
    const approved = await confirm({
      title: 'Delete this review set?',
      content: 'Its comments and reviewed files are removed. The repositories on the forges are not changed.',
      confirmButtonContent: 'Delete review set',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    try {
      await del(`/review-sets/${id}`);
      navigate('/');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (saving) {
    return (
      <div className="centered">
        <div className="load-card">
          <Spinner size="medium" aria-label={editing ? 'Saving the review set' : 'Creating the review set'} />
          <div className="stack load-card-body">
            <strong>{editing ? 'Saving the review set…' : 'Creating the review set…'}</strong>
            <span className="load-meta">
              {form.name ? `${form.name} · ` : ''}Checking the repositories, matching branches and building the diffs next.
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (editing && !detail && !loadError) {
    return (
      <div className="centered">
        <div className="load-card">
          <Spinner size="medium" aria-label="Loading review set" />
          <div className="stack load-card-body">
            <strong>Loading the review set…</strong>
            <span className="load-meta">Reading its repositories and settings.</span>
          </div>
        </div>
      </div>
    );
  }

  if (editing && detail && !detail.canManage) {
    return (
      <div className="page-scroll">
        <div className="page-inner" style={{ maxWidth: 760 }}>
          <Heading as="h1" variant="medium">
            Review set settings
          </Heading>
          <Flash variant="danger">
            You need merge permission on every repository in this review set to change its settings.
          </Flash>
          <div className="form-actions">
            <Button onClick={() => navigate(`/review-sets/${id}`)}>Back to the review set</Button>
          </div>
        </div>
      </div>
    );
  }

  const invalidErrors = detail?.pr.state === 'invalid' ? detail.pr.errors : [];

  return (
    <div className="page-scroll">
      <div className="page-inner" style={{ maxWidth: 760 }}>
        <Heading as="h1" variant="medium">
          {editing ? 'Review set settings' : 'New review set'}
        </Heading>
        {loadError ? <Flash variant="danger">{loadError}</Flash> : null}
        {error ? <Flash variant="danger">{error}</Flash> : null}
        {repoErrors.map((repoError) => (
          <Flash variant="warning" key={`${repoError.connectionId}:${repoError.message}`}>
            Could not list repositories — {repoError.message}
          </Flash>
        ))}
        {invalidErrors.length > 0 ? (
          <Flash variant="danger">
            <strong>Invalid configuration</strong>
            <ul className="error-list">
              {invalidErrors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </Flash>
        ) : null}

        {!editing ? (
          <>
            <FormControl>
              <FormControl.Label>Create from pull requests</FormControl.Label>
              <Textarea
                block
                rows={4}
                value={prLinks}
                onChange={(event) => setPrLinks(event.target.value)}
                placeholder={
                  'https://github.com/owner/repo/pull/123\nhttps://git.example.com/owner/repo/pulls/456'
                }
              />
              <FormControl.Caption>
                Paste one pull request URL per line. The source and target branches come from the pull requests.
              </FormControl.Caption>
            </FormControl>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button
                variant="primary"
                disabled={!prLinks.trim() || importing || saving}
                onClick={createFromPullRequests}
              >
                {importing ? 'Reading pull requests…' : 'Import pull requests'}
              </Button>
            </div>
          </>
        ) : null}

        <FormControl>
          <FormControl.Label>Name</FormControl.Label>
          <TextInput block value={form.name} onChange={(event) => update({ name: event.target.value })} placeholder="Release 2.4" />
        </FormControl>

        <FormControl>
          <FormControl.Label>Repositories</FormControl.Label>
          <div className="repo-picker-search">
            <TextInput
              block
              leadingVisual={PlusIcon}
              placeholder="Filter repositories, e.g. org/"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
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
                  aria-label="Filter repositories by forge"
                  variant={hiddenSources.size > 0 ? 'primary' : 'default'}
                />
              )}
            >
              <div className="stack sources-menu" style={{ padding: 12, gap: 8 }}>
                <strong style={{ fontSize: 12 }}>Sources</strong>
                {pendingSources.map((source) => (
                  <span key={`pending:${source.connectionId}`} className="row" style={{ gap: 8, fontSize: 12 }}>
                    <Spinner size="small" aria-label={`Loading ${source.label}`} />
                    <ServiceIcon kind={source.kind} detail={serviceDetail(source.kind, source)} />
                    <span className="source-label">{source.label}</span>
                  </span>
                ))}
                {sources.map((source) => (
                  <label key={source.id} className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 12 }}>
                    <Checkbox checked={!hiddenSources.has(source.id)} onChange={() => toggleSource(source.id)} />
                    <ServiceIcon kind={source.kind} detail={serviceDetail(source.kind, source)} />
                    <span className="source-label">{source.label}</span>
                  </label>
                ))}
                {sources.length === 0 && pendingSources.length === 0 ? (
                  <span style={{ fontSize: 12 }}>No forges connected.</span>
                ) : null}
              </div>
            </AnchoredOverlay>
          </div>
          {pendingSources.length > 0 ? (
            <div className="row" style={{ gap: 6, marginTop: 8, color: 'var(--fgColor-muted)', fontSize: 12 }}>
              <Spinner size="small" aria-label="Loading forge repositories" />
              Loading {pendingSources.map((source) => source.label).join(', ')}…
            </div>
          ) : null}
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <Button
              size="small"
              variant={form.mode === 'pattern' ? 'primary' : 'invisible'}
              onClick={() => update({ mode: 'pattern' })}
            >
              Pattern-based
            </Button>
            <Button
              size="small"
              variant={form.mode === 'per-repo' ? 'primary' : 'invisible'}
              onClick={() => update({ mode: 'per-repo' })}
            >
              Per-repo
            </Button>
            <Button
              size="small"
              variant={form.mode === 'stack' ? 'primary' : 'invisible'}
              onClick={() => update({ mode: 'stack' })}
            >
              Stacked branches
            </Button>
          </div>
          <FormControl.Caption>
            {form.mode === 'per-repo'
              ? 'Pick a source and target branch for every repository below. Repositories without a source branch are skipped.'
              : form.mode === 'stack'
                ? 'Each repository gets a stack: an ordered chain of branches. Every layer is reviewed on its own against the layer below it, and the stack merges bottom-up. Add layers with “Add layer”.'
                : 'Branches are matched with the patterns configured further down.'}
          </FormControl.Caption>
          {available === null ? <Spinner size="small" aria-label="Loading repositories" /> : null}
          {available !== null && results.length > 0 ? (
            <>
              <div className="repo-picker-actions">
                <Button size="small" variant="invisible" onClick={addAllResults}>
                  Select all {results.length} shown
                </Button>
              </div>
              <div className="repo-picker-results">
                {results.map((repo) => (
                  <button
                    type="button"
                    className="repo-picker-item"
                    key={`${repo.connectionId}:${repo.repo}`}
                    onClick={() => addRepo(repo)}
                  >
                    <span className="mono">
                      {repo.host}/{repo.repo}
                    </span>
                    <span className="row" style={{ gap: 8 }}>
                      {ambiguousHosts.has(repo.host) ? <span className="repo-source">{repo.sourceLabel}</span> : null}
                      {repo.private ? (
                        <span
                          title="Private repository"
                          aria-label="Private repository"
                          style={{ display: 'inline-flex', color: 'var(--fgColor-muted)' }}
                        >
                          <LockIcon size={12} />
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {available !== null && results.length === 0 && pendingSources.length === 0 ? (
            <FormControl.Caption>
              {search ? `No repositories match "${search}".` : 'No repositories available. Connect a forge under Settings.'}
            </FormControl.Caption>
          ) : null}
        </FormControl>

        {form.selected.length > 0 ? (
          <div className="repo-picker-selected">
            <h3 className="repo-picker-selected-title">Included repositories</h3>
            {form.mode === 'stack'
              ? stacks.map((item) => {
                  const layers = stackOf(item.connectionId, item.repo);
                  return (
                    <div className="repo-picker-selected-item" key={`${item.connectionId}:${item.repo}`}>
                      <div className="repo-picker-selected-head">
                        <span className="mono">
                          {item.host}/{item.repo}
                        </span>
                        <span className="row" style={{ gap: 8 }}>
                          {ambiguousHosts.has(item.host) ? (
                            <span className="repo-source">{sourceLabelFor(item)}</span>
                          ) : null}
                          <ServiceIcon kind={item.kind} detail={serviceDetail(item.kind, item)} />
                          <Button
                            size="small"
                            variant="danger"
                            leadingVisual={XIcon}
                            aria-label={`Remove ${item.repo}`}
                            onClick={() => removeRepo(item.connectionId, item.repo)}
                          />
                        </span>
                      </div>
                      <div className="stack-chain">
                        <BranchName>{form.targetBranch || 'main'}</BranchName>
                        {layers.map((layer, index) => (
                          <span className="row" style={{ gap: 6 }} key={`${layer.position}`}>
                            <span className="stack-arrow" aria-hidden="true">
                              →
                            </span>
                            <span className="stack-node">
                              <span className="stack-layer">Layer {index + 1}</span>
                              <Select
                                size="small"
                                aria-label={`Branch for layer ${index + 1} of ${item.repo}`}
                                value={layer.branch ?? ''}
                                onChange={(event) =>
                                  setRepoBranches(item.connectionId, item.repo, { branch: event.target.value }, layer.position)
                                }
                              >
                                <Select.Option value="">Branch…</Select.Option>
                                {branchOptions(
                                  item,
                                  layer.branch,
                                  layers
                                    .filter((other) => other.position !== layer.position)
                                    .map((other) => other.branch)
                                    .filter((branch): branch is string => Boolean(branch)),
                                ).map((branch) => (
                                  <Select.Option key={branch} value={branch}>
                                    {branch}
                                  </Select.Option>
                                ))}
                              </Select>
                              <Button
                                size="small"
                                variant="invisible"
                                leadingVisual={XIcon}
                                aria-label={`Remove layer ${index + 1} of ${item.repo}`}
                                onClick={() => removeLayer(item.connectionId, item.repo, layer.position)}
                              />
                            </span>
                          </span>
                        ))}
                      </div>
                      <div>
                        <Button size="small" leadingVisual={PlusIcon} onClick={() => addLayer(item)}>
                          Add layer
                        </Button>
                      </div>
                    </div>
                  );
                })
              : form.selected.map((item) => (
                  <div className="repo-picker-selected-item" key={`${item.connectionId}:${item.repo}`}>
                    <div className="repo-picker-selected-head">
                      <span className="mono">
                        {item.host}/{item.repo}
                      </span>
                      <span className="row" style={{ gap: 8 }}>
                        {ambiguousHosts.has(item.host) ? <span className="repo-source">{sourceLabelFor(item)}</span> : null}
                        <ServiceIcon kind={item.kind} detail={serviceDetail(item.kind, item)} />
                        <Button
                          size="small"
                          variant="danger"
                          leadingVisual={XIcon}
                          aria-label={`Remove ${item.repo}`}
                          onClick={() => removeRepo(item.connectionId, item.repo)}
                        />
                      </span>
                    </div>
                    {form.mode === 'per-repo' ? (
                      <div className="repo-picker-branches">
                        <Select
                          size="small"
                          aria-label={`Source branch for ${item.repo}`}
                          value={item.branch ?? ''}
                          onChange={(event) => setRepoBranches(item.connectionId, item.repo, { branch: event.target.value })}
                        >
                          <Select.Option value="">Source branch…</Select.Option>
                          {branchOptions(item, item.branch).map((branch) => (
                            <Select.Option key={branch} value={branch}>
                              {branch}
                            </Select.Option>
                          ))}
                        </Select>
                        <Select
                          size="small"
                          aria-label={`Target branch for ${item.repo}`}
                          value={item.target ?? ''}
                          onChange={(event) => setRepoBranches(item.connectionId, item.repo, { target: event.target.value })}
                        >
                          <Select.Option value="">Target branch…</Select.Option>
                          {branchOptions(item, item.target).map((branch) => (
                            <Select.Option key={branch} value={branch}>
                              {branch}
                            </Select.Option>
                          ))}
                        </Select>
                      </div>
                    ) : null}
                  </div>
                ))}
          </div>
        ) : (
          <FormControl.Caption>No repositories selected yet.</FormControl.Caption>
        )}

        {editing ? (
          <div className="repo-picker-selected">
            <h3 className="repo-picker-selected-title">Merge another review set</h3>
            <p className="merge-set-hint">
              Its repositories, comments, viewed files and described changes move here, then it is deleted. Its
              repositories are adapted to this review set’s mode.
            </p>
            {mergeCandidates.length > 0 ? (
              <div className="merge-set-search">
                <TextInput
                  block
                  leadingVisual={SearchIcon}
                  placeholder="Search review sets"
                  aria-label="Search review sets to merge"
                  value={mergeSearch}
                  onChange={(event) => setMergeSearch(event.target.value)}
                />
              </div>
            ) : null}
            {mergeCandidates.length === 0 ? (
              <p className="merge-set-hint">
                {otherSets === null ? 'Loading other review sets…' : 'You have no other review sets to merge.'}
              </p>
            ) : visibleMergeCandidates.length === 0 ? (
              <p className="merge-set-hint">No review sets match “{mergeSearch.trim()}”.</p>
            ) : (
              visibleMergeCandidates.map((set) => (
                <div className="repo-picker-selected-item" key={set.id}>
                  <div className="repo-picker-selected-head">
                    <span>{set.name}</span>
                    <span className="row" style={{ gap: 8 }}>
                      <span className="repo-source">
                        {set.repos.length} {set.repos.length === 1 ? 'repository' : 'repositories'}
                      </span>
                      <Button
                        size="small"
                        variant="danger"
                        disabled={mergingSetId !== null}
                        onClick={() => mergeSet(set)}
                      >
                        {mergingSetId === set.id ? 'Merging…' : 'Merge'}
                      </Button>
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : null}

        {form.mode === 'pattern' ? (
          <FormControl>
            <FormControl.Label>Branch pattern</FormControl.Label>
            <FormControl.Caption>
              One or more regular expressions separated by commas, for example ^main$, ^release/v2\.\d+. Across all patterns
              each repository must match at most one branch.
            </FormControl.Caption>
            <TextInput
              block
              value={form.branchRegex}
              onChange={(event) => update({ branchRegex: event.target.value })}
              placeholder="^main$, ^release/v2\\.\\d+"
            />
          </FormControl>
        ) : null}

        {form.mode === 'pattern' || form.mode === 'stack' ? (
          <FormControl>
            <FormControl.Label>Target branch</FormControl.Label>
            <FormControl.Caption>
              {form.mode === 'stack'
                ? 'The branch the bottom layer is compared against and merged into. It is created for repositories where it does not exist yet.'
                : 'The branch your matched branches are compared against. It is created for repositories where it does not exist yet.'}
            </FormControl.Caption>
            <TextInput block value={form.targetBranch} onChange={(event) => update({ targetBranch: event.target.value })} />
          </FormControl>
        ) : null}

        <div className="form-actions form-actions-floating">
          {editing && detail?.owned ? (
            <Button variant="danger" leadingVisual={TrashIcon} onClick={remove}>
              Delete
            </Button>
          ) : null}
          <Button onClick={() => navigate(editing ? `/review-sets/${id}` : '/')}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || form.selected.length === 0}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Create review set'}
          </Button>
        </div>
      </div>
    </div>
  );
}
