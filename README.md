# Steam Library Sync

Sync your owned **GOG** and **Epic Games** libraries to **Steam** using Steam Store's built-in **"Played on another platform"** flag (`ignore_reason=2`), so you stop repeat-buying games you already own elsewhere.

> **Using an AI coding agent to set this up?** Point it at [AGENTS.md](AGENTS.md) for architecture details, invariants, and an autonomous deployment playbook.

## Features

- **Cross-device Steam Store badge**: Uses `ignore_reason=2` ("Played on another platform") rather than local `shortcuts.vdf`, so games are dimmed/badged across desktop, web, mobile, and Steam Deck without skewing genre recommendations.
- **Steam Wishlist Overlap alerts & one-click removal**: Detects games on your Steam Wishlist that you already own on GOG or Epic, with single-item and bulk **"Remove All from Wishlist"** cleanup (live progress bar + cancel).
- **Multi-layer automatic game matching**: Auto-skips non-game extras (Goodie Packs, Dev Kits, ModKits, Editors, Soundtracks), bulk-resolves cross-store IDs via **Wikidata** (zero config), guards against sequel mismatches (`The Outer Worlds` vs `The Outer Worlds 2`), fixes Steam's hyphen search quirk, and supports optional **IGDB v4** fallback in Settings.
- **Fast repeat syncs**: Caches Epic catalog metadata (games and filtered DLC/add-ons) in SQLite and deduplicates Steam AppIDs owned on multiple stores.
- **ArchiSteamFarm (ASF) safe**: Uses `steam-session` with `EAuthTokenPlatformType.WebBrowser` (web-only session). Never opens a `SteamClient` socket connection.
- **Web Dashboard + CLI**: Live Steam QR-code login, step-by-step GOG/Epic OAuth setup, manual review queue with Steam search, searchable library browser with **Undo**, real-time progress bars with cancel, and full CLI.
- **Scheduling & alerts**: Built-in `node-cron` scheduler (or external `crontab` / `systemd` / Windows Task Scheduler) with optional **Discord**, **ntfy**, or generic JSON webhook notifications (including high-priority alerts when a refresh token expires).
- **Zero native dependencies**: Uses Node.js 24 built-in `node:sqlite` — runs cleanly on Linux (`amd64` & `arm64`), Docker, macOS, and Windows with no `node-gyp`.
- **Extensible store architecture**: Add new storefronts by implementing `LibraryProvider` in `src/core/providers/types.ts`.

---

## Quick Start 1: Pre-built Docker Image (Recommended — No Clone Needed)

Multi-arch images (`linux/amd64`, `linux/arm64`) are published automatically to GitHub Container Registry:

Save this as `docker-compose.yml`:

```yaml
services:
  steam-library-sync:
    image: ghcr.io/xcrossd/steam-library-sync:latest
    container_name: steam-library-sync
    restart: unless-stopped
    ports:
      - "127.0.0.1:3847:3847"
    volumes:
      - ./data:/data
    environment:
      - DATA_DIR=/data
      - HOST=0.0.0.0
      - PORT=3847
```

Start it:

```bash
docker compose pull && docker compose up -d
```

Then open `http://127.0.0.1:3847` (see **Remote Access & Security** below if running on a headless server):

1. Open **Connections** and sign in to **Steam** (QR code scan with the Steam Mobile App), **GOG**, and **Epic Games**.
2. On **Dashboard**, click **Dry Run** to preview matches and any **Wishlist Overlaps**.
3. Check **Review Queue** if any ambiguous titles need confirmation.
4. Click **Sync Now** to apply **"Played on another platform"** flags on Steam.
5. In **Settings**, enable the **Built-in Cron Scheduler** and optional **Discord / ntfy** webhook alerts.

> **Tip**: While the repository is private, GHCR requires `docker login ghcr.io`. Once the repository (and package visibility) is set to public, anyone can pull without logging in.

---

## Quick Start 2: Build from Source / Native Node.js (Linux, macOS, Windows)

Requires **Node.js 22.5+** (Node 24 recommended).

```bash
git clone https://github.com/XcrossD/steam-library-sync.git
cd steam-library-sync

# Option A: Build with Docker Compose
docker compose up -d --build

# Option B: Run natively with Node.js
npm install
npm --prefix web install
npm run build
npm start
```

### CLI Reference

Run via `node dist/cli/index.js <command>` (or `npm link` to install `gamesync` globally):

