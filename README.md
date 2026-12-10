<img src="assets/icon.svg" width="64" height="64" alt="">

# mureview

Multi-forge code review. A review set groups repositories from GitHub, Forgejo,
Azure DevOps and [Tangled](https://tangled.org); mureview matches a branch
pattern in each and renders one pull request diffing every matched branch
against a shared target.

## Self-host with Docker

```bash
cp .env.example .env   # set BASE_URL and any forge credentials
docker compose up -d --build
```

The SQLite database lives in the `mureview-data` volume.

## Development

```bash
bun install
cp .env.example .env
bun run dev   # API on :8081, Vite on :5173
```

Other scripts: `bun run build`, `bun run start-prod`, `bun run typecheck`,
`bun test`.

## Configuration

Every variable is documented in `.env.example`; only `BASE_URL` is required.
Sign-in works without credentials (email/password, atproto), or with GitHub
OAuth, Entra ID or Forgejo OAuth.

- GitHub OAuth callback: `${BASE_URL}/api/auth/callback/github`
- Entra redirect URI: `${BASE_URL}/api/auth/callback/entra`
- Forgejo OAuth callback: `${BASE_URL}/api/auth/callback/forgejo`
- Azure DevOps: add a PAT connection in Settings (Code read/write, Project and
  Team read, Graph read).

Optional GitHub App for installation tokens and one webhook covering every
installed repository: callback `${BASE_URL}/api/auth/callback/github`, webhook
`${BASE_URL}/api/webhooks/github-app`; permissions Contents and Pull requests
write, Issues write, Checks and Commit statuses read; subscribe to Push, Pull
request, Pull request review, Issue comment, Installation, Installation
repositories and Delete.

## Notes

- Comments and viewed marks are stored in SQLite only while the pull request is
  open; merging or losing the branches discards them.
- Forge actions always use the acting user's own credentials, never the review
  set owner's.
- A review set is visible to others when they can reach every repository in it
  with their own connections.
