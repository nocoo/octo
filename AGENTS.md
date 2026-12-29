# Octo

Private, API-first memory and knowledge-base SaaS on Cloudflare Workers (`Hono` + `D1` + `R2` + `Vectorize` + Vite SPA + `/mcp`), built and deployed with Cloudflare CLI (`cf@1.0.0`) + `@cloudflare/vite-plugin@2.0.0` (Build Output v1).
Docs: [README](README.md) · [Design](docs/README.md) · [Data](docs/02-data-model.md) · [Dashboard](docs/06-dashboard.md) · [Dev](docs/07-dev-workflow.md) · [MCP](docs/09-mcp.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- Dev (`bun run dev`, `https://octo.dev.hexly.ai` -> `cf dev --mode development` on `:7059`, Worker-only `bun run dev:server` on `:37059`): local env template is `dev.vars.example` (never commit `.dev.vars`); Worker config lives in `apps/web/cloudflare.config.ts` and `apps/web/vite.config.ts`.
- Cloudflare CLI (`cf@1.0.0`):
  - Types: `bun run cf:typegen` (`cf workers types` in `apps/web`, outputs `apps/web/.cloudflare/types/index.d.ts`).
  - Build: `bun run build` (runs `gate:production`, generates `.cloudflare/build-info.ts`, then `cf build` in `apps/web` -> Build Output v1 at `apps/web/.cloudflare/output/v1/workers/default/`).
  - Deploy dry-run: `bun run deploy:check` (`cf deploy --prebuilt --dry-run` in `apps/web`).
  - D1 migrations (UUID required): `cf d1 migrations apply ea0b54d7-4853-4a5b-9128-405d8aaf97da --dir migrations`.
- Local demo data: `bun run seed:demo` (84 active memories + 6 trash; [local-demo-seed.md](docs/local-demo-seed.md)).
- E2E: `bun run test:e2e:api` (L3 direct Miniflare `:17059`), `bun run test:e2e:bdd` (L4 Chromium `:27059`; CI sets `OCTO_SKIP_BUILD=1` with `B1` `apps/web/.cloudflare/output`).
- Quality & hooks: `bun run format`, `bun run format:write`, `bun run lint` (`bun lint --no-script --max-warnings=0`), `bun run typecheck` (`cf:typegen` + 3 `bun check --no-script` configs), `bun run check`; config lives in `bunfig.toml`. Zero-dep `.githooks/pre-commit` (`bun fmt --staged`, `bun lint --staged`, index snapshot `scripts/pre-commit.ts`, `gitleaks git --staged`) and `.githooks/pre-push` (`git config core.hooksPath .githooks`).
- Structural gates live in `gate:*` scripts (`no-remote`, `cf-vars`, `client-fetch`, `client-design`, `production`, etc.).

## Invariants

- One Worker serves `/api/v1/*` (API keys), `/api/admin/*` + SPA (Access), `/mcp` (API keys) at `octo.hexly.ai` (`workersDev: false`); no DOs/rate limits.
- MCP uses `@modelcontextprotocol/sdk` with a fresh stateless Web Standard Streamable HTTP transport per request and JSON responses (see MCP doc).
- Access verifies `Cf-Access-Jwt-Assertion` (`nocoo.cloudflareaccess.com` JWKS, `iss`, AUD in `server/lib/access-config.ts`); `/api/v1/*` & `/mcp` bypass it.
- D1 `octo-db` (`ea0b54d7-4853-4a5b-9128-405d8aaf97da`) is authoritative; Vectorize is a derived index rebuilt from D1 vectors; R2 `octo-files` holds attachments.
- API keys are HMAC-hashed only; plaintext appears once at mint/rotate and never in logs, URLs, D1, or browser storage. No key/permission admin via `/api/v1`.
- Default deny; out-of-scope spaces are invisible (`404`, absent from lists/search/counts). Every call is audited without bodies or keys.
- Delete moves to trash and never auto-purges; hard delete exists only in dashboard.
- Every memory write is one D1 batch: row, version snapshot, tags, FTS, and change event (see Data doc §3).
- Tests never use remote CF resources or `-test` deploys; Vectorize uses local D1 `VectorStore`. External fetch paths need `test:e2e:api` with real `fetch`.
- Embedding gateway settings (`OCTO_SETTINGS_KEY` AES-GCM, base URL, model, dims, backfill off by default) are Access-only; outbound calls send `User-Agent`.
- Dashboard uses only `@nocoo/basalt` controls (pinned in `apps/web/package.json`) and MVVM with sole `fetch` in `apps/web/src/client/lib/api.ts`.
- Store timestamps UTC; format only via `formatTimestamp` (`apps/web/src/client/lib/format.ts`, `YYYY-MM-DD，HH:mm`, no zone); usage ranges stay UTC days.
- Dashboard layout: single-row `PageHeader` (no `description`/`filters`), 34px controls, internal-scroll tables, no toolbar `Field` or single `SectionRule`.
- `main` push (`workflow_dispatch` `deploy=true`) deploys via `pipeline.yml` (`deploy-cli: cf`, `B1` `apps/web/.cloudflare/output`, D1 UUID migrations, `/api/live` verify); Mac deploy emergency-only. For `/api/live` and monitoring setup, use `system1-live`.
- Manual releases (`package.json` `X.Y.Z`, tags `vX.Y.Z`, `CHANGELOG.md`) require explicit approval or bot need (see Dev doc §5).

## Quality Exceptions

Follows `system1-quality` with strict TDD ([quality-slots.yml](.github/workflows/quality-slots.yml); `quality / Z1: Gate` required on `main`).

- `L2 Runtime`: `N/A` (Miniflare covered by sharded `L3` `test:e2e:api` via `bun test --timeout 120000` with `search-ranking.test.ts` first and `node:sqlite`); `P1 Package` runs `cf deploy --prebuilt --dry-run` on `B1`.
- `L1`: `bun test --preload ./tests/unit-setup.ts apps/web/src scripts` gated by `base-ci` `bun-test` aggregate LCOV (`>=90%` lines and functions; Bun LCOV lacks `BRF/BRH` branch totals). Excludes tests, `**/__tests__/**`, `client/routes/**`, `client/components/**`, `client/main.tsx`, `client/app.tsx`, and pure type-only files (`apps/web/src/lib/schema/embedding.ts`, `apps/web/src/server/ports/blob.ts`, `apps/web/src/server/ports/embedder/types.ts`).
- `bun lint` gaps vs removed `biome.json`: no CSS/HTML lint rules, no `performance/noDelete`, and no `security.noSecrets` (`gitleaks` in G1 + pre-commit covers secrets).
- Pre-push checks pushed ref ranges with `gate:no-remote`, then runs `L3` (`test:e2e:api`) and `G1/G2` (`gate:security`) in parallel.

## Resources & Isolation

| Lane | Endpoint / State | Boundary |
| --- | --- | --- |
| Daily dev | `octo.dev.hexly.ai` -> `cf dev` `7059` (Worker-only `37059`); `.cloudflare/state` | Caddy + mkcert; local D1/R2; preserve running server |
| API E2E (L3) | Miniflare `127.0.0.1:17059`; JWKS `17057`; `.cloudflare/e2e/<run-id>/v3` | Per-run isolated dir + `_test_marker` (`env=test`); never remote |
| Browser E2E (L4) | Chromium `127.0.0.1:27059`; `.cloudflare/e2e-pw/<run-id>` | Isolated local fixtures only |
| Prod | `octo.hexly.ai` (`octo`, D1 `octo-db`, R2 `octo-files`, Vectorize) | Read-only checks unless deploy is authorized |
