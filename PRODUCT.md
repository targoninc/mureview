# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Developers and small teams self-hosting mureview to review coordinated branch changes across the repositories and forges they already use.
- Release and platform teams coordinating a release across many repositories who need one review of the whole branch set.
- Open-source maintainers and fork reviewers handling contributions spread across forks, vendor branches, or multiple hosts.
- Developers who mostly use one forge (for example GitHub) but want several repositories reviewed together.

Their shared job: review and merge a coordinated set of changes without hopping between repositories, pull requests, and forge tabs.

## Product Purpose

mureview is multi-forge code review. A review set groups repositories from GitHub, Forgejo, Azure DevOps, and Tangled (mixed freely) and renders their matched changes as one combined pull request, diffed against the appropriate target. Success means every matched branch is reviewed and merged from a single screen, checks, conflicts, and permissions are clear enough that merging the set is safe, and comments stay in sync between mureview and the forge for everyone involved.

## Positioning

The unit of review is the review set, not the repository or the pull request: mureview combines branches from several forges into one ephemeral pull request that a single-forge host could not truthfully present. It is self-hosted, and every forge action runs on the acting user's own credentials and permissions.

## Operating Context

- Self-hosted web app: one Bun server backed by one SQLite database (auto-migrated on start), with a browser UI.
- Users sign in with GitHub, Forgejo, atproto, or email + password (Entra ID optional) and connect their own forge accounts; several accounts per forge are supported.
- Connections: GitHub OAuth app and optional GitHub App; Forgejo per-instance OAuth2 app; Azure DevOps personal access token; Tangled via the atproto handle that owns the repositories.
- Core workflow: create a review set, review combined diffs with the file tree and line comments, mark files viewed, optionally record review decisions that publish to the forge, then merge the set.
- Review sets can be shared: users who can reach every repository with their own connections see them and act within their own permissions; everyone else gets a read-only view.
- MCP agent access is available through per-user API keys; agents can read review sets, create review sets from pull request URLs, and write their change descriptions.
- Live updates arrive through forge webhooks (GitHub App, per-repository webhooks, or Azure DevOps service hooks), falling back to polling.

## Capabilities and Constraints

- Review sets can be defined by branch patterns (at most one match per repository), per-repository branch pairs, ordered stacked branches reviewed layer by layer, or existing pull request URLs.
- Matched branches are compared against a target branch per repository; a missing target is treated as empty, so its files show as additions.
- Line and conversation comments mirror between mureview and the forge; only the author can delete a comment, so both sides cannot drift. Comments and viewed marks are stored only while the PR is open and discarded when it closes; whether this ephemeral lifecycle is durable is undecided.
- Merging merges each matched branch into the target on its forge behind a confirmation, blocked while checks fail or conflicts exist; the PR closes automatically when every branch is merged.
- Shared review sets are visible only to users who can reach every repository with their own connections; editing, refreshing, and merging require the acting user's own permission on every branch.
- Agent/MCP access can create review sets from pull request URLs and write their change descriptions; forge actions remain read-only.
- Tangled does not yet support pull requests, comments, or merging through mureview.

## Brand Commitments

- Product name "mureview" (lowercase).
- Icon at `assets/icon.svg`.

## Evidence on Hand

- `README.md`: product overview, configuration, and deployment documentation.
- `docs/forges-link.md`: evaluation of a forge abstraction; reviewed, not adopted.
- Test suites under `src/server/*.test.ts` covering permissions, comments, merges, webhooks, and review sets.
- No testimonials, customer stories, benchmarks, pricing, or press exist; future work must not fabricate them.

## Product Principles

1. Review the set, not the repository: one pass covers every affected repository and forge.
2. Confidence before merge: checks, conflicts, and permissions stay visible and enforced.
3. Act only as yourself: every forge action uses the acting user's own credentials and permissions, never the owner's.
4. Forge parity: GitHub, Forgejo, Azure DevOps, and Tangled are first-class and freely mixed; gaps are explicit.
5. Self-hosted simplicity: one instance, one SQLite database, no external service beyond the forges.
