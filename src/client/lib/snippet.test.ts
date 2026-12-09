import { describe, expect, test } from 'bun:test';
import { codeSnippet } from './snippet';

const patch = [
  'diff --git a/f.txt b/f.txt',
  '--- a/f.txt',
  '+++ b/f.txt',
  '@@ -1,6 +1,7 @@',
  ' one',
  ' two',
  '-three',
  '+three changed',
  ' four',
  ' five',
  ' six',
  '',
].join('\n');

describe('code snippets', () => {
  test('marks a single commented line', () => {
    const snippet = codeSnippet(patch, 4, 'additions');
    expect(snippet?.lines.filter((line) => line.target).map((line) => line.number)).toEqual([4]);
  });

  test('marks the whole commented range', () => {
    const snippet = codeSnippet(patch, 6, 'additions', 1, 4);
    expect(snippet?.lines.filter((line) => line.target).map((line) => line.number)).toEqual([4, 5, 6]);
  });

  test('keeps one line of context around the range', () => {
    const snippet = codeSnippet(patch, 5, 'additions', 1, 4);
    expect(snippet?.lines.map((line) => line.number)).toEqual([3, 4, 5, 6]);
  });
});
