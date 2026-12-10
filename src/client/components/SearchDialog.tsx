import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog, Flash, Spinner, TextInput } from '@primer/react';
import {
  EyeIcon,
  GearIcon,
  HomeIcon,
  HubotIcon,
  PaintbrushIcon,
  PersonIcon,
  PlugIcon,
  PlusIcon,
  RepoIcon,
  SearchIcon,
  TrashIcon,
  type Icon,
} from '@primer/octicons-react';
import type { ReviewSet } from '../../shared/types';
import { api } from '../lib/api';
import { reviewSetMatchDescription, reviewSetSearchText } from '../lib/reviewSetSearch';

interface SearchResult {
  id: string;
  label: string;
  description: string;
  to: string;
  group: 'Review sets' | 'Settings' | 'Pages';
  icon: Icon;
  keywords: string;
}

const pages: SearchResult[] = [
  {
    id: 'home',
    label: 'Review sets',
    description: 'All review sets',
    to: '/',
    group: 'Pages',
    icon: HomeIcon,
    keywords: 'home dashboard',
  },
  {
    id: 'new-review-set',
    label: 'New review set',
    description: 'Create a review set from branches or pull request links',
    to: '/review-sets/new',
    group: 'Pages',
    icon: PlusIcon,
    keywords: 'create add new',
  },
];

const settings: SearchResult[] = [
  {
    id: 'settings',
    label: 'Settings',
    description: 'Account, connections and preferences',
    to: '/settings',
    group: 'Settings',
    icon: GearIcon,
    keywords: 'preferences account',
  },
  {
    id: 'settings-account',
    label: 'Account',
    description: 'Sign-in methods',
    to: '/settings?section=account',
    group: 'Settings',
    icon: PersonIcon,
    keywords: 'sign in identity login',
  },
  {
    id: 'settings-connections',
    label: 'Connections',
    description: 'Forge connections and installations',
    to: '/settings?section=connections',
    group: 'Settings',
    icon: PlugIcon,
    keywords: 'forge github forgejo azure tangled',
  },
  {
    id: 'settings-appearance',
    label: 'Appearance',
    description: 'Interface theme, diff font and text size',
    to: '/settings?section=appearance',
    group: 'Settings',
    icon: PaintbrushIcon,
    keywords: 'font diff size monospace',
  },
  {
    id: 'settings-reviewing',
    label: 'Reviewing',
    description: 'Viewed files and merge behavior',
    to: '/settings?section=reviewing',
    group: 'Settings',
    icon: EyeIcon,
    keywords: 'viewed marks merge return',
  },
  {
    id: 'settings-keybinds',
    label: 'Keybinds',
    description: 'Keyboard shortcuts',
    to: '/settings?section=keybinds',
    group: 'Settings',
    icon: GearIcon,
    keywords: 'shortcuts keyboard hotkeys',
  },
  {
    id: 'settings-agent',
    label: 'Agent access',
    description: 'MCP keys and agents',
    to: '/settings?section=agent',
    group: 'Settings',
    icon: HubotIcon,
    keywords: 'mcp keys tokens agents',
  },
  {
    id: 'settings-danger',
    label: 'Danger zone',
    description: 'Delete all mureview data',
    to: '/settings?section=danger',
    group: 'Settings',
    icon: TrashIcon,
    keywords: 'delete remove data',
  },
];

