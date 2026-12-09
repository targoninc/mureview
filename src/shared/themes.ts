/** The interface themes a user can pick in the settings. */
export type UiTheme = 'github' | 'shadcn' | 'azure-devops';

export interface UiThemeOption {
  id: UiTheme;
  label: string;
  description: string;
}

export const UI_THEMES: UiThemeOption[] = [
  {
    id: 'github',
    label: 'GitHub',
    description: 'The familiar GitHub dark palette, with blue links and green primary actions.',
  },
  {
    id: 'shadcn',
    label: 'shadcn/ui',
    description: 'A minimal, almost-black monochrome look with quiet borders.',
  },
  {
    id: 'azure-devops',
    label: 'Azure DevOps',
    description: 'The Azure DevOps charcoal dark theme with Fluent blue accents and links.',
  },
];

export const DEFAULT_UI_THEME: UiTheme = 'github';

export function isUiTheme(value: unknown): value is UiTheme {
  return UI_THEMES.some((theme) => theme.id === value);
}

export function uiThemeOption(id: string | null | undefined): UiThemeOption {
  return UI_THEMES.find((theme) => theme.id === id) ?? UI_THEMES[0];
}
