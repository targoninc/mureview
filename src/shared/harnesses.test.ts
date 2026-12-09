import { expect, test } from 'bun:test';
import { harnessReviewLink, isHarness } from './harnesses';

const reviewSetUrl = 'https://mureview.example/review-sets/7';
const prompt = encodeURIComponent(`Review the following mureview review set: ${reviewSetUrl}`);

test('harness links open the review set with the prompt written', () => {
  expect(harnessReviewLink('claude-desktop', reviewSetUrl)).toBe(`claude://claude.ai/new?q=${prompt}`);
  expect(harnessReviewLink('t3-code', reviewSetUrl)).toBe(`t3code://new?prompt=${prompt}`);
  expect(harnessReviewLink('vscode', reviewSetUrl)).toBe(`vscode://github.copilot-chat?prompt=${prompt}`);
  expect(harnessReviewLink('none', reviewSetUrl)).toBeNull();
});

test('only known harnesses are accepted', () => {
  expect(isHarness('vscode')).toBe(true);
  expect(isHarness('emacs')).toBe(false);
  expect(isHarness(null)).toBe(false);
});