const settingItems: SearchResult[] = [
  {
    id: 'setting-profile',
    label: 'Profile name and avatar',
    description: 'Change the name and picture shown for your account',
    to: '/settings?section=account',
    group: 'Settings',
    icon: PersonIcon,
    keywords: 'nickname display name avatar picture photo',
  },
  {
    id: 'setting-sign-in',
    label: 'Sign-in methods',
    description: 'Accounts you can sign in with',
    to: '/settings?section=account',
    group: 'Settings',
    icon: PersonIcon,
    keywords: 'login identity provider email password github forgejo atproto tangled entra',
  },
  {
    id: 'setting-forges',
    label: 'Forge connections',
    description: 'GitHub, Forgejo, Azure DevOps and Tangled connections',
    to: '/settings?section=connections',
    group: 'Settings',
    icon: PlugIcon,
    keywords: 'github forgejo azure devops tangled access token installations',
  },
  {
    id: 'setting-theme',
    label: 'Interface theme',
    description: 'Changes the colors of the whole app',
    to: '/settings?section=appearance',
    group: 'Settings',
    icon: PaintbrushIcon,
    keywords: 'theme colors dark light appearance',
  },
  {
    id: 'setting-font',
    label: 'Monospace font',
    description: 'Font used for diffs, file paths and code',
    to: '/settings?section=appearance',
    group: 'Settings',
    icon: PaintbrushIcon,
    keywords: 'font monospace code diff',
  },
  {
    id: 'setting-diff-size',
    label: 'Diff text size',
    description: 'The size of code in diffs and the combined stack view',
    to: '/settings?section=appearance',
    group: 'Settings',
    icon: PaintbrushIcon,
    keywords: 'font size text code diff',
  },
  {
    id: 'setting-comment-size',
    label: 'Comment text size',
    description: 'The size of comments and replies',
    to: '/settings?section=appearance',
    group: 'Settings',
    icon: PaintbrushIcon,
    keywords: 'comment text size font',
  },
  {
    id: 'setting-auto-review-sets',
    label: 'Show my open pull requests automatically',
    description: 'Open pull requests involving you appear as review sets',
    to: '/settings?section=reviewing',
    group: 'Settings',
    icon: EyeIcon,
    keywords: 'pull requests review sets automatic assigned reviewer',
  },
  {
    id: 'setting-auto-mark-viewed',
    label: 'Mark files as viewed automatically',
    description: 'A file counts once it was fully visible in the diff',
    to: '/settings?section=reviewing',
    group: 'Settings',
    icon: EyeIcon,
    keywords: 'viewed files automatic mark reviewed',
  },
  {
    id: 'setting-hide-viewed',
    label: 'Hide viewed files in the file tree',
    description: 'Viewed files leave the tree',
    to: '/settings?section=reviewing',
    group: 'Settings',
    icon: EyeIcon,
    keywords: 'viewed files hidden tree',
  },
  {
    id: 'setting-return-after-merge',
    label: 'Return to the review set after merging',
    description: 'Go back automatically 10 seconds after a merge',
    to: '/settings?section=reviewing',
    group: 'Settings',
    icon: EyeIcon,
    keywords: 'merge return review set',
  },
  {
    id: 'setting-keybinds',
    label: 'Keyboard shortcuts',
    description: 'Customize the keybinds used while reviewing',
    to: '/settings?section=keybinds',
    group: 'Settings',
    icon: GearIcon,
    keywords: 'keybinds shortcuts keyboard hotkeys',
  },
  {
    id: 'setting-harness',
    label: 'Review harness',
    description: 'The harness used to open a review set',
    to: '/settings?section=agent',
    group: 'Settings',
    icon: HubotIcon,
    keywords: 'harness agent claude t3 vscode',
  },
  {
    id: 'setting-mcp-keys',
    label: 'MCP keys',
    description: 'Keys that let agents read and update review sets',
    to: '/settings?section=agent',
    group: 'Settings',
    icon: HubotIcon,
    keywords: 'mcp keys tokens agents access',
  },
  {
    id: 'setting-delete-data',
    label: 'Delete all mureview data',
    description: 'Remove your account and everything stored for it',
    to: '/settings?section=danger',
    group: 'Settings',
    icon: TrashIcon,
    keywords: 'delete remove account data danger',
  },
];

function reviewSetResults(reviewSets: ReviewSet[], query: string): SearchResult[] {
  return reviewSets.map((reviewSet) => {
    const repos = [...new Set(reviewSet.repos.map((repo) => repo.repo))];
    const matched = reviewSetMatchDescription(reviewSet, query);
    return {
      id: `review-set:${reviewSet.id}`,
      label: reviewSet.name,
      description: matched ?? `${repos.length} ${repos.length === 1 ? 'repository' : 'repositories'} · ${reviewSet.mode}`,
      to: `/review-sets/${reviewSet.id}`,
      group: 'Review sets',
      icon: RepoIcon,
      keywords: reviewSetSearchText(reviewSet),
    };
  });
}

