<img src="assets/icon.svg" width="64" height="64" alt="">

# mureview

Multi-forge code review. A review set groups GitHub, Forgejo, Azure DevOps and
Tangled repositories, matches a branch pattern in each, and shows every matched
branch against a shared target as one pull request.

## Host it

```bash
cp .env.example .env   # set BASE_URL and any forge credentials
docker compose up -d --build
```

SQLite data is kept in the `mureview-data` volume.

## Configure

Everything is documented in `.env.example`; only `BASE_URL` is required.
Email/password and atproto sign-in need no extra configuration.

- GitHub OAuth callback: `${BASE_URL}/api/auth/callback/github`
- Entra redirect URI: `${BASE_URL}/api/auth/callback/entra`
- Forgejo OAuth callback: `${BASE_URL}/api/auth/callback/forgejo`
- Azure DevOps: add a PAT in Settings (Code read/write, Project and Team read,
  Graph read).
- GitHub App (optional): webhook `${BASE_URL}/api/webhooks/github-app`.

## Develop

```bash
bun install
cp .env.example .env
bun run dev   # API :8081, Vite :5173
```

`bun run build`, `bun run start-prod`, `bun run typecheck`, `bun test`.
