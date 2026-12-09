/** The agent harness that review sets can be opened in. */
export type Harness = 'none' | 'claude-desktop' | 't3-code' | 'vscode';

export interface HarnessOption {
  id: Harness;
  label: string;
  description: string;
}

export const HARNESSES: HarnessOption[] = [
  {
    id: 'none',
    label: 'None',
    description: 'No Open review button in review sets.',
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    description: 'Opens a new Claude Desktop chat with the review prompt written.',
  },
  {
    id: 't3-code',
    label: 'T3 Code',
    description: 'Opens a new T3 Code draft with the review prompt written.',
  },
  {
    id: 'vscode',
    label: 'VS Code',
    description: 'Opens Copilot Chat in VS Code with the review prompt written.',
  },
];

export const DEFAULT_HARNESS: Harness = 'none';

export function isHarness(value: unknown): value is Harness {
  return HARNESSES.some((harness) => harness.id === value);
}

export function harnessOption(id: string | null | undefined): HarnessOption {
  return HARNESSES.find((harness) => harness.id === id) ?? HARNESSES[0];
}

/** The harness link that opens a review set with the prompt already written. */
export function harnessReviewLink(harness: Harness, reviewSetUrl: string): string | null {
  const prompt = encodeURIComponent(`Review the following mureview review set: ${reviewSetUrl}`);
  switch (harness) {
    case 'claude-desktop':
      return `claude://claude.ai/new?q=${prompt}`;
    case 't3-code':
      return `t3code://new?prompt=${prompt}`;
    case 'vscode':
      return `vscode://github.copilot-chat?prompt=${prompt}`;
    default:
      return null;
  }
}
