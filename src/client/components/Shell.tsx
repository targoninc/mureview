import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { IconButton, useConfirm } from '@primer/react';
import { AlertIcon, FileDiffIcon, SearchIcon, SignOutIcon } from '@primer/octicons-react';
import type { TokenWarning, User } from '../../shared/types';
import { api, basePath } from '../lib/api';
import { keybindFor, keybindLabel, matchesKeybind } from '../../shared/keybinds';
import { UserAvatar } from './UserAvatar';
import { SearchDialog } from './SearchDialog';

interface ShellProps {
  user: User;
  onSignOut: () => void;
  children: ReactNode;
}

/** The shortcut as it is printed on this platform: ⌘K on Mac, Ctrl+K elsewhere. */
function shortcutLabel(combo: string): string {
  const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  return keybindLabel(combo)
    .split('+')
    .map((part) => {
      if (part === 'Mod') return mac ? '⌘' : 'Ctrl';
      if (part === 'Meta') return '⌘';
      if (part === 'Alt') return mac ? '⌥' : 'Alt';
      if (part === 'Shift') return mac ? '⇧' : 'Shift';
      return part;
    })
    .join(mac ? '' : '+');
}

export function Shell({ user, onSignOut, children }: ShellProps) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [warning, setWarning] = useState<TokenWarning | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');
  const [searchValue, setSearchValue] = useState('');
  const searchCombo = keybindFor(user.keybinds, 'open-search');
  const builtAt = new Date(__BUILD_TIME__).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const openSearch = (seed = '') => {
    setSearchValue('');
    setSearchSeed(seed);
    setSearchOpen(true);
  };

  useEffect(() => {
    api<{ warnings: TokenWarning[] }>('/warnings')
      .then((result) => setWarning(result.warnings[0] ?? null))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesKeybind(event, searchCombo)) return;
      event.preventDefault();
      setSearchValue('');
      setSearchSeed('');
      setSearchOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchCombo]);

  const signOut = async () => {
    const approved = await confirm({
      title: 'Sign out of mureview?',
      content: 'You can sign back in with any of your connected accounts. Nothing on the forges is touched.',
      confirmButtonContent: 'Sign out',
      cancelButtonContent: 'Cancel',
    });
    if (approved) onSignOut();
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-main">
          <div className="app-header-left">
            <a className="app-header-brand" href={`${basePath}/`}>
              <FileDiffIcon size={18} />
              <span>mureview</span>
            </a>
            <span className="app-header-build" title="When this build was created">
              built {builtAt}
            </span>
          </div>
          <label className="app-header-search" onClick={() => openSearch()}>
            <SearchIcon size={14} />
            <input
              value={searchValue}
              aria-label="Search"
              placeholder="Search"
              onClick={() => openSearch()}
              onChange={(event) => {
                const value = event.target.value;
                if (!value) {
                  setSearchValue('');
                  return;
                }
                setSearchValue('');
                setSearchSeed(value);
                setSearchOpen(true);
              }}
            />
            <kbd className="app-header-search-shortcut" aria-hidden="true">
              {shortcutLabel(searchCombo)}
            </kbd>
          </label>
          <div className="app-header-actions">
            <button type="button" className="app-header-user" aria-label="Settings" title="Settings" onClick={() => navigate('/settings')}>
              <UserAvatar src={user.avatarUrl} name={user.name} size={20} />
              <span className="app-header-username">{user.name}</span>
            </button>
            <IconButton icon={SignOutIcon} aria-label="Sign out" variant="invisible" onClick={signOut} />
          </div>
        </div>
        {warning ? (
          <div
            className="app-header-warning"
            role="status"
            title={`${warning.displayName} · valid until ${new Date(warning.validTo).toLocaleString()}`}
          >
            <AlertIcon size={14} />
            <span className="app-header-warning-text">{warning.message}</span>
            <Link className="app-header-warning-link" to="/settings">
              Settings
            </Link>
          </div>
        ) : null}
      </header>
      <main className="app-main">{children}</main>
      {searchOpen ? (
        <SearchDialog
          key={searchSeed}
          initialQuery={searchSeed}
          onClose={() => {
            setSearchOpen(false);
            setSearchSeed('');
          }}
        />
      ) : null}
    </div>
  );
}