function rank(result: SearchResult, query: string): number {
  if (!query) return 0;
  const label = result.label.toLowerCase();
  if (label === query) return 0;
  if (label.startsWith(query)) return 1;
  if (label.includes(query)) return 2;
  return 3;
}

export function SearchDialog({ initialQuery, onClose }: { initialQuery: string; onClose: () => void }) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [reviewSets, setReviewSets] = useState<ReviewSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
    api<{ reviewSets: ReviewSet[]; sharedReviewSets?: ReviewSet[] }>('/review-sets')
      .then((result) => setReviewSets([...result.reviewSets, ...(result.sharedReviewSets ?? [])]))
      .catch((err: Error) => {
        setReviewSets([]);
        setError(err.message);
      });
  }, []);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const available = [
      ...reviewSetResults(reviewSets ?? [], needle),
      ...settings,
      ...(needle ? settingItems : []),
      ...pages,
    ];
    const matched = available.filter((result) => {
      if (!needle) return true;
      return `${result.label} ${result.description} ${result.keywords}`.toLowerCase().includes(needle);
    });
    return matched.sort((a, b) => rank(a, needle) - rank(b, needle));
  }, [query, reviewSets]);

  useEffect(() => setActiveIndex(0), [query, reviewSets]);

  const choose = (result: SearchResult | undefined) => {
    if (!result) return;
    navigate(result.to);
    onClose();
  };

  const groups = useMemo(
    () => (['Review sets', 'Settings', 'Pages'] as const).map((group) => ({ group, results: results.filter((result) => result.group === group) })),
    [results],
  );
  const flat = useMemo(() => groups.flatMap((entry) => entry.results), [groups]);
  const resultRefs = useRef(new Map<string, HTMLButtonElement>());

  // Arrow keys move through every result, also the ones scrolled out of view.
  useEffect(() => {
    const active = flat[activeIndex];
    if (active) resultRefs.current.get(active.id)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, flat]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || !flat.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => Math.min(flat.length - 1, current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => Math.max(0, current - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(flat[activeIndex]);
    }
  };

  return (
    <Dialog title="Search" width="large" onClose={onClose} footerButtons={[{ content: 'Close', onClick: onClose }]}>
      <div className="search-dialog" onKeyDown={onKeyDown}>
        <TextInput
          block
          autoFocus
          ref={inputRef}
          leadingVisual={SearchIcon}
          aria-label="Search mureview"
          placeholder="Search review sets, settings, and pages"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {error ? <Flash variant="danger">{error}</Flash> : null}
        {reviewSets === null ? (
          <div className="row search-loading">
            <Spinner size="small" aria-label="Loading review sets" />
            <span>Loading review sets…</span>
          </div>
        ) : null}
        <div className="search-results" role="listbox" aria-label="Search results">
          {groups.map((entry) =>
            entry.results.length === 0 ? null : (
              <div key={entry.group} className="search-group">
                <span className="search-group-title">{entry.group}</span>
                {entry.results.map((result) => {
                  const index = flat.indexOf(result);
                  const Icon = result.icon;
                  return (
                    <button
                      type="button"
                      key={result.id}
                      ref={(element) => {
                        if (element) resultRefs.current.set(result.id, element);
                        else resultRefs.current.delete(result.id);
                      }}
                      className="search-result"
                      role="option"
                      aria-selected={index === activeIndex}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(result)}
                    >
                      <span className="search-result-icon"><Icon size={16} /></span>
                      <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                        <span className="search-result-label">{result.label}</span>
                        <span className="search-result-description">{result.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ),
          )}
          {results.length === 0 && reviewSets !== null ? <div className="empty-state">No matching results.</div> : null}
        </div>
      </div>
    </Dialog>
  );
}
