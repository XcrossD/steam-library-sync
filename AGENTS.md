# AGENTS.md

Guide for AI coding agents deploying, operating, or contributing to **steam-library-sync**.

## What This Project Does

Self-hosted Node.js 24 + TypeScript tool (CLI + React Web Dashboard) that syncs owned **GOG** and **Epic Games** libraries to **Steam** using Steam Store's **"Played on another platform"** flag (`ignore_reason=2`), detects & cleans Steam Wishlist overlaps, and supports scheduled runs with Discord/ntfy webhooks.

## Repository Map

- `src/core/app.ts` — Composition root wiring config, crypto, SQLite DB, providers, matchers, notifier, sync engine, and scheduler.
- `src/core/config.ts` — Environment config loader and default app settings.
- `src/core/crypto.ts` — AES-256-GCM `SecretCipher` (`ENCRYPTION_KEY` env or auto-generated `DATA_DIR/.key`).
- `src/core/db/database.ts` — `AppDatabase` using Node 24 built-in `node:sqlite` (`DatabaseSync`). Tables: `credentials`, `games`, `steam_matches`, `wishlist_overlaps`, `sync_runs`, `settings`, `provider_catalog_cache`.
- `src/core/providers/` — `types.ts` (`LibraryProvider` interface), `registry.ts`, `gog.ts`, `epic.ts`, `steam.ts`.
- `src/core/matcher/` — `normalizer.ts` (normalization, edition stripping, sequel guard, non-game filter, Steam query sanitizer), `wikidata.ts` (zero-config bulk SPARQL lookup), `igdb.ts` (optional encrypted BYOK IGDB v4), `steamMatcher.ts`.
- `src/core/sync/engine.ts` — `SyncEngine` with live progress tracking, graceful cancel, wishlist overlap removal + progress/cancel, and same-run Steam AppID deduplication.
- `src/core/notifications/webhook.ts` — Auto-detecting Discord, ntfy, and generic JSON webhooks.
- `src/core/scheduler.ts` — `node-cron` wrapper.
- `src/server/index.ts` — Express 5 REST API + static SPA hosting from `dist/web`.
- `src/cli/index.ts` — Commander CLI (`gamesync`).
- `web/` — React 19 + Vite 6 + Tailwind v4 SPA building to `../dist/web`.
- `tests/` — Vitest unit/integration tests.
- `.github/workflows/docker-publish.yml` — CI tests + multi-arch (`amd64`/`arm64`) GHCR publish.

## Commands

Requires **Node.js 22.5+** (Node 24 recommended). No native C++ compilation (`node-gyp`) is required.

```bash
npm ci                    # Install backend deps
npm --prefix web ci       # Install frontend deps
npm test                  # Run Vitest suite (must exit 0)
npm run build             # tsc (backend) + vite build (frontend -> dist/web)
npm start                 # Run Web Dashboard (node dist/cli/index.js serve)
npm run sync              # Run one-shot sync (node dist/cli/index.js sync)
```

## Critical Invariants & Pitfalls

Do not break these when modifying code:

1. **ASF Safety (Steam Platform Type)**: Always instantiate `steam-session` `LoginSession` with `EAuthTokenPlatformType.WebBrowser` ONLY — never `SteamClient` — so this tool never disconnects ArchiSteamFarm or a desktop Steam client.
2. **Multi-Domain Steam Cookies**: `steam-session`'s `getWebCookies()` returns ~16 cookies across multiple Steam subdomains. `parseSteamCookies()` in `src/core/providers/steam.ts` MUST select only `store.steampowered.com` cookies (with `.steampowered.com` fallback, deduplicated by name). Concatenating all cookies causes `dynamicstore/userdata` to return empty arrays.
3. **Epic `User-Agent`**: Epic's OAuth & API endpoints return HTTP `403` HTML without the `UELauncher/...` `User-Agent` header. Keep `EPIC_USER_AGENT` on every Epic `fetch()` call and use `parseJsonResponse()`.
4. **Epic Catalog Caching**: `EpicProvider.fetchOwnedGames()` caches both base games and filtered DLC/non-games in `provider_catalog_cache`. Preserve this so repeat syncs stay fast.
5. **Steam `storesearch` Punctuation**: Always pass search queries through `sanitizeSteamSearchQuery()` (replaces `[-:–—/]+` with spaces) because Steam treats `-` as an exclusion operator.
6. **Unicode Trademark Stripping**: Strip `[™®©]` **before** `.normalize('NFKD')`, otherwise `™` decomposes into `"tm"`.
7. **Secrets & Persistence**: Store all tokens/keys encrypted via `db.saveCredential()`. Never commit `data/`, `.env`, `*.db`, or `*.key`. Never embed personal IGDB/Twitch keys — IGDB is strictly BYOK per user. (GOG Galaxy and Epic Launcher client IDs/secrets are public desktop launcher constants, documented in `.gitguardian.yaml`.)
8. **HTTP Binding**: Default `HOST` is `127.0.0.1` (`0.0.0.0` inside Docker with host port bound to `127.0.0.1:3847:3847`).

## Autonomous Setup Playbook (For Agents Deploying for a User)

1. **Verify host environment**: Check `docker --version` + `docker compose version` (preferred) OR `node -v` (>= 22.5).
2. **Deploy**:
   - Docker (preferred): Create a directory, write `docker-compose.yml` from `README.md` (image `ghcr.io/xcrossd/steam-library-sync:latest`, volume `./data:/data`, port `127.0.0.1:3847:3847`), run `docker compose pull && docker compose up -d`.
   - From source: `git clone`, `docker compose up -d --build` (or `npm ci && npm --prefix web ci && npm run build && npm start`).
3. **Verify health**: Poll `GET http://127.0.0.1:3847/api/status` and confirm JSON returns `providers: [steam, gog, epic]` and `progress`.
4. **Do NOT ask the user for passwords or OAuth codes in chat**: Tell the user how to open `http://127.0.0.1:3847` (via SSH tunnel `ssh -N -L 3847:127.0.0.1:3847 user@host`, Tailscale, or Cloudflare Tunnel) and connect Steam (QR code), GOG, and Epic directly in the **Connections** tab.
5. **Recommended first run**: Guide the user to click **Dry Run**, clear any **Review Queue** items, optionally remove **Steam Wishlist Overlaps**, then click **Sync Now**.
6. **Headless automation**: Optionally configure cron (`0 3 * * *`) and a Discord/ntfy webhook URL in **Settings** (or via `CRON_SCHEDULE` / `WEBHOOK_URL` env vars).
7. **Before editing code**: Always run `npm test` and `npm run build` after changes. If deploying updates to a running container, remember to check `GET /api/status` first so you don't interrupt an active sync (`syncRunning === true`).

## Adding a New Game Storefront

1. Create `src/core/providers/<store>.ts` implementing `LibraryProvider` (`src/core/providers/types.ts`).
2. Accept optional `onProgress?: (progress: ProviderFetchProgress) => void` in `fetchOwnedGames`.
3. Register the provider in `src/core/app.ts` via `registry.register(new <Store>Provider(db))`.
4. Add unit tests under `tests/`.