```bash
# Authenticate (Steam displays a QR code in the terminal; add --credentials for password + Guard)
gamesync auth steam
gamesync auth gog
gamesync auth epic

# Preview or run a sync
gamesync sync --dry-run
gamesync sync [--source all|gog|epic] [--rematch]

# Inspect status, review queue, and wishlist overlaps
gamesync status
gamesync review

# Undo a Steam "Played on another platform" flag
gamesync undo <steam_appid>

# Clean Steam Wishlist overlaps
gamesync wishlist remove <steam_appid>
gamesync wishlist clean

# Test webhook notifications
gamesync notify test

# Start Web Dashboard + optional built-in cron scheduler
gamesync serve [--host 127.0.0.1] [--port 3847]
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `DATA_DIR` | `./data` | Directory holding `sync.db` and auto-generated `.key` encryption key. |
| `HOST` | `127.0.0.1` | Bind interface (`0.0.0.0` inside Docker). |
| `PORT` | `3847` | HTTP port for the Web Dashboard & API. |
| `WEB_PASSWORD` | *(empty)* | Enables HTTP Basic Auth when set (recommended if exposed on LAN/internet). |
| `ENCRYPTION_KEY` | *(auto)* | Optional 32-byte hex/base64 key or passphrase; if omitted, one is auto-generated at `DATA_DIR/.key` (`0600`). |
| `CRON_SCHEDULE` | *(empty)* | Optional cron expression (e.g. `0 3 * * *`) to enable the built-in scheduler on startup. |
| `WEBHOOK_URL` | *(empty)* | Discord, ntfy, or generic JSON webhook URL. |
| `WEBHOOK_TYPE` | `auto` | `auto`, `discord`, `ntfy`, or `generic`. |
| `WEBHOOK_AUTH_HEADER` | *(empty)* | Optional `Authorization` header (e.g. `Bearer tk_...` for self-hosted ntfy). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
| `GOG_CLIENT_ID` / `GOG_CLIENT_SECRET` | *(public defaults)* | Optional overrides for GOG Galaxy OAuth client credentials. |
| `EPIC_CLIENT_ID` / `EPIC_CLIENT_SECRET` | *(public defaults)* | Optional overrides for Epic Games Launcher OAuth client credentials. |

---

## Remote Access & Security

Because this app holds encrypted Steam, GOG, and Epic refresh tokens, it binds to `127.0.0.1:3847` by default. Recommended remote-access options:

- **SSH Tunnel (zero config)**:
  ```bash
  ssh -N -L 3847:127.0.0.1:3847 user@your-server
  ```
  Then open `http://localhost:3847`.
- **Tailscale**: Access securely over your private tailnet.
- **Cloudflare Tunnel + Cloudflare Access**: Point a subdomain (e.g. `gamesync.yourdomain.com`) to `http://127.0.0.1:3847` and protect it with a Cloudflare Access policy (email/OTP login at the edge). Also consider setting `WEB_PASSWORD`.

Never commit `data/`, `.env`, `*.db`, or `*.key`.

---

## Optional: IGDB Enhanced Matching (BYOK)

Wikidata cross-store lookup runs automatically with zero configuration. For extra coverage on tricky Epic Games / indie titles, you can optionally add your own free Twitch/IGDB credentials in **Settings**:

1. Enable 2FA on your Twitch account and open https://dev.twitch.tv/console/apps.
2. Register an app: Name = `steam-library-sync`, OAuth Redirect URL = `http://localhost`, Category = `Application Integration`.
3. Copy the **Client ID** and generate a **Client Secret**, paste both into **Settings → IGDB Enhanced Matching**, save, and click **Test Connection**. Credentials are stored AES-256-GCM encrypted in `sync.db`.

---

## Scheduling & Automation

See [docs/scheduling.md](docs/scheduling.md) for copy-paste examples covering:
- Built-in Docker cron scheduler
- Linux host `crontab` and `systemd` timers
- Windows Task Scheduler (PowerShell)

## Adding a New Storefront

1. Implement `LibraryProvider` from `src/core/providers/types.ts`.
2. Register it in `src/core/app.ts` with `registry.register(new YourProvider(db))`.
3. The CLI, Web UI, Sync Engine, and Webhook alerts pick it up automatically.

## Disclaimer

Uses unofficial storefront/OAuth endpoints utilized by Steam, GOG Galaxy, and Epic Games Launcher (similar to Heroic/Legendary). Use at your own risk. It interacts only with your own accounts and applies polite rate limits.

## License

MIT
