import { describe, expect, test } from 'bun:test';
import type { ReviewSet, ReviewSetRepo } from '../../shared/types';
import { reviewSetMatchesConnection } from './reviewSetSearch';

const repo = (overrides: Partial<ReviewSetRepo>): ReviewSetRepo => ({
  connectionId: 1,
  repo: 'acme/app',
  kind: 'github',
  host: 'github.com',
  org: null,
  branch: null,
  target: null,
  position: 0,
  ...overrides,
});

const reviewSet = (repos: ReviewSetRepo[]): ReviewSet => ({
  id: 1,
  name: 'Release',
  repos,
  mode: 'pattern',
  branchRegex: '^main$',
  targetBranch: 'main',
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
});

describe('reviewSetMatchesConnection', () => {
  test('accepts every review set without a selected connection', () => {
    expect(reviewSetMatchesConnection(reviewSet([repo({})]), null, true)).toBe(true);
  });

  test('matches an owned review set by its connection id', () => {
    const set = reviewSet([repo({ connectionId: 2 })]);
    expect(reviewSetMatchesConnection(set, { id: 2, kind: 'github', host: 'github.com', org: null }, true)).toBe(true);
    expect(reviewSetMatchesConnection(set, { id: 3, kind: 'github', host: 'github.com', org: null }, true)).toBe(false);
  });

  test('matches a shared review set through the viewer connection to the same forge', () => {
    const set = reviewSet([repo({ connectionId: 9 })]);
    expect(reviewSetMatchesConnection(set, { id: 2, kind: 'github', host: 'github.com', org: null }, false)).toBe(true);
    expect(reviewSetMatchesConnection(set, { id: 2, kind: 'forgejo', host: 'git.example.com', org: null }, false)).toBe(false);
  });

  test('separates Azure DevOps organizations on a shared review set', () => {
    const set = reviewSet([repo({ connectionId: 9, kind: 'ado', host: 'dev.azure.com', org: 'acme' })]);
    expect(reviewSetMatchesConnection(set, { id: 2, kind: 'ado', host: 'dev.azure.com', org: 'acme' }, false)).toBe(true);
    expect(reviewSetMatchesConnection(set, { id: 2, kind: 'ado', host: 'dev.azure.com', org: 'other' }, false)).toBe(false);
  });

  test('matches when any repository is sourced from the connection', () => {
    const set = reviewSet([repo({ connectionId: 2 }), repo({ connectionId: 5, repo: 'acme/other' })]);
    expect(reviewSetMatchesConnection(set, { id: 5, kind: 'github', host: 'github.com', org: null }, true)).toBe(true);
  });
});
