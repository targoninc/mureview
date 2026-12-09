import { describe, expect, test } from 'bun:test';
import type { Comment } from '../../../shared/types';
import { countConversationThreads, groupThreads } from './annotations';

let nextId = 1;
function comment(overrides: Partial<Comment>): Comment {
  return {
    id: nextId++,
    prId: 1,
    author: { name: 'someone', avatarUrl: '' },
    authorId: null,
    connectionId: 1,
    repo: 'acme/app',
    position: 0,
    path: null,
    startLine: null,
    line: null,
    side: null,
    body: 'hi',
    synced: true,
    source: 'mureview',
    forgeCommentId: null,
    parentId: null,
    resolved: null,
    createdAt: '2026-01-01 00:00:00',
    ...overrides,
  };
}

describe('conversation threads', () => {
  test('counts a general group and anchored lines separately', () => {
    const comments = [
      comment({}),
      comment({}),
      comment({ path: 'src/a.ts', line: 4, side: 'additions' }),
      comment({ path: 'src/a.ts', line: 4, side: 'additions', parentId: 3 }),
      comment({ path: 'src/a.ts', line: 9, side: 'additions' }),
      comment({ repo: 'acme/other', path: 'src/b.ts', line: 1, side: 'deletions' }),
    ];
    expect(countConversationThreads(comments)).toBe(4);
  });

  test('counts a separate general group per repository', () => {
    expect(countConversationThreads([comment({}), comment({ repo: 'acme/other' })])).toBe(2);
  });

  test('ignores comments the conversation cannot anchor', () => {
    expect(countConversationThreads([comment({ path: 'src/a.ts' })])).toBe(0);
  });
});

describe('comment thread ranges', () => {
  test('keeps the start line of a multi-line comment', () => {
    const threads = groupThreads([
      comment({ path: 'src/a.ts', line: 9, startLine: 4, side: 'additions' }),
      comment({ path: 'src/a.ts', line: 9, startLine: 4, side: 'additions', parentId: 2 }),
    ]);
    const thread = [...threads.values()][0]![0]!;
    expect(thread.startLine).toBe(4);
    expect(thread.line).toBe(9);
  });
});
