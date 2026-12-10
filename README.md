<img src="assets/icon.svg" width="64" height="64" alt="">

# mureview

Multi-forge code review as one pull request.

- Group repositories from GitHub, Forgejo, Azure DevOps and Tangled into a review set.
- Match a branch pattern per repository and diff every matched branch against a shared target.
- Comment on code or the conversation; comments sync to the forge pull request.
- Mark files as viewed and merge every branch from one page.

<img src="assets/example-flow.png" alt="Repositories from GitHub, Forgejo, and Azure DevOps match into one mureview review set, comments sync both ways, and every branch merges together.">

## Host it

```bash
cp .env.example .env   # set BASE_URL and any forge credentials
docker compose up -d --build
```

SQLite data is kept in the `mureview-data` volume.

## Configure

See `.env.example` for every setting; only `BASE_URL` is required.

## Develop

```bash
bun install
cp .env.example .env
bun run dev   # API :8081, Vite :5173
```

`bun run build`, `bun run start-prod`, `bun run typecheck`, `bun test`.
