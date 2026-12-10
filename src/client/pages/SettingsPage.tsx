import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Avatar, Button, Flash, FormControl, Heading, Label, Spinner, TextInput, ToggleSwitch, useConfirm } from '@primer/react';
import {
  CheckIcon,
  EyeIcon,
  GearIcon,
  HubotIcon,
  KeyIcon,
  PaintbrushIcon,
  PersonIcon,
  PlugIcon,
  SearchIcon,
  ShieldIcon,
  TrashIcon,
  type Icon,
} from '@primer/octicons-react';
import type { AuthProvider, ForgeKind, MeResponse, User } from '../../shared/types';
import { useAppContext } from '../lib/appContext';
import { useTitle } from '../lib/useTitle';
import { DEFAULT_COMMENT_FONT_SIZE, DEFAULT_DIFF_FONT_SIZE, DEFAULT_MONO_FONT, DIFF_FONT_SIZES, monoFontFamily, monoFontOption, type MonoFontOption } from '../../shared/fonts';
import { DEFAULT_UI_THEME, UI_THEMES, uiThemeOption, type UiTheme } from '../../shared/themes';
import { DEFAULT_HARNESS, HARNESSES, harnessOption, type Harness } from '../../shared/harnesses';
import { applyUiTheme } from '../lib/theme';
import { FontPickerDialog } from '../components/FontPicker';
import { SearchableSelect } from '../components/SearchableSelect';
import { api, basePath, del, put } from '../lib/api';
import { connectionAvatarUrl } from '../lib/format';
import { UserAvatar } from '../components/UserAvatar';
import { AdoForm, ForgejoForm, TangledForm, providerVisual } from '../components/Login';
import { ServiceGlyph, ServiceIcon, serviceDetail, serviceNames } from '../components/ServiceIcon';
import { McpSettings } from '../components/McpSettings';
import { KeybindSettings } from '../components/KeybindSettings';
import { DEFAULT_KEYBINDS, KEYBINDS, isValidKeybindCombo, keybindFor } from '../../shared/keybinds';


const authProviderNames: Record<AuthProvider, string> = {
  github: 'GitHub',
  forgejo: 'Forgejo',
  atproto: 'atproto',
  email: 'Email',
  entra: 'Entra ID',
};

const avatarMaxBytes = 10 * 1024 * 1024;
const avatarPixelSize = 200;

/** Crops larger images to a square avatar and shrinks them to 200×200. */
async function resizeAvatar(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  if (bitmap.width <= avatarPixelSize && bitmap.height <= avatarPixelSize) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = avatarPixelSize;
  canvas.height = avatarPixelSize;
  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close();
    return file;
  }
  const scale = Math.max(avatarPixelSize / bitmap.width, avatarPixelSize / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.drawImage(bitmap, (avatarPixelSize - width) / 2, (avatarPixelSize - height) / 2, width, height);
  bitmap.close();
  const resized = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9));
  return resized ?? file;
}

/** What a "connected" query parameter (from the auth callbacks) refers to. */
function connectedName(key: string): string {
  if (key in serviceNames) return serviceNames[key as ForgeKind];
  if (key in authProviderNames) return authProviderNames[key as AuthProvider];
  return key;
}

type ConnectTarget = 'github' | 'forgejo' | 'entra' | 'ado' | 'tangled';

interface ConnectOption {
  key: ConnectTarget;
  name: string;
  detail: string;
  icon: ReactNode;
}

interface SettingsSection {
  id: string;
  label: string;
  keywords: string;
  icon: Icon;
}

const settingsSections: SettingsSection[] = [
  { id: 'account', label: 'Account', keywords: 'sign in identity login provider', icon: PersonIcon },
  { id: 'connections', label: 'Connections', keywords: 'forge github gitlab forgejo azure devops tangled repository', icon: PlugIcon },
  { id: 'appearance', label: 'Appearance', keywords: 'theme color colors dark font diff size text monospace', icon: PaintbrushIcon },
  { id: 'reviewing', label: 'Reviewing', keywords: 'viewed files marks automatically hide', icon: EyeIcon },
  { id: 'keybinds', label: 'Keybinds', keywords: 'shortcuts keyboard combinations hotkeys', icon: GearIcon },
  { id: 'agent', label: 'Agent access', keywords: 'mcp keys agents tokens harness claude t3 vscode', icon: HubotIcon },
  { id: 'danger', label: 'Danger zone', keywords: 'delete remove account data', icon: TrashIcon },
];

