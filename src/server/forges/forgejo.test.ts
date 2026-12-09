import { afterAll, expect, test } from 'bun:test';
import { ForgejoClient } from './forgejo';

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

test('a file missing from the base tree is treated as added even when Forgejo calls it modified', async () => {
  const base = 'base'.repeat(10);
  const head = 'head'.repeat(10);
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/compare/')) {
      return Response.json({
        total_commits: 1,
        files: [{ filename: 'src/new.ts', status: 'modified', additions: 2, deletions: 0 }],
        commits: [],
      });
    }
    if (url.includes('/git/trees/')) {
      const isHead = url.includes(head);
      return Response.json({
        tree: isHead ? [{ path: 'src/new.ts', sha: 'new-blob', type: 'blob', size: 20 }] : [],
        truncated: false,
      });
    }
    if (url.includes('/git/blobs/new-blob')) {
      return Response.json({ content: Buffer.from('export const fresh = true;\n').toString('base64') });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  const comparison = await client.compare('acme/new-file', base, head);
  expect(comparison.files).toHaveLength(1);
  expect(comparison.files[0].type).toBe('added');
  expect(comparison.files[0].patch).toContain('+export const fresh = true;');
  expect(comparison.files[0].additions).toBe(1);
});

test('a deletion of a file that never existed in the base is dropped', async () => {
  const base = 'base'.repeat(10);
  const head = 'head'.repeat(10);
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/compare/')) {
      return Response.json({
        total_commits: 2,
        files: [{ filename: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 0 }],
        commits: [],
      });
    }
    if (url.includes('/git/trees/')) {
      return Response.json({ tree: [], truncated: false });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  const comparison = await client.compare('acme/added-then-removed', base, head);
  expect(comparison.files).toHaveLength(0);
});

test('an addition missing from the head tree is dropped', async () => {
  const base = 'base'.repeat(10);
  const head = 'head'.repeat(10);
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/compare/')) {
      return Response.json({
        total_commits: 1,
        files: [{ filename: 'src/phantom.ts', status: 'added', additions: 1, deletions: 0 }],
        commits: [],
      });
    }
    if (url.includes('/git/trees/')) {
      return Response.json({ tree: [], truncated: false });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  const comparison = await client.compare('acme/phantom-add', base, head);
  expect(comparison.files).toHaveLength(0);
});

test('a file added in one commit and modified in another is shown as added with the full content', async () => {
  const base = 'base'.repeat(10);
  const head = 'head'.repeat(10);
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/compare/')) {
      return Response.json({
        total_commits: 2,
        files: [
          // Forgejo lists the files of each commit: the later modification
          // comes first and only covers that commit's changes.
          { filename: 'src/royalty.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+newer\n' },
          { filename: 'src/royalty.ts', status: 'added', additions: 2, deletions: 0 },
        ],
        commits: [],
      });
    }
    if (url.includes('/git/trees/')) {
      const isHead = url.includes(head);
      return Response.json({
        tree: isHead ? [{ path: 'src/royalty.ts', sha: 'royalty-blob', type: 'blob', size: 20 }] : [],
        truncated: false,
      });
    }
    if (url.includes('/git/blobs/royalty-blob')) {
      return Response.json({ content: Buffer.from('export const royalty = true;\nexport const splits = 50;\n').toString('base64') });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  const comparison = await client.compare('acme/royalty', base, head);
  expect(comparison.files).toHaveLength(2);
  expect(comparison.files[0]!.type).toBe('added');
  expect(comparison.files[0]!.patch).toContain('+export const royalty = true;');
  expect(comparison.files[0]!.additions).toBe(2);
});

test('a file beyond the first tree page is still recognized as added', async () => {
  const base = 'base'.repeat(10);
  const head = 'head'.repeat(10);
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/compare/')) {
      return Response.json({
        total_commits: 1,
        files: [{ filename: 'src/utility/RoyaltySplits.ts', status: 'modified', additions: 1, deletions: 1 }],
        commits: [],
      });
    }
    if (url.includes('/git/trees/')) {
      // The repository has more files than fit on the first tree page.
      return Response.json({ tree: [], truncated: true });
    }
    if (url.includes('/contents/src/utility/RoyaltySplits.ts')) {
      const ref = new URL(url).searchParams.get('ref');
      if (ref === base) return new Response('{"message":"not found"}', { status: 404 });
      return Response.json({
        encoding: 'base64',
        size: 31,
        content: Buffer.from('export const royaltySplits = [];\n').toString('base64'),
      });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  const comparison = await client.compare('acme/large', base, head);
  expect(comparison.files).toHaveLength(1);
  expect(comparison.files[0]!.type).toBe('added');
  expect(comparison.files[0]!.patch).toContain('+export const royaltySplits = [];');
});

test('lists open pull requests involving the account', async () => {
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/repos/issues/search')) {
      if (url.searchParams.get('created') === 'true') {
        return Response.json([{ number: 7, title: 'Fix royalties', repository: { full_name: 'acme/app' } }]);
      }
      if (url.searchParams.get('reviewed') === 'true') {
        return Response.json([{ number: 9, title: 'Reviewed fix', repository: { full_name: 'acme/app' } }]);
      }
      return Response.json([]);
    }
    return new Response('{"message":"not found"}', { status: 404 });
  }) as unknown as typeof fetch;

  const client = new ForgejoClient('https://git.example.com', 'token');
  expect(await client.listOpenPullRequests()).toEqual([
    { repo: 'acme/app', ref: '7', title: 'Fix royalties' },
    { repo: 'acme/app', ref: '9', title: 'Reviewed fix' },
  ]);
});
