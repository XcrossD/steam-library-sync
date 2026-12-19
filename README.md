# Steam Library Sync

Sync your owned **GOG** and **Epic Games** libraries to **Steam** using Steam Store's built-in **"Played on another platform"** flag (`ignore_reason=2`), so you stop repeat-buying games you already own elsewhere.

## Features

- **Cross-device Steam Store badge**: Uses `ignore_reason=2` ("Played on another platform") rather than local `shortcuts.vdf`, so games are dimmed/badged on Steam Store across desktop, web, mobile, and Steam Deck without skewing your genre recommendations.
- **Steam Wishlist Overlap alerts & one-click removal**: Flags games on your Steam Wishlist that you already own on GOG or Epic, with single-item and bulk **"Remove All from Wishlist"** cleanup (live progress bar + cancel).
- **Multi-layer automatic game matching**: Auto-skips non-game extras (Goodie Packs, Dev Kits, ModKits, Soundtracks), bulk-resolves cross-store IDs via **Wikidata** (zero config!), guards against sequel mismatches (`The Outer Worlds` vs `The Outer Worlds 2`), and supports optional **IGDB v4** fallback in Settings.
- **ArchiSteamFarm (ASF) safe**: Uses `steam-session` with `EAuthTokenPlatformType.WebBrowser` (web-only session). Never opens a `SteamClient` socket session, so it coexists cleanly with ASF on the same server.
- **Web Dashboard + CLI**: Guided QR-code Steam login, step-by-step GOG/Epic OAuth setup, manual review queue for ambiguous matches, searchable library table with one-click **Undo**, and full CLI support.
- **Scheduled sync & webhook alerts**: Built-in `node-cron` scheduler (or external `crontab` / `systemd` / Windows Task Scheduler) with optional **Discord**, **ntfy**, or generic JSON notifications when games sync, wishlist overlaps appear, or refresh tokens expire.
- **Zero native dependencies**: Built on Node.js 24+ built-in `node:sqlite`, so installation works cleanly on Linux, Docker, and Windows without `node-gyp`.
- **Extensible store architecture**: New game stores can be added by implementing the `LibraryProvider` interface in `src/core/providers/types.ts`.

---

## Quick Start (Docker on Linux — Recommended)

Ideal for an always-on Linux server (including boxes already running ArchiSteamFarm):

```bash
git clone https://github.com/XcrossD/steam-library-sync.git
cd steam-library-sync
docker compose up -d --build
```

Open the Web Dashboard via SSH tunnel or Tailscale at `http://127.0.0.1:3847`:

1. Go to **Connections** and sign in to **Steam** (QR code scan with the Steam Mobile App), **GOG**, and **Epic Games**.
2. Go to **Dashboard** and click **Dry Run** first to preview matches and any **Wishlist Overlaps**.
3. Click **Sync Now** to apply **"Played on another platform"** flags to Steam.
4. Go to **Review Queue** to resolve any ambiguous matches (e.g. *GOTY / Complete Editions*).
5. Go to **Settings** to enable the built-in cron schedule and optional Discord / ntfy webhook alerts.

---

## Quick Start (Node.js — Linux, macOS, or Windows)

Requires **Node.js 22.5+** (Node 24 recommended).

```bash
npm install
npm --prefix web install
npm run build

# Start Web Dashboard + optional built-in cron scheduler
npm start
```

Or use the CLI directly:

```bash
# Authenticate (Steam shows a QR code right in your terminal)
node dist/cli/index.js auth steam
node dist/cli/index.js auth gog
node dist/cli/index.js auth epic

# Preview what will happen without modifying Steam
node dist/cli/index.js sync --dry-run

# Run live sync
node dist/cli/index.js sync

# Review ambiguous matches interactively
node dist/cli/index.js review

# Check status & wishlist overlaps
node dist/cli/index.js status

# Remove Steam ignore flag for a specific AppID
node dist/cli/index.js undo 292030

# Send a test webhook notification
node dist/cli/index.js notify test
```

> **Tip**: Run `npm link` to install the `gamesync` binary globally on your machine.

---

## Scheduling & Automation

See [docs/scheduling.md](docs/scheduling.md) for copy-paste examples for:
- Built-in Docker cron scheduler
- Linux host `crontab` and `systemd` timers
- Windows Task Scheduler (PowerShell snippet)

---

## Security Notes

- Refresh tokens are encrypted at rest with **AES-256-GCM** using `ENCRYPTION_KEY` or an auto-generated keyfile at `DATA_DIR/.key` (`0600` permissions).
- The Web Dashboard binds to `127.0.0.1` by default. If you expose it on your LAN, set `WEB_PASSWORD` to enable HTTP Basic Auth.
- Never commit `data/`, `.env`, `*.db`, or `*.key`.

## Extending with New Game Stores

To add another storefront (e.g. Amazon Prime Gaming, Humble, Itch.io):
1. Implement `LibraryProvider` from `src/core/providers/types.ts`.
2. Register your provider in `src/core/app.ts` with `registry.register(new YourProvider(db))`.
3. The CLI, Web UI Connections tab, Sync Engine, and Webhook alerts pick it up automatically.

## Disclaimer

This tool uses unofficial storefront/OAuth endpoints used by Steam, GOG Galaxy, and Epic Games Launcher (similar to Heroic/Legendary). Use at your own risk. It only interacts with your own accounts and respects polite rate limits.

## License

MIT