export function SettingsPage() {
  useTitle('Settings');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState<ConnectTarget | null>(null);
  const [savingFont, setSavingFont] = useState<string | null>(null);
  const [savingTheme, setSavingTheme] = useState<string | null>(null);
  const [savingHarness, setSavingHarness] = useState(false);
  const [savingToggles, setSavingToggles] = useState<Set<string>>(new Set());
  const [savingDiffSize, setSavingDiffSize] = useState(false);
  const [savingCommentSize, setSavingCommentSize] = useState(false);
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [keybindError, setKeybindError] = useState<string | null>(null);
  const [savingKeybind, setSavingKeybind] = useState(false);
  const [tokenFor, setTokenFor] = useState<number | null>(null);
  const [tokenValue, setTokenValue] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [sectionQuery, setSectionQuery] = useState('');
  const [activeSection, setActiveSection] = useState('account');
  const [profileName, setProfileName] = useState('');
  const [profileAvatar, setProfileAvatar] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profileInitialized = useRef(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const confirm = useConfirm();
  const { updateUser } = useAppContext();

  // The settings page and the rest of the app each keep their own copy of the
  // user; a saved preference goes into both.
  const applyUser = (patch: Partial<User>) => {
    updateUser(patch);
    setMe((current) => (current?.user ? { ...current, user: { ...current.user, ...patch } } : current));
  };

  const avatarChoices = useMemo(() => {
    const absolute = (raw: string) =>
      /^https?:\/\//i.test(raw) ? raw : `${window.location.origin}${basePath}${raw.startsWith('/') ? '' : '/'}${raw}`;
    const choices: { key: string; label: string; url: string }[] = [];
    for (const identity of me?.identities ?? []) {
      if (!identity.avatarUrl) continue;
      choices.push({
        key: `identity:${identity.id}`,
        label: `${authProviderNames[identity.provider]} · ${identity.displayName}`,
        url: absolute(identity.avatarUrl),
      });
    }
    for (const connection of me?.connections ?? []) {
      const avatar = connectionAvatarUrl(connection);
      if (!avatar) continue;
      choices.push({
        key: `connection:${connection.id}`,
        label: `${serviceNames[connection.kind]} · ${connection.host}/${connection.login}`,
        url: absolute(avatar),
      });
    }
    const seen = new Set<string>();
    return choices.filter((choice) => {
      if (seen.has(choice.url)) return false;
      seen.add(choice.url);
      return true;
    });
  }, [me?.identities, me?.connections]);

  const load = useCallback(() => {
    api<MeResponse>('/me')
      .then(setMe)
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(load, [load]);

  useEffect(() => {
    if (!me?.user || profileInitialized.current) return;
    setProfileName(me.user.name);
    setProfileAvatar(me.user.avatarUrl);
    profileInitialized.current = true;
  }, [me]);

  const saveProfile = async () => {
    setSavingProfile(true);
    setProfileError(null);
    try {
      const result = await put<{ user: User }>('/me/profile', { name: profileName, avatarUrl: profileAvatar });
      applyUser({ name: result.user.name, avatarUrl: result.user.avatarUrl });
      setProfileName(result.user.name);
      setProfileAvatar(result.user.avatarUrl);
      setNotice('Profile saved.');
    } catch (err) {
      setProfileError((err as Error).message);
    } finally {
      setSavingProfile(false);
    }
  };

  const uploadAvatar = async (file: File) => {
    setAvatarError(null);
    if (!/^image\/(png|jpe?g|webp|gif|avif)$/.test(file.type)) {
      setAvatarError('Upload a PNG, JPEG, WebP, GIF, or AVIF image.');
      return;
    }
    if (file.size > avatarMaxBytes) {
      setAvatarError('Avatars can be at most 10 MB.');
      return;
    }
    setUploadingAvatar(true);
    try {
      const blob = await resizeAvatar(file);
      const response = await fetch(`${basePath}/api/me/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': blob.type || file.type },
        body: blob,
      });
      if (!response.ok) {
        let message = response.statusText;
        try {
          message = ((await response.json()) as { error?: string }).error ?? message;
        } catch {
          // keep the status text
        }
        throw new Error(message);
      }
      const result = (await response.json()) as { user: User };
      applyUser({ name: result.user.name, avatarUrl: result.user.avatarUrl });
      setProfileName(result.user.name);
      setProfileAvatar(result.user.avatarUrl);
      setNotice('Avatar updated.');
    } catch (err) {
      setAvatarError((err as Error).message);
    } finally {
      setUploadingAvatar(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };

  const removeAvatar = async () => {
    setAvatarError(null);
    setUploadingAvatar(true);
    try {
      const result = await del<{ user: User }>('/me/avatar');
      applyUser({ name: result.user.name, avatarUrl: result.user.avatarUrl });
      setProfileName(result.user.name);
      setProfileAvatar(result.user.avatarUrl);
      setNotice('Avatar removed.');
    } catch (err) {
      setAvatarError((err as Error).message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  const chooseConnectedAvatar = (url: string) => {
    setProfileAvatar(url);
    setAvatarError(null);
    setNotice(null);
  };

  const saveKeybinds = async (next: Record<string, string>) => {
    const previous = me?.user?.keybinds ?? {};
    const used = new Map<string, string>();
    for (const keybind of KEYBINDS) {
      const combo = keybindFor(next, keybind.id);
      if (used.has(combo)) {
        setKeybindError(`${combo} is already used by ${used.get(combo)}.`);
        return;
      }
      used.set(combo, keybind.label);
    }
    setSavingKeybind(true);
    setKeybindError(null);
    applyUser({ keybinds: next });
    try {
      await put('/me/preferences', { keybinds: next });
      setNotice('Keyboard shortcuts saved.');
    } catch (err) {
      applyUser({ keybinds: previous });
      setKeybindError((err as Error).message);
    } finally {
      setSavingKeybind(false);
    }
  };

  const changeKeybind = (id: string, combo: string) => {
    if (!isValidKeybindCombo(combo)) {
      setKeybindError(`"${combo}" is not a valid shortcut.`);
      return;
    }
    const next = { ...(me?.user?.keybinds ?? {}) };
    if (combo === DEFAULT_KEYBINDS[id as keyof typeof DEFAULT_KEYBINDS]) delete next[id];
    else next[id] = combo;
    void saveKeybinds(next);
  };

  const resetKeybind = (id: string) => {
    const next = { ...(me?.user?.keybinds ?? {}) };
    delete next[id];
    void saveKeybinds(next);
  };

  useEffect(() => {
    if (!me) return;
    const scroll = document.querySelector<HTMLElement>('.page-scroll');
    if (!scroll) return;
    const update = () => {
      let next = settingsSections[0].id;
      const top = scroll.getBoundingClientRect().top;
      for (const section of settingsSections) {
        const element = document.getElementById(`settings-${section.id}`);
        if (element && element.getBoundingClientRect().top - top <= 96) next = section.id;
      }
      setActiveSection(next);
    };
    scroll.addEventListener('scroll', update, { passive: true });
    update();
    return () => scroll.removeEventListener('scroll', update);
  }, [me]);

  const filteredSections = settingsSections.filter((section) => {
    const query = sectionQuery.trim().toLowerCase();
    return !query || `${section.label} ${section.keywords}`.toLowerCase().includes(query);
  });

  const goToSection = (id: string) => {
    setActiveSection(id);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(`settings-${id}`)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  useEffect(() => {
    if (!me) return;
    const section = new URLSearchParams(location.search).get('section');
    if (!section) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`settings-${section}`)?.scrollIntoView({ block: 'start' });
      setActiveSection(section);
    });
    return () => cancelAnimationFrame(frame);
  }, [me, location.search]);


  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('authError');
    const connected = params.get('connected');
    if (!authError && !connected) return;
    if (authError) setError(authError);
    if (connected) setNotice(`${connectedName(connected)} connected.`);
    params.delete('authError');
    params.delete('connected');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  const chooseFont = async (font: MonoFontOption) => {
    if (savingFont) return;
    setSavingFont(font.id);
    setError(null);
    try {
      await put('/me/preferences', { monoFont: font.id });
      document.documentElement.style.setProperty('--font-mono', monoFontFamily(font.id));
      applyUser({ monoFont: font.id });
      setNotice(`${font.label} is now the monospace font.`);
      setFontPickerOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingFont(null);
    }
  };

  const chooseTheme = async (theme: UiTheme) => {
    if (savingTheme) return;
    const previous = me?.user?.theme ?? DEFAULT_UI_THEME;
    if (theme === previous) return;
    setSavingTheme(theme);
    setError(null);
    applyUiTheme(theme);
    applyUser({ theme });
    try {
      await put('/me/preferences', { theme });
      setNotice(`${uiThemeOption(theme).label} is now the theme.`);
    } catch (err) {
      applyUiTheme(previous);
      applyUser({ theme: previous });
      setError((err as Error).message);
    } finally {
      setSavingTheme(null);
    }
  };

  const chooseHarness = async (harness: Harness) => {
    if (savingHarness) return;
    const previous = me?.user?.harness ?? DEFAULT_HARNESS;
    if (harness === previous) return;
    setSavingHarness(true);
    setError(null);
    applyUser({ harness });
    try {
      await put('/me/preferences', { harness });
    } catch (err) {
      applyUser({ harness: previous });
      setError((err as Error).message);
    } finally {
      setSavingHarness(false);
    }
  };

  const chooseDiffFontSize = async (size: number) => {
    if (savingDiffSize) return;
    setSavingDiffSize(true);
    setError(null);
    applyUser({ diffFontSize: size });
    try {
      await put('/me/preferences', { diffFontSize: size });
    } catch (err) {
      applyUser({ diffFontSize: me?.user?.diffFontSize ?? DEFAULT_DIFF_FONT_SIZE });
      setError((err as Error).message);
    } finally {
      setSavingDiffSize(false);
    }
  };

  const setTogglePreference = async (
    key: 'autoMarkViewed' | 'hideViewedFiles' | 'returnAfterMerge' | 'autoReviewSets',
    value: boolean,
  ) => {
    setSavingToggles((current) => new Set(current).add(key));
    setError(null);
    applyUser({ [key]: value });
    try {
      await put('/me/preferences', { [key]: value });
    } catch (err) {
      applyUser({ [key]: !value });
      setError((err as Error).message);
    } finally {
      setSavingToggles((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  if (!me) return <div className="centered">{error ? <Flash variant="danger">{error}</Flash> : <Spinner aria-label="Loading" />}</div>;

  const chooseCommentFontSize = async (size: number) => {
    if (savingCommentSize) return;
    setSavingCommentSize(true);
    setError(null);
    applyUser({ commentFontSize: size });
    try {
      await put('/me/preferences', { commentFontSize: size });
    } catch (err) {
      applyUser({ commentFontSize: me?.user?.commentFontSize ?? DEFAULT_COMMENT_FONT_SIZE });
      setError((err as Error).message);
    } finally {
      setSavingCommentSize(false);
    }
  };

  const currentFont = me.user?.monoFont ?? DEFAULT_MONO_FONT;
  const currentFontLabel = monoFontOption(currentFont).label;
  const currentDiffFontSize = me.user?.diffFontSize ?? DEFAULT_DIFF_FONT_SIZE;
  const currentCommentFontSize = me.user?.commentFontSize ?? DEFAULT_COMMENT_FONT_SIZE;
  const currentTheme = me.user?.theme ?? DEFAULT_UI_THEME;
  const currentHarness = me.user?.harness ?? DEFAULT_HARNESS;

  const hasGithub = me.connections.some((connection) => connection.kind === 'github');
  const connectOptions: ConnectOption[] = [
    ...(me.providers.includes('github')
      ? [{ key: 'github' as const, name: 'GitHub', detail: 'Sign-in and forge connection', icon: <ServiceGlyph kind="github" /> }]
      : []),
    { key: 'forgejo', name: 'Forgejo', detail: 'Sign-in and forge connection', icon: <ServiceGlyph kind="forgejo" /> },
    { key: 'ado', name: 'Azure DevOps', detail: 'Forge connection only (personal access token)', icon: <ServiceGlyph kind="ado" /> },
    {
      key: 'tangled',
      name: 'Tangled',
      detail: 'Sign-in and forge connection — uses your atproto account',
      icon: <ServiceGlyph kind="tangled" />,
    },
    ...(me.providers.includes('entra')
      ? [{ key: 'entra' as const, name: 'Entra ID', detail: 'Sign-in only', icon: providerVisual('entra') }]
      : []),
  ];

  const finishConnect = (name: string) => {
    setAdding(null);
    setNotice(`${name} connected.`);
    load();
  };

  const removeAllData = async () => {
    const approved = await confirm({
      title: 'Delete all mureview data?',
      content: 'Every review set, its comments and reviewed files are removed. The repositories on the forges are not changed.',
      confirmButtonContent: 'Delete everything',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    try {
      await del('/account/data');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const removeConnection = async (id: number, label: string) => {
    let content = 'Review sets that use this connection stay, but its repositories are removed from them.';
    try {
      const preview = await api<{ reviewSets: number; reviewSetsWithLocalData: number }>(`/connections/${id}/deletion-preview`);
      if (preview.reviewSets > 0) {
        const sets = `${preview.reviewSets} review ${preview.reviewSets === 1 ? 'set' : 'sets'} would be deleted because ${preview.reviewSets === 1 ? 'it has' : 'they have'} no repositories left.`;
        const local =
          preview.reviewSetsWithLocalData > 0
            ? ` ${preview.reviewSetsWithLocalData === preview.reviewSets ? (preview.reviewSets === 1 ? 'It contains' : 'All of them contain') : `${preview.reviewSetsWithLocalData} of them contain`} notes or comments that are not on the forges; those will be lost.`
            : '';
        content = sets + local;
      }
    } catch {
      // Keep the general warning when the preview cannot be loaded.
    }
    const approved = await confirm({
      title: `Disconnect ${label}?`,
      content,
      confirmButtonContent: 'Disconnect',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    try {
      await del(`/connections/${id}`);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const removeIdentity = async (id: number, provider: AuthProvider, displayName: string) => {
    const approved = await confirm({
      title: `Remove the ${authProviderNames[provider]} sign-in method?`,
      content: `You will no longer be able to sign in as ${displayName} with ${authProviderNames[provider]}. Your forge connections and review sets stay as they are.`,
      confirmButtonContent: 'Remove sign-in method',
      confirmButtonType: 'danger',
    });
    if (!approved) return;
    setError(null);
    try {
      await del(`/identities/${id}`);
      setNotice('Sign-in method removed.');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const saveAdoToken = async (id: number) => {
    setSavingToken(true);
    setTokenError(null);
    try {
      await put(`/connections/${id}/token`, { token: tokenValue });
      setTokenFor(null);
      setTokenValue('');
      setNotice('Azure DevOps token updated.');
      load();
    } catch (err) {
      setTokenError((err as Error).message);
    } finally {
      setSavingToken(false);
    }
  };

  return (
    <div className="page-scroll">
      <div className="settings-layout">
        <aside className="settings-nav">
          <TextInput
            block
            leadingVisual={SearchIcon}
            aria-label="Search settings"
            placeholder="Search settings"
            value={sectionQuery}
            onChange={(event) => setSectionQuery(event.target.value)}
          />
          <nav className="settings-nav-list" aria-label="Settings sections">
            {filteredSections.map((section) => {
              const Icon = section.icon;
              return (
                <button
                  type="button"
                  key={section.id}
                  className="settings-nav-item"
                  aria-current={activeSection === section.id ? 'page' : undefined}
                  onClick={() => goToSection(section.id)}
                >
                  <Icon size={16} />
                  <span>{section.label}</span>
                </button>
              );
            })}
            {filteredSections.length === 0 ? <span className="settings-nav-empty">No matching sections.</span> : null}
          </nav>
        </aside>

        <div className="settings-content">
          <Heading as="h1" variant="medium">
            Settings
          </Heading>
          {error ? <Flash variant="danger">{error}</Flash> : null}
          {notice ? <Flash variant="success">{notice}</Flash> : null}

          <section id="settings-account" className="settings-section">
            <div className="stack">
              <Heading as="h2" variant="small">
                Profile
              </Heading>
              <div className="settings-panel stack" style={{ gap: 12 }}>
                <TextInput
                  block
                  maxLength={100}
                  aria-label="Nickname"
                  value={profileName}
                  onChange={(event) => setProfileName(event.target.value)}
                />
                <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
                  <UserAvatar src={profileAvatar.trim() || null} name={profileName || 'Your avatar'} size={40} />
                  <div className="stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <Button
                        size="small"
                        onClick={() => avatarInputRef.current?.click()}
                        disabled={uploadingAvatar}
                      >
                        {uploadingAvatar ? 'Uploading…' : 'Upload image'}
                      </Button>
                      {profileAvatar ? (
                        <Button
                          size="small"
                          variant="invisible"
                          onClick={removeAvatar}
                          disabled={uploadingAvatar}
                        >
                          Remove avatar
                        </Button>
                      ) : null}
                      <input
                        ref={avatarInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                        style={{ display: 'none' }}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void uploadAvatar(file);
                        }}
                      />
                    </div>
                    {avatarError ? <Flash variant="danger">{avatarError}</Flash> : null}
                    {avatarChoices.length > 0 ? (
                      <div className="row" style={{ gap: 8 }}>
                        {avatarChoices.map((choice) => (
                          <button
                            type="button"
                            key={choice.key}
                            className="avatar-choice"
                            data-selected={profileAvatar === choice.url ? 'true' : undefined}
                            title={choice.label}
                            aria-label={`Use the ${choice.label} avatar`}
                            onClick={() => chooseConnectedAvatar(choice.url)}
                          >
                            <UserAvatar src={choice.url} name={choice.label} size={32} />
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                {profileError ? <Flash variant="danger">{profileError}</Flash> : null}
                <div className="form-actions">
                  <Button
                    variant="primary"
                    disabled={!profileName.trim() || savingProfile}
                    onClick={saveProfile}
                  >
                    {savingProfile ? 'Saving…' : 'Save profile'}
                  </Button>
                </div>
              </div>
            </div>
            <div className="stack">
              <Heading as="h2" variant="small">
                Sign-in methods
              </Heading>
          <div className="repo-list">
            {me.identities.map((identity) => {
              const label = authProviderNames[identity.provider];
              return (
                <div className="repo-list-item" key={identity.id} style={{ cursor: 'default' }}>
                  <div className="row">
                    <span className="service-icon" role="img" aria-label={label} title={label}>
                      {providerVisual(identity.provider)}
                    </span>
                    <div className="stack" style={{ gap: 2 }}>
                      <span className="row" style={{ gap: 8 }}>
                        {identity.displayName}
                        {identity.current ? <Label variant="accent">This session</Label> : null}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>{label}</span>
                    </div>
                  </div>
                  <Button
                    size="small"
                    variant="danger"
                    leadingVisual={TrashIcon}
                    disabled={me.identities.length <= 1}
                    title={me.identities.length <= 1 ? 'Keep at least one sign-in method.' : undefined}
                    style={{ marginLeft: 'auto' }}
                    onClick={() => removeIdentity(identity.id, identity.provider, identity.displayName)}
                  >
                    Remove
                  </Button>
                </div>
              );
            })}
          </div>
            </div>
          </section>

          <section id="settings-connections" className="settings-section">
        <div className="stack">
          <Heading as="h2" variant="small">
            Forge connections
          </Heading>
          {me.connections.length === 0 ? (
            <span style={{ color: 'var(--fgColor-muted)' }}>No forges connected yet.</span>
          ) : (
            <div className="repo-list">
              {me.connections.map((connection) => (
                <Fragment key={connection.id}>
                  <div className="repo-list-item" style={{ cursor: 'default' }}>
                    <div className="row">
                      <ServiceIcon kind={connection.kind} detail={serviceDetail(connection.kind, connection)} />
                      <Avatar src={connectionAvatarUrl(connection)} size={20} alt={connection.login} />
                      <span>
                        {connection.host}/{connection.login}
                      </span>
                    </div>
                    {connection.kind === 'tangled' && connection.writeReady === false ? (
                      <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                        Pull requests and comments are written with your atproto account. Reconnect Tangled below to sign in with
                        atproto as <span className="mono">{connection.login}</span>.
                      </span>
                    ) : null}
                    <div className="row">
                      {connection.kind === 'ado' ? (
                        <Button
                          size="small"
                          variant="invisible"
                          leadingVisual={KeyIcon}
                          onClick={() => {
                            setTokenError(null);
                            setTokenValue('');
                            setTokenFor(tokenFor === connection.id ? null : connection.id);
                          }}
                        >
                          New token
                        </Button>
                      ) : null}
                      {connection.manageUrl ? (
                        <Button
                          as="a"
                          href={connection.manageUrl}
                          target="_blank"
                          rel="noreferrer"
                          size="small"
                          variant="invisible"
                          leadingVisual={ShieldIcon}
                        >
                          Manage access
                        </Button>
                      ) : null}
                      <Button
                        size="small"
                        leadingVisual={TrashIcon}
                        variant="danger"
                        onClick={() => removeConnection(connection.id, `${connection.host}/${connection.login}`)}
                      >
                        Disconnect
                      </Button>
                    </div>
                  </div>
                  {tokenFor === connection.id ? (
                    <div className="settings-panel stack" style={{ marginBottom: 8 }}>
                      <FormControl>
                        <FormControl.Label>New personal access token</FormControl.Label>
                        <TextInput
                          block
                          type="password"
                          autoFocus
                          value={tokenValue}
                          onChange={(event) => setTokenValue(event.target.value)}
                        />
                        <FormControl.Caption>
                          In Azure DevOps, check Code → Read &amp; write, Project and Team → Read, and Graph → Read. Token
                          Administration → Read &amp; manage is optional (expiry warnings; needs organization admin). It
                          replaces the token of this connection.
                        </FormControl.Caption>
                      </FormControl>
                      {tokenError ? <Flash variant="danger">{tokenError}</Flash> : null}
                      <div className="form-actions">
                        <Button onClick={() => setTokenFor(null)}>Cancel</Button>
                        <Button
                          variant="primary"
                          disabled={!tokenValue.trim() || savingToken}
                          onClick={() => saveAdoToken(connection.id)}
                        >
                          {savingToken ? 'Saving…' : 'Save token'}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </Fragment>
              ))}
            </div>
          )}
        </div>

        {me.githubAppSlug ? (
          <div className="stack">
            <Heading as="h2" variant="small">
              GitHub App installations
            </Heading>
            <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
              Repositories an installation covers get webhooks and installation tokens. What you can do is still based
              on your own GitHub access; the app's permissions only stand in where your account cannot reach the
              repository.
            </span>
            <div className="repo-list">
              {me.githubInstallations.length === 0 ? (
                <div className="repo-list-item" style={{ cursor: 'default' }}>
                  <span style={{ color: 'var(--fgColor-muted)' }}>No installations yet.</span>
                </div>
              ) : (
                me.githubInstallations.map((installation) => {
                  const missing = [
                    installation.contentsWrite ? '' : 'Contents (write)',
                    installation.pullRequestsWrite ? '' : 'Pull requests (write)',
                  ].filter(Boolean);
                  return (
                  <div className="repo-list-item" key={installation.id} style={{ cursor: 'default' }}>
                    <div className="row">
                      <ServiceGlyph kind="github" />
                      <span>
                        <strong>{installation.account}</strong>{' '}
                        <span style={{ color: 'var(--fgColor-muted)', fontSize: 12 }}>({installation.selection})</span>
                      </span>
                    </div>
                    <Button
                      as="a"
                      href={
                        installation.organization
                          ? `https://github.com/organizations/${installation.account}/settings/installations/${installation.id}`
                          : `https://github.com/settings/installations/${installation.id}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      size="small"
                      variant="invisible"
                    >
                      Manage
                    </Button>
                    {missing.length > 0 ? (
                      <span style={{ fontSize: 12, color: 'var(--fgColor-attention)' }}>
                        Merging is disabled for this installation: grant {missing.join(' and ')} on the app, then approve
                        the update on GitHub.
                      </span>
                    ) : null}
                  </div>
                  );
                })
              )}
            </div>
          </div>
        ) : null}

        <div className="stack">
          <Heading as="h2" variant="small">
            Add a connection
          </Heading>
          <div className="repo-list">
            {connectOptions.map((option) => (
              <Fragment key={option.key}>
                <div className="repo-list-item" style={{ cursor: 'default' }}>
                  <div className="row">
                    <span className="service-icon" role="img" aria-label={option.name} title={option.name}>
                      {option.icon}
                    </span>
                    <div className="stack" style={{ gap: 2 }}>
                      <span>{option.name}</span>
                      <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>{option.detail}</span>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    {option.key === 'github' && me.githubAppSlug ? (
                      <Button
                        as="a"
                        href={`https://github.com/apps/${me.githubAppSlug}/installations/new`}
                        target="_blank"
                        rel="noreferrer"
                        size="small"
                        variant="invisible"
                      >
                        Install the GitHub App
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      onClick={() => {
                        setNotice(null);
                        if (option.key === 'github' || option.key === 'entra') {
                          window.location.href = `${basePath}/api/auth/login/${option.key}?mode=connect`;
                          return;
                        }
                        setAdding(adding === option.key ? null : option.key);
                      }}
                    >
                      {option.key === 'github' && hasGithub ? 'Connect another account' : `Connect ${option.name}`}
                    </Button>
                  </div>
                </div>
                {adding === option.key ? (
                  <div className="settings-panel" style={{ marginBottom: 8 }}>
                    {option.key === 'forgejo' ? <ForgejoForm mode="connect" /> : null}
                    {option.key === 'ado' ? <AdoForm onDone={() => finishConnect('Azure DevOps')} /> : null}
                    {option.key === 'tangled' ? <TangledForm /> : null}
                  </div>
                ) : null}
              </Fragment>
            ))}
          </div>
            </div>
          </section>

          <section id="settings-appearance" className="settings-section">
        <div className="stack">
          <Heading as="h2" variant="small">
            Theme
          </Heading>
          <div className="settings-panel stack" style={{ gap: 16 }}>
            <div className="stack" style={{ gap: 4 }}>
              <strong style={{ fontSize: 13 }}>Interface theme</strong>
              <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                Changes the colors of the whole app; every theme keeps the same layout and contrast.
              </span>
            </div>
            <div className="theme-choice-grid" role="group" aria-label="Interface theme">
              {UI_THEMES.map((theme) => {
                const selected = currentTheme === theme.id;
                return (
                  <button
                    type="button"
                    key={theme.id}
                    aria-pressed={selected}
                    className="theme-choice"
                    data-selected={selected ? 'true' : undefined}
                    disabled={savingTheme !== null}
                    onClick={() => chooseTheme(theme.id)}
                  >
                    <span className={`theme-choice-preview theme-choice-preview-${theme.id}`} aria-hidden="true">
                      <span className="theme-choice-preview-bar" />
                      <span className="theme-choice-preview-body">
                        <span className="theme-choice-preview-side" />
                        <span className="theme-choice-preview-main">
                          <span className="theme-choice-preview-line" />
                          <span className="theme-choice-preview-line" />
                          <span className="theme-choice-preview-line" />
                          <span className="theme-choice-preview-button" />
                        </span>
                      </span>
                    </span>
                    <span className="theme-choice-label">
                      <strong>{theme.label}</strong>
                      {selected ? <CheckIcon size={14} /> : null}
                    </span>
                    <span className="theme-choice-description">{theme.description}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="stack">
          <Heading as="h2" variant="small">
            Diffs
          </Heading>
          <div className="settings-panel stack" style={{ gap: 16 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
              <div className="stack" style={{ gap: 4 }}>
                <strong style={{ fontSize: 13 }}>{currentFontLabel}</strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  Used for diffs, file paths and code. All fonts are bundled with mureview.
                </span>
              </div>
              <Button onClick={() => setFontPickerOpen(true)}>Change font</Button>
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
              <div className="stack" style={{ gap: 4 }}>
                <strong style={{ fontSize: 13 }}>Diff text size</strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  The size of code in diffs and the combined stack view.
                </span>
              </div>
              <SearchableSelect
                ariaLabel="Diff text size"
                value={String(currentDiffFontSize)}
                disabled={savingDiffSize}
                options={DIFF_FONT_SIZES.map((size) => ({ value: String(size), label: `${size}px` }))}
                onChange={(value) => chooseDiffFontSize(Number(value))}
              />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
              <div className="stack" style={{ gap: 4 }}>
                <strong style={{ fontSize: 13 }}>Comment text size</strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  The size of comments and replies.
                </span>
              </div>
              <SearchableSelect
                ariaLabel="Comment text size"
                value={String(currentCommentFontSize)}
                disabled={savingCommentSize}
                options={DIFF_FONT_SIZES.map((size) => ({ value: String(size), label: `${size}px` }))}
                onChange={(value) => chooseCommentFontSize(Number(value))}
              />
            </div>
          </div>
            </div>
          </section>

          <section id="settings-reviewing" className="settings-section">
        <div className="stack">
          <Heading as="h2" variant="small">
            Reviewing
          </Heading>
          <div className="settings-panel stack" style={{ gap: 16 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'nowrap' }}>
              <div className="stack" style={{ gap: 4, flex: 1 }}>
                <strong id="pref-auto-review-sets" style={{ fontSize: 13 }}>
                  Show my open pull requests automatically
                </strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  Open pull requests you authored, were assigned, or are a reviewer on — including through a group —
                  appear as review sets from every connected forge. Sets created this way disappear when the pull request
                  closes, stops involving you, or you turn this off.
                </span>
              </div>
              <ToggleSwitch
                checked={me.user?.autoReviewSets ?? false}
                loading={savingToggles.has('autoReviewSets')}
                aria-labelledby="pref-auto-review-sets"
                onChange={(checked) => setTogglePreference('autoReviewSets', checked)}
              />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'nowrap' }}>
              <div className="stack" style={{ gap: 4, flex: 1 }}>
                <strong id="pref-auto-mark-viewed" style={{ fontSize: 13 }}>
                  Mark files as viewed automatically
                </strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  A file counts once it was fully visible in the all-files diff view, or when you leave it in the
                  single file view.
                </span>
              </div>
              <ToggleSwitch
                checked={me.user?.autoMarkViewed ?? false}
                loading={savingToggles.has('autoMarkViewed')}
                aria-labelledby="pref-auto-mark-viewed"
                onChange={(checked) => setTogglePreference('autoMarkViewed', checked)}
              />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'nowrap' }}>
              <div className="stack" style={{ gap: 4, flex: 1 }}>
                <strong id="pref-hide-viewed-files" style={{ fontSize: 13 }}>
                  Hide viewed files in the file tree
                </strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  Viewed files leave the tree; the pull request header then offers a button to show them anyway.
                </span>
              </div>
              <ToggleSwitch
                checked={me.user?.hideViewedFiles ?? false}
                loading={savingToggles.has('hideViewedFiles')}
                aria-labelledby="pref-hide-viewed-files"
                onChange={(checked) => setTogglePreference('hideViewedFiles', checked)}
              />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'nowrap' }}>
              <div className="stack" style={{ gap: 4, flex: 1 }}>
                <strong id="pref-return-after-merge" style={{ fontSize: 13 }}>
                  Return to the review set after merging
                </strong>
                <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                  After a successful merge, return to the review set automatically after 10 seconds.
                </span>
              </div>
              <ToggleSwitch
                checked={me.user?.returnAfterMerge ?? false}
                loading={savingToggles.has('returnAfterMerge')}
                aria-labelledby="pref-return-after-merge"
                onChange={(checked) => setTogglePreference('returnAfterMerge', checked)}
              />
            </div>
          </div>
            </div>
          </section>

          <section id="settings-keybinds" className="settings-section">
            <Heading as="h2" variant="small">
              Keybinds
            </Heading>
            <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
              Mod means Ctrl on Windows/Linux and ⌘ on macOS.
            </span>
            <KeybindSettings
              keybinds={me.user?.keybinds ?? {}}
              saving={savingKeybind}
              error={keybindError}
              onChange={changeKeybind}
              onReset={resetKeybind}
              onResetAll={() => void saveKeybinds({})}
            />
          </section>

          <section id="settings-agent" className="settings-section">
        <div className="stack">
          <Heading as="h2" variant="small">
            Review harness
          </Heading>
          <div className="settings-panel row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
            <div className="stack" style={{ gap: 4, flex: 1 }}>
              <strong id="pref-harness" style={{ fontSize: 13 }}>
                Open reviews in
              </strong>
              <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                {currentHarness === 'none'
                  ? 'Choose a harness to open review sets in. An Open review button appears once an MCP client is connected.'
                  : `Review sets get an Open review button once an MCP client is connected. ${harnessOption(currentHarness).description}`}
              </span>
            </div>
            <SearchableSelect
              ariaLabel="Review harness"
              ariaLabelledBy="pref-harness"
              value={currentHarness}
              disabled={savingHarness}
              options={HARNESSES.map((harness) => ({ value: harness.id, label: harness.label }))}
              onChange={(value) => chooseHarness(value as Harness)}
            />
          </div>
        </div>

        <McpSettings />
          </section>

          <section id="settings-danger" className="settings-section">
        <div className="stack">
          <Heading as="h2" variant="small">
            Danger zone
          </Heading>
          <div className="settings-panel row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
            <div className="stack" style={{ gap: 4 }}>
              <strong style={{ fontSize: 13 }}>Delete all mureview data</strong>
              <span style={{ fontSize: 12, color: 'var(--fgColor-muted)' }}>
                Removes every review set, comment and reviewed file stored here. Nothing on your forges is touched,
                and your sign-in methods and connections stay.
              </span>
            </div>
            <Button variant="danger" leadingVisual={TrashIcon} onClick={removeAllData}>
              Delete data
            </Button>
          </div>
        </div>
          </section>
        </div>
      </div>

      {fontPickerOpen ? (
        <FontPickerDialog
          current={currentFont}
          saving={savingFont !== null}
          onClose={() => setFontPickerOpen(false)}
          onPick={chooseFont}
        />
      ) : null}

    </div>
  );
}
