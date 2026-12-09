import { describe, expect, test } from 'bun:test';
import { processFile } from '@pierre/diffs';
import { countFileLines, diffMapRanges } from './DiffMinimap';

function patch(hunk: string[]): string {
  return [
    'diff --git a/f.txt b/f.txt',
    'index 1111111..2222222 100644',
    '--- a/f.txt',
    '+++ b/f.txt',
    ...hunk,
    '',
  ].join('\n');
}

describe('diff minimap ranges', () => {
  test('marks added new-file lines and skips context', () => {
    const file = processFile(patch(['@@ -1,3 +1,4 @@', ' line one', '-old', '+new one', '+new two', ' line four']));
    expect(diffMapRanges(file!)).toEqual([{ start: 2, end: 3, kind: 'addition' }]);
  });

  test('marks the seam line for deletion-only blocks', () => {
    const file = processFile(patch(['@@ -2,3 +2,2 @@', ' keep', '-gone', ' keep2']));
    expect(diffMapRanges(file!)).toEqual([{ start: 3, end: 3, kind: 'deletion' }]);
  });

  test('counts lines the way the diff renderer splits files', () => {
    expect(countFileLines('')).toBe(0);
    expect(countFileLines('a\nb\n')).toBe(2);
    expect(countFileLines('a\nb')).toBe(2);
    expect(countFileLines('a\n\n')).toBe(2);
  });
});
